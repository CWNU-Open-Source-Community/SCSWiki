import { randomInt } from 'node:crypto';
import {
  bindCodeAlphabet,
  deviceTokenDays,
  maxActiveTokens,
  semesterKey,
  type AccessToken,
  type ClientInfo,
  type createTokenRequestSchema,
  type deviceStartRequestSchema,
  type tokensQuerySchema,
} from '@scswiki/shared';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { assertCanContribute, isReviewOnlyHandle } from '../../http/guards';
import type { Session } from '../../http/session';
import { hmac, sha256 } from '../../lib/hmac';
import { audit, lockUser, randomToken, recent } from '../auth/repo';
import { totals } from '../ledger/repo';

type Scopes = AccessToken['scopes'];
type TokenRow = Omit<AccessToken, 'lastUsedAt' | 'expiresAt' | 'revokedAt' | 'createdAt'> & {
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};
const osNames = { macos: 'macOS', windows: 'Windows', linux: 'Linux', other: '其他系统' };
const codeHmac = (ctx: Context, code: string) => hmac(ctx.env.otpPepper, 'device:' + code);

export async function startDevice(
  ctx: Context,
  ip: string,
  { client, scopes }: z.infer<typeof deviceStartRequestSchema>,
) {
  const verificationUri = ctx.env.siteOrigin + '/account/device';
  const ipHash = hmac(ctx.env.piiHmacKey, ip);
  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = randomToken();
    const code = Array.from(
      { length: 8 },
      () => bindCodeAlphabet[randomInt(bindCodeAlphabet.length)],
    ).join('');
    const [created] = await ctx.db.query<{ intervalSeconds: number }>(
      `INSERT INTO device_auth_requests
       (device_code_hash,user_code_hmac,client_info,requested_scopes,request_ip_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')
       ON CONFLICT DO NOTHING RETURNING poll_interval_seconds AS "intervalSeconds"`,
      [sha256(deviceCode), codeHmac(ctx, code), JSON.stringify(client), scopes, ipHash],
    );
    if (created) {
      const userCode = code.slice(0, 4) + '-' + code.slice(4);
      return {
        deviceCode,
        userCode,
        verificationUri,
        verificationUriComplete: verificationUri + '?code=' + userCode,
        expiresInSeconds: 600,
        intervalSeconds: created.intervalSeconds,
      };
    }
  }
  fail('internal_error');
}

const pendingRequest = `FROM device_auth_requests
  WHERE user_code_hmac=$1 AND status='pending' AND expires_at>now()`;

export async function inspectDevice(ctx: Context, ip: string, userCode: string) {
  const [request] = await ctx.db.query(
    `SELECT client_info AS client,requested_scopes AS "requestedScopes",request_ip_hash=$2 AS "sameNetwork",
      created_at AS "createdAt",expires_at AS "expiresAt" ${pendingRequest}`,
    [codeHmac(ctx, userCode), hmac(ctx.env.piiHmacKey, ip)],
  );
  if (!request) fail('user_code_invalid');
  return { ...request, tokenExpiresInDays: deviceTokenDays };
}

const activeTokens = `FROM personal_access_tokens
  WHERE user_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())`;

async function lockTokenSlot(tx: Sql, ctx: Context, { userId, sessionId }: Session) {
  assertCanContribute(ctx, await lockUser(tx, userId));
  // A password or role change may have revoked this session while we waited for the user lock.
  const [session] = await tx.query(
    `SELECT 1 FROM sessions WHERE user_id=$1 AND id=$2 AND revoked_at IS NULL
      AND expires_at>now() AND idle_expires_at>now()`,
    [userId, sessionId],
  );
  if (!session) fail('unauthenticated');
  const [{ count }] = await tx.query<{ count: number }>(
    `SELECT (SELECT count(*)::int ${activeTokens}) +
      (SELECT count(*)::int FROM device_auth_requests
       WHERE user_id=$1 AND status='approved' AND expires_at>now()) AS count`,
    [userId],
  );
  if (count >= maxActiveTokens) fail('token_limit');
}

export async function decideDevice(
  ctx: Context,
  req: FastifyRequest,
  session: Session,
  userCode: string,
  scopes: Scopes | null,
) {
  const { userId } = session;
  return ctx.db.tx(async (tx) => {
    if (scopes) await lockTokenSlot(tx, ctx, session);
    else await lockUser(tx, userId);
    const [request] = await tx.query<{ id: string; requested_scopes: string[] }>(
      `SELECT id,requested_scopes ${pendingRequest} FOR UPDATE`,
      [codeHmac(ctx, userCode)],
    );
    if (!request) fail('user_code_invalid');
    if (scopes?.some((scope) => !request.requested_scopes.includes(scope)))
      fail('validation_failed');
    await tx.query(
      `UPDATE device_auth_requests SET status=$2,user_id=$3,granted_scopes=$4,decided_at=now()
       WHERE id=$1`,
      [request.id, scopes ? 'approved' : 'denied', userId, scopes],
    );
    await audit(
      tx,
      userId,
      req,
      scopes ? 'token.device_approve' : 'token.device_deny',
      'device_auth_request',
      request.id,
      scopes ? { scopes } : undefined,
    );
    return { ok: true };
  });
}

// Keep the database projection explicit: hashes and revocation reasons never leave the service.
const tokenFields = `id,name,kind,token_prefix AS "tokenPrefix",scopes,client_info AS "clientInfo",
  CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
       WHEN expires_at<=now() THEN 'expired' ELSE 'active' END AS status,
  last_used_at AS "lastUsedAt",expires_at AS "expiresAt",revoked_at AS "revokedAt",created_at AS "createdAt"`;

async function issueToken(
  tx: Sql,
  req: FastifyRequest,
  userId: string,
  { name, scopes, expiresInDays }: z.infer<typeof createTokenRequestSchema>,
  device?: { requestId: string; client: ClientInfo },
) {
  const token = 'scs_pat_' + randomToken();
  const kind = device ? 'device' : 'manual';
  const [accessToken] = await tx.query<TokenRow>(
    `INSERT INTO personal_access_tokens
      (user_id,name,kind,token_hash,token_prefix,scopes,client_info,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,now()+$8::int*interval '1 day') RETURNING ${tokenFields}`,
    [
      userId,
      name,
      kind,
      sha256(token),
      token.slice(0, 12),
      scopes,
      device ? JSON.stringify(device.client) : null,
      expiresInDays,
    ],
  );
  if (device) {
    await tx.query(
      `UPDATE device_auth_requests SET status='consumed',consumed_at=now(),token_id=$2 WHERE id=$1`,
      [device.requestId, accessToken.id],
    );
  }
  await audit(tx, userId, req, 'token.create', 'token', accessToken.id, {
    name,
    kind,
    scopes,
    expiresAt: accessToken.expiresAt,
  });
  return { token, accessToken };
}

export async function createToken(
  ctx: Context,
  req: FastifyRequest,
  session: Session,
  input: z.infer<typeof createTokenRequestSchema>,
) {
  return ctx.db.tx(async (tx) => {
    await lockTokenSlot(tx, ctx, session);
    return issueToken(tx, req, session.userId, input);
  });
}

export async function pollDevice(ctx: Context, req: FastifyRequest, deviceCode: string) {
  // Commit the polling interval update separately so we never take a user lock after a device lock.
  const [poll] = await ctx.db.query<{
    id: string;
    status: 'pending' | 'denied' | 'approved' | 'consumed';
    userId: string | null;
    interval: number;
    early: boolean;
  }>(
    `WITH prev AS (
      SELECT id, poll_interval_seconds AS step,
             coalesce(last_polled_at > now() - make_interval(secs => poll_interval_seconds - 1), false) AS early
      FROM device_auth_requests WHERE device_code_hash = $1 AND expires_at > now() FOR UPDATE
    )
    UPDATE device_auth_requests d
    SET last_polled_at = now(),
        poll_interval_seconds = CASE WHEN prev.early THEN least(60, prev.step + 5) ELSE prev.step END
    FROM prev WHERE d.id = prev.id
    RETURNING d.id, d.status, d.user_id AS "userId", d.poll_interval_seconds AS "interval", prev.early`,
    [sha256(deviceCode)],
  );
  if (!poll || poll.status === 'consumed') return { status: 'expired' };
  if (poll.status === 'denied') return { status: 'denied' };
  if (poll.status === 'pending')
    return { status: poll.early ? 'slow_down' : 'pending', intervalSeconds: poll.interval };

  const { id, userId } = poll;
  if (!userId) fail('internal_error');
  return ctx.db.tx(async (tx) => {
    const [user] = await tx.query<{ status: string; handle: string }>(
      'SELECT status,handle FROM users WHERE id=$1 FOR UPDATE',
      [userId],
    );
    if (user?.status !== 'active' || isReviewOnlyHandle(ctx, user.handle)) {
      await tx.query(
        `UPDATE device_auth_requests SET status='denied',granted_scopes=NULL
         WHERE id=$1 AND user_id=$2 AND status='approved'`,
        [id, userId],
      );
      return { status: 'denied' };
    }
    // Approval reserved a slot. Recheck ownership, expiry and single-use state under the lock.
    const [approved] = await tx.query<{ client: ClientInfo; scopes: Scopes }>(
      `SELECT client_info AS client,granted_scopes AS scopes FROM device_auth_requests
       WHERE id=$1 AND user_id=$2 AND status='approved' AND expires_at>now() FOR UPDATE`,
      [id, userId],
    );
    if (!approved) return { status: 'expired' };
    const { client, scopes } = approved;
    const { token, accessToken } = await issueToken(
      tx,
      req,
      userId,
      {
        name: client.name + ' · ' + osNames[client.os],
        scopes,
        expiresInDays: deviceTokenDays,
      },
      { requestId: id, client },
    );
    return {
      status: 'approved',
      token,
      tokenId: accessToken.id,
      scopes,
      expiresAt: accessToken.expiresAt,
    };
  });
}

export async function listTokens(db: Sql, userId: string, page: z.infer<typeof tokensQuerySchema>) {
  const list = await recent<TokenRow>(
    db,
    `SELECT ${tokenFields} FROM personal_access_tokens WHERE user_id=$1`,
    [userId],
    page,
    'created_at',
    'id',
  );
  const [{ count }] = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count ${activeTokens}`,
    [userId],
  );
  return { ...list, activeCount: count, activeLimit: maxActiveTokens };
}

export async function revokeToken(
  ctx: Context,
  req: FastifyRequest,
  userId: string,
  tokenId: string,
  reason: 'user' | 'logout',
) {
  return ctx.db.tx(async (tx) => {
    await lockUser(tx, userId);
    const [revoked] = await tx.query(
      `UPDATE personal_access_tokens SET revoked_at=now(),revoked_reason=$3
       WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`,
      [tokenId, userId, reason],
    );
    if (!revoked) fail(reason === 'logout' ? 'token_invalid' : 'not_found');
    await audit(tx, userId, req, 'token.revoke', 'token', tokenId, { reason });
    return { ok: true };
  });
}

export async function whoami(ctx: Context, userId: string, tokenId: string) {
  const { db } = ctx;
  const [row] = await db.query<
    {
      handle: string;
      displayName: string;
    } & Pick<TokenRow, 'id' | 'name' | 'kind' | 'tokenPrefix' | 'scopes' | 'expiresAt'>
  >(
    `SELECT u.handle,u.display_name AS "displayName",t.id,t.name,t.kind,t.token_prefix AS "tokenPrefix",
       t.scopes,t.expires_at AS "expiresAt"
     FROM personal_access_tokens t JOIN users u ON u.id=t.user_id
     WHERE t.user_id=$1 AND t.id=$2`,
    [userId, tokenId],
  );
  if (!row) fail('token_invalid');
  const { handle, displayName, ...token } = row;
  const { totalPoints, bySemester } = await totals(db, userId);
  const semester = semesterKey(new Date());
  const semesterPoints = bySemester.find((entry) => entry.semester === semester)?.points ?? 0;
  const isReviewOnly = isReviewOnlyHandle(ctx, handle);
  return {
    user: { handle, displayName, isReviewOnly, totalPoints, semester, semesterPoints },
    token,
  };
}
