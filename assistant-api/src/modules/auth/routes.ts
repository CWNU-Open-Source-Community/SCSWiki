import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ROUTES,
  emptyRequestSchema,
  mergeRequestSchema,
  pageQuery,
  passwordLoginRequestSchema,
  setPasswordRequestSchema,
  uuidSchema,
} from '@scswiki/shared';
import { z } from 'zod';
import type { Context } from '../../context';
import { checkOrigin } from '../../http/csrf';
import { fail } from '../../http/errors';
import { assertCanContribute, guard, limit } from '../../http/guards';
import { idempotent } from '../../http/idempotency';
import { clearCookie, readSession, setCookie, SESSION, TICKET } from '../../http/session';
import { registerClaims } from './claims';
import { registerEmail } from './email';
import { mergeAccounts } from './merge';
import { registerOauth } from './oauth';
import { checkPassword, passwordHash } from './password';
import {
  audit,
  clearCookies,
  listIdentities,
  lockUser,
  newSession,
  recent,
  revoke,
  revokeTokens,
  sessionData,
} from './repo';
import { finishTicket } from './service';
import { registerUsers } from './users';

const idParam = z.object({ id: uuidSchema });
const paging = z.object(pageQuery);
const anonymous = { authenticated: false, csrfToken: null, user: null, session: null };

function device(ua: string | null) {
  if (!ua) return '未知设备';
  const browser = ua.includes('Edg/')
    ? 'Edge'
    : ua.includes('Chrome/')
      ? 'Chrome'
      : ua.includes('Firefox/')
        ? 'Firefox'
        : ua.includes('Safari/')
          ? 'Safari'
          : '浏览器';
  const platform = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : ua.includes('Android')
      ? 'Android'
      : ua.includes('Windows')
        ? 'Windows'
        : ua.includes('Mac OS')
          ? 'macOS'
          : ua.includes('Linux')
            ? 'Linux'
            : '未知设备';
  return browser + ' · ' + platform;
}

export function registerRoutes(app: FastifyInstance, ctx: Context) {
  registerEmail(app, ctx);
  registerOauth(app, ctx);
  registerClaims(app, ctx);
  registerUsers(app, ctx);

  async function authorize(req: FastifyRequest, max: number, window = 3600, stepUp = false) {
    const session = await guard(ctx, req, 'user', stepUp);
    await limit(ctx, req.method + req.routeOptions.url, session.userId, max, window);
    return session;
  }
  app.get(ROUTES.authSession, async (req) => {
    await limit(ctx, 'session', req.ip, 120, 60);
    const session = await readSession(ctx, req);
    return session ? ((await sessionData(ctx.db, ctx, session.sessionId)) ?? anonymous) : anonymous;
  });
  app.post(ROUTES.authPasswordLogin, async (req, reply) => {
    checkOrigin(ctx, req);
    const { email, password } = passwordLoginRequestSchema.parse(req.body);
    await limit(ctx, 'password-ip', req.ip, 30, 900);
    await limit(ctx, 'password-email', email, 5, 900);
    const [identity] = await ctx.db.query<{
      id: string;
      user_id: string;
      password_hash: string | null;
    }>(
      `SELECT i.id,i.user_id,u.password_hash FROM user_identities i JOIN users u ON i.user_id=u.id
      WHERE i.provider='email' AND i.provider_subject=$1 AND i.email_verified_at IS NOT NULL`,
      [email],
    );
    if (!(await checkPassword(password, identity?.password_hash))) fail('invalid_credentials');
    const { token, session } = await ctx.db.tx(async (tx) => {
      const user = await lockUser(tx, identity.user_id);
      if (user.password_hash !== identity.password_hash) fail('invalid_credentials');
      const updated = await tx.query(
        `UPDATE user_identities SET last_used_at=now(),email_verified_at=now()
        WHERE id=$1 AND user_id=$2 RETURNING id`,
        [identity.id, user.id],
      );
      if (!updated.length) fail('invalid_credentials');
      return newSession(tx, ctx, req, user.id, 'password');
    });
    setCookie(reply, SESSION, token, 30 * 86400);
    return session;
  });
  app.put(ROUTES.authPassword, async (req) => {
    const { userId, sessionId } = await authorize(req, 5, 3600, true);
    const input = setPasswordRequestSchema.safeParse(req.body);
    if (!input.success) {
      if (
        input.error.issues.some(
          (i) => i.path[0] === 'newPassword' && (i.code === 'too_small' || i.code === 'too_big'),
        )
      )
        fail('weak_password');
      throw input.error;
    }
    const hash = await passwordHash(input.data.newPassword);
    return ctx.db.tx(async (tx) => {
      await lockUser(tx, userId);
      const emails = await tx.query(
        `SELECT id FROM user_identities WHERE user_id=$1 AND provider='email'
        AND email_verified_at IS NOT NULL LIMIT 1`,
        [userId],
      );
      if (!emails.length) fail('no_email_identity');
      await tx.query(
        'UPDATE users SET password_hash=$2,password_updated_at=now(),updated_at=now() WHERE id=$1',
        [userId, hash],
      );
      const revokedSessions = await revoke(tx, userId, 'password_changed', sessionId);
      await revokeTokens(tx, userId, 'password_changed');
      await audit(tx, userId, req, 'password.set', 'user', userId);
      return { hasPassword: true, revokedSessions };
    });
  });
  app.delete(ROUTES.authPassword, async (req) => {
    const { userId } = await authorize(req, 5, 3600, true);
    return ctx.db.tx(async (tx) => {
      await tx.query(
        'UPDATE users SET password_hash=NULL,password_updated_at=NULL,updated_at=now() WHERE id=$1',
        [userId],
      );
      await audit(tx, userId, req, 'password.remove', 'user', userId);
      return { hasPassword: false };
    });
  });
  app.post(ROUTES.authLinkConfirm, async (req, reply) => {
    const { userId } = await authorize(req, 10, 3600, true);
    emptyRequestSchema.parse(req.body);
    return finishTicket(ctx, req, reply, userId);
  });
  app.post(ROUTES.authLinkDecline, async (req, reply) => {
    checkOrigin(ctx, req);
    await limit(ctx, 'link-decline', req.ip, 10, 3600);
    emptyRequestSchema.parse(req.body);
    return finishTicket(ctx, req, reply);
  });
  app.get(ROUTES.authIdentities, async (req) => {
    const { userId } = await authorize(req, 60, 60);
    return listIdentities(ctx.db, userId, paging.parse(req.query));
  });
  app.delete(ROUTES.authIdentity(':id'), async (req) => {
    const { userId } = await authorize(req, 10, 3600, true);
    const { id } = idParam.parse(req.params);
    return ctx.db.tx(async (tx) => {
      const user = await lockUser(tx, userId);
      const identities = await tx.query<{ id: string; provider: string }>(
        'SELECT id,provider FROM user_identities WHERE user_id=$1',
        [userId],
      );
      const current = identities.find((i) => i.id === id);
      if (!current) fail('not_found');
      const others = identities.filter((i) => i.id !== id);
      if (!others.length) fail('last_identity');
      if (user.password_hash && !others.some((i) => i.provider === 'email'))
        fail('password_requires_email');
      await tx.query('DELETE FROM user_identities WHERE id=$1', [id]);
      if (current.provider === 'github' && !others.some((i) => i.provider === 'github')) {
        await tx.query("UPDATE users SET git_attribution='alias',updated_at=now() WHERE id=$1", [
          userId,
        ]);
      }
      await audit(tx, userId, req, 'identity.unlinked', 'identity', id, {
        provider: current.provider,
      });
      return { ok: true };
    });
  });
  app.post(ROUTES.authMerge, async (req, reply) => {
    const session = await authorize(req, 3, 86400, true);
    // Merging imports the other user's submissions, Git claims and points.
    assertCanContribute(ctx, session);
    const { userId } = session;
    mergeRequestSchema.parse(req.body);
    const result = await idempotent(ctx, req, 'user:' + userId, 200, (tx) =>
      mergeAccounts(tx, req, userId),
    );
    clearCookie(reply, TICKET);
    return result;
  });
  app.post(ROUTES.authLogout, async (req, reply) => {
    const { sessionId } = await authorize(req, 60);
    await ctx.db.query("UPDATE sessions SET revoked_at=now(),revoked_reason='logout' WHERE id=$1", [
      sessionId,
    ]);
    clearCookies(reply);
    return { ok: true };
  });
  app.get(ROUTES.authSessions, async (req) => {
    const { userId, sessionId } = await authorize(req, 60, 60);
    const rows = await recent<{
      id: string;
      authMethod: string;
      createdAt: Date;
      lastSeenAt: Date;
      user_agent: string | null;
    }>(
      ctx.db,
      `SELECT id,auth_method AS "authMethod",user_agent,created_at AS "createdAt",last_seen_at AS "lastSeenAt"
        FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND idle_expires_at>now() AND expires_at>now()`,
      [userId],
      paging.parse(req.query),
      'last_seen_at',
      'id',
    );
    return {
      ...rows,
      items: rows.items.map(({ user_agent, ...s }) => ({
        ...s,
        current: s.id === sessionId,
        device: device(user_agent),
      })),
    };
  });
  app.delete(ROUTES.authSessionById(':id'), async (req, reply) => {
    const { userId, sessionId } = await authorize(req, 30);
    const { id } = idParam.parse(req.params);
    const revoked = await ctx.db.query(
      `UPDATE sessions SET revoked_at=now(),revoked_reason='user'
      WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND idle_expires_at>now() AND expires_at>now() RETURNING id`,
      [id, userId],
    );
    if (!revoked.length) fail('not_found');
    if (id === sessionId) clearCookie(reply, SESSION);
    return { revoked: 1 };
  });
  app.post(ROUTES.authSessionsRevokeOthers, async (req) => {
    const { userId, sessionId } = await authorize(req, 30);
    return { revoked: await revoke(ctx.db, userId, 'user', sessionId) };
  });
}
