import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionUser } from '@scswiki/shared';
import type { Context } from '../context';
import { sha256 } from '../lib/hmac';
import { fail } from './errors';

export const SESSION = '__Host-scs_session';
export const TICKET = '__Host-scs_ticket';
export const PREAUTH = '__Host-scs_preauth';
const options = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
export function setCookie(reply: FastifyReply, name: string, value: string, seconds: number) {
  reply.setCookie(name, value, { ...options, maxAge: seconds });
}
export function clearCookie(reply: FastifyReply, name: string) {
  reply.clearCookie(name, options);
}

export type Session = {
  userId: string;
  sessionId: string;
  handle: string;
  role: SessionUser['role'];
  authenticatedAt: Date;
};
export async function readSession(ctx: Context, req: FastifyRequest): Promise<Session | null> {
  if (req.bearer) return null;
  const token = req.cookies[SESSION];
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  const [row] = await ctx.db.query<Session & { status: string; touch: boolean }>(
    `
    SELECT s.user_id AS "userId",s.id AS "sessionId",u.role,u.handle,s.authenticated_at AS "authenticatedAt",u.status,
           s.last_seen_at<now()-interval '5 minutes' AS touch
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.idle_expires_at>now()`,
    [sha256(token)],
  );
  if (!row) return null;
  if (row.status === 'suspended') fail('account_suspended');
  if (row.status !== 'active') return null;
  if (row.touch)
    await ctx.db.query(
      `UPDATE sessions SET last_seen_at=now(),idle_expires_at=least(expires_at,now()+interval '14 days')
    WHERE id=$1 AND revoked_at IS NULL AND last_seen_at<now()-interval '5 minutes'`,
      [row.sessionId],
    );
  return {
    userId: row.userId,
    sessionId: row.sessionId,
    handle: row.handle,
    role: row.role,
    authenticatedAt: row.authenticatedAt,
  };
}
