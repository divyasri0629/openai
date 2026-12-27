import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { EventBus } from '../../events/eventBus.js';
import { computeEta } from '../../geo/eta.js';
import { GeoStore } from '../../geo/geoStore.js';
import { AppError, AuthActor, generateId, nowIso, RiderLocationSnapshot } from '../../types.js';
import { DispatchQueue } from '../dispatch/queue.js';
import { OrderRow, OrdersService } from '../orders/orders.service.js';

export interface RiderRow {
  id: string;
  user_id: string | null;
  name: string;
  capacity: number;
  active_order_count: number;
  is_online: number;
  lat: number | null;
  lng: number | null;
  heading: number | null;
  speed_kmh: number | null;
  last_seen_ms: number | null;
  updated_at: string;
}

interface PendingLocationWrite {
  rider_id: string;
  lat: number;
  lng: number;
  heading: number | null;
  speed_kmh: number | null;
  recorded_at_ms: number;
}

export interface OfferSummary {
  offer_id: string;
  order_id: string;
  status: string;
  distance_km: number;
  surge_multiplier: number;
  batch_order_id: string | null;
  expires_at: string;
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
}

export class RidersService {
  private readonly tdb: TomatoDatabase;
  private readonly geoStore: GeoStore;
  private readonly eventBus: EventBus;
  private readonly dispatchQueue: DispatchQueue;
  private readonly ordersService: OrdersService;
  private readonly config: AppConfig;
  private locationBuffer: PendingLocationWrite[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private offlineTimer: NodeJS.Timeout | null = null;

  constructor(
    tdb: TomatoDatabase,
    geoStore: GeoStore,
    eventBus: EventBus,
    dispatchQueue: DispatchQueue,
    ordersService: OrdersService,
    config: AppConfig,
  ) {
    this.tdb = tdb;
    this.geoStore = geoStore;
    this.eventBus = eventBus;
    this.dispatchQueue = dispatchQueue;
    this.ordersService = ordersService;
    this.config = config;
  }

  /**
   * Re-hydrates in-memory GeoStore from SQLite on server startup so restarts keep active riders.
   */
  public hydrateGeoStore(): number {
    const cutoff = Date.now() - this.config.riderOfflineThresholdMs;
    const rows = this.tdb.db
      .prepare(
        `SELECT id, lat, lng, heading, speed_kmh, last_seen_ms
         FROM riders
         WHERE is_online = 1 AND lat IS NOT NULL AND lng IS NOT NULL AND last_seen_ms > ?`,
      )
      .all(cutoff) as Array<{
      id: string;
      lat: number;
      lng: number;
      heading: number | null;
      speed_kmh: number | null;
      last_seen_ms: number;
    }>;

    for (const r of rows) {
      this.geoStore.upsert(r.id, r.lat, r.lng, r.heading, r.speed_kmh, r.last_seen_ms);
    }
    return rows.length;
  }

  public startBackgroundTasks(): void {
    if (!this.flushTimer) {
      this.flushTimer = setInterval(() => {
        this.flushLocations();
      }, this.config.locationFlushIntervalMs);
      this.flushTimer.unref?.();
    }

    if (!this.offlineTimer) {
      this.offlineTimer = setInterval(() => {
        this.sweepOfflineRiders();
      }, this.config.offlineSweepIntervalMs);
      this.offlineTimer.unref?.();
    }
  }

  public stopBackgroundTasks(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.offlineTimer) {
      clearInterval(this.offlineTimer);
      this.offlineTimer = null;
    }
    this.flushLocations();
  }

  public getRiderRow(riderId: string): RiderRow | null {
    const row = this.tdb.db.prepare('SELECT * FROM riders WHERE id = ?').get(riderId) as
      | RiderRow
      | undefined;
    return row ?? null;
  }

  public assertCanAccessRider(riderId: string, actor: AuthActor): void {
    if (actor.role === 'admin') return;
    if (actor.role === 'rider' && actor.sub === riderId) return;
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this rider');
  }

  /**
   * High-frequency rider location ingestion (hot path):
   * 1. O(1) upsert into in-memory spatial grid (GeoStore).
   * 2. Buffered write-behind flush to SQLite (history + latest position).
   * 3. Immediate ETA recomputation & SSE fanout to active assigned orders.
   */
  public updateLocation(
    riderId: string,
    actor: AuthActor,
    payload: { lat: number; lng: number; heading?: number; speed_kmh?: number; timestamp_ms?: number },
  ): RiderLocationSnapshot & { is_online: boolean } {
    this.assertCanAccessRider(riderId, actor);
    const rider = this.getRiderRow(riderId);
    if (!rider) {
      throw new AppError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);
    }

    const seenMs = payload.timestamp_ms ?? Date.now();
    const heading = payload.heading ?? null;
    const speedKmh = payload.speed_kmh ?? null;

    // Update hot GeoStore immediately
    const snap = this.geoStore.upsert(riderId, payload.lat, payload.lng, heading, speedKmh, seenMs);

    // If rider was offline in DB, mark online right away so dispatch sees them immediately
    if (!rider.is_online) {
      this.tdb.db
        .prepare(
          `UPDATE riders
           SET is_online = 1, lat = ?, lng = ?, heading = ?, speed_kmh = ?, last_seen_ms = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(payload.lat, payload.lng, heading, speedKmh, seenMs, nowIso(seenMs), riderId);
    }

    // Queue write-behind persistence
    this.locationBuffer.push({
      rider_id: riderId,
      lat: payload.lat,
      lng: payload.lng,
      heading,
      speed_kmh: speedKmh,
      recorded_at_ms: seenMs,
    });

    if (this.locationBuffer.length >= this.config.locationFlushBatchSize) {
      this.flushLocations();
    }

    // Fanout live location + recomputed ETA to all active assigned orders
    const activeOrders = this.tdb.db
      .prepare(
        `SELECT * FROM orders
         WHERE assigned_rider_id = ? AND status IN ('READY', 'PICKED_UP')`,
      )
      .all(riderId) as unknown as OrderRow[];

    for (const order of activeOrders) {
      const eta = computeEta({
        status: order.status,
        paymentStatus: order.payment_status,
        pickup: { lat: order.pickup_lat, lng: order.pickup_lng },
        dropoff: { lat: order.dropoff_lat, lng: order.dropoff_lng },
        riderLocation: snap,
        avgRiderSpeedKmh: this.config.avgRiderSpeedKmh,
        surgeMultiplier: order.surge_multiplier,
        nowMs: seenMs,
      });

      this.eventBus.publishOrder(order.id, 'rider.location', {
        order_id: order.id,
        rider_id: riderId,
        lat: snap.lat,
        lng: snap.lng,
        heading: snap.heading,
        speed_kmh: snap.speed_kmh,
        eta_seconds: eta.eta_seconds,
        eta,
        updated_at: snap.updated_at,
      });
    }

    return { ...snap, is_online: true };
  }

  public flushLocations(): number {
    if (this.locationBuffer.length === 0) return 0;
    const batch = this.locationBuffer;
    this.locationBuffer = [];

    const latestByRider = new Map<string, PendingLocationWrite>();
    for (const item of batch) {
      const prev = latestByRider.get(item.rider_id);
      if (!prev || item.recorded_at_ms >= prev.recorded_at_ms) {
        latestByRider.set(item.rider_id, item);
      }
    }

    this.tdb.transaction(() => {
      const insertHist = this.tdb.db.prepare(
        `INSERT INTO rider_locations (rider_id, lat, lng, heading, speed_kmh, recorded_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const updateRider = this.tdb.db.prepare(
        `UPDATE riders
         SET lat = ?, lng = ?, heading = ?, speed_kmh = ?, last_seen_ms = ?,
             is_online = CASE WHEN last_seen_ms IS NULL OR ? >= last_seen_ms THEN 1 ELSE is_online END,
             updated_at = ?
         WHERE id = ? AND (last_seen_ms IS NULL OR ? >= last_seen_ms)`,
      );

      for (const item of batch) {
        insertHist.run(
          item.rider_id,
          item.lat,
          item.lng,
          item.heading,
          item.speed_kmh,
          item.recorded_at_ms,
        );
      }

      for (const latest of latestByRider.values()) {
        updateRider.run(
          latest.lat,
          latest.lng,
          latest.heading,
          latest.speed_kmh,
          latest.recorded_at_ms,
          latest.recorded_at_ms,
          nowIso(latest.recorded_at_ms),
          latest.rider_id,
          latest.recorded_at_ms,
        );
      }
    });

    return batch.length;
  }

  /**
   * Marks riders silent for longer than `riderOfflineThresholdMs` (default 60s) offline,
   * expires their pending offers, and re-enqueues affected orders immediately.
   */
  public sweepOfflineRiders(nowMs: number = Date.now()): string[] {
    // Ensure pending location pings are persisted before checking DB staleness
    this.flushLocations();

    const cutoff = nowMs - this.config.riderOfflineThresholdMs;
    const geoExpired = this.geoStore.sweepOffline(this.config.riderOfflineThresholdMs, nowMs);

    const dbExpiredRows = this.tdb.db
      .prepare(
        `SELECT id FROM riders WHERE is_online = 1 AND (last_seen_ms IS NULL OR last_seen_ms <= ?)`,
      )
      .all(cutoff) as Array<{ id: string }>;

    const allExpired = Array.from(new Set([...geoExpired, ...dbExpiredRows.map((r) => r.id)]));
    if (allExpired.length === 0) return [];

    const ts = nowIso(nowMs);
    let nudged = false;

    this.tdb.transaction(() => {
      for (const riderId of allExpired) {
        this.geoStore.remove(riderId);
        this.tdb.db
          .prepare(`UPDATE riders SET is_online = 0, updated_at = ? WHERE id = ?`)
          .run(ts, riderId);

        // Expire pending offers held by this offline rider and re-dispatch those orders
        const pendingOffers = this.tdb.db
          .prepare(`SELECT id, order_id FROM offers WHERE rider_id = ? AND status = 'PENDING'`)
          .all(riderId) as Array<{ id: string; order_id: string }>;

        for (const off of pendingOffers) {
          this.tdb.db
            .prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`)
            .run(ts, off.id);
          this.dispatchQueue.enqueue(off.order_id, this.config.dispatchInitialRadiusKm, { priority: 2 });
          nudged = true;
        }
      }
    });

    if (nudged) {
      this.eventBus.nudgeDispatch();
    }

    for (const riderId of allExpired) {
      this.eventBus.publishRider(riderId, 'rider.offline', {
        rider_id: riderId,
        reason: 'heartbeat_timeout',
        offline_after_ms: this.config.riderOfflineThresholdMs,
      });
    }

    return allExpired;
  }

  public setRiderOffline(riderId: string, actor: AuthActor): void {
    this.assertCanAccessRider(riderId, actor);
    const rider = this.getRiderRow(riderId);
    if (!rider) throw new AppError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);

    this.geoStore.remove(riderId);
    const ts = nowIso();
    let nudged = false;
    this.tdb.transaction(() => {
      this.tdb.db
        .prepare(`UPDATE riders SET is_online = 0, updated_at = ? WHERE id = ?`)
        .run(ts, riderId);
      const pendingOffers = this.tdb.db
        .prepare(`SELECT id, order_id FROM offers WHERE rider_id = ? AND status = 'PENDING'`)
        .all(riderId) as Array<{ id: string; order_id: string }>;
      for (const off of pendingOffers) {
        this.tdb.db
          .prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`)
          .run(ts, off.id);
        this.dispatchQueue.enqueue(off.order_id, this.config.dispatchInitialRadiusKm, { priority: 2 });
        nudged = true;
      }
    });
    if (nudged) this.eventBus.nudgeDispatch();
  }

  public listActiveOffers(riderId: string, actor: AuthActor): OfferSummary[] {
    this.assertCanAccessRider(riderId, actor);
    const rider = this.getRiderRow(riderId);
    if (!rider) {
      throw new AppError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);
    }

    const nowMs = Date.now();
    const rows = this.tdb.db
      .prepare(
        `SELECT o.id AS offer_id, o.order_id, o.status, o.distance_km, o.surge_multiplier,
                o.batch_order_id, o.expires_at,
                ord.pickup_lat, ord.pickup_lng, ord.dropoff_lat, ord.dropoff_lng
         FROM offers o
         JOIN orders ord ON ord.id = o.order_id
         WHERE o.rider_id = ?
           AND o.status = 'PENDING'
           AND o.expires_at_ms > ?
           AND ord.status = 'READY'
           AND ord.assigned_rider_id IS NULL
         ORDER BY o.created_at ASC`,
      )
      .all(riderId, nowMs) as Array<{
      offer_id: string;
      order_id: string;
      status: string;
      distance_km: number;
      surge_multiplier: number;
      batch_order_id: string | null;
      expires_at: string;
      pickup_lat: number;
      pickup_lng: number;
      dropoff_lat: number;
      dropoff_lng: number;
    }>;

    return rows.map((r) => ({
      offer_id: r.offer_id,
      order_id: r.order_id,
      status: r.status,
      distance_km: r.distance_km,
      surge_multiplier: r.surge_multiplier,
      batch_order_id: r.batch_order_id,
      expires_at: r.expires_at,
      pickup: { lat: r.pickup_lat, lng: r.pickup_lng },
      dropoff: { lat: r.dropoff_lat, lng: r.dropoff_lng },
    }));
  }

  /**
   * Atomically accepts a dispatch offer inside a single BEGIN IMMEDIATE transaction.
   *
   * Guarantees under arbitrary concurrency:
   * - Never two riders for one order (`WHERE id = ? AND assigned_rider_id IS NULL AND status = 'READY'`).
   * - Never more than capacity for one rider (`WHERE id = ? AND active_order_count < capacity`).
   * - Late accepts after 30s expiry are rejected with 409 OFFER_EXPIRED.
   */
  public acceptOffer(riderId: string, offerId: string, actor: AuthActor) {
    this.assertCanAccessRider(riderId, actor);

    const nowMs = Date.now();
    const ts = nowIso(nowMs);
    let nudged = false;

    const result = this.tdb.transaction(() => {
      const offer = this.tdb.db
        .prepare('SELECT * FROM offers WHERE id = ? AND rider_id = ?')
        .get(offerId, riderId) as
        | {
            id: string;
            order_id: string;
            rider_id: string;
            status: string;
            batch_order_id: string | null;
            expires_at_ms: number;
          }
        | undefined;

      if (!offer) {
        throw new AppError(404, 'OFFER_NOT_FOUND', `Offer '${offerId}' not found for rider '${riderId}'`);
      }

      if (offer.status === 'ACCEPTED') {
        const orderRow = this.ordersService.getRow(offer.order_id)!;
        const riderRow = this.getRiderRow(riderId)!;
        return {
          offer_id: offer.id,
          order_id: offer.order_id,
          rider_id: riderId,
          status: 'ACCEPTED',
          already_accepted: true,
          active_order_count: riderRow.active_order_count,
          capacity: riderRow.capacity,
          order: this.ordersService.toView(orderRow, false),
        };
      }

      if (offer.status === 'EXPIRED' || (offer.status === 'PENDING' && offer.expires_at_ms <= nowMs)) {
        if (offer.status === 'PENDING') {
          this.tdb.db
            .prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`)
            .run(ts, offer.id);
          // Immediately re-enqueue so the next nearest rider gets it
          const ord = this.ordersService.getRow(offer.order_id);
          if (ord && ord.status === 'READY' && !ord.assigned_rider_id) {
            this.dispatchQueue.enqueue(offer.order_id, this.config.dispatchInitialRadiusKm, {
              priority: 2,
            });
            nudged = true;
          }
        }
        throw new AppError(
          409,
          'OFFER_EXPIRED',
          'Offer has expired and has moved to the next available rider',
          { offer_id: offerId, order_id: offer.order_id },
        );
      }

      if (offer.status !== 'PENDING') {
        throw new AppError(
          409,
          'OFFER_UNAVAILABLE',
          `Offer is no longer pending (status: ${offer.status})`,
          { offer_id: offerId, status: offer.status },
        );
      }

      // Guard #1: Claim rider capacity atomically
      const riderUpdate = this.tdb.db
        .prepare(
          `UPDATE riders
           SET active_order_count = active_order_count + 1,
               updated_at = ?
           WHERE id = ?
             AND active_order_count < capacity`,
        )
        .run(ts, riderId);

      if (Number(riderUpdate.changes) === 0) {
        const riderRow = this.getRiderRow(riderId);
        if (!riderRow) {
          throw new AppError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);
        }
        throw new AppError(
          409,
          'RIDER_AT_CAPACITY',
          `Rider '${riderId}' is already at full capacity (${riderRow.active_order_count}/${riderRow.capacity})`,
          { active_order_count: riderRow.active_order_count, capacity: riderRow.capacity },
        );
      }

      // Optional batch linking if this offer was batched with an existing order
      let batchId: string | null = null;
      if (offer.batch_order_id) {
        const existingOrd = this.ordersService.getRow(offer.batch_order_id);
        if (existingOrd && existingOrd.assigned_rider_id === riderId) {
          batchId = existingOrd.batch_id ?? generateId('bat');
          if (!existingOrd.batch_id) {
            this.tdb.db
              .prepare(`UPDATE orders SET batch_id = ?, updated_at = ? WHERE id = ?`)
              .run(batchId, ts, existingOrd.id);
          }
        }
      }

      // Guard #2: Claim the order atomically (rolls back rider capacity if order already taken!)
      const orderUpdate = this.tdb.db
        .prepare(
          `UPDATE orders
           SET assigned_rider_id = ?,
               batch_id = COALESCE(batch_id, ?),
               assigned_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND assigned_rider_id IS NULL
             AND status = 'READY'`,
        )
        .run(riderId, batchId, ts, ts, offer.order_id);

      if (Number(orderUpdate.changes) === 0) {
        throw new AppError(
          409,
          'ORDER_ALREADY_ASSIGNED',
          'Order has already been assigned to another rider or is no longer READY',
          { order_id: offer.order_id },
        );
      }

      // Mark offer accepted and supersede any other offers on this order
      this.tdb.db
        .prepare(`UPDATE offers SET status = 'ACCEPTED', responded_at = ? WHERE id = ?`)
        .run(ts, offer.id);
      this.tdb.db
        .prepare(
          `UPDATE offers SET status = 'SUPERSEDED', responded_at = ?
           WHERE order_id = ? AND id != ? AND status = 'PENDING'`,
        )
        .run(ts, offer.order_id, offer.id);

      // Complete pending dispatch job
      this.dispatchQueue.completeByOrder(offer.order_id);

      const updatedOrder = this.ordersService.getRow(offer.order_id)!;
      const updatedRider = this.getRiderRow(riderId)!;

      // If rider still has spare capacity, wake queued orders waiting for a rider/batch immediately
      if (updatedRider.active_order_count < updatedRider.capacity) {
        this.dispatchQueue.wakeWaitingJobs(nowMs);
        nudged = true;
      }

      this.ordersService.recordEvent(
        offer.order_id,
        'READY',
        'READY',
        riderId,
        'rider',
        batchId ? `Assigned to rider (batched: ${batchId})` : 'Assigned to rider',
        ts,
      );

      const orderView = this.ordersService.toView(updatedOrder, false);

      return {
        offer_id: offer.id,
        order_id: offer.order_id,
        rider_id: riderId,
        status: 'ACCEPTED',
        already_accepted: false,
        batch_id: batchId,
        active_order_count: updatedRider.active_order_count,
        capacity: updatedRider.capacity,
        eta_seconds: orderView.eta_seconds,
        order: orderView,
      };
    });

    if (nudged) {
      this.eventBus.nudgeDispatch();
    }

    if (!result.already_accepted) {
      this.eventBus.publishOrder(result.order_id, 'order.status', {
        order_id: result.order_id,
        status: result.order.status,
        assigned_rider_id: riderId,
        batch_id: result.batch_id,
        rider_location: result.order.rider_location,
        eta_seconds: result.order.eta_seconds,
        eta: result.order.eta,
        event: 'rider_assigned',
      });
    }

    return result;
  }

  public getRiderProfile(riderId: string, actor: AuthActor) {
    this.assertCanAccessRider(riderId, actor);
    const row = this.getRiderRow(riderId);
    if (!row) {
      throw new AppError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);
    }
    const geo = this.geoStore.get(riderId);
    return {
      id: row.id,
      name: row.name,
      capacity: row.capacity,
      active_order_count: row.active_order_count,
      is_online: Boolean(geo || row.is_online),
      location: geo
        ? { lat: geo.lat, lng: geo.lng, heading: geo.heading, speed_kmh: geo.speed_kmh, updated_at: geo.updated_at }
        : row.lat !== null && row.lng !== null
          ? { lat: row.lat, lng: row.lng, heading: row.heading, speed_kmh: row.speed_kmh, updated_at: row.updated_at }
          : null,
      last_seen_at: row.last_seen_ms ? nowIso(row.last_seen_ms) : null,
      updated_at: row.updated_at,
    };
  }
}
