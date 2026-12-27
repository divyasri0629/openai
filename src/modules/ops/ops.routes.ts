import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { DASHBOARD_HTML } from '../../docs/dashboard.js';
import { GeoStore } from '../../geo/geoStore.js';
import { DispatchQueue } from '../dispatch/queue.js';
import { computeSurge } from '../dispatch/surge.js';
import { DispatchWorker } from '../dispatch/worker.js';

export function registerOpsRoutes(
  app: FastifyInstance,
  tdb: TomatoDatabase,
  geoStore: GeoStore,
  dispatchQueue: DispatchQueue,
  dispatchWorker: DispatchWorker,
  config: AppConfig,
): void {
  app.get('/', async (req, reply) => {
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/html') && !accept.trim().startsWith('application/json')) {
      return reply.type('text/html; charset=utf-8').send(DASHBOARD_HTML);
    }
    return {
      service: 'tomato-backend',
      status: 'ok',
      version: '1.0.0',
      docs: '/docs',
      openapi: '/openapi.json',
      health: '/health',
      ready: '/ready',
      surge: '/api/ops/surge',
      timestamp: new Date().toISOString(),
    };
  });

  app.get('/health', async () => {
    return { status: 'ok', service: 'tomato-backend', timestamp: new Date().toISOString() };
  });

  app.get('/ready', async () => {
    // Quick DB sanity check
    tdb.db.prepare('SELECT 1 AS ok').get();
    return {
      status: 'ready',
      online_riders: geoStore.onlineCount(),
      pending_dispatch_jobs: dispatchQueue.pendingCount(),
    };
  });

  app.get('/api/ops/surge', async () => {
    return computeSurge(tdb, geoStore);
  });

  app.get('/api/ops/metrics', async (req) => {
    requireAuth(req, config.jwtSecret, ['admin', 'restaurant']);
    const ordersByStatus = tdb.db
      .prepare('SELECT status, COUNT(*) AS count FROM orders GROUP BY status')
      .all();
    const ridersSummary = tdb.db
      .prepare(
        `SELECT COUNT(*) AS total_riders,
                SUM(CASE WHEN is_online = 1 THEN 1 ELSE 0 END) AS online_riders,
                SUM(active_order_count) AS active_assignments,
                SUM(capacity) AS total_capacity
         FROM riders`,
      )
      .get();
    const doubleAssigned = tdb.db
      .prepare(
        `SELECT COUNT(*) AS count FROM (
           SELECT order_id FROM offers WHERE status = 'ACCEPTED'
           GROUP BY order_id HAVING COUNT(*) > 1
         )`,
      )
      .get() as { count: number };
    const overCapacity = tdb.db
      .prepare(`SELECT COUNT(*) AS count FROM riders WHERE active_order_count > capacity`)
      .get() as { count: number };

    return {
      orders_by_status: ordersByStatus,
      riders: ridersSummary,
      geo_online_riders: geoStore.onlineCount(),
      queue_pending_jobs: dispatchQueue.pendingCount(),
      worker_stats: dispatchWorker.stats,
      invariants: {
        double_assigned_orders: Number(doubleAssigned?.count ?? 0),
        over_capacity_riders: Number(overCapacity?.count ?? 0),
      },
      surge: computeSurge(tdb, geoStore),
    };
  });
}
