import { emailSchema, ROUTES } from '@scswiki/shared';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Env } from '../env';
import type { Proof } from '../modules/auth/service';
import { oauthJson } from './oauth-http';

type Keys = ReturnType<typeof createLocalJWKSet>;
const cache = new WeakMap<Env, { expires: number; keys: Promise<Keys> }>();

async function loadKeys(env: Env) {
  const data = await oauthJson('https://www.googleapis.com/oauth2/v3/certs', {
    proxy: env.oauthHttpProxy,
  });
  const jwks = z
    .object({
      keys: z
        .array(
          z
            .object({ kty: z.literal('RSA'), n: z.string(), e: z.string(), kid: z.string() })
            .passthrough(),
        )
        .min(1),
    })
    .parse(data);
  return createLocalJWKSet(jwks);
}
function keys(env: Env) {
  const cached = cache.get(env);
  if (cached && cached.expires > Date.now()) return cached.keys;
  const result = loadKeys(env).catch((e: unknown) => {
    cache.delete(env);
    throw e;
  });
  cache.set(env, { keys: result, expires: Date.now() + 3_600_000 });
  return result;
}

export async function exchangeGoogle(
  env: Env,
  code: string,
  verifier: string,
  nonce: string,
): Promise<Proof> {
  const token = z.object({ id_token: z.string().min(1) }).parse(
    await oauthJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      proxy: env.oauthHttpProxy,
      body: new URLSearchParams({
        client_id: env.googleOauthClientId!,
        client_secret: env.googleOauthClientSecret!,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: env.apiOrigin + ROUTES.authOauthCallback('google'),
      }),
    }),
  );
  const { payload } = await jwtVerify(token.id_token, await keys(env), {
    issuer: ['accounts.google.com', 'https://accounts.google.com'],
    audience: env.googleOauthClientId,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'sub', 'nonce'],
  });
  if (
    payload.nonce !== nonce ||
    (payload.azp !== undefined && payload.azp !== env.googleOauthClientId)
  ) {
    throw new Error('Invalid OAuth assertion');
  }
  const email = emailSchema.safeParse(payload.email);
  const address = email.success ? email.data : null;
  return {
    provider: 'google',
    subject: z.string().min(1).max(255).parse(payload.sub),
    displayName: typeof payload.name === 'string' ? payload.name.slice(0, 80) : null,
    email: address,
    verified: address !== null && payload.email_verified === true,
    authoritative:
      !!address?.endsWith('@gmail.com') ||
      (typeof payload.hd === 'string' && payload.hd.length > 0),
  };
}
