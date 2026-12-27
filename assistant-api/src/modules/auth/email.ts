import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { emailRequestSchema, emailVerifyRequestSchema, ROUTES } from '@scswiki/shared';
import type { Context } from '../../context';
import { checkOrigin } from '../../http/csrf';
import { fail } from '../../http/errors';
import { guard, limit } from '../../http/guards';
import { PREAUTH } from '../../http/session';
import { hmac, sha256, safeEqual } from '../../lib/hmac';
import { afterResponse } from '../../lib/mailer';
import { buildOtpEmail } from './otp-email';
import { iso, preauth } from './repo';
import { applyResolution, link, lockEmail, login, type Proof } from './service';

type Challenge = {
  id: string;
  email_normalized: string;
  binding_hash: string;
  purpose: 'login' | 'link_email' | 'step_up';
  user_id: string | null;
  code_hmac: string;
  status: string;
  expired: boolean;
  attempts: number;
  max_attempts: number;
};

export function registerEmail(app: FastifyInstance, ctx: Context) {
  app.post(ROUTES.authEmailRequest, async (req, reply) => {
    checkOrigin(ctx, req);
    const { purpose, email: requested } = emailRequestSchema.parse(req.body);
    const session =
      purpose === 'login' ? null : await guard(ctx, req, 'user', purpose === 'link_email');
    await limit(ctx, 'email-request-ip', req.ip, 30, 3600);
    await limit(ctx, 'email-request-global', 'all', 300, 3600);
    if (!ctx.env.smtpUrl || !ctx.env.mailFrom) fail('not_configured');
    const email =
      purpose === 'step_up'
        ? (
            await ctx.db.query<{ email_normalized: string }>(
              `SELECT email_normalized FROM user_identities
        WHERE user_id=$1 AND provider='email' AND email_verified_at IS NOT NULL
        ORDER BY last_used_at DESC NULLS LAST,linked_at,id LIMIT 1`,
              [session!.userId],
            )
          )[0]?.email_normalized
        : requested;
    if (!email) fail('no_email_identity');
    const binding = preauth(req, reply);
    const ipHash = hmac(ctx.env.piiHmacKey, req.ip);
    const result = await ctx.db.tx(async (tx) => {
      await lockEmail(tx, email);
      const dummy = { challengeId: randomUUID(), expiresInSeconds: 600, resendAfterSeconds: 60 };
      const [last] = await tx.query<Challenge & { remaining: number; resend: number }>(
        `SELECT *,
        ceil(extract(epoch from expires_at-now()))::int AS remaining,
        ceil(extract(epoch from created_at+interval '60 seconds'-now()))::int AS resend
        FROM email_otps WHERE email_normalized=$1 AND created_at>now()-interval '60 seconds'
        ORDER BY created_at DESC LIMIT 1`,
        [email],
      );
      if (last) {
        const own =
          last.status === 'pending' &&
          last.remaining > 0 &&
          last.purpose === purpose &&
          last.user_id === (session?.userId ?? null) &&
          safeEqual(last.binding_hash, binding);
        return {
          response: own
            ? {
                challengeId: last.id,
                expiresInSeconds: last.remaining,
                resendAfterSeconds: last.resend,
              }
            : dummy,
        };
      }
      // Count sent codes, not clicks. Serialize against concurrent sends for the
      // same address. Email-specific exhaustion is indistinguishable from success.
      const [quota] = await tx.query<{ limited: boolean }>(
        `SELECT count(*)>=20
        OR count(*) FILTER(WHERE request_ip_hash=$2)>=10
        OR count(*) FILTER(WHERE request_ip_hash=$2 AND created_at>now()-interval '1 hour')>=5 AS limited
        FROM email_otps WHERE email_normalized=$1 AND created_at>now()-interval '1 day'`,
        [email, ipHash],
      );
      if (quota.limited) return { response: dummy };
      await tx.query(
        `UPDATE email_otps SET status='superseded'
        WHERE email_normalized=$1 AND purpose=$2 AND status='pending'`,
        [email, purpose],
      );
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const digest = hmac(ctx.env.otpPepper, [dummy.challengeId, purpose, email, code].join(':'));
      await tx.query(
        `INSERT INTO email_otps
        (id,email_normalized,purpose,user_id,code_hmac,binding_hash,request_ip_hash,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '10 minutes')`,
        [dummy.challengeId, email, purpose, session?.userId ?? null, digest, binding, ipHash],
      );
      return { response: dummy, code };
    });
    if (result.code)
      afterResponse(
        reply,
        ctx.env,
        buildOtpEmail({
          to: email,
          code: result.code,
          purpose,
          expiresMinutes: 10,
          siteOrigin: ctx.env.siteOrigin,
        }),
      );
    return reply.code(202).send(result.response);
  });

  app.post(ROUTES.authEmailVerify, async (req, reply) => {
    checkOrigin(ctx, req);
    await limit(ctx, 'email-verify-ip', req.ip, 60, 3600);
    const { challengeId, code } = emailVerifyRequestSchema.parse(req.body);
    const binding = sha256(req.cookies[PREAUTH] ?? '');
    const [hint] = await ctx.db.query<Challenge>(
      `SELECT email_normalized,binding_hash,purpose,user_id
      FROM email_otps WHERE id=$1 AND status='pending' AND expires_at>now()`,
      [challengeId],
    );
    if (!hint) fail('otp_invalid');
    const session =
      hint.purpose !== 'login' && safeEqual(hint.binding_hash, binding)
        ? await guard(ctx, req, 'user', hint.purpose === 'link_email')
        : null;
    const proof: Proof = {
      provider: 'email',
      email: hint.email_normalized,
      subject: hint.email_normalized,
      verified: true,
      displayName: null,
      authoritative: true,
    };
    const result = await ctx.db.tx(async (tx) => {
      await lockEmail(tx, hint.email_normalized);
      const [row] = await tx.query<Challenge>(
        `SELECT *,expires_at<=now() AS expired
        FROM email_otps WHERE id=$1 FOR UPDATE`,
        [challengeId],
      );
      if (!row || row.status !== 'pending' || row.attempts >= row.max_attempts) return null;
      if (row.expired) {
        await tx.query("UPDATE email_otps SET status='expired' WHERE id=$1", [challengeId]);
        return null;
      }
      const actual = hmac(
        ctx.env.otpPepper,
        [challengeId, row.purpose, row.email_normalized, code].join(':'),
      );
      if (
        !safeEqual(row.code_hmac, actual) ||
        !safeEqual(row.binding_hash, binding) ||
        (row.purpose !== 'login' && row.user_id !== session?.userId)
      ) {
        // Throwing here would roll back the failed attempt.
        await tx.query(
          `UPDATE email_otps SET attempts=attempts+1,
          status=CASE WHEN attempts+1>=max_attempts THEN 'locked'::otp_status ELSE status END WHERE id=$1`,
          [challengeId],
        );
        return null;
      }
      await tx.query("UPDATE email_otps SET status='consumed',consumed_at=now() WHERE id=$1", [
        challengeId,
      ]);
      if (row.purpose === 'login') return login(tx, ctx, proof, req);
      if (row.purpose === 'link_email') return link(tx, ctx, proof, req, session!.userId);
      const [updated] = await tx.query<{ authenticated_at: Date }>(
        `UPDATE sessions s SET authenticated_at=now()
        WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND idle_expires_at>now() AND expires_at>now()
        AND EXISTS(SELECT 1 FROM user_identities i WHERE i.user_id=s.user_id AND i.provider='email' AND i.email_normalized=$3)
        RETURNING authenticated_at`,
        [session!.sessionId, session!.userId, row.email_normalized],
      );
      return updated
        ? { status: 'step_up' as const, authenticatedAt: iso(updated.authenticated_at) }
        : null;
    });
    if (!result) fail('otp_invalid');
    if (result.status === 'step_up') return { authenticatedAt: result.authenticatedAt };
    applyResolution(ctx, req, reply, proof, result);
    switch (result.status) {
      case 'account_suspended':
        fail('account_suspended');
      case 'identity_in_use':
      case 'merge_available':
        fail('identity_in_use', undefined, { mergeAvailable: result.status === 'merge_available' });
      case 'link_required':
        fail('link_required', undefined, { providers: result.providers });
      case 'linked':
        return { identity: result.identity };
      case 'ok':
        return {
          ...result.session,
          isNewUser: result.isNewUser,
          linkedProvider: result.linkedProvider,
        };
    }
  });
}
