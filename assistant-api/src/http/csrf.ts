import { createHmac } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Context } from '../context';
import { safeEqual } from '../lib/hmac';
import { fail } from './errors';

export function csrfToken(ctx: Context, sessionId: string) {
  return createHmac('sha256', ctx.env.csrfSecret)
    .update('csrf:' + sessionId)
    .digest('base64url');
}
export function checkOrigin(ctx: Context, req: FastifyRequest) {
  if (!req.headers.origin || !ctx.env.allowedOrigins.includes(req.headers.origin))
    fail('origin_not_allowed');
}
export function checkCsrf(ctx: Context, req: FastifyRequest, sessionId: string) {
  checkOrigin(ctx, req);
  const value = req.headers['x-csrf-token'];
  if (typeof value !== 'string' || !safeEqual(value, csrfToken(ctx, sessionId)))
    fail('csrf_failed');
}
