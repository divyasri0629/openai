import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { EventBus } from '../../events/eventBus.js';
import { GeoStore } from '../../geo/geoStore.js';
import { generateId, nowIso } from '../../types.js';
import { OrderRow } from '../orders/orders.service.js';
import { findBatchCandidateForRider } from './batching.js';
import { DispatchQueue } from './queue.js';
import { computeSurge, SurgeSnapshot } from './surge.js';

export interface DispatchStats {
  jobs_processed: number;
  offers_created: number;
  offers_expired: number;
  batch_offers_created: number;
  no_rider_retries: number;
}

interface RiderAvailability {
  id: string;
  capacity: number;
  active_order_count: number;
  pending_offers: number;
}

/**
 * Asynchronous Dispatch Worker driven by the persistent SQLite dispatch_jobs queue.
 *
 * - Runs completely outside HTTP request handlers (coalesced async ticks).
 * - Computes surge and eligible rider capacity snapshots once per tick for high throughput.
 * - Sweeps expired offers (default 30s TTL) and re-offers to the next nearest rider.
 * - Supports radius expansion, surge priority boosting, and 2-order route batching.
 * - Uses DB-level uniqueness (`idx_one_pending_offer_per_order`) + BEGIN IMMEDIATE transactions
 *   so parallel workers can never double-offer or double-assign an order.
 */
export class DispatchWorker {
  private readonly tdb: TomatoDatabase;
  private readonly geoStore: GeoStore;
  private readonly eventBus: EventBus;
  private readonly queue: DispatchQueue;
  private readonly config: AppConfig;
  private readonly workerId: string;
  private timer: NodeJS.Timeout | null = null;
  private nudgeTimer: NodeJS.Timeout | null = null;
  private unsubscribeNudge: (() => void) | null = null;
  private draining = false;
  private drainRequested = false;
  public readonly stats: DispatchStats = {
    jobs_processed: 0,
    offers_created: 0,
    offers_expired: 0,
    batch_offers_created: 0,
    no_rider_retries: 0,
  };

  constructor(
    tdb: TomatoDatabase,
    geoStore: GeoStore,
    eventBus: EventBus,
    queue: DispatchQueue,
    config: AppConfig,
    workerId: string = generateId('wrk'),
  ) {
    this.tdb = tdb;
    this.geoStore = geoStore;
    this.eventBus = eventBus;
    this.queue = queue;
    this.config = config;
    this.workerId = workerId;
  }

  public start(): void {
    if (this.timer) return;
    this.unsubscribeNudge = this.eventBus.onDispatchNudge(() => {
      if (this.nudgeTimer) return;
      this.nudgeTimer = setTimeout(() => {
        this.nudgeTimer = null;
        void this.tick();
      }, 10);
      this.nudgeTimer.unref?.();
    });
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.dispatchPollIntervalMs);
    this.timer.unref?.();
    void this.tick();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.nudgeTimer) {
      clearTimeout(this.nudgeTimer);
      this.nudgeTimer = null;
    }
    if (this.unsubscribeNudge) {
      this.unsubscribeNudge();
      this.unsubscribeNudge = null;
    }
  }

  private loadAvailableRiders(nowMs: number): Map<string, RiderAvailability> {
    const rows = this.tdb.db
      .prepare(
        `SELECT r.id, r.capacity, r.active_order_count,
                COALESCE(p.cnt, 0) AS pending_offers
         FROM riders r
         LEFT JOIN (
           SELECT rider_id, COUNT(*) AS cnt
           FROM offers
           WHERE status = 'PENDING' AND expires_at_ms > ?
           GROUP BY rider_id
         ) p ON p.rider_id = r.id
         WHERE r.is_online = 1 AND r.active_order_count < r.capacity`,
      )
      .all(nowMs) as unknown as RiderAvailability[];

    const map = new Map<string, RiderAvailability>();
    for (const r of rows) {
      map.set(r.id, r);
    }
    return map;
  }

  /**
   * Executes one expiry sweep + drains ready jobs from the queue.
   * Safe to call directly in tests to deterministically drive dispatch ticks.
   */
  public async tick(nowMs: number = Date.now()): Promise<number> {
    if (this.draining) {
      this.drainRequested = true;
      return 0;
    }
    this.draining = true;
    let handled = 0;

    try {
      do {
        this.drainRequested = false;
        this.sweepExpiredOffers(nowMs);

        // Load surge & available rider snapshot ONCE per tick (O(R) instead of O(J * R))
        const surge = computeSurge(this.tdb, this.geoStore);
        const availability = this.loadAvailableRiders(nowMs);

        const hasFreeOfferlessRider = () => {
          for (const r of availability.values()) {
            if (r.pending_offers === 0) return true;
          }
          return false;
        };

        const maxPerTick = Math.max(50, this.config.dispatchConcurrency * 25);
        for (let i = 0; i < maxPerTick; i += 1) {
          const job = this.queue.claimNext(this.workerId, 10_000, nowMs);
          if (!job) break;
          this.processJob(job.id, job.order_id, job.radius_km, nowMs, surge, availability);
          handled += 1;

          // Short-circuit if every eligible rider already holds an active offer
          if (!hasFreeOfferlessRider()) {
            // Re-check once after draining current batch; remaining jobs wait cleanly until next offer response
            if (i >= 5) break;
          }
        }
      } while (this.drainRequested);
    } finally {
      this.draining = false;
    }

    return handled;
  }

  public sweepExpiredOffers(nowMs: number = Date.now()): number {
    const expiredRows = this.tdb.db
      .prepare(
        `SELECT id, order_id, rider_id, radius_km
         FROM offers
         WHERE status = 'PENDING' AND expires_at_ms <= ?`,
      )
      .all(nowMs) as Array<{
      id: string;
      order_id: string;
      rider_id: string;
      radius_km: number;
    }>;

    if (expiredRows.length === 0) return 0;

    const ts = nowIso(nowMs);
    let count = 0;

    for (const row of expiredRows) {
      const changed = this.tdb.transaction(() => {
        const res = this.tdb.db
          .prepare(
            `UPDATE offers
             SET status = 'EXPIRED', responded_at = ?
             WHERE id = ? AND status = 'PENDING' AND expires_at_ms <= ?`,
          )
          .run(ts, row.id, nowMs);

        if (Number(res.changes) === 0) return false;

        const order = this.tdb.db
          .prepare(`SELECT status, assigned_rider_id FROM orders WHERE id = ?`)
          .get(row.order_id) as { status: string; assigned_rider_id: string | null } | undefined;

        if (order && order.status === 'READY' && !order.assigned_rider_id) {
          const nextRadius = Math.min(
            this.config.dispatchMaxRadiusKm,
            row.radius_km + this.config.dispatchRadiusStepKm,
          );
          this.queue.enqueue(row.order_id, nextRadius, { delayMs: 0, priority: 2 });
        }
        return true;
      });

      if (changed) {
        count += 1;
        this.stats.offers_expired += 1;
        this.eventBus.publishRider(row.rider_id, 'offer.expired', {
          offer_id: row.id,
          order_id: row.order_id,
        });
        this.eventBus.publishOrder(row.order_id, 'offer.update', {
          order_id: row.order_id,
          offer_id: row.id,
          rider_id: row.rider_id,
          status: 'EXPIRED',
        });
      }
    }

    return count;
  }

  private processJob(
    jobId: string,
    orderId: string,
    currentRadiusKm: number,
    nowMs: number,
    surge: SurgeSnapshot,
    availability: Map<string, RiderAvailability>,
  ): void {
    this.stats.jobs_processed += 1;

    try {
      const outcome = this.tdb.transaction(() => {
        const order = this.tdb.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
          | OrderRow
          | undefined;

        if (!order || order.status !== 'READY' || order.assigned_rider_id !== null) {
          this.queue.complete(jobId);
          return { action: 'skipped' as const };
        }

        // Guard: if a live pending offer already exists, wait until it expires or is accepted
        const activeOffer = this.tdb.db
          .prepare(
            `SELECT id, expires_at_ms FROM offers WHERE order_id = ? AND status = 'PENDING' LIMIT 1`,
          )
          .get(orderId) as { id: string; expires_at_ms: number } | undefined;

        if (activeOffer && activeOffer.expires_at_ms > nowMs) {
          const waitMs = Math.max(250, activeOffer.expires_at_ms - nowMs + 50);
          this.queue.rescheduleWaiting(jobId, waitMs, currentRadiusKm);
          return { action: 'already_offered' as const };
        }

        // Riders who already timed out or rejected this order
        const previousOffers = this.tdb.db
          .prepare(
            `SELECT rider_id FROM offers WHERE order_id = ? AND status IN ('EXPIRED', 'REJECTED')`,
          )
          .all(orderId) as Array<{ rider_id: string }>;
        const triedRiderIds = new Set(previousOffers.map((o) => o.rider_id));

        const searchRadius = Math.min(
          this.config.dispatchMaxRadiusKm,
          Math.max(currentRadiusKm, this.config.dispatchInitialRadiusKm + surge.radius_boost_km),
        );

        let nearby = this.geoStore.findNearest(
          { lat: order.pickup_lat, lng: order.pickup_lng },
          searchRadius,
          100,
          triedRiderIds,
        );

        // If every rider in max radius already timed out once, recycle them so the order isn't permanently stranded
        if (nearby.length === 0 && searchRadius >= this.config.dispatchMaxRadiusKm && triedRiderIds.size > 0) {
          nearby = this.geoStore.findNearest(
            { lat: order.pickup_lat, lng: order.pickup_lng },
            searchRadius,
            100,
          );
        }

        interface RankedCandidate {
          rider_id: string;
          distance_km: number;
          pending_offers: number;
          batch_order_id: string | null;
          score: number;
        }

        const candidates: RankedCandidate[] = [];

        for (const nr of nearby) {
          const row = availability.get(nr.rider_id);
          if (!row) continue;
          if (row.pending_offers > 0) continue; // Only offer to free riders without another pending offer

          let batchOrderId: string | null = null;
          if (row.active_order_count > 0) {
            if (!this.config.dispatchBatchingEnabled) continue;
            const batch = findBatchCandidateForRider(this.tdb, row.id, {
              id: order.id,
              restaurant_id: order.restaurant_id,
              pickup: { lat: order.pickup_lat, lng: order.pickup_lng },
              dropoff: { lat: order.dropoff_lat, lng: order.dropoff_lng },
            });
            if (!batch) continue;
            batchOrderId = batch.existing_order_id;
          }

          const batchBonus = batchOrderId ? -0.4 : 0;
          const score = nr.distance_km + batchBonus;

          candidates.push({
            rider_id: row.id,
            distance_km: nr.distance_km,
            pending_offers: row.pending_offers,
            batch_order_id: batchOrderId,
            score,
          });
        }

        candidates.sort((a, b) => a.score - b.score);
        const best = candidates[0] ?? null;

        if (!best) {
          const nextRadius = Math.min(
            this.config.dispatchMaxRadiusKm,
            searchRadius + this.config.dispatchRadiusStepKm,
          );
          this.queue.rescheduleWaiting(jobId, 400, nextRadius, 'No free eligible rider in radius');
          return { action: 'retry' as const };
        }

        const attemptRow = this.tdb.db
          .prepare('SELECT COUNT(*) AS cnt FROM offers WHERE order_id = ?')
          .get(orderId) as { cnt: number };
        const attempt = Number(attemptRow?.cnt ?? 0) + 1;

        const offerId = generateId('off');
        const expiresAtMs = nowMs + this.config.offerTtlMs;
        const expiresAt = nowIso(expiresAtMs);
        const createdAt = nowIso(nowMs);

        this.tdb.db
          .prepare(
            `INSERT INTO offers (
               id, order_id, rider_id, status, distance_km, surge_multiplier,
               batch_order_id, radius_km, attempt, expires_at_ms, expires_at, created_at
             ) VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            offerId,
            orderId,
            best.rider_id,
            best.distance_km,
            surge.multiplier,
            best.batch_order_id,
            searchRadius,
            attempt,
            expiresAtMs,
            expiresAt,
            createdAt,
          );

        // Update in-tick availability snapshot so subsequent jobs in the same tick don't pick this rider again
        const riderEntry = availability.get(best.rider_id);
        if (riderEntry) {
          riderEntry.pending_offers += 1;
        }

        // Schedule next check right after offer expires
        this.queue.rescheduleWaiting(jobId, this.config.offerTtlMs + 100, searchRadius);

        return {
          action: 'offered' as const,
          offer_id: offerId,
          order_id: orderId,
          rider_id: best.rider_id,
          distance_km: best.distance_km,
          batch_order_id: best.batch_order_id,
          surge_multiplier: surge.multiplier,
          expires_at: expiresAt,
          attempt,
        };
      });

      if (outcome.action === 'offered') {
        this.stats.offers_created += 1;
        if (outcome.batch_order_id) this.stats.batch_offers_created += 1;

        this.eventBus.publishRider(outcome.rider_id, 'offer.created', {
          offer_id: outcome.offer_id,
          order_id: outcome.order_id,
          distance_km: outcome.distance_km,
          batch_order_id: outcome.batch_order_id,
          surge_multiplier: outcome.surge_multiplier,
          expires_at: outcome.expires_at,
        });
        this.eventBus.publishOrder(outcome.order_id, 'offer.update', {
          order_id: outcome.order_id,
          offer_id: outcome.offer_id,
          rider_id: outcome.rider_id,
          distance_km: outcome.distance_km,
          status: 'OFFERED',
          attempt: outcome.attempt,
          expires_at: outcome.expires_at,
        });
      } else if (outcome.action === 'retry') {
        this.stats.no_rider_retries += 1;
      }
    } catch (err) {
      this.queue.reschedule(
        jobId,
        250,
        currentRadiusKm,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
