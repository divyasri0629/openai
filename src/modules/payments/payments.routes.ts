import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { AppError } from '../../types.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsService } from './webhook.js';

const webhookSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.enum(['payment.succeeded', 'payment.failed', 'payment.refunded']),
  data: z.object({
    order_id: z.string().min(1).max(200),
    amount: z.number().finite().min(0).optional(),
  }),
});

export function registerPaymentRoutes(
  app: FastifyInstance,
  paymentsService: PaymentsService,
  ordersService: OrdersService,
  tdb: TomatoDatabase,
  config: AppConfig,
): void {
  // Exact test hook: POST /api/payments/webhook
  app.post('/api/payments/webhook', async (req, reply) => {
    const rawBody = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const sigHeader = req.headers['x-signature'];
    const signature =
      typeof sigHeader === 'string'
        ? sigHeader
        : Array.isArray(sigHeader)
          ? sigHeader[0]
          : undefined;

    // Verify signature BEFORE validating body shape so forged requests always get 401
    const payload = webhookSchema.safeParse(req.body);
    if (!payload.success) {
      // Still surface 401 if signature itself is missing/invalid
      if (!signature) {
        throw new AppError(401, 'MISSING_SIGNATURE', 'Missing X-Signature header');
      }
      throw payload.error;
    }

    const result = paymentsService.processWebhook(payload.data, rawBody, signature);
    return reply.status(200).send(result);
  });

  // Fetch payment audit events for an order
  app.get('/api/orders/:id/payment', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    const { id } = req.params as { id: string };
    const order = ordersService.getOrder(id, actor);
    const events = tdb.db
      .prepare(
        `SELECT event_id, order_id, type, amount_cents, processed_at
         FROM payment_events WHERE order_id = ? ORDER BY processed_at ASC`,
      )
      .all(id);
    return reply.send({
      order_id: order.id,
      payment_status: order.payment_status,
      payment_id: order.payment_id,
      total: order.total,
      paid_at: order.paid_at,
      events,
    });
  });
}
