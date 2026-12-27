import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { EventBus } from '../../events/eventBus.js';
import { AppError, OrderStatus } from '../../types.js';
import { OrdersService } from './orders.service.js';

const itemSchema = z.preprocess(
  (val) => {
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      return {
        name: rec.name ?? 'Item',
        quantity: rec.quantity ?? 1,
        unit_price: rec.unit_price ?? rec.price,
      };
    }
    return val;
  },
  z.object({
    name: z.string().min(1).max(120),
    quantity: z.number().int().min(1).max(50),
    unit_price: z.number().finite().min(0).max(100_000),
  }),
);

const createOrderSchema = z.object({
  restaurant_id: z.string().min(1).max(100),
  items: z.array(itemSchema).min(1).max(50),
  dropoff: z
    .object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    })
    .optional(),
  delivery_location: z
    .object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    })
    .optional(),
  delivery_address: z.string().max(300).optional(),
});

const statusUpdateSchema = z.object({
  status: z.enum(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
  reason: z.string().max(300).optional(),
});

export function registerOrderRoutes(
  app: FastifyInstance,
  ordersService: OrdersService,
  eventBus: EventBus,
  config: AppConfig,
): void {
  // Create order (idempotent via Idempotency-Key header)
  app.post('/api/orders', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['customer', 'admin']);
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey =
      typeof rawKey === 'string' ? rawKey.trim() : Array.isArray(rawKey) ? rawKey[0]?.trim() : '';

    if (!idempotencyKey || idempotencyKey.length > 200) {
      throw new AppError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Header Idempotency-Key is required for order creation (max 200 chars)',
      );
    }

    const body = createOrderSchema.parse(req.body);
    const { order, replayed, statusCode } = ordersService.createOrder(
      actor,
      {
        restaurant_id: body.restaurant_id,
        items: body.items,
        dropoff: body.dropoff ?? body.delivery_location,
        delivery_address: body.delivery_address,
      },
      idempotencyKey,
    );

    if (replayed) {
      reply.header('Idempotency-Replayed', 'true');
    }
    return reply.status(statusCode).send(order);
  });

  // List orders scoped to caller role
  app.get('/api/orders', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    const query = req.query as { status?: string; limit?: string };
    const statusFilter = query.status
      ? (z.enum(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']).parse(
          query.status,
        ) as OrderStatus)
      : undefined;
    const limit = query.limit ? Number.parseInt(query.limit, 10) || 50 : 50;
    const orders = ordersService.listOrders(actor, statusFilter, limit);
    return reply.send({ orders });
  });

  // Get single order
  app.get('/api/orders/:id', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    const { id } = req.params as { id: string };
    const order = ordersService.getOrder(id, actor);
    return reply.send(order);
  });

  // Transition order status
  app.post('/api/orders/:id/status', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    const { id } = req.params as { id: string };
    const body = statusUpdateSchema.parse(req.body);
    const order = ordersService.transitionStatus(id, body.status, actor, body.reason);
    return reply.send(order);
  });

  // Realtime SSE tracking stream for an order
  app.get('/api/orders/:id/track', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, undefined, true);
    const { id } = req.params as { id: string };
    const snapshot = ordersService.getOrder(id, actor);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (eventName: string, data: Record<string, unknown>) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    // Send initial full snapshot immediately
    writeEvent('snapshot', {
      order_id: snapshot.id,
      status: snapshot.status,
      payment_status: snapshot.payment_status,
      assigned_rider_id: snapshot.assigned_rider_id,
      rider_location: snapshot.rider_location,
      eta_seconds: snapshot.eta_seconds,
      eta: snapshot.eta,
      pickup: snapshot.pickup,
      dropoff: snapshot.dropoff,
      timestamp: new Date().toISOString(),
    });

    const unsubscribe = eventBus.subscribeOrder(id, (msg) => {
      writeEvent(msg.event, { ...msg.data, timestamp: msg.timestamp });
    });

    const heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      res.write(': heartbeat\n\n');
    }, 15_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
      if (!res.writableEnded) {
        res.end();
      }
    };

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });
}
