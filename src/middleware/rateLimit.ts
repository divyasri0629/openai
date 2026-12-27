import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppConfig } from '../config.js';
import { buildErrorEnvelope } from './errors.js';

interface BucketEntry {
  timestamps: number[];
}

/**
 * Sliding-window in-memory rate limiter (Bonus feature).
 * Uses separate budgets for high-frequency rider location pings vs general API traffic,
 * and skips health checks, docs, and payment webhooks.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly windowMs = 60_000;
  private lastCleanup = Date.now();

  public check(key: string, limit: number, nowMs: number = Date.now()): {
    allowed: boolean;
    remaining: number;
    resetMs: number;
  } {
    // Periodic pruning to avoid unbounded memory growth
    if (nowMs - this.lastCleanup > 60_000) {
      this.prune(nowMs);
    }

    let entry = this.buckets.get(key);
    if (!entry) {
      entry = { timestamps: [] };
      this.buckets.set(key, entry);
    }

    const cutoff = nowMs - this.windowMs;
    while (entry.timestamps.length > 0 && entry.timestamps[0] <= cutoff) {
      entry.timestamps.shift();
    }

    if (entry.timestamps.length >= limit) {
      const oldest = entry.timestamps[0];
      return {
        allowed: false,
        remaining: 0,
        resetMs: Math.max(1000, oldest + this.windowMs - nowMs),
      };
    }

    entry.timestamps.push(nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, limit - entry.timestamps.length),
      resetMs: this.windowMs,
    };
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    for (const [key, entry] of this.buckets) {
      while (entry.timestamps.length > 0 && entry.timestamps[0] <= cutoff) {
        entry.timestamps.shift();
      }
      if (entry.timestamps.length === 0) {
        this.buckets.delete(key);
      }
    }
    this.lastCleanup = nowMs;
  }
}

export function registerRateLimiter(app: FastifyInstance, config: AppConfig): void {
  if (!config.rateLimitEnabled) return;
  const limiter = new SlidingWindowRateLimiter();

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const urlPath = req.url.split('?')[0];
    if (
      urlPath === '/health' ||
      urlPath === '/ready' ||
      urlPath.startsWith('/docs') ||
      urlPath === '/openapi.json' ||
      urlPath === '/api/payments/webhook'
    ) {
      return;
    }

    const isLocation = urlPath.endsWith('/location') && req.method === 'POST';
    const limit = isLocation ? config.rateLimitLocationPerMin : config.rateLimitDefaultPerMin;
    const identity = req.headers.authorization
      ? `${req.ip}:${req.headers.authorization.slice(-16)}`
      : req.ip;
    const bucketKey = `${isLocation ? 'loc' : 'api'}:${identity}`;
    const result = limiter.check(bucketKey, limit);

    reply.header('X-RateLimit-Limit', String(limit));
    reply.header('X-RateLimit-Remaining', String(result.remaining));
    reply.header('X-RateLimit-Reset', String(Math.ceil(result.resetMs / 1000)));

    if (!result.allowed) {
      reply.header('Retry-After', String(Math.ceil(result.resetMs / 1000)));
      return reply
        .status(429)
        .send(
          buildErrorEnvelope('RATE_LIMITED', 'Too many requests, please slow down', req.id, {
            limit_per_minute: limit,
            retry_after_seconds: Math.ceil(result.resetMs / 1000),
          }),
        );
    }
  });
}
