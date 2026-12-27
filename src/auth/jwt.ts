import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { AppError, AuthActor, UserRole } from '../types.js';

interface JwtPayload extends AuthActor {
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(normalized, 'base64').toString('utf8');
}

export function signJwt(actor: AuthActor, secret: string, expiresInSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: JwtPayload = {
    sub: actor.sub,
    role: actor.role,
    ...(actor.name ? { name: actor.name } : {}),
    ...(actor.email ? { email: actor.email } : {}),
    iat: now,
    exp: now + expiresInSeconds,
  };
  const headerEnc = base64UrlEncode(JSON.stringify(header));
  const payloadEnc = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerEnc}.${payloadEnc}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${signingInput}.${signature}`;
}

export function verifyJwt(token: string, secret: string): AuthActor {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AppError(401, 'INVALID_TOKEN', 'Malformed JWT token');
  }
  const [headerEnc, payloadEnc, sigEnc] = parts;
  const signingInput = `${headerEnc}.${payloadEnc}`;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const providedBuf = Buffer.from(sigEnc, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid JWT signature');
  }

  let parsed: JwtPayload;
  try {
    parsed = JSON.parse(base64UrlDecode(payloadEnc)) as JwtPayload;
  } catch {
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid JWT payload');
  }

  if (!parsed.sub || !parsed.role) {
    throw new AppError(401, 'INVALID_TOKEN', 'JWT missing required claims');
  }
  if (!['customer', 'restaurant', 'rider', 'admin'].includes(parsed.role)) {
    throw new AppError(401, 'INVALID_TOKEN', 'JWT contains invalid role');
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof parsed.exp === 'number' && parsed.exp < now) {
    throw new AppError(401, 'TOKEN_EXPIRED', 'JWT token has expired');
  }

  return {
    sub: parsed.sub,
    role: parsed.role,
    name: parsed.name,
    email: parsed.email,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function extractBearerToken(req: FastifyRequest, allowQueryToken = false): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  if (allowQueryToken) {
    const query = req.query as Record<string, unknown> | undefined;
    if (query && typeof query.token === 'string' && query.token.trim()) {
      return query.token.trim();
    }
  }
  return null;
}

export function requireAuth(
  req: FastifyRequest,
  jwtSecret: string,
  allowedRoles?: UserRole[],
  allowQueryToken = false,
): AuthActor {
  const token = extractBearerToken(req, allowQueryToken);
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing Bearer authentication token');
  }
  const actor = verifyJwt(token, jwtSecret);
  if (allowedRoles && !allowedRoles.includes(actor.role)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Role '${actor.role}' is not permitted to perform this action`,
      { required_roles: allowedRoles },
    );
  }
  return actor;
}
