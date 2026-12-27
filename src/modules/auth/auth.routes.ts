import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword, requireAuth, signJwt, verifyPassword } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { AppError, generateId, nowIso, UserRole } from '../../types.js';

const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(6).max(200),
  name: z.string().min(1).max(120),
  role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
  // Optional restaurant fields
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  address: z.string().max(300).optional(),
  // Optional rider fields
  capacity: z.number().int().min(1).max(10).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  tdb: TomatoDatabase,
  config: AppConfig,
): void {
  app.post('/api/auth/register', async (req, reply) => {
    const body = registerSchema.parse(req.body);
    const existing = tdb.db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(body.email.toLowerCase()) as { id: string } | undefined;

    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const prefix =
      body.role === 'rider'
        ? 'rdr'
        : body.role === 'restaurant'
          ? 'rst'
          : body.role === 'admin'
            ? 'adm'
            : 'cus';
    const id = generateId(prefix);
    const ts = nowIso();
    const passwordHash = hashPassword(body.password);

    tdb.transaction(() => {
      tdb.db
        .prepare(
          `INSERT INTO users (id, email, password_hash, name, role, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, body.email.toLowerCase(), passwordHash, body.name, body.role, ts);

      if (body.role === 'restaurant') {
        tdb.db
          .prepare(
            `INSERT INTO restaurants (id, owner_id, name, lat, lng, address, is_open, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
          )
          .run(id, id, body.name, body.lat ?? 12.9716, body.lng ?? 77.5946, body.address ?? null, ts);
      } else if (body.role === 'rider') {
        tdb.db
          .prepare(
            `INSERT INTO riders (id, user_id, name, capacity, active_order_count, is_online, updated_at)
             VALUES (?, ?, ?, ?, 0, 0, ?)`,
          )
          .run(id, id, body.name, body.capacity ?? 2, ts);
      }
    });

    const token = signJwt(
      { sub: id, role: body.role as UserRole, name: body.name, email: body.email.toLowerCase() },
      config.jwtSecret,
      config.jwtExpiresInSeconds,
    );

    return reply.status(201).send({
      id,
      email: body.email.toLowerCase(),
      name: body.name,
      role: body.role,
      token,
      ...(body.role === 'rider' ? { capacity: body.capacity ?? 2 } : {}),
    });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const user = tdb.db
      .prepare('SELECT id, email, password_hash, name, role FROM users WHERE email = ?')
      .get(body.email.toLowerCase()) as
      | { id: string; email: string; password_hash: string; name: string; role: UserRole }
      | undefined;

    if (!user || !user.password_hash || !verifyPassword(body.password, user.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const token = signJwt(
      { sub: user.id, role: user.role, name: user.name, email: user.email },
      config.jwtSecret,
      config.jwtExpiresInSeconds,
    );

    return reply.send({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      token,
    });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret);
    return reply.send({ actor });
  });

  // Public list of open restaurants for convenience
  app.get('/api/restaurants', async (_req, reply) => {
    const restaurants = tdb.db
      .prepare('SELECT id, name, lat, lng, address, avg_prep_seconds, is_open FROM restaurants ORDER BY created_at DESC LIMIT 100')
      .all();
    return reply.send({ restaurants });
  });
}
