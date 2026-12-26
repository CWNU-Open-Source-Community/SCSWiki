import { randomUUID } from 'node:crypto';
import {
  oauthProviderSchema,
  oauthStartRequestSchema,
  ROUTES,
  type OauthReturnCode,
} from '@scswiki/shared';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../../context';
import { checkOrigin } from '../../http/csrf';
import { ApiError, fail } from '../../http/errors';
import { guard, limit } from '../../http/guards';
import { PREAUTH, readSession } from '../../http/session';
import { exchangeGithub } from '../../integrations/github-oauth';
import { exchangeGoogle } from '../../integrations/google-oauth';
import { ProviderUnreachable } from '../../integrations/oauth-http';
import { open, seal } from '../../lib/crypto-box';
import { sha256, safeEqual } from '../../lib/hmac';
import { preauth, randomToken } from './repo';
import { applyResolution, link, login } from './service';

type Provider = z.infer<typeof oauthProviderSchema>;
type State = {
  id: string;
  provider: Provider;
  intent: 'login' | 'link';
  user_id: string | null;
  session_id: string | null;
  binding_hash: string;
  code_verifier_enc: string;
  nonce: string | null;
  return_to: string;
};

function configured(ctx: Context, provider: Provider) {
  return provider === 'github'
    ? !!(ctx.env.githubOauthClientId && ctx.env.githubOauthClientSecret)
    : !!(ctx.env.googleOauthClientId && ctx.env.googleOauthClientSecret);
}

export function registerOauth(app: FastifyInstance, ctx: Context) {
  const params = z.object({ provider: oauthProviderSchema });
  app.get(ROUTES.authProviders, async (req) => {
    await limit(ctx, 'providers', req.ip, 60, 60);
    return {
      items: [
        { id: 'email', label: '邮箱验证码', available: !!(ctx.env.smtpUrl && ctx.env.mailFrom) },
        { id: 'github', label: 'GitHub', available: configured(ctx, 'github') },
        { id: 'google', label: 'Google', available: configured(ctx, 'google') },
      ],
    };
  });
  app.post(ROUTES.authOauthStart(':provider'), async (req, reply) => {
    checkOrigin(ctx, req);
    const { provider } = params.parse(req.params);
    const { intent, returnTo } = oauthStartRequestSchema.parse(req.body);
    const session = intent === 'link' ? await guard(ctx, req, 'user', true) : null;
    await limit(ctx, 'oauth-start', req.ip, 20, 3600);
    if (!configured(ctx, provider)) fail('provider_not_configured');
    const id = randomUUID(),
      state = randomToken(),
      verifier = randomToken();
    const github = provider === 'github';
    const nonce = github ? null : randomToken();
    const encrypted = seal(ctx.env, verifier, `oauth_states:${id}:code_verifier_enc`);
    await ctx.db.query(
      `INSERT INTO oauth_states
      (id,state_hash,provider,intent,user_id,session_id,code_verifier_enc,nonce,return_to,binding_hash,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '15 minutes')`,
      [
        id,
        sha256(state),
        provider,
        intent,
        session?.userId ?? null,
        session?.sessionId ?? null,
        encrypted,
        nonce,
        returnTo ?? '/',
        preauth(req, reply),
      ],
    );
    const url = new URL(
      github
        ? 'https://github.com/login/oauth/authorize'
        : 'https://accounts.google.com/o/oauth2/v2/auth',
    );
    url.search = new URLSearchParams({
      client_id: (github ? ctx.env.githubOauthClientId : ctx.env.googleOauthClientId)!,
      redirect_uri: ctx.env.apiOrigin + ROUTES.authOauthCallback(provider),
      response_type: 'code',
      scope: github ? 'read:user user:email' : 'openid email profile',
      state,
      code_challenge_method: 'S256',
      code_challenge: Buffer.from(sha256(verifier), 'hex').toString('base64url'),
    }).toString();
    if (nonce) url.searchParams.set('nonce', nonce);
    return { authorizeUrl: url.href };
  });
  app.get(ROUTES.authOauthCallback(':provider'), async (req, reply) => {
    const dest = new URL('/account/return', ctx.env.siteOrigin);
    function redirect(
      status: 'ok' | 'error' | 'link_required' | 'merge_available',
      code?: OauthReturnCode,
    ) {
      dest.searchParams.set('status', status);
      if (code) dest.searchParams.set('code', code);
      return reply.redirect(dest.href, 302);
    }
    try {
      await limit(ctx, 'oauth-callback', req.ip, 60, 3600);
      const path = params.safeParse(req.params);
      const query = z
        .object({
          state: z.string().min(1).max(200),
          code: z.string().optional(),
          error: z.string().optional(),
        })
        .safeParse(req.query);
      if (!path.success || !query.success) return redirect('error', 'oauth_state_invalid');
      const { provider } = path.data;
      const [state] = await ctx.db.query<State>(
        `UPDATE oauth_states SET consumed_at=now()
        WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING *`,
        [sha256(query.data.state)],
      );
      if (
        !state ||
        state.provider !== provider ||
        !safeEqual(state.binding_hash, sha256(req.cookies[PREAUTH] ?? ''))
      ) {
        return redirect('error', 'oauth_state_invalid');
      }
      dest.searchParams.set('returnTo', state.return_to);
      if (state.intent === 'link') {
        const session = await readSession(ctx, req);
        if (
          !session ||
          session.sessionId !== state.session_id ||
          session.userId !== state.user_id
        ) {
          return redirect('error', 'oauth_state_invalid');
        }
      }
      if (query.data.error || !query.data.code) return redirect('error', 'oauth_denied');
      if (!configured(ctx, provider)) return redirect('error', 'oauth_exchange_failed');
      const verifier = open(
        ctx.env,
        state.code_verifier_enc,
        `oauth_states:${state.id}:code_verifier_enc`,
      );
      const proof =
        provider === 'github'
          ? await exchangeGithub(ctx.env, query.data.code, verifier)
          : await exchangeGoogle(ctx.env, query.data.code, verifier, state.nonce!);
      const result = await ctx.db.tx(async (tx) => {
        if (state.intent === 'login') return login(tx, ctx, proof, req);
        const current = await tx.query(
          `SELECT s.id FROM users u JOIN sessions s ON s.user_id=u.id
          WHERE u.id=$1 AND s.id=$2 AND u.status='active' AND s.revoked_at IS NULL
          AND s.idle_expires_at>now() AND s.expires_at>now() FOR UPDATE OF u,s`,
          [state.user_id, state.session_id],
        );
        if (!current.length) return null;
        return link(tx, ctx, proof, req, state.user_id!);
      });
      if (!result) return redirect('error', 'oauth_state_invalid');
      applyResolution(ctx, req, reply, proof, result);
      switch (result.status) {
        case 'ok':
          if (result.linkedProvider) dest.searchParams.set('linked', '1');
          return redirect('ok');
        case 'linked':
          return redirect('ok');
        case 'link_required':
        case 'merge_available':
          return redirect(result.status);
        default:
          return redirect('error', result.status);
      }
    } catch (error) {
      if (error instanceof ProviderUnreachable)
        return redirect('error', 'oauth_provider_unreachable');
      if (error instanceof ApiError && error.code === 'account_suspended')
        return redirect('error', 'account_suspended');
      return redirect('error', 'oauth_exchange_failed');
    }
  });
}
