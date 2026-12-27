import { TomatoDatabase } from '../../db/database.js';
import { GeoStore } from '../../geo/geoStore.js';
import { AuthActor, DelayReason } from '../../types.js';
import { computeSurge } from '../dispatch/surge.js';
import { OrdersService } from '../orders/orders.service.js';

export interface ToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
}

export interface DelayClassification {
  order_id: string;
  reason: DelayReason;
  is_delayed: boolean;
  elapsed_seconds: number;
  summary: string;
  evidence: Record<string, unknown>;
}

/**
 * Grounded read-only tool suite invoked by the AI support agent.
 * Every answer derives strictly from real database / GeoStore state — never invented.
 */
export class SupportTools {
  private readonly tdb: TomatoDatabase;
  private readonly geoStore: GeoStore;
  private readonly ordersService: OrdersService;

  constructor(tdb: TomatoDatabase, geoStore: GeoStore, ordersService: OrdersService) {
    this.tdb = tdb;
    this.geoStore = geoStore;
    this.ordersService = ordersService;
  }

  public getOrderStatus(orderId: string, actor: AuthActor): Record<string, unknown> {
    const order = this.ordersService.getOrder(orderId, actor);
    return {
      order_id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      total: order.total,
      assigned_rider_id: order.assigned_rider_id,
      surge_multiplier: order.surge_multiplier,
      eta_seconds: order.eta_seconds,
      eta_minutes: order.eta.eta_minutes,
      phase: order.eta.phase,
      created_at: order.created_at,
      paid_at: order.paid_at,
      accepted_at: order.accepted_at,
      ready_at: order.ready_at,
      assigned_at: order.assigned_at,
      picked_up_at: order.picked_up_at,
      delivered_at: order.delivered_at,
      cancelled_at: order.cancelled_at,
      cancellation_reason: order.cancellation_reason,
    };
  }

  public getOrderTimeline(orderId: string, actor: AuthActor): Record<string, unknown> {
    const row = this.ordersService.getRow(orderId);
    if (!row) return { found: false, events: [] };
    this.ordersService.assertCanAccessOrder(row, actor);
    const events = this.ordersService.getTimeline(orderId);
    return {
      order_id: orderId,
      event_count: events.length,
      events: events.map((e) => ({
        from: e.from_status,
        to: e.to_status,
        actor_role: e.actor_role,
        reason: e.reason,
        at: e.created_at,
      })),
    };
  }

  public getRiderAndEta(orderId: string, actor: AuthActor): Record<string, unknown> {
    const order = this.ordersService.getOrder(orderId, actor);
    if (!order.assigned_rider_id) {
      return {
        order_id: order.id,
        rider_assigned: false,
        rider_location: null,
        eta_seconds: order.eta_seconds,
        eta_minutes: order.eta.eta_minutes,
        distance_km: order.eta.distance_km,
        phase: order.eta.phase,
      };
    }

    const riderRow = this.tdb.db
      .prepare('SELECT id, name, is_online, capacity, active_order_count, last_seen_ms FROM riders WHERE id = ?')
      .get(order.assigned_rider_id) as
      | {
          id: string;
          name: string;
          is_online: number;
          capacity: number;
          active_order_count: number;
          last_seen_ms: number | null;
        }
      | undefined;

    return {
      order_id: order.id,
      rider_assigned: true,
      rider_id: order.assigned_rider_id,
      rider_name: riderRow?.name ?? null,
      rider_online: Boolean(riderRow?.is_online),
      rider_location: order.rider_location
        ? {
            lat: order.rider_location.lat,
            lng: order.rider_location.lng,
            updated_at: order.rider_location.updated_at,
          }
        : null,
      eta_seconds: order.eta_seconds,
      eta_minutes: order.eta.eta_minutes,
      distance_km: order.eta.distance_km,
      phase: order.eta.phase,
    };
  }

  public getDispatchStatus(orderId: string, actor: AuthActor): Record<string, unknown> {
    const row = this.ordersService.getRow(orderId);
    if (!row) return { found: false };
    this.ordersService.assertCanAccessOrder(row, actor);

    const offers = this.tdb.db
      .prepare(
        `SELECT id, rider_id, status, distance_km, attempt, expires_at, created_at, responded_at
         FROM offers WHERE order_id = ? ORDER BY attempt ASC`,
      )
      .all(orderId) as Array<{
      id: string;
      rider_id: string;
      status: string;
      distance_km: number;
      attempt: number;
      expires_at: string;
      created_at: string;
      responded_at: string | null;
    }>;

    const job = this.tdb.db
      .prepare(
        `SELECT id, status, attempts, radius_km, last_error
         FROM dispatch_jobs WHERE order_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(orderId) as
      | { id: string; status: string; attempts: number; radius_km: number; last_error: string | null }
      | undefined;

    const nearbyOnlineRiders = this.geoStore.findNearest(
      { lat: row.pickup_lat, lng: row.pickup_lng },
      10,
      50,
    ).length;

    const expiredOffers = offers.filter((o) => o.status === 'EXPIRED').length;
    const pendingOffer = offers.find((o) => o.status === 'PENDING') ?? null;
    const surge = computeSurge(this.tdb, this.geoStore);

    return {
      order_id: orderId,
      total_offers_sent: offers.length,
      expired_offers: expiredOffers,
      pending_offer: pendingOffer
        ? {
            offer_id: pendingOffer.id,
            rider_id: pendingOffer.rider_id,
            distance_km: pendingOffer.distance_km,
            expires_at: pendingOffer.expires_at,
          }
        : null,
      dispatch_job: job ?? null,
      nearby_online_riders_10km: nearbyOnlineRiders,
      city_surge: surge,
    };
  }

  public classifyDelayReason(orderId: string, actor?: AuthActor, nowMs: number = Date.now()): DelayClassification {
    const row = this.ordersService.getRow(orderId);
    if (!row) {
      throw new Error(`Order ${orderId} not found`);
    }
    if (actor) {
      this.ordersService.assertCanAccessOrder(row, actor);
    }

    const createdMs = Date.parse(row.created_at);
    const elapsedSeconds = Math.max(0, Math.round((nowMs - createdMs) / 1000));

    let reason: DelayReason = 'ON_TIME';
    let isDelayed = false;
    let summary = 'Order is progressing on schedule.';
    const evidence: Record<string, unknown> = { status: row.status, payment_status: row.payment_status };

    const offers = this.tdb.db
      .prepare(`SELECT status FROM offers WHERE order_id = ?`)
      .all(orderId) as Array<{ status: string }>;
    const expiredCount = offers.filter((o) => o.status === 'EXPIRED').length;
    const nearbyRiders = this.geoStore.findNearest(
      { lat: row.pickup_lat, lng: row.pickup_lng },
      10,
      20,
    ).length;
    const surge = computeSurge(this.tdb, this.geoStore);

    evidence.expired_offers = expiredCount;
    evidence.nearby_online_riders_10km = nearbyRiders;
    evidence.surge_level = surge.level;

    if (row.status === 'DELIVERED') {
      reason = 'DELIVERED';
      summary = 'Order has already been delivered.';
    } else if (row.status === 'CANCELLED') {
      reason = 'ORDER_CANCELLED';
      summary = row.cancellation_reason
        ? `Order was cancelled: ${row.cancellation_reason}.`
        : 'Order was cancelled.';
    } else if (row.status === 'PLACED' && row.payment_status !== 'PAID') {
      const waitSec = Math.round((nowMs - createdMs) / 1000);
      reason = 'AWAITING_PAYMENT';
      isDelayed = waitSec > 120;
      evidence.waiting_for_payment_seconds = waitSec;
      summary = `Waiting for payment confirmation (${row.payment_status}) for ${waitSec}s.`;
    } else if (row.status === 'ACCEPTED') {
      const sinceAcceptedMs = row.accepted_at ? nowMs - Date.parse(row.accepted_at) : nowMs - createdMs;
      const prepWaitSec = Math.max(0, Math.round(sinceAcceptedMs / 1000));
      evidence.prep_wait_seconds = prepWaitSec;
      if (prepWaitSec > 900) {
        reason = 'RESTAURANT_PREP_DELAY';
        isDelayed = true;
        summary = `Restaurant has been preparing this order for ${Math.round(prepWaitSec / 60)} min (above 15 min SLA).`;
      } else {
        reason = 'ON_TIME';
        summary = `Restaurant is preparing the order (${prepWaitSec}s since accepted).`;
      }
    } else if (row.status === 'READY' && !row.assigned_rider_id) {
      const sinceReadyMs = row.ready_at ? nowMs - Date.parse(row.ready_at) : nowMs - createdMs;
      const readyWaitSec = Math.max(0, Math.round(sinceReadyMs / 1000));
      evidence.waiting_for_rider_seconds = readyWaitSec;

      if (expiredCount >= 1) {
        reason = 'OFFER_TIMEOUT_REASSIGNMENT';
        isDelayed = true;
        summary = `${expiredCount} rider offer(s) timed out; dispatch is re-offering to the next nearest available rider.`;
      } else if (nearbyRiders === 0) {
        reason = 'RIDER_SUPPLY_SHORTAGE';
        isDelayed = true;
        summary = `No online riders are currently available within 10km of the restaurant (${readyWaitSec}s waiting).`;
      } else if (surge.multiplier >= 1.5 && readyWaitSec > 60) {
        reason = 'SURGE_CONGESTION';
        isDelayed = true;
        summary = `High city demand (${surge.level}, ${surge.multiplier}x surge) is slowing rider assignment (${readyWaitSec}s waiting).`;
      } else if (readyWaitSec > 180) {
        reason = 'RIDER_SUPPLY_SHORTAGE';
        isDelayed = true;
        summary = `Order has been waiting ${readyWaitSec}s for an available rider to accept.`;
      } else {
        reason = 'ON_TIME';
        summary = `Food is ready and dispatch is actively matching a nearby rider (${readyWaitSec}s elapsed).`;
      }
    } else if (row.status === 'READY' && row.assigned_rider_id) {
      const sinceAssignedMs = row.assigned_at ? nowMs - Date.parse(row.assigned_at) : 0;
      const pickupWaitSec = Math.max(0, Math.round(sinceAssignedMs / 1000));
      evidence.waiting_for_pickup_seconds = pickupWaitSec;
      if (pickupWaitSec > 600) {
        reason = 'PICKUP_DELAY';
        isDelayed = true;
        summary = `Rider ${row.assigned_rider_id} was assigned ${Math.round(pickupWaitSec / 60)} min ago and has not picked up the order yet.`;
      } else {
        reason = 'ON_TIME';
        summary = `Rider ${row.assigned_rider_id} is heading to the restaurant for pickup (${pickupWaitSec}s since assignment).`;
      }
    } else if (row.status === 'PICKED_UP') {
      const sincePickedUpMs = row.picked_up_at ? nowMs - Date.parse(row.picked_up_at) : 0;
      const transitSec = Math.max(0, Math.round(sincePickedUpMs / 1000));
      evidence.in_transit_seconds = transitSec;
      if (transitSec > 1800) {
        reason = 'TRANSIT_DELAY';
        isDelayed = true;
        summary = `Order has been in transit for ${Math.round(transitSec / 60)} min (above 30 min transit SLA).`;
      } else {
        reason = 'ON_TIME';
        summary = `Rider ${row.assigned_rider_id ?? ''} is on the way to deliver the order (${transitSec}s in transit).`;
      }
    }

    // Persist latest ops classification on the order row
    this.tdb.db.prepare('UPDATE orders SET delay_reason = ? WHERE id = ?').run(reason, orderId);

    return {
      order_id: orderId,
      reason,
      is_delayed: isDelayed,
      elapsed_seconds: elapsedSeconds,
      summary,
      evidence,
    };
  }
}
