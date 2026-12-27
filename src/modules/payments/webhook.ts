import crypto from 'node:crypto';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { EventBus } from '../../events/eventBus.js';
import { AppError, centsToDollars, dollarsToCents, nowIso } from '../../types.js';
import { OrdersService } from '../orders/orders.service.js';

export interface ParsedSignature {
  timestamp: number;
  v1: string;
}

/**
 * Parses `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 */
export function parseWebhookSignature(header: string | undefined): ParsedSignature {
  if (!header || typeof header !== 'string') {
    throw new AppError(401, 'MISSING_SIGNATURE', 'Missing X-Signature header');
  }

  let timestampStr: string | undefined;
  let v1: string | undefined;

  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === 't') timestampStr = val;
    if (key === 'v1') v1 = val;
  }

  if (!timestampStr || !v1) {
    throw new AppError(
      401,
      'INVALID_SIGNATURE_FORMAT',
      'X-Signature must be formatted as t=<unix_seconds>,v1=<hex_hmac_sha256>',
    );
  }

  if (!/^\d+$/.test(timestampStr)) {
    throw new AppError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Signature timestamp must be unix seconds');
  }

  if (!/^[a-fA-F0-9]{64}$/.test(v1)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Signature digest must be a 64-char hex SHA-256 HMAC');
  }

  return {
    timestamp: Number.parseInt(timestampStr, 10),
    v1: v1.toLowerCase(),
  };
}

export function computeWebhookHmac(secret: string, timestamp: number, rawBody: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
}

export function verifyWebhookSignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  toleranceSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): ParsedSignature {
  const parsed = parseWebhookSignature(header);

  const skew = Math.abs(nowSeconds - parsed.timestamp);
  if (skew > toleranceSeconds) {
    throw new AppError(
      401,
      'WEBHOOK_TIMESTAMP_EXPIRED',
      `Webhook signature timestamp outside allowed ${toleranceSeconds}s replay window`,
      { skew_seconds: skew, tolerance_seconds: toleranceSeconds },
    );
  }

  const expectedHex = computeWebhookHmac(secret, parsed.timestamp, rawBody);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(parsed.v1, 'hex');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook HMAC signature verification failed');
  }

  return parsed;
}

export interface PaymentWebhookPayload {
  id: string;
  type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
  data: {
    order_id: string;
    amount?: number;
  };
}

export class PaymentsService {
  private readonly tdb: TomatoDatabase;
  private readonly ordersService: OrdersService;
  private readonly eventBus: EventBus;
  private readonly config: AppConfig;

  constructor(
    tdb: TomatoDatabase,
    ordersService: OrdersService,
    eventBus: EventBus,
    config: AppConfig,
  ) {
    this.tdb = tdb;
    this.ordersService = ordersService;
    this.eventBus = eventBus;
    this.config = config;
  }

  public processWebhook(payload: PaymentWebhookPayload, rawBody: string, signatureHeader: string | undefined) {
    verifyWebhookSignature(
      signatureHeader,
      rawBody,
      this.config.paymentWebhookSecret,
      this.config.webhookToleranceSeconds,
    );

    const ts = nowIso();

    const result = this.tdb.transaction(() => {
      // Idempotency check: has this webhook event id already been processed?
      const existing = this.tdb.db
        .prepare('SELECT event_id, order_id, type FROM payment_events WHERE event_id = ?')
        .get(payload.id) as { event_id: string; order_id: string; type: string } | undefined;

      if (existing) {
        const orderRow = this.ordersService.getRow(existing.order_id);
        return {
          received: true,
          duplicate: true,
          event_id: existing.event_id,
          order_id: existing.order_id,
          order_status: orderRow?.status ?? null,
          payment_status: orderRow?.payment_status ?? null,
        };
      }

      const order = this.ordersService.getRow(payload.data.order_id);
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', `Order '${payload.data.order_id}' not found`);
      }

      const amountCents =
        typeof payload.data.amount === 'number' ? dollarsToCents(payload.data.amount) : null;

      if (payload.type === 'payment.succeeded') {
        if (amountCents !== null && Math.abs(amountCents - order.total_cents) > 1) {
          throw new AppError(
            400,
            'PAYMENT_AMOUNT_MISMATCH',
            `Payment amount ${centsToDollars(amountCents)} does not match order total ${centsToDollars(order.total_cents)}`,
            {
              expected_total: centsToDollars(order.total_cents),
              received_amount: centsToDollars(amountCents),
            },
          );
        }

        // Persist event BEFORE mutating order so duplicate deliveries hit unique PK cleanly
        this.tdb.db
          .prepare(
            `INSERT INTO payment_events (event_id, order_id, type, amount_cents, payload_json, processed_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(payload.id, order.id, payload.type, amountCents, rawBody, ts);

        if (order.status === 'PLACED') {
          this.tdb.db
            .prepare(
              `UPDATE orders
               SET payment_status = 'PAID',
                   payment_id = ?,
                   paid_at = COALESCE(paid_at, ?),
                   status = 'ACCEPTED',
                   accepted_at = COALESCE(accepted_at, ?),
                   version = version + 1,
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(payload.id, ts, ts, ts, order.id);

          this.ordersService.recordEvent(
            order.id,
            'PLACED',
            'ACCEPTED',
            payload.id,
            'payment_webhook',
            `Payment succeeded (${payload.id})`,
            ts,
          );
        } else {
          this.tdb.db
            .prepare(
              `UPDATE orders
               SET payment_status = 'PAID',
                   payment_id = COALESCE(payment_id, ?),
                   paid_at = COALESCE(paid_at, ?),
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(payload.id, ts, ts, order.id);
        }
      } else if (payload.type === 'payment.failed') {
        this.tdb.db
          .prepare(
            `INSERT INTO payment_events (event_id, order_id, type, amount_cents, payload_json, processed_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(payload.id, order.id, payload.type, amountCents, rawBody, ts);

        if (order.payment_status !== 'PAID') {
          this.tdb.db
            .prepare(`UPDATE orders SET payment_status = 'FAILED', updated_at = ? WHERE id = ?`)
            .run(ts, order.id);
        }
      } else if (payload.type === 'payment.refunded') {
        this.tdb.db
          .prepare(
            `INSERT INTO payment_events (event_id, order_id, type, amount_cents, payload_json, processed_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(payload.id, order.id, payload.type, amountCents, rawBody, ts);

        this.tdb.db
          .prepare(`UPDATE orders SET payment_status = 'REFUNDED', updated_at = ? WHERE id = ?`)
          .run(ts, order.id);
      }

      const updatedOrder = this.ordersService.getRow(order.id)!;
      return {
        received: true,
        duplicate: false,
        event_id: payload.id,
        order_id: updatedOrder.id,
        order_status: updatedOrder.status,
        payment_status: updatedOrder.payment_status,
        order_view: this.ordersService.toView(updatedOrder, false),
      };
    });

    if (!result.duplicate && 'order_view' in result && result.order_view) {
      this.eventBus.publishOrder(result.order_id, 'order.status', {
        order_id: result.order_id,
        status: result.order_status,
        payment_status: result.payment_status,
        eta_seconds: result.order_view.eta_seconds,
        eta: result.order_view.eta,
        event: payload.type,
      });
    }

    return {
      received: result.received,
      duplicate: result.duplicate,
      event_id: result.event_id,
      order_id: result.order_id,
      order_status: result.order_status,
      payment_status: result.payment_status,
    };
  }
}
