import { randomBytes } from 'node:crypto';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { uuidSchema, type Identity, type SessionUser, type SessionResponse } from '@scswiki/shared';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { csrfToken } from '../../http/csrf';
import { fail } from '../../http/errors';
import { isReviewOnlyHandle } from '../../http/guards';
import { decodeCursor, encodeCursor } from '../../http/pagination';
import { clearCookie, PREAUTH, SESSION, setCookie, TICKET } from '../../http/session';
import { hmac, sha256 } from '../../lib/hmac';

export type AuthMethod = Extract<SessionResponse, { authenticated: true }>['session']['authMethod'];
export const randomToken = () => randomBytes(32).toString('base64url');
export const masked = (email: string) =>
  email.slice(0, Math.min(2, email.indexOf('@'))) + '***' + email.slice(email.indexOf('@'));
export const iso = (value: string | Date) => new Date(value).toISOString();
export function preauth(request: FastifyRequest, reply: FastifyReply) {
  const existing = request.cookies[PREAUTH];
  const token = existing && /^[\w-]{43}$/.test(existing) ? existing : randomToken();
  setCookie(reply, PREAUTH, token, 900);
  return sha256(token);
}
export function clearCookies(reply: FastifyReply) {
  for (const name of [SESSION, PREAUTH, TICKET]) clearCookie(reply, name);
}

export async function audit(
  tx: Sql,
  userId: string,
  req: FastifyRequest,
  action: string,
  entityType: string,
  entityId: string,
  after?: object,
  before?: object,
) {
  await tx.query(
    `INSERT INTO audit_logs(actor_type,actor_user_id,action,entity_type,entity_id,request_id,"after","before")
      VALUES('user',$1,$2,$3,$4,$5,$6,$7)`,
    [
      userId,
      action,
      entityType,
      entityId,
      req.id,
      JSON.stringify(after ?? null),
      JSON.stringify(before ?? null),
    ],
  );
}

// The text sort key retains PostgreSQL microseconds across page boundaries.
// Callers supply static SQL fragments and bind all external values as parameters.
type Page = { limit: number; cursor?: string };
export async function recent<T>(
  db: Sql,
  query: string,
  params: unknown[],
  page: Page,
  sort: string,
  id: string,
) {
  const cursor = decodeCursor(page.cursor);
  if (
    cursor &&
    (!uuidSchema.safeParse(cursor.id).success ||
      typeof cursor.key !== 'string' ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?([+-]\d\d(:\d\d)?)$/.test(cursor.key) ||
      !Number.isFinite(Date.parse(cursor.key)))
  )
    fail('validation_failed');
  const n = params.length;
  const rows = await db.query<T & { cursor_key: string; cursor_id: string }>(
    `
    SELECT result.* FROM (${query.replace('SELECT ', `SELECT ${sort}::text AS cursor_key, ${id} AS cursor_id, `)}
      ${cursor ? `AND (${sort},${id}) < ($${n + 1}::timestamptz,$${n + 2}::uuid)` : ''}
      ORDER BY ${sort} DESC, ${id} DESC LIMIT ${page.limit + 1}) AS result`,
    cursor ? [...params, cursor.key, cursor.id] : params,
  );
  const last = rows[page.limit - 1];
  const nextCursor =
    rows.length > page.limit ? encodeCursor(last.cursor_key, last.cursor_id) : null;
  const items = rows.slice(0, page.limit).map(({ cursor_key, cursor_id, ...item }) => item);
  return { items, nextCursor };
}

export async function lockUser(tx: Sql, userId: string) {
  const [user] = await tx.query<{
    id: string;
    handle: string;
    role: SessionUser['role'];
    status: string;
    password_hash: string | null;
  }>('SELECT id,handle,role,status,password_hash FROM users WHERE id=$1 FOR UPDATE', [userId]);
  if (!user || user.status !== 'active') fail('account_suspended');
  return user;
}

export async function lockAdmins(tx: Sql) {
  const admins = await tx.query<{ id: string }>(
    "SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id FOR UPDATE",
  );
  return admins.length;
}

export const userFields = `u.id,u.role,u.display_name AS "displayName",u.handle,u.avatar_url AS "avatarUrl",
    u.git_attribution AS "gitAttribution",u.qq_group_notify_enabled AS "qqGroupNotifyEnabled",(u.password_hash IS NOT NULL) AS "hasPassword",
    coalesce((SELECT sum(points) FROM contribution_entries_effective e WHERE e.user_id=u.id),0)::int AS "totalPoints",
    CASE WHEN EXISTS (
      SELECT 1 FROM contribution_entries_effective e WHERE e.user_id=u.id AND e.kind='legacy_award'
      AND NOT EXISTS(SELECT 1 FROM contribution_ledger l WHERE l.reverses_ledger_id=e.id)
    ) THEN ARRAY['legacy_contributor'] ELSE ARRAY[]::text[] END AS badges`;

export async function sessionData(db: Sql, ctx: Context, sessionId: string) {
  const [row] = await db.query<
    SessionUser & { auth_method: AuthMethod; authenticated_at: Date; expires_at: Date }
  >(
    `SELECT ${userFields},s.auth_method,s.authenticated_at,s.expires_at
      FROM users u JOIN sessions s ON u.id=s.user_id WHERE s.id=$1 AND u.status='active'
       AND s.revoked_at IS NULL AND s.expires_at>now() AND s.idle_expires_at>now()`,
    [sessionId],
  );
  if (!row) return null;
  const { auth_method, authenticated_at, expires_at, ...user } = row;
  return {
    authenticated: true as const,
    csrfToken: csrfToken(ctx, sessionId),
    user: { ...user, isReviewOnly: isReviewOnlyHandle(ctx, user.handle) },
    session: {
      id: sessionId,
      authMethod: auth_method,
      authenticatedAt: iso(authenticated_at),
      expiresAt: iso(expires_at),
    },
  };
}

export async function newSession(
  tx: Sql,
  ctx: Context,
  req: FastifyRequest,
  userId: string,
  method: AuthMethod,
) {
  const token = randomToken();
  const previous = req.cookies[SESSION];
  if (previous)
    await tx.query(
      `UPDATE sessions SET revoked_at=now(),revoked_reason='rotated'
    WHERE token_hash=$1 AND revoked_at IS NULL`,
      [sha256(previous)],
    );
  const [{ id }] = await tx.query<{ id: string }>(
    `INSERT INTO sessions
    (user_id,token_hash,auth_method,user_agent,ip_hash,idle_expires_at,expires_at)
    VALUES($1,$2,$3,$4,$5,now()+interval '14 days',now()+interval '30 days') RETURNING id`,
    [
      userId,
      sha256(token),
      method,
      req.headers['user-agent']?.slice(0, 300) ?? null,
      hmac(ctx.env.piiHmacKey, req.ip),
    ],
  );
  const session = await sessionData(tx, ctx, id);
  if (!session) fail('account_suspended');
  return { token, session };
}

type IdentityRow = {
  id: string;
  provider: Identity['provider'];
  display_name: string | null;
  email_normalized: string | null;
  linked_at: Date;
  last_used_at: Date | null;
  can_unlink: boolean;
};
function identity(row: IdentityRow): Identity {
  const label =
    row.provider === 'email' && row.email_normalized
      ? masked(row.email_normalized)
      : row.display_name && !row.display_name.includes('@')
        ? row.display_name
        : row.provider === 'github'
          ? 'GitHub'
          : 'Google';
  return {
    id: row.id,
    provider: row.provider,
    label,
    linkedAt: iso(row.linked_at),
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
    canUnlink: row.can_unlink,
  };
}
const identitySql = `SELECT i.id,i.provider,i.display_name,i.email_normalized,i.linked_at,i.last_used_at,
    (EXISTS(SELECT 1 FROM user_identities j WHERE j.user_id=i.user_id AND j.id<>i.id)
     AND (i.provider<>'email' OR u.password_hash IS NULL OR EXISTS(
       SELECT 1 FROM user_identities j WHERE j.user_id=i.user_id AND j.id<>i.id AND j.provider='email'
    ))) AS can_unlink
    FROM user_identities i JOIN users u ON u.id=i.user_id WHERE i.user_id=$1`;
export async function getIdentity(db: Sql, userId: string, id: string) {
  const [row] = await db.query<IdentityRow>(identitySql + ' AND i.id=$2', [userId, id]);
  if (!row) fail('not_found');
  return identity(row);
}
export async function listIdentities(db: Sql, userId: string, page: Page) {
  const { items, nextCursor } = await recent<IdentityRow>(
    db,
    identitySql,
    [userId],
    page,
    'i.linked_at',
    'i.id',
  );
  return { items: items.map(identity), nextCursor };
}

export async function revoke(tx: Sql, userId: string, reason: string, except?: string) {
  const rows = await tx.query(
    `UPDATE sessions SET revoked_at=now(),revoked_reason=$2
    WHERE user_id=$1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR id<>$3)
    AND idle_expires_at>now() AND expires_at>now() RETURNING id`,
    [userId, reason, except ?? null],
  );
  return rows.length;
}

// Caller holds the user lock. Cancel uncollected approvals before revoking issued tokens.
export async function revokeTokens(
  tx: Sql,
  userId: string,
  reason: 'password_changed' | 'role_changed' | 'suspended' | 'merged',
) {
  await tx.query(
    `UPDATE device_auth_requests SET status='denied',granted_scopes=NULL
    WHERE user_id=$1 AND status='approved'`,
    [userId],
  );
  await tx.query(
    `UPDATE personal_access_tokens SET revoked_at=now(),revoked_reason=$2
    WHERE user_id=$1 AND revoked_at IS NULL`,
    [userId, reason],
  );
}
