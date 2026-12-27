import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { signJwt } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { GeoStore } from '../../geo/geoStore.js';
import { AppError, generateId, nowIso } from '../../types.js';

const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(500).default(0),
  restaurants: z.number().int().min(0).max(200).default(0),
  customers: z.number().int().min(0).max(500).default(0),
  near: z.object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

/**
 * Exact test hook required by automated evaluation:
 * POST /api/eval/actors
 *   body: {"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2}
 *   returns: {"riders": [{"id", "token", "capacity"}], "restaurants": [{"id", "token"}], "customers": [{"id", "token"}]}
 *
 * Gated by ENABLE_EVAL_HOOKS env flag.
 */
export function registerEvalRoutes(
  app: FastifyInstance,
  tdb: TomatoDatabase,
  geoStore: GeoStore,
  config: AppConfig,
): void {
  app.post('/api/eval/actors', async (req, reply) => {
    if (!config.enableEvalHooks) {
      throw new AppError(404, 'NOT_FOUND', 'Eval hooks are disabled on this deployment');
    }

    const body = evalActorsSchema.parse(req.body);
    const nowMs = Date.now();
    const ts = nowIso(nowMs);

    const ridersOut: Array<{ id: string; token: string; capacity: number }> = [];
    const restaurantsOut: Array<{ id: string; token: string }> = [];
    const customersOut: Array<{ id: string; token: string }> = [];

    const geoUpdates: Array<{ id: string; lat: number; lng: number }> = [];

    tdb.transaction(() => {
      const insertUser = tdb.db.prepare(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES (?, ?, NULL, ?, ?, ?)`,
      );
      const insertRider = tdb.db.prepare(
        `INSERT INTO riders (id, user_id, name, capacity, active_order_count, is_online, lat, lng, last_seen_ms, updated_at)
         VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?)`,
      );
      const insertRestaurant = tdb.db.prepare(
        `INSERT INTO restaurants (id, owner_id, name, lat, lng, address, avg_prep_seconds, is_open, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 300, 1, ?)`,
      );

      for (let i = 0; i < body.riders; i += 1) {
        const id = generateId('rdr');
        const name = `Eval Rider ${i + 1}`;
        // Deterministic tiny spiral near the requested point (~50m to 450m)
        const angle = i * 2.39996;
        const radiusDeg = 0.0004 + (i % 12) * 0.0003;
        const lat = body.near.lat + Math.sin(angle) * radiusDeg;
        const lng = body.near.lng + Math.cos(angle) * radiusDeg;

        insertUser.run(id, `${id}@eval.tomato.local`, name, 'rider', ts);
        insertRider.run(id, id, name, body.rider_capacity, lat, lng, nowMs, ts);
        geoUpdates.push({ id, lat, lng });

        const token = signJwt(
          { sub: id, role: 'rider', name },
          config.jwtSecret,
          config.jwtExpiresInSeconds,
        );
        ridersOut.push({ id, token, capacity: body.rider_capacity });
      }

      for (let i = 0; i < body.restaurants; i += 1) {
        const id = generateId('rst');
        const name = `Eval Restaurant ${i + 1}`;
        const offset = i === 0 ? 0 : (i % 10) * 0.0002;
        const lat = body.near.lat + offset;
        const lng = body.near.lng + offset;

        insertUser.run(id, `${id}@eval.tomato.local`, name, 'restaurant', ts);
        insertRestaurant.run(id, id, name, lat, lng, `Eval Street ${i + 1}`, ts);

        const token = signJwt(
          { sub: id, role: 'restaurant', name },
          config.jwtSecret,
          config.jwtExpiresInSeconds,
        );
        restaurantsOut.push({ id, token });
      }

      for (let i = 0; i < body.customers; i += 1) {
        const id = generateId('cus');
        const name = `Eval Customer ${i + 1}`;
        insertUser.run(id, `${id}@eval.tomato.local`, name, 'customer', ts);

        const token = signJwt(
          { sub: id, role: 'customer', name },
          config.jwtSecret,
          config.jwtExpiresInSeconds,
        );
        customersOut.push({ id, token });
      }
    });

    for (const g of geoUpdates) {
      geoStore.upsert(g.id, g.lat, g.lng, null, 20, nowMs);
    }

    return reply.status(201).send({
      riders: ridersOut,
      restaurants: restaurantsOut,
      customers: customersOut,
    });
  });

  // Convenient admin token helper when eval hooks are enabled
  app.post('/api/eval/admin', async (_req, reply) => {
    if (!config.enableEvalHooks) {
      throw new AppError(404, 'NOT_FOUND', 'Eval hooks are disabled on this deployment');
    }
    const id = generateId('adm');
    const token = signJwt({ sub: id, role: 'admin', name: 'Eval Admin' }, config.jwtSecret, config.jwtExpiresInSeconds);
    return reply.status(201).send({ id, token, role: 'admin' });
  });
}
