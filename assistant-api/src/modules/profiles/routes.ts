import { randomInt } from 'node:crypto';
import {
  ROUTES,
  bindCodeAlphabet,
  deleteAccountRequestSchema,
  emptyRequestSchema,
  leaderboardQuerySchema,
  pageContributorsQuerySchema,
  pageQuery,
  semesterKey,
  updateProfileRequestSchema,
  uuidSchema,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../../context';
import { sqlState } from '../../db/tx';
import { fail } from '../../http/errors';
import { guard, limit } from '../../http/guards';
import { hmac } from '../../lib/hmac';
import { audit, clearCookies, lockUser, recent } from '../auth/repo';
import { registerRoutes as ledger } from '../ledger/routes';
import { registerRoutes as notifications } from '../notifications/routes';
import { registerBotClients } from './bots';
import { deleteAccount, updateProfile } from './repo';
import { contributors, leaderboard, publicProfile } from './service';

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  ledger(app, ctx);
  notifications(app, ctx);
  registerBotClients(app, ctx);
  app.get(ROUTES.leaderboard, async (req, reply) => {
    await limit(ctx, 'leaderboard', req.ip, 60, 60);
    const query = leaderboardQuerySchema.safeParse(req.query);
    if (!query.success) {
      if (query.error.issues.some((i) => i.path[0] === 'semester')) fail('invalid_semester');
      throw query.error;
    }
    const { scope, semester, limit: size, cursor } = query.data;
    const result = await leaderboard(
      ctx,
      scope === 'all' ? null : (semester ?? semesterKey(new Date())),
      size,
      cursor,
    );
    return reply.header('cache-control', 'public, max-age=60').send(result);
  });
  app.get(ROUTES.user(':handle'), async (req) => {
    await limit(ctx, 'profile', req.ip, 60, 60);
    const { handle } = z.object({ handle: z.string() }).parse(req.params);
    return publicProfile(ctx, handle);
  });
  app.get(ROUTES.pageContributors, async (req, reply) => {
    await limit(ctx, 'page-contributors', req.ip, 120, 60);
    const { path } = pageContributorsQuerySchema.parse(req.query);
    const result = await contributors(ctx, path);
    return reply.header('cache-control', 'public, max-age=300').send(result);
  });
  app.patch(ROUTES.meProfile, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'update-profile', userId, 20, 3600);
    const body = updateProfileRequestSchema.parse(req.body);
    try {
      return await ctx.db.tx((tx) => updateProfile(tx, ctx, userId, body));
    } catch (error) {
      if (sqlState(error) === '23505') fail('handle_taken');
      throw error;
    }
  });
  app.delete(ROUTES.me, async (req, reply) => {
    const { userId } = await guard(ctx, req, 'user', true);
    await limit(ctx, 'delete-account', userId, 3, 86400);
    deleteAccountRequestSchema.parse(req.body);
    await ctx.db.tx((tx) => deleteAccount(tx, req, userId));
    clearCookies(reply);
    return { ok: true };
  });
  app.post(ROUTES.meQqBindCode, async (req, reply) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'bind-code', userId, 10, 3600);
    emptyRequestSchema.parse(req.body);
    const result = await ctx.db.tx(async (tx) => {
      await lockUser(tx, userId);
      const [{ count }] = await tx.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM qq_bindings WHERE user_id=$1 AND unbound_at IS NULL',
        [userId],
      );
      if (count >= 10) fail('binding_limit');
      await tx.query(
        'UPDATE qq_bind_codes SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL',
        [userId],
      );
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = Array.from(
          { length: 6 },
          () => bindCodeAlphabet[randomInt(bindCodeAlphabet.length)],
        ).join('');
        const [created] = await tx.query<{ expires_at: Date }>(
          `INSERT INTO qq_bind_codes(user_id,code_hmac,expires_at)
          VALUES($1,$2,now()+interval '10 minutes') ON CONFLICT DO NOTHING RETURNING expires_at`,
          [userId, hmac(ctx.env.otpPepper, 'bind:' + code)],
        );
        if (created) return { code, command: `/bind ${code}`, expiresAt: created.expires_at };
      }
      fail('internal_error');
    });
    return reply.code(201).send(result);
  });
  app.get(ROUTES.meQqBindings, async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'bindings', userId, 60, 60);
    return recent(
      ctx.db,
      `SELECT b.id,c.name AS "botName",b.platform,b.external_id_kind AS "externalIdKind",
        b.external_user_masked AS "externalUserMasked",
        b.bound_at AS "boundAt" FROM qq_bindings b JOIN bot_clients c ON c.id=b.bot_client_id
        WHERE b.user_id=$1 AND b.unbound_at IS NULL`,
      [userId],
      z.object(pageQuery).parse(req.query),
      'b.bound_at',
      'b.id',
    );
  });
  app.delete(ROUTES.meQqBinding(':id'), async (req) => {
    const { userId } = await guard(ctx, req);
    await limit(ctx, 'unbind', userId, 20, 3600);
    const { id } = z.object({ id: uuidSchema }).parse(req.params);
    return ctx.db.tx(async (tx) => {
      const rows = await tx.query(
        `UPDATE qq_bindings SET unbound_at=now()
        WHERE id=$1 AND user_id=$2 AND unbound_at IS NULL RETURNING id`,
        [id, userId],
      );
      if (!rows.length) fail('not_found');
      await audit(tx, userId, req, 'qq.unbind', 'qq_binding', id);
      return { ok: true };
    });
  });
}
