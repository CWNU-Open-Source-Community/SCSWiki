import { randomUUID } from 'node:crypto';
import http from 'node:http';
import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { API_PREFIX, ROUTES } from '@scswiki/shared';
import { createContext, closeContext, type AppDeps } from './context';
import { trustedAddress } from './assistant/client-ip';
import { fail, handleError, isMachine } from './http/errors';
import { parseJsonKeepingRawBody } from './http/raw-body';
import { registerTokenGate } from './http/token';
import { startPatches } from './knowledge/patch-store';
import { registerRoutes as auth } from './modules/auth/routes';
import { registerRoutes as tokens } from './modules/tokens/routes';
import { registerRoutes as catalog } from './modules/catalog/routes';
import { registerRoutes as profiles } from './modules/profiles/routes';
import { registerRoutes as submissions } from './modules/submissions/routes';
import { registerRoutes as attachments } from './modules/attachments/routes';
import { registerRoutes as moderation } from './modules/moderation/routes';
import { registerRoutes as admin } from './modules/admin/routes';
import { registerRoutes as bots } from './bot/routes';

export type { AppDeps } from './context';
const legacyPaths = new Set(['/health', '/api/assistant/chat']);

export async function buildApp(options: AppDeps = {}) {
  const ctx = await createContext(options);
  const app = Fastify({
    trustProxy: trustedAddress(ctx.env.trustedProxies),
    bodyLimit: 512 * 1024,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    logger: false,
    serverFactory: (handler) =>
      http.createServer((req, res) => {
        if (legacyPaths.has(req.url ?? '')) void ctx.assistant.handleRequest(req, res);
        else handler(req, res);
      }),
  });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, parseJsonKeepingRawBody);
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(() => fail('not_found'));
  app.addHook('onRequest', async (req, reply) => {
    req.rawBody = Buffer.alloc(0);
    reply.headers({
      'cache-control': 'no-store',
      'x-request-id': req.id,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
    });
  });
  await app.register(cookie);
  await app.register(cors, {
    delegator: async (req: FastifyRequest) => {
      if (!req.url.startsWith(API_PREFIX + '/') || isMachine(req.url)) return { origin: false };
      return {
        origin: ctx.env.allowedOrigins,
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        allowedHeaders: ['content-type', 'x-csrf-token', 'idempotency-key'],
        exposedHeaders: ['retry-after', 'x-request-id'],
        maxAge: 600,
      };
    },
  });
  registerTokenGate(app);
  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith(API_PREFIX + '/') && !ctx.env.configured) fail('not_configured');
    if (
      req.routeOptions.url === ROUTES.authProviders ||
      req.routeOptions.url === ROUTES.authSession
    )
      await ctx.db.query('SELECT 1');
  });
  for (const register of [
    auth,
    tokens,
    catalog,
    profiles,
    submissions,
    attachments,
    moderation,
    admin,
    bots,
  ])
    await register(app, ctx);

  // Loading the optional stores never delays listen() or the legacy HTTP handler.
  const running = ctx.env.configured ? startPatches(ctx).catch(() => undefined) : undefined;
  app.addHook('onClose', async () => {
    (await running)?.();
    // Injected dependencies have an external owner (e.g. the PG integration harness).
    if (!options.db && !options.redis && !options.storage) await closeContext(ctx);
    else {
      if (!options.db) await ctx.db.close();
      if (!options.redis) ctx.redis.close();
      if (!options.storage) ctx.storage.close?.();
    }
  });
  return app;
}
