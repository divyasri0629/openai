import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { SupportAgent } from './agent.js';
import { SupportTools } from './tools.js';

const askSchema = z.object({
  question: z.string().min(1).max(1000),
  order_id: z.string().min(1).max(100).optional(),
});

export function registerSupportRoutes(
  app: FastifyInstance,
  supportAgent: SupportAgent,
  supportTools: SupportTools,
  tdb: TomatoDatabase,
  config: AppConfig,
): void {
  // Grounded AI support endpoint (M7)
  app.post('/api/support/ask', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    const body = askSchema.parse(req.body);
    const answer = await supportAgent.ask(actor, body.question, body.order_id);
    return reply.send(answer);
  });

  // Ops delay classification breakdown across active orders
  app.get('/api/ops/delays', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['admin', 'restaurant']);
    const sql =
      actor.role === 'restaurant'
        ? `SELECT id FROM orders WHERE restaurant_id = ? AND status NOT IN ('DELIVERED', 'CANCELLED') ORDER BY created_at DESC LIMIT 200`
        : `SELECT id FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED') ORDER BY created_at DESC LIMIT 200`;
    const rows =
      actor.role === 'restaurant'
        ? (tdb.db.prepare(sql).all(actor.sub) as Array<{ id: string }>)
        : (tdb.db.prepare(sql).all() as Array<{ id: string }>);

    const classifications = rows.map((r) => supportTools.classifyDelayReason(r.id));
    const counts: Record<string, number> = {};
    for (const c of classifications) {
      counts[c.reason] = (counts[c.reason] ?? 0) + 1;
    }

    return reply.send({
      total_active_orders: classifications.length,
      delayed_orders: classifications.filter((c) => c.is_delayed).length,
      reason_counts: counts,
      orders: classifications,
    });
  });
}
