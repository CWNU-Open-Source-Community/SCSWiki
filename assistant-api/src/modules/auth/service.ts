import { randomInt } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Identity, SessionUser } from '@scswiki/shared';
import type { Sql } from '../../db/client';
import type { Context } from '../../context';
import { fail } from '../../http/errors';
import { PREAUTH, SESSION, TICKET, setCookie, clearCookie } from '../../http/session';
import { sha256 } from '../../lib/hmac';
import { afterResponse } from '../../lib/mailer';
import { claimMatches } from './claims';
import { audit, getIdentity, lockUser, newSession, randomToken } from './repo';

export type Proof = {
  provider: Identity['provider'];
  subject: string;
  email: string | null;
  verified: boolean;
  displayName: string | null;
  authoritative: boolean;
  emailHashes?: string[];
};
type Ticket = {
  id: string;
  provider: Identity['provider'];
  provider_subject: string;
  email_normalized: string | null;
  email_verified: boolean;
  display_name: string | null;
  source_user_id: string | null;
  target_user_id: string | null;
};

export async function lockEmail(tx: Sql, email: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('email:' || $1, 0))", [email]);
}
async function lockProof(tx: Sql, proof: Proof) {
  if (proof.verified && proof.email) await lockEmail(tx, proof.email);
  // A provider may return a different primary address on a later login.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    'subject:' + proof.provider + ':' + proof.subject,
  ]);
}

async function owner(tx: Sql, proof: Proof) {
  const [row] = await tx.query<{ id: string; user_id: string; status: string }>(
    `SELECT i.id,u.id AS user_id,u.status
    FROM user_identities i JOIN users u ON u.id=scs_effective_user(i.user_id)
    WHERE i.provider=$1 AND i.provider_subject=$2 FOR UPDATE OF u`,
    [proof.provider, proof.subject],
  );
  return row;
}

async function attach(tx: Sql, ctx: Context, proof: Proof, userId: string, used: boolean) {
  const [{ id }] = await tx.query<{ id: string }>(
    `INSERT INTO user_identities
      (user_id,provider,provider_subject,email_normalized,email_verified_at,display_name,last_used_at)
      VALUES($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() END,$6,CASE WHEN $7::boolean THEN now() END)
      RETURNING id`,
    [userId, proof.provider, proof.subject, proof.email, proof.verified, proof.displayName, used],
  );
  await claimMatches(tx, ctx, userId, proof.emailHashes);
  return id;
}

async function newAccount(tx: Sql, ctx: Context, proof: Proof) {
  for (let i = 0; i < 5; i++) {
    const handle = 'u-' + Array.from({ length: 8 }, () => randomInt(36).toString(36)).join('');
    const [user] = await tx.query<{ id: string }>(
      "INSERT INTO users(handle,display_name) VALUES($1,'同学') ON CONFLICT(handle) DO NOTHING RETURNING id",
      [handle],
    );
    if (user) {
      await attach(tx, ctx, proof, user.id, true);
      return user.id;
    }
  }
  fail('internal_error');
}

async function issueTicket(
  tx: Sql,
  req: FastifyRequest,
  proof: Proof,
  source?: string,
  target?: string,
) {
  const token = randomToken();
  const binding = req.cookies[PREAUTH];
  if (!binding) fail('ticket_expired');
  await tx.query(
    `INSERT INTO identity_tickets
    (kind,ticket_hash,binding_hash,provider,provider_subject,email_normalized,email_verified,display_name,
     source_user_id,target_user_id,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '10 minutes')`,
    [
      source ? 'merge' : 'link_after_login',
      sha256(token),
      sha256(binding),
      proof.provider,
      proof.subject,
      proof.email,
      proof.verified,
      proof.displayName,
      source ?? null,
      target ?? null,
    ],
  );
  return token;
}

export async function readTicket(
  tx: Sql,
  req: FastifyRequest,
  kind: 'merge' | 'link_after_login',
  lock = false,
) {
  const ticket = req.cookies[TICKET],
    binding = req.cookies[PREAUTH];
  if (!ticket || !binding) fail('ticket_expired');
  const [row] = await tx.query<Ticket>(
    `SELECT * FROM identity_tickets
    WHERE ticket_hash=$1 AND binding_hash=$2 AND kind=$3 AND consumed_at IS NULL AND expires_at>now()
    ${lock ? 'FOR UPDATE' : ''}`,
    [sha256(ticket), sha256(binding), kind],
  );
  if (!row) fail('ticket_expired');
  return row;
}

async function matchingUsers(tx: Sql, email: string) {
  return tx.query<{
    id: string;
    status: string;
    role: SessionUser['role'];
    fresh: boolean;
    providers: Identity['provider'][];
  }>(
    `SELECT u.id,u.status,u.role,
      EXISTS(SELECT 1 FROM user_identities i WHERE i.user_id=u.id AND i.email_normalized=$1
        AND i.email_verified_at>=now()-interval '180 days') AS fresh,
      ARRAY(SELECT DISTINCT i.provider::text FROM user_identities i WHERE i.user_id=u.id) AS providers
     FROM users u WHERE u.status IN ('active','suspended')
      AND EXISTS(SELECT 1 FROM user_identities i WHERE i.user_id=u.id AND i.email_normalized=$1 AND i.email_verified_at IS NOT NULL)
     ORDER BY u.id FOR UPDATE OF u`,
    [email],
  );
}

const method = (proof: Proof) => (proof.provider === 'email' ? 'email_otp' : proof.provider);

export async function login(tx: Sql, ctx: Context, proof: Proof, req: FastifyRequest) {
  await lockProof(tx, proof);
  const existing = await owner(tx, proof);
  let userId: string;
  let isNewUser = false;
  let linkedProvider: Identity['provider'] | null = null;
  if (existing) {
    if (existing.status !== 'active') return { status: 'account_suspended' as const };
    userId = existing.user_id;
    await tx.query(
      `UPDATE user_identities SET last_used_at=now(),email_normalized=$2,
      email_verified_at=CASE WHEN $3::boolean THEN now() END,display_name=$4 WHERE id=$1`,
      [existing.id, proof.email, proof.verified, proof.displayName],
    );
    if (proof.provider === 'github') await claimMatches(tx, ctx, userId, proof.emailHashes);
  } else {
    const matches = proof.verified && proof.email ? await matchingUsers(tx, proof.email) : [];
    if (matches.some((m) => m.status === 'suspended'))
      return { status: 'account_suspended' as const };
    if (matches.length === 0) {
      userId = await newAccount(tx, ctx, proof);
      isNewUser = true;
    } else if (
      matches.length === 1 &&
      matches[0].role === 'student' &&
      matches[0].fresh &&
      proof.authoritative
    ) {
      userId = matches[0].id;
      linkedProvider = matches[0].providers[0];
      const id = await attach(tx, ctx, proof, userId, true);
      await audit(tx, userId, req, 'identity.auto_linked', 'identity', id, {
        provider: proof.provider,
      });
    } else {
      const ticket = await issueTicket(tx, req, proof);
      const providers = [...new Set(matches.flatMap((m) => m.providers))];
      return { status: 'link_required' as const, ticket, providers };
    }
  }
  return {
    status: 'ok' as const,
    ...(await newSession(tx, ctx, req, userId, method(proof))),
    isNewUser,
    linkedProvider,
  };
}

export async function link(
  tx: Sql,
  ctx: Context,
  proof: Proof,
  req: FastifyRequest,
  userId: string,
) {
  await lockProof(tx, proof);
  await lockUser(tx, userId);
  const existing = await owner(tx, proof);
  if (existing) {
    if (existing.user_id === userId) return { status: 'identity_in_use' as const };
    return {
      status: 'merge_available' as const,
      ticket: await issueTicket(tx, req, proof, existing.user_id, userId),
    };
  }
  const id = await attach(tx, ctx, proof, userId, false);
  await audit(tx, userId, req, 'identity.linked', 'identity', id, { provider: proof.provider });
  const others = await tx.query<{ address: string }>(
    `SELECT DISTINCT email_normalized AS address FROM user_identities
    WHERE user_id=$1 AND id<>$2 AND email_verified_at IS NOT NULL AND email_normalized IS NOT NULL`,
    [userId, id],
  );
  return { status: 'linked' as const, identity: await getIdentity(tx, userId, id), others };
}

type Resolution = Awaited<ReturnType<typeof login> | ReturnType<typeof link>>;
export function applyResolution(
  ctx: Context,
  req: FastifyRequest,
  reply: FastifyReply,
  proof: Proof,
  result: Resolution,
) {
  function notice(to: string) {
    afterResponse(reply, ctx.env, {
      to,
      subject: 'SCSWiki 账号绑定提醒',
      text: `你的 SCSWiki 账号新增了一种登录方式：${proof.provider}。如果不是你本人操作，请登录后在「账号绑定」中移除。`,
    });
  }
  if (result.status === 'ok') {
    setCookie(reply, SESSION, result.token, 30 * 86400);
    if (result.linkedProvider && proof.email) notice(proof.email);
  } else if (result.status === 'link_required' || result.status === 'merge_available') {
    setCookie(reply, PREAUTH, req.cookies[PREAUTH]!, 900);
    setCookie(reply, TICKET, result.ticket, 600);
  } else if (result.status === 'linked') {
    for (const { address } of result.others) notice(address);
  }
}

export async function finishTicket(
  ctx: Context,
  req: FastifyRequest,
  reply: FastifyReply,
  userId?: string,
) {
  const result = await ctx.db.tx(async (tx) => {
    const ticket = await readTicket(tx, req, 'link_after_login');
    const proof: Proof = {
      provider: ticket.provider,
      subject: ticket.provider_subject,
      email: ticket.email_normalized,
      verified: ticket.email_verified,
      displayName: ticket.display_name,
      authoritative: false,
    };
    await lockProof(tx, proof);
    if (userId) await lockUser(tx, userId);
    await readTicket(tx, req, 'link_after_login', true);
    await tx.query('UPDATE identity_tickets SET consumed_at=now() WHERE id=$1', [ticket.id]);
    if (await owner(tx, proof)) fail('identity_in_use', undefined, { mergeAvailable: false });
    if (userId) {
      const match = await tx.query(
        `SELECT 1 FROM user_identities WHERE user_id=$1 AND email_normalized=$2
        AND email_verified_at IS NOT NULL`,
        [userId, proof.email],
      );
      if (!match.length) fail('email_mismatch');
      const id = await attach(tx, ctx, proof, userId, false);
      await audit(tx, userId, req, 'identity.link_confirmed', 'identity', id, {
        provider: proof.provider,
      });
      return { identity: await getIdentity(tx, userId, id) };
    }
    const id = await newAccount(tx, ctx, proof);
    await audit(tx, id, req, 'identity.link_declined', 'user', id, { provider: proof.provider });
    return newSession(tx, ctx, req, id, method(proof));
  });
  clearCookie(reply, TICKET);
  if ('token' in result) {
    setCookie(reply, SESSION, result.token, 30 * 86400);
    return result.session;
  }
  return result;
}
