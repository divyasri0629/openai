import crypto from 'node:crypto';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { EventBus } from '../../events/eventBus.js';
import { computeEta } from '../../geo/eta.js';
import { GeoStore } from '../../geo/geoStore.js';
import {
  AppError,
  AuthActor,
  centsToDollars,
  DelayReason,
  dollarsToCents,
  generateId,
  GeoPoint,
  nowIso,
  OrderEventView,
  OrderItem,
  OrderStatus,
  OrderView,
  PaymentStatus,
} from '../../types.js';
import { DispatchQueue } from '../dispatch/queue.js';
import { computeSurge } from '../dispatch/surge.js';
import { validateOrderTransition } from './stateMachine.js';

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  assigned_rider_id: string | null;
  batch_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  payment_id: string | null;
  items_json: string;
  subtotal_cents: number;
  delivery_fee_cents: number;
  surge_multiplier: number;
  total_cents: number;
  pickup_lat: number;
  pickup_lng: number;
  dropoff_lat: number;
  dropoff_lng: number;
  delivery_address: string | null;
  cancellation_reason: string | null;
  delay_reason: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  accepted_at: string | null;
  ready_at: string | null;
  assigned_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
}

export interface CreateOrderInput {
  restaurant_id: string;
  items: OrderItem[];
  dropoff?: GeoPoint;
  delivery_address?: string;
}

export class OrdersService {
  private readonly tdb: TomatoDatabase;
  private readonly geoStore: GeoStore;
  private readonly eventBus: EventBus;
  private readonly dispatchQueue: DispatchQueue;
  private readonly config: AppConfig;

  constructor(
    tdb: TomatoDatabase,
    geoStore: GeoStore,
    eventBus: EventBus,
    dispatchQueue: DispatchQueue,
    config: AppConfig,
  ) {
    this.tdb = tdb;
    this.geoStore = geoStore;
    this.eventBus = eventBus;
    this.dispatchQueue = dispatchQueue;
    this.config = config;
  }

  public getRow(orderId: string): OrderRow | null {
    const row = this.tdb.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
      | OrderRow
      | undefined;
    return row ?? null;
  }

  public getTimeline(orderId: string): OrderEventView[] {
    return this.tdb.db
      .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id ASC')
      .all(orderId) as unknown as OrderEventView[];
  }

  public toView(row: OrderRow, includeTimeline = false): OrderView {
    const pickup: GeoPoint = { lat: row.pickup_lat, lng: row.pickup_lng };
    const dropoff: GeoPoint = { lat: row.dropoff_lat, lng: row.dropoff_lng };
    const riderLocation = row.assigned_rider_id ? this.geoStore.get(row.assigned_rider_id) : null;

    const eta = computeEta({
      status: row.status,
      paymentStatus: row.payment_status,
      pickup,
      dropoff,
      riderLocation,
      avgRiderSpeedKmh: this.config.avgRiderSpeedKmh,
      surgeMultiplier: row.surge_multiplier,
    });

    let items: OrderItem[] = [];
    try {
      items = JSON.parse(row.items_json) as OrderItem[];
    } catch {
      items = [];
    }

    const view: OrderView = {
      id: row.id,
      customer_id: row.customer_id,
      restaurant_id: row.restaurant_id,
      assigned_rider_id: row.assigned_rider_id,
      batch_id: row.batch_id,
      status: row.status,
      payment_status: row.payment_status,
      payment_id: row.payment_id,
      items,
      subtotal: centsToDollars(row.subtotal_cents),
      delivery_fee: centsToDollars(row.delivery_fee_cents),
      surge_multiplier: row.surge_multiplier,
      total: centsToDollars(row.total_cents),
      pickup,
      dropoff,
      delivery_address: row.delivery_address,
      cancellation_reason: row.cancellation_reason,
      delay_reason: row.delay_reason as DelayReason | null,
      version: row.version,
      eta_seconds: eta.eta_seconds,
      eta,
      rider_location: riderLocation,
      created_at: row.created_at,
      updated_at: row.updated_at,
      paid_at: row.paid_at,
      accepted_at: row.accepted_at,
      ready_at: row.ready_at,
      assigned_at: row.assigned_at,
      picked_up_at: row.picked_up_at,
      delivered_at: row.delivered_at,
      cancelled_at: row.cancelled_at,
    };

    if (includeTimeline) {
      view.timeline = this.getTimeline(row.id);
    }
    return view;
  }

  public assertCanAccessOrder(row: OrderRow, actor: AuthActor): void {
    if (actor.role === 'admin') return;
    if (actor.role === 'customer' && row.customer_id === actor.sub) return;
    if (actor.role === 'restaurant' && row.restaurant_id === actor.sub) return;
    if (actor.role === 'rider' && row.assigned_rider_id === actor.sub) return;
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
  }

  public createOrder(
    actor: AuthActor,
    input: CreateOrderInput,
    idempotencyKey: string,
  ): { order: OrderView; replayed: boolean; statusCode: number } {
    const normalizedPayload = JSON.stringify({
      restaurant_id: input.restaurant_id,
      items: input.items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        unit_price: Number(i.unit_price),
      })),
      dropoff: input.dropoff ?? null,
      delivery_address: input.delivery_address ?? null,
    });
    const requestHash = crypto.createHash('sha256').update(normalizedPayload).digest('hex');

    const result = this.tdb.transaction(() => {
      const existingKey = this.tdb.db
        .prepare(
          'SELECT request_hash, order_id, status_code, response_json FROM idempotency_keys WHERE actor_id = ? AND idempotency_key = ?',
        )
        .get(actor.sub, idempotencyKey) as
        | { request_hash: string; order_id: string; status_code: number; response_json: string }
        | undefined;

      if (existingKey) {
        if (existingKey.request_hash !== requestHash) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency-Key was already used with a different request payload',
          );
        }
        const orderRow = this.getRow(existingKey.order_id);
        return {
          order: orderRow
            ? this.toView(orderRow, true)
            : (JSON.parse(existingKey.response_json) as OrderView),
          replayed: true,
          statusCode: 200,
        };
      }

      const restaurant = this.tdb.db
        .prepare('SELECT id, lat, lng, is_open FROM restaurants WHERE id = ?')
        .get(input.restaurant_id) as
        | { id: string; lat: number; lng: number; is_open: number }
        | undefined;

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', `Restaurant '${input.restaurant_id}' not found`);
      }
      if (!restaurant.is_open) {
        throw new AppError(409, 'RESTAURANT_CLOSED', `Restaurant '${input.restaurant_id}' is currently closed`);
      }

      const subtotalCents = input.items.reduce(
        (acc, item) => acc + dollarsToCents(item.unit_price) * item.quantity,
        0,
      );
      const surge = computeSurge(this.tdb, this.geoStore);
      const deliveryFeeCents = Math.round(this.config.baseDeliveryFeeCents * surge.multiplier);
      const totalCents = subtotalCents + deliveryFeeCents;

      const dropoffLat = input.dropoff?.lat ?? restaurant.lat + 0.012;
      const dropoffLng = input.dropoff?.lng ?? restaurant.lng + 0.012;

      const orderId = generateId('ord');
      const ts = nowIso();

      this.tdb.db
        .prepare(
          `INSERT INTO orders (
             id, customer_id, restaurant_id, status, payment_status,
             items_json, subtotal_cents, delivery_fee_cents, surge_multiplier, total_cents,
             pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, delivery_address,
             version, created_at, updated_at
           ) VALUES (?, ?, ?, 'PLACED', 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          orderId,
          actor.sub,
          restaurant.id,
          JSON.stringify(input.items),
          subtotalCents,
          deliveryFeeCents,
          surge.multiplier,
          totalCents,
          restaurant.lat,
          restaurant.lng,
          dropoffLat,
          dropoffLng,
          input.delivery_address ?? null,
          ts,
          ts,
        );

      this.recordEvent(orderId, null, 'PLACED', actor.sub, actor.role, 'Order created', ts);

      const createdRow = this.getRow(orderId)!;
      const view = this.toView(createdRow, true);

      this.tdb.db
        .prepare(
          `INSERT INTO idempotency_keys (actor_id, idempotency_key, request_hash, order_id, status_code, response_json, created_at)
           VALUES (?, ?, ?, ?, 201, ?, ?)`,
        )
        .run(actor.sub, idempotencyKey, requestHash, orderId, JSON.stringify(view), ts);

      return { order: view, replayed: false, statusCode: 201 };
    });

    if (!result.replayed) {
      this.eventBus.publishOrder(result.order.id, 'order.status', {
        order_id: result.order.id,
        status: result.order.status,
        payment_status: result.order.payment_status,
        eta: result.order.eta,
      });
    }

    return result;
  }

  public getOrder(orderId: string, actor: AuthActor): OrderView {
    const row = this.getRow(orderId);
    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);
    }
    this.assertCanAccessOrder(row, actor);
    return this.toView(row, true);
  }

  public listOrders(actor: AuthActor, statusFilter?: OrderStatus, limit = 50): OrderView[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (actor.role === 'customer') {
      clauses.push('customer_id = ?');
      params.push(actor.sub);
    } else if (actor.role === 'restaurant') {
      clauses.push('restaurant_id = ?');
      params.push(actor.sub);
    } else if (actor.role === 'rider') {
      clauses.push('assigned_rider_id = ?');
      params.push(actor.sub);
    }

    if (statusFilter) {
      clauses.push('status = ?');
      params.push(statusFilter);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(Math.min(200, Math.max(1, limit)));

    const rows = this.tdb.db
      .prepare(`SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as unknown as OrderRow[];

    return rows.map((r) => this.toView(r, false));
  }

  public transitionStatus(
    orderId: string,
    nextStatus: OrderStatus,
    actor: AuthActor,
    reason?: string,
  ): OrderView {
    let shouldNudgeDispatch = false;

    const updated = this.tdb.transaction(() => {
      const row = this.getRow(orderId);
      if (!row) {
        throw new AppError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);
      }

      // Check ownership before transition rules
      if (actor.role === 'customer' && row.customer_id !== actor.sub) {
        throw new AppError(403, 'FORBIDDEN', 'You can only update your own orders');
      }
      if (actor.role === 'restaurant' && row.restaurant_id !== actor.sub) {
        throw new AppError(403, 'FORBIDDEN', 'You can only update orders for your restaurant');
      }
      if (actor.role === 'rider' && row.assigned_rider_id !== actor.sub) {
        throw new AppError(403, 'FORBIDDEN', 'Only the assigned rider can update this order');
      }

      // Idempotent confirmation when payment webhook already transitioned PLACED -> ACCEPTED
      if (row.status === 'ACCEPTED' && nextStatus === 'ACCEPTED' && row.payment_status === 'PAID') {
        return this.toView(row, true);
      }

      validateOrderTransition(row.status, nextStatus, actor.role, row.payment_status, row.assigned_rider_id);

      const ts = nowIso();
      let extraSet = '';
      const extraParams: Array<string | null> = [];

      if (nextStatus === 'ACCEPTED') {
        extraSet = ', accepted_at = COALESCE(accepted_at, ?)';
        extraParams.push(ts);
      } else if (nextStatus === 'READY') {
        extraSet = ', ready_at = COALESCE(ready_at, ?)';
        extraParams.push(ts);
      } else if (nextStatus === 'PICKED_UP') {
        extraSet = ', picked_up_at = COALESCE(picked_up_at, ?)';
        extraParams.push(ts);
      } else if (nextStatus === 'DELIVERED') {
        extraSet = ', delivered_at = COALESCE(delivered_at, ?)';
        extraParams.push(ts);
      } else if (nextStatus === 'CANCELLED') {
        extraSet = ', cancelled_at = COALESCE(cancelled_at, ?), cancellation_reason = ?';
        extraParams.push(ts, reason ?? 'Cancelled by ' + actor.role);
      }

      const updateResult = this.tdb.db
        .prepare(
          `UPDATE orders
           SET status = ?,
               version = version + 1,
               updated_at = ?
               ${extraSet}
           WHERE id = ? AND version = ?`,
        )
        .run(nextStatus, ts, ...extraParams, orderId, row.version);

      if (Number(updateResult.changes) === 0) {
        throw new AppError(409, 'CONCURRENT_UPDATE', 'Order was modified concurrently, please retry');
      }

      this.recordEvent(orderId, row.status, nextStatus, actor.sub, actor.role, reason ?? null, ts);

      // When READY, enqueue async dispatch job in the SAME transaction (never inline in HTTP request!)
      if (nextStatus === 'READY' && !row.assigned_rider_id) {
        const surge = computeSurge(this.tdb, this.geoStore);
        const radiusKm = Math.min(
          this.config.dispatchMaxRadiusKm,
          this.config.dispatchInitialRadiusKm + surge.radius_boost_km,
        );
        this.dispatchQueue.enqueue(orderId, radiusKm, { priority: surge.priority_boost });
        shouldNudgeDispatch = true;
      }

      // When DELIVERED or CANCELLED, release rider capacity and clean up active jobs/offers
      if (nextStatus === 'DELIVERED' || nextStatus === 'CANCELLED') {
        this.dispatchQueue.completeByOrder(orderId);
        this.tdb.db
          .prepare(
            `UPDATE offers SET status = 'SUPERSEDED', responded_at = ?
             WHERE order_id = ? AND status = 'PENDING'`,
          )
          .run(ts, orderId);

        if (row.assigned_rider_id) {
          this.tdb.db
            .prepare(
              `UPDATE riders
               SET active_order_count = MAX(0, active_order_count - 1),
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(ts, row.assigned_rider_id);
          this.dispatchQueue.wakeWaitingJobs();
          shouldNudgeDispatch = true;
        }
      }

      const updatedRow = this.getRow(orderId)!;
      return this.toView(updatedRow, true);
    });

    if (shouldNudgeDispatch) {
      this.eventBus.nudgeDispatch();
    }

    this.eventBus.publishOrder(orderId, 'order.status', {
      order_id: updated.id,
      status: updated.status,
      payment_status: updated.payment_status,
      assigned_rider_id: updated.assigned_rider_id,
      eta_seconds: updated.eta_seconds,
      eta: updated.eta,
      rider_location: updated.rider_location,
      updated_at: updated.updated_at,
    });

    return updated;
  }

  public recordEvent(
    orderId: string,
    fromStatus: OrderStatus | null,
    toStatus: OrderStatus,
    actorId: string | null,
    actorRole: string,
    reason: string | null,
    createdAt: string = nowIso(),
  ): void {
    this.tdb.db
      .prepare(
        `INSERT INTO order_events (order_id, from_status, to_status, actor_id, actor_role, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, fromStatus, toStatus, actorId, actorRole, reason, createdAt);
  }
}
