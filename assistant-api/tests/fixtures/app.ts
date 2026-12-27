import { randomBytes, randomUUID } from 'node:crypto';
import { MATERIAL_CDN_ORIGIN, type SessionUser } from '@scswiki/shared';
import { createContext, type AppDeps, type Context } from '../../src/context';
import { readEnv } from '../../src/env';
import { csrfToken } from '../../src/http/csrf';
import { SESSION } from '../../src/http/session';
import { sha256 } from '../../src/lib/hmac';
import { testDatabase } from './database';

export function testEnv(overrides: NodeJS.ProcessEnv = {}) {
  return readEnv({
    SCS_DATABASE_URL: 'postgres://localhost/test',
    SCS_OTP_PEPPER: randomBytes(32).toString('hex'),
    SCS_CSRF_SECRET: randomBytes(32).toString('hex'),
    SCS_PII_HMAC_KEY: randomBytes(32).toString('hex'),
    SCS_SECRET_KEYS: 'test:' + randomBytes(32).toString('base64'),
    SCS_STORAGE_PUBLIC_BASE_URL: MATERIAL_CDN_ORIGIN,
    SCS_CONTENT_REPO_DIR: process.cwd(),
    ...overrides,
  });
}
export async function testContext(overrides: AppDeps = {}): Promise<Context> {
  return createContext({
    ...overrides,
    env: overrides.env ?? testEnv(),
    db: overrides.db ?? (await testDatabase()),
  });
}
export async function testUser(ctx: Context, role: SessionUser['role'] = 'student') {
  const id = randomUUID(),
    sessionId = randomUUID(),
    token = randomBytes(32).toString('base64url');
  await ctx.db.query('INSERT INTO users(id,handle,display_name,role) VALUES($1,$2,$3,$4)', [
    id,
    'u-' + id.slice(0, 8),
    '测试同学',
    role,
  ]);
  await ctx.db.query(
    `INSERT INTO sessions(id,user_id,token_hash,auth_method,idle_expires_at,expires_at)
    VALUES($1,$2,$3,'email_otp',now()+interval '14 days',now()+interval '30 days')`,
    [sessionId, id, sha256(token)],
  );
  const headers: Record<string, string> = {
    origin: ctx.env.siteOrigin,
    cookie: SESSION + '=' + token,
    'x-csrf-token': csrfToken(ctx, sessionId),
  };
  return { id, sessionId, headers };
}
