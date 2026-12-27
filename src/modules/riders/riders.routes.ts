import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../auth/jwt.js';
import { AppConfig } from '../../config.js';
import { RidersService } from './riders.service.js';

const locationSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  heading: z.number().finite().min(0).max(360).optional(),
  speed_kmh: z.number().finite().min(0).max(200).optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
});

export function registerRiderRoutes(
  app: FastifyInstance,
  ridersService: RidersService,
  config: AppConfig,
): void {
  // Rider profile & status
  app.get('/api/riders/:id', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['rider', 'admin']);
    const { id } = req.params as { id: string };
    return reply.send(ridersService.getRiderProfile(id, actor));
  });

  // High-frequency location ingestion (pings every 5s)
  app.post('/api/riders/:id/location', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['rider', 'admin']);
    const { id } = req.params as { id: string };
    const body = locationSchema.parse(req.body);

    let timestampMs: number | undefined;
    if (typeof body.timestamp === 'number') {
      timestampMs = body.timestamp < 1e12 ? body.timestamp * 1000 : body.timestamp;
    } else if (typeof body.timestamp === 'string') {
      const parsed = Date.parse(body.timestamp);
      if (Number.isFinite(parsed)) timestampMs = parsed;
    }

    const snap = ridersService.updateLocation(id, actor, {
      lat: body.lat,
      lng: body.lng,
      heading: body.heading,
      speed_kmh: body.speed_kmh,
      timestamp_ms: timestampMs,
    });

    return reply.send(snap);
  });

  // Explicit offline toggle
  app.post('/api/riders/:id/offline', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['rider', 'admin']);
    const { id } = req.params as { id: string };
    ridersService.setRiderOffline(id, actor);
    return reply.send({ rider_id: id, is_online: false });
  });

  // Required test hook: GET /api/riders/:id/offers -> {"offers": [{"offer_id", "order_id", ...}]}
  app.get('/api/riders/:id/offers', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['rider', 'admin']);
    const { id } = req.params as { id: string };
    const offers = ridersService.listActiveOffers(id, actor);
    return reply.send({ offers });
  });

  // Accept an offer atomically
  app.post('/api/riders/:id/offers/:offerId/accept', async (req, reply) => {
    const actor = requireAuth(req, config.jwtSecret, ['rider', 'admin']);
    const { id, offerId } = req.params as { id: string; offerId: string };
    const accepted = ridersService.acceptOffer(id, offerId, actor);
    return reply.send(accepted);
  });
}
