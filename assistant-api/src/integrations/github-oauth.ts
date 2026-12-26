import { emailSchema, ROUTES } from '@scswiki/shared';
import { z } from 'zod';
import type { Env } from '../env';
import { hmac } from '../lib/hmac';
import type { Proof } from '../modules/auth/service';
import { oauthJson } from './oauth-http';

const profileSchema = z.object({
  id: z.number().int().positive().safe(),
  login: z.string().min(1).max(80),
});
const emailsSchema = z.array(
  z.object({
    email: z.string(),
    primary: z.boolean(),
    verified: z.boolean(),
  }),
);

export async function exchangeGithub(env: Env, code: string, verifier: string): Promise<Proof> {
  const token = z.object({ access_token: z.string().min(1) }).parse(
    await oauthJson('https://github.com/login/oauth/access_token', {
      method: 'POST',
      proxy: env.oauthHttpProxy,
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: env.githubOauthClientId!,
        client_secret: env.githubOauthClientSecret!,
        code,
        code_verifier: verifier,
        redirect_uri: env.apiOrigin + ROUTES.authOauthCallback('github'),
      }),
    }),
  );
  const options = {
    proxy: env.oauthHttpProxy,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token.access_token,
      'User-Agent': 'SCSWiki',
    },
  };
  const profile = profileSchema.parse(await oauthJson('https://api.github.com/user', options));
  let primary: string | null = null;
  const emailHashes: string[] = [];
  for (let page = 1; ; page++) {
    const rows = emailsSchema.parse(
      await oauthJson(`https://api.github.com/user/emails?per_page=100&page=${page}`, options),
    );
    for (const row of rows) {
      if (!row.verified) continue;
      const parsed = emailSchema.safeParse(row.email);
      if (!parsed.success) continue;
      emailHashes.push(hmac(env.piiHmacKey, parsed.data));
      if (row.primary) primary = parsed.data;
    }
    if (rows.length < 100) break;
    if (page >= 10) throw new Error('Too many GitHub addresses');
  }
  return {
    provider: 'github',
    subject: String(profile.id),
    displayName: profile.login,
    email: primary,
    verified: primary !== null,
    authoritative: true,
    emailHashes,
  };
}
