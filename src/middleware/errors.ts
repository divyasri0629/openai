import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ApiErrorEnvelope, AppError } from '../types.js';

export function buildErrorEnvelope(
  code: string,
  message: string,
  requestId?: string,
  details?: Record<string, unknown>,
): ApiErrorEnvelope {
  return {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(requestId ? { request_id: requestId } : {}),
    },
  };
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req: FastifyRequest, reply: FastifyReply) => {
    const requestId = req.id;

    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send(buildErrorEnvelope(err.code, err.message, requestId, err.details));
    }

    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      }));
      return reply
        .status(400)
        .send(
          buildErrorEnvelope('VALIDATION_ERROR', 'Request validation failed', requestId, { issues }),
        );
    }

    // Fastify built-in JSON parse / body limit / schema errors
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      const code =
        err.statusCode === 400
          ? 'BAD_REQUEST'
          : err.statusCode === 401
            ? 'UNAUTHORIZED'
            : err.statusCode === 403
              ? 'FORBIDDEN'
              : err.statusCode === 404
                ? 'NOT_FOUND'
                : err.statusCode === 413
                  ? 'PAYLOAD_TOO_LARGE'
                  : 'CLIENT_ERROR';
      return reply.status(err.statusCode).send(buildErrorEnvelope(code, err.message, requestId));
    }

    req.log.error({ err }, 'Unhandled internal error');
    return reply
      .status(500)
      .send(buildErrorEnvelope('INTERNAL_ERROR', 'An unexpected internal error occurred', requestId));
  });

  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    return reply
      .status(404)
      .send(buildErrorEnvelope('NOT_FOUND', `Route ${req.method} ${req.url} not found`, req.id));
  });
}
