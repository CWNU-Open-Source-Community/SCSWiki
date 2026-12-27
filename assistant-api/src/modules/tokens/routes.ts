import {
  ROUTES,
  createTokenRequestSchema,
  deviceAuthorizeRequestSchema,
  deviceDenyRequestSchema,
  deviceInspectRequestSchema,
  devicePollRequestSchema,
  deviceStartRequestSchema,
  emptyRequestSchema,
  tokensQuerySchema,
  uuidSchema,
} from '@scswiki/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Context } from '../../context';
import { guard, limit, tokenOnly } from '../../http/guards';
import {
  createToken,
  decideDevice,
  inspectDevice,
  listTokens,
  pollDevice,
  revokeToken,
  startDevice,
  whoami,
} from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  app.post(ROUTES.authDeviceStart, async (req, reply) => {
    const input = deviceStartRequestSchema.parse(req.body);
    await limit(ctx, 'device-start', req.ip, 30, 600);
    return reply.code(201).send(await startDevice(ctx, req.ip, input));
  });

  app.post(ROUTES.authDevicePoll, async (req) => {
    const { deviceCode } = devicePollRequestSchema.parse(req.body);
    await limit(ctx, 'device-poll', req.ip, 300, 60);
    return pollDevice(ctx, req, deviceCode);
  });

  async function deviceSession(req: FastifyRequest, approving = false) {
    const session = await guard(ctx, req, approving ? 'contributor' : 'user', approving);
    await limit(ctx, 'device-code', session.userId, 20, 600);
    return session;
  }

  app.post(ROUTES.authDeviceInspect, async (req) => {
    await deviceSession(req);
    const { userCode } = deviceInspectRequestSchema.parse(req.body);
    return inspectDevice(ctx, req.ip, userCode);
  });

  for (const path of [ROUTES.authDeviceAuthorize, ROUTES.authDeviceApprove]) {
    app.post(path, async (req) => {
      const session = await deviceSession(req, true);
      const { userCode, scopes } = deviceAuthorizeRequestSchema.parse(req.body);
      return decideDevice(ctx, req, session, userCode, scopes);
    });
  }

  app.post(ROUTES.authDeviceDeny, async (req) => {
    const session = await deviceSession(req);
    const { userCode } = deviceDenyRequestSchema.parse(req.body);
    return decideDevice(ctx, req, session, userCode, null);
  });

  app.post(ROUTES.authTokenRevoke, async (req) => {
    const { userId, tokenId } = await tokenOnly(ctx, req);
    emptyRequestSchema.parse(req.body);
    return revokeToken(ctx, req, userId, tokenId, 'logout');
  });

  app.get(ROUTES.meTokens, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'token-list', userId, 60, 60);
    return listTokens(ctx.db, userId, tokensQuerySchema.parse(req.query));
  });

  // Both issuance responses must stay out of the idempotency cache.
  for (const path of [ROUTES.meTokens, ROUTES.accountTokens]) {
    app.post(path, async (req, reply) => {
      const session = await guard(ctx, req, 'contributor', true);
      await limit(ctx, 'token-create', session.userId, 10, 3600);
      const input = createTokenRequestSchema.parse(req.body);
      return reply.code(201).send(await createToken(ctx, req, session, input));
    });
  }

  app.delete(ROUTES.meToken(':id'), async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'token-revoke', userId, 30, 3600);
    const { id } = z.object({ id: uuidSchema }).parse(req.params);
    return revokeToken(ctx, req, userId, id, 'user');
  });

  app.get(ROUTES.meWhoami, async (req) => {
    const { userId, tokenId } = await tokenOnly(ctx, req);
    return whoami(ctx, userId, tokenId);
  });
}
