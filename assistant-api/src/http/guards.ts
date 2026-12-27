import type { FastifyRequest } from 'fastify';
import { clientInfoSchema, type TokenScope } from '@scswiki/shared';
import { sha256 } from '../lib/hmac';
import type { Context } from '../context';
import { readSession, type Session } from './session';
import { fail } from './errors';
import { checkCsrf } from './csrf';
import { limit } from './rate-limit';
export { limit };

export function isReviewOnlyHandle(ctx: Context, handle: string) {
  return ctx.env.reviewOnlyHandles.has(handle.toLowerCase());
}

export function assertCanContribute(ctx: Context, user: { handle: string }) {
  if (isReviewOnlyHandle(ctx, user.handle)) fail('review_only_account');
}

export async function guard(
  ctx: Context,
  req: FastifyRequest,
  role: 'user' | 'contributor' | 'reviewer' | 'admin' = 'user',
  stepUp = false,
): Promise<Session> {
  if (req.bearer) fail('token_scope_forbidden');
  const session = await readSession(ctx, req);
  if (!session) fail('unauthenticated');
  const write = !['GET', 'HEAD'].includes(req.method);
  if (write) checkCsrf(ctx, req, session.sessionId);
  if (role === 'contributor') assertCanContribute(ctx, session);
  if (
    (role === 'admin' && session.role !== 'admin') ||
    (role === 'reviewer' && session.role === 'student')
  )
    fail('forbidden');
  if (stepUp && Date.now() - session.authenticatedAt.getTime() > 600000) fail('step_up_required');
  if (req.url.startsWith('/api/v1/admin/'))
    await limit(ctx, 'admin-' + (write ? 'write' : 'read'), session.userId, write ? 60 : 120, 60);
  return session;
}

export type SessionPrincipal = Session & { kind: 'session'; via: 'web' };
export type TokenPrincipal = {
  kind: 'token';
  userId: string;
  handle: string;
  tokenId: string;
  scopes: readonly TokenScope[];
  via: 'cli' | 'mcp';
};
export type Principal = SessionPrincipal | TokenPrincipal;

export const readsAll = (who: Principal) => who.kind === 'session' && who.role !== 'student';
export const origin = (who: Principal) =>
  who.kind === 'token' ? { via: who.via, tokenId: who.tokenId } : { via: 'web' as const };
export type Origin = ReturnType<typeof origin>;

async function readToken(ctx: Context, req: FastifyRequest): Promise<TokenPrincipal> {
  const [row] = await ctx.db.query<
    Pick<TokenPrincipal, 'tokenId' | 'userId' | 'handle' | 'scopes'> & {
      status: string;
      touch: boolean;
    }
  >(
    `SELECT t.id AS "tokenId", t.user_id AS "userId", t.scopes, u.status, u.handle,
            (t.last_used_at IS NULL OR t.last_used_at < now() - interval '5 minutes') AS touch
       FROM personal_access_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())`,
    [sha256(req.bearer!.token)],
  );
  if (!row) {
    await limit(ctx, 'token-fail', req.ip, 60, 60);
    fail('token_invalid');
  }
  if (row.status === 'suspended') fail('account_suspended');
  if (row.status !== 'active') fail('token_invalid');
  if (row.touch)
    await ctx.db.query(
      `UPDATE personal_access_tokens SET last_used_at = now()
        WHERE id = $1 AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')`,
      [row.tokenId],
    );
  const client = req.headers['x-scswiki-client'];
  const mcp =
    typeof client === 'string' &&
    client.startsWith('mcp/') &&
    clientInfoSchema.shape.version.safeParse(client.slice(4)).success;
  return {
    kind: 'token',
    tokenId: row.tokenId,
    userId: row.userId,
    handle: row.handle,
    scopes: row.scopes,
    via: mcp ? 'mcp' : 'cli',
  };
}

export async function access(ctx: Context, req: FastifyRequest): Promise<Principal> {
  if (!req.bearer) return { ...(await guard(ctx, req)), kind: 'session', via: 'web' };
  const token = await readToken(ctx, req);
  const { scope } = req.bearer;
  if (scope !== 'any' && !token.scopes.includes(scope)) fail('token_scope_forbidden');
  const write = req.method !== 'GET';
  await limit(ctx, 'token-' + (write ? 'write' : 'read'), token.userId, write ? 60 : 240, 60);
  return token;
}

// Existing CLI/MCP tokens must obey the same policy as browser sessions.
export async function contributionAccess(ctx: Context, req: FastifyRequest) {
  const who = await access(ctx, req);
  assertCanContribute(ctx, who);
  return who;
}

export async function tokenOnly(ctx: Context, req: FastifyRequest): Promise<TokenPrincipal> {
  if (!req.bearer) fail('unauthenticated');
  const who = await access(ctx, req);
  if (who.kind !== 'token') fail('unauthenticated');
  return who;
}

export async function publicRead(
  ctx: Context,
  req: FastifyRequest,
  rule: string,
  perMinute: number,
) {
  const subject = req.bearer ? (await tokenOnly(ctx, req)).userId : req.ip;
  await limit(ctx, rule, subject, perMinute, 60);
}
