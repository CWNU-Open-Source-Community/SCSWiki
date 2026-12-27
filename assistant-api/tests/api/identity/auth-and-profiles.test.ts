import { createHash, randomUUID } from 'node:crypto';
import {
  ROUTES,
  adminGitClaimsResponseSchema,
  adminUserResponseSchema,
  auditResponseSchema,
  authProvidersResponseSchema,
  botClientResponseSchema,
  botClientsResponseSchema,
  botGroupResponseSchema,
  botGroupsResponseSchema,
  contributionsResponseSchema,
  createBindCodeResponseSchema,
  createBotClientResponseSchema,
  createGitClaimResponseSchema,
  deleteAccountResponseSchema,
  deleteIdentityResponseSchema,
  deletePasswordResponseSchema,
  deleteQqBindingResponseSchema,
  emailLoginResponseSchema,
  emailRequestResponseSchema,
  emailVerifyResponseSchema,
  errorEnvelopeSchema,
  gitAuthorsResponseSchema,
  gitClaimDecisionResponseSchema,
  gitClaimsResponseSchema,
  identitiesResponseSchema,
  identityInUseDetailsSchema,
  identityResponseSchema,
  leaderboardResponseSchema,
  ledgerEntryResponseSchema,
  ledgerResponseSchema,
  linkConfirmResponseSchema,
  linkDeclineResponseSchema,
  linkRequiredDetailsSchema,
  logoutResponseSchema,
  mergeResponseSchema,
  notificationsResponseSchema,
  oauthReturnQuerySchema,
  oauthStartResponseSchema,
  pageContributorsResponseSchema,
  publicProfileResponseSchema,
  qqBindingsResponseSchema,
  readNotificationsResponseSchema,
  revokeSessionsResponseSchema,
  rotateBotSecretResponseSchema,
  sessionResponseSchema,
  sessionsResponseSchema,
  setPasswordResponseSchema,
  stepUpResponseSchema,
  submissionResponseSchema,
  systemResponseSchema,
  updateProfileResponseSchema,
  usersResponseSchema,
} from '@scswiki/shared';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

const sentMails: Array<{ to: string; subject: string; text: string; html?: string }> = [];

type OauthMockHandler = (
  url: string,
  init: { method?: string; body?: unknown; headers?: unknown; proxy?: string },
) => Promise<unknown>;

let currentOauthHandler: OauthMockHandler | null = null;

vi.mock('../../../src/lib/mailer', () => ({
  sendMail: vi.fn(
    async (_env: unknown, mail: { to: string; subject: string; text: string; html?: string }) => {
      sentMails.push(mail);
    },
  ),
  afterResponse: vi.fn(
    (
      _reply: unknown,
      _env: unknown,
      mail: { to: string; subject: string; text: string; html?: string },
    ) => {
      sentMails.push(mail);
    },
  ),
}));

vi.mock('../../../src/integrations/oauth-http', async () => {
  const actual = await vi.importActual<typeof import('../../../src/integrations/oauth-http')>(
    '../../../src/integrations/oauth-http',
  );
  return {
    ...actual,
    oauthJson: vi.fn(
      async (
        url: string,
        init: { method?: string; body?: unknown; headers?: unknown; proxy?: string },
      ) => {
        if (!currentOauthHandler) {
          throw new actual.ProviderUnreachable('No OAuth mock configured');
        }
        return currentOauthHandler(url, init);
      },
    ),
  };
});

import { buildApp } from '../../../src/app';
import { signature as botSignature } from '../../../src/bot/auth';
import { createContext, type Context } from '../../../src/context';
import type { Database } from '../../../src/db/client';
import { PREAUTH, SESSION, TICKET } from '../../../src/http/session';
import { ProviderUnreachable } from '../../../src/integrations/oauth-http';
import { seal } from '../../../src/lib/crypto-box';
import { hmac, sha256 } from '../../../src/lib/hmac';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

class CookieJar {
  private readonly store = new Map<string, string>();

  absorb(res: LightMyRequestResponse) {
    for (const c of res.cookies) {
      if (!c.value || c.maxAge === 0) {
        this.store.delete(c.name);
      } else {
        this.store.set(c.name, c.value);
      }
    }
  }

  get(name: string): string | undefined {
    return this.store.get(name);
  }

  set(name: string, value: string) {
    this.store.set(name, value);
  }

  delete(name: string) {
    this.store.delete(name);
  }

  header(): string {
    return [...this.store.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function extractOtpCode(to: string): string {
  for (let i = sentMails.length - 1; i >= 0; i--) {
    const mail = sentMails[i];
    if (mail.to === to) {
      const match = mail.text.match(/验证码是 (\d{6})/);
      if (match) return match[1];
    }
  }
  throw new Error(`No OTP email found for ${to}`);
}

describe('G5 + G12 identity, auth, OAuth PKCE, linking/merge rules, Git claims, profiles, leaderboard & admin', () => {
  let db: Database;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let ipCounter = 1;

  let googlePrivateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  let googlePublicJwk: JWK;

  function nextClientIp(): string {
    const a = Math.floor(ipCounter / 250) % 250;
    const b = (ipCounter++ % 250) + 1;
    return `198.51.${a}.${b}`;
  }

  function idem(prefix = 'idem') {
    return `${prefix}-${randomUUID()}`;
  }

  async function apiSuccess<T>(
    options: InjectOptions,
    schema: z.ZodType<T>,
    expectedStatus = 200,
    jar?: CookieJar,
  ): Promise<{ data: T; res: LightMyRequestResponse }> {
    const res = await app.inject(options);
    if (jar) jar.absorb(res);
    expect(res.statusCode, res.body).toBe(expectedStatus);
    return { data: schema.parse(res.json()), res };
  }

  async function apiError(
    options: InjectOptions,
    expectedStatus: number,
    expectedCode: string,
    jar?: CookieJar,
  ) {
    const res = await app.inject(options);
    if (jar) jar.absorb(res);
    expect(res.statusCode, res.body).toBe(expectedStatus);
    const parsed = errorEnvelopeSchema.parse(res.json());
    expect(parsed.error.code).toBe(expectedCode);
    return { error: parsed.error, res };
  }

  async function signGoogleIdToken(claims: {
    sub: string;
    email?: string;
    emailVerified?: boolean;
    name?: string;
    nonce: string;
    hd?: string;
  }) {
    return new SignJWT({
      ...(claims.email !== undefined ? { email: claims.email } : {}),
      ...(claims.emailVerified !== undefined ? { email_verified: claims.emailVerified } : {}),
      ...(claims.name !== undefined ? { name: claims.name } : {}),
      ...(claims.hd !== undefined ? { hd: claims.hd } : {}),
      nonce: claims.nonce,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'google-rsa-1' })
      .setIssuer('https://accounts.google.com')
      .setAudience('google-client-id')
      .setSubject(claims.sub)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(googlePrivateKey);
  }

  function parseReturnQuery(res: LightMyRequestResponse) {
    expect(res.statusCode).toBe(302);
    const location = res.headers.location;
    expect(typeof location).toBe('string');
    const url = new URL(location as string);
    expect(url.origin).toBe(ctx.env.siteOrigin);
    expect(url.pathname).toBe('/account/return');
    const rawQuery = Object.fromEntries(url.searchParams.entries());
    return oauthReturnQuerySchema.parse(rawQuery);
  }

  async function loginViaEmailOtp(email: string, existingJar?: CookieJar) {
    const jar = existingJar ?? new CookieJar();
    const ip = nextClientIp();
    const { data: reqData } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ip,
          ...(jar.header() ? { cookie: jar.header() } : {}),
        },
        payload: { purpose: 'login', email },
      },
      emailRequestResponseSchema,
      202,
      jar,
    );
    const code = extractOtpCode(email.toLowerCase());
    const { data: verifyData } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ip,
          cookie: jar.header(),
        },
        payload: { challengeId: reqData.challengeId, code },
      },
      emailLoginResponseSchema,
      200,
      jar,
    );
    return { jar, session: verifyData };
  }

  function authedHeaders(jar: CookieJar, csrf: string, ip = nextClientIp()) {
    return {
      origin: ctx.env.siteOrigin,
      cookie: jar.header(),
      'x-csrf-token': csrf,
      'x-forwarded-for': ip,
    };
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    googlePrivateKey = pair.privateKey;
    const exported = await exportJWK(pair.publicKey);
    googlePublicJwk = { ...exported, kid: 'google-rsa-1', alg: 'RS256', use: 'sig' };

    db = await testDatabase();
    const env = testEnv({
      SCS_SMTP_URL: 'smtp://127.0.0.1:2525',
      SCS_MAIL_FROM: 'SCSWiki <noreply@scswiki.com>',
      SCS_GITHUB_OAUTH_CLIENT_ID: 'gh-client-id',
      SCS_GITHUB_OAUTH_CLIENT_SECRET: 'gh-client-secret',
      SCS_GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
      SCS_GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
      SCS_LEGACY_CUTOFF_AT: '2026-12-26T00:00:00Z',
    });
    ctx = await createContext({ env, db });
    app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });
  }, 30000);

  beforeEach(() => {
    sentMails.length = 0;
    currentOauthHandler = null;
  });

  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  it('enforces CORS, zero CORS on machine routes, security headers, CSRF, Origin, RBAC and step-up guards', async () => {
    // Anonymous GET /auth/session never returns 401 and sets strict security headers
    const { data: anonSession, res: sessionRes } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.authSession,
        headers: { origin: 'http://localhost:5173', 'x-request-id': 'client-forged-id' },
      },
      sessionResponseSchema,
    );
    expect(anonSession).toEqual({
      authenticated: false,
      csrfToken: null,
      user: null,
      session: null,
    });
    expect(sessionRes.headers['x-request-id']).toBeTruthy();
    expect(sessionRes.headers['x-request-id']).not.toBe('client-forged-id');
    expect(sessionRes.headers['x-content-type-options']).toBe('nosniff');
    expect(sessionRes.headers['referrer-policy']).toBe('no-referrer');
    expect(sessionRes.headers['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(sessionRes.headers['cache-control']).toBe('no-store');
    expect(sessionRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(sessionRes.headers['access-control-allow-credentials']).toBe('true');
    expect(String(sessionRes.headers['access-control-expose-headers']).toLowerCase()).toContain(
      'retry-after',
    );
    expect(String(sessionRes.headers['access-control-expose-headers']).toLowerCase()).toContain(
      'x-request-id',
    );

    // CORS preflight OPTIONS on /api/v1/*
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: ROUTES.meProfile,
      headers: {
        origin: 'https://scswiki.com',
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'content-type,x-csrf-token',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://scswiki.com');
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');

    // Disallowed origin gets no CORS allow-origin header
    const badOriginGet = await app.inject({
      method: 'GET',
      url: ROUTES.authProviders,
      headers: { origin: 'https://attacker.example.com' },
    });
    expect(badOriginGet.headers['access-control-allow-origin']).toBeUndefined();

    // Machine routes (/api/v1/bot/** and /api/v1/webhooks/**) emit ZERO CORS headers
    for (const machineUrl of [
      `${ROUTES.botMaterials}?q=os&externalUserId=1001`,
      ROUTES.webhookGithub,
    ]) {
      const machineOpt = await app.inject({
        method: 'OPTIONS',
        url: machineUrl,
        headers: {
          origin: 'https://scswiki.com',
          'access-control-request-method': 'POST',
        },
      });
      expect(machineOpt.headers['access-control-allow-origin']).toBeUndefined();
      expect(machineOpt.headers['access-control-allow-credentials']).toBeUndefined();

      const machineCall = await app.inject({
        method: machineUrl === ROUTES.webhookGithub ? 'POST' : 'GET',
        url: machineUrl,
        headers: { origin: 'https://scswiki.com' },
        ...(machineUrl === ROUTES.webhookGithub ? { payload: {} } : {}),
      });
      expect(machineCall.headers['access-control-allow-origin']).toBeUndefined();
      expect(machineCall.headers['access-control-allow-credentials']).toBeUndefined();
    }

    // GET /auth/providers matches schema and reflects configured providers
    const { data: providers } = await apiSuccess(
      { method: 'GET', url: ROUTES.authProviders },
      authProvidersResponseSchema,
    );
    expect(providers.items).toEqual([
      { id: 'email', label: '邮箱验证码', available: true },
      { id: 'github', label: 'GitHub', available: true },
      { id: 'google', label: 'Google', available: true },
    ]);

    // Unconfigured provider check on separate app instance
    const partialApp = await buildApp({
      env: testEnv({}),
      db,
      assistant: ctx.assistant,
      overlay: ctx.overlay,
    });
    const partialProvRes = await partialApp.inject({ method: 'GET', url: ROUTES.authProviders });
    const partialProv = authProvidersResponseSchema.parse(partialProvRes.json());
    expect(partialProv.items.every((p) => p.available === false)).toBe(true);
    const unconfEmail = await partialApp.inject({
      method: 'POST',
      url: ROUTES.authEmailRequest,
      headers: { origin: 'https://scswiki.com' },
      payload: { purpose: 'login', email: 'nobody@stu.cwnu.edu.cn' },
    });
    expect(unconfEmail.statusCode).toBe(503);
    expect(errorEnvelopeSchema.parse(unconfEmail.json()).error.code).toBe('not_configured');
    const unconfOauth = await partialApp.inject({
      method: 'POST',
      url: ROUTES.authOauthStart('google'),
      headers: { origin: 'https://scswiki.com' },
      payload: { intent: 'login' },
    });
    expect(unconfOauth.statusCode).toBe(503);
    expect(errorEnvelopeSchema.parse(unconfOauth.json()).error.code).toBe(
      'provider_not_configured',
    );
    await partialApp.close();

    // Origin & CSRF checks
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        payload: { purpose: 'login', email: 'origin-check@stu.cwnu.edu.cn' },
      },
      403,
      'origin_not_allowed',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: { origin: 'https://evil.example.org' },
        payload: { purpose: 'login', email: 'origin-check@stu.cwnu.edu.cn' },
      },
      403,
      'origin_not_allowed',
    );

    const student = await testUser(ctx, 'student');
    const reviewer = await testUser(ctx, 'reviewer');
    const admin = await testUser(ctx, 'admin');

    // Missing and wrong X-CSRF-Token
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: { origin: ctx.env.siteOrigin, cookie: student.headers.cookie },
        payload: { bio: '测试简介' },
      },
      403,
      'csrf_failed',
    );
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: { ...student.headers, 'x-csrf-token': 'forged-csrf-token' },
        payload: { bio: '测试简介' },
      },
      403,
      'csrf_failed',
    );
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: { ...student.headers, origin: 'https://evil.example.org' },
        payload: { bio: '测试简介' },
      },
      403,
      'origin_not_allowed',
    );

    // RBAC: unauthenticated vs student vs reviewer vs admin
    await apiError({ method: 'GET', url: ROUTES.meNotifications }, 401, 'unauthenticated');
    await apiError(
      { method: 'GET', url: ROUTES.adminQueue, headers: student.headers },
      403,
      'forbidden',
    );
    await apiError(
      { method: 'GET', url: ROUTES.adminUsers, headers: student.headers },
      403,
      'forbidden',
    );
    await apiError(
      { method: 'GET', url: ROUTES.adminUsers, headers: reviewer.headers },
      403,
      'forbidden',
    );
    await apiError(
      { method: 'GET', url: ROUTES.adminBotClients, headers: reviewer.headers },
      403,
      'forbidden',
    );
    await apiSuccess(
      { method: 'GET', url: ROUTES.adminUsers, headers: admin.headers },
      usersResponseSchema,
    );

    // Step-up (> 10m old session -> 403 step_up_required)
    await db.query(
      "UPDATE sessions SET authenticated_at = now() - interval '11 minutes' WHERE id = $1",
      [student.sessionId],
    );
    await apiError(
      {
        method: 'PUT',
        url: ROUTES.authPassword,
        headers: student.headers,
        payload: { newPassword: 'StrongPassword#2026!' },
      },
      403,
      'step_up_required',
    );
    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.me,
        headers: student.headers,
        payload: { confirm: '注销账号' },
      },
      403,
      'step_up_required',
    );
  });

  it('handles Email OTP cooldown reuse vs foreign dummy, 5-attempt locking, wrong preauth, step_up, link_email & passwords', async () => {
    const email = 'otp-student@stu.cwnu.edu.cn';
    const browserA = new CookieJar();
    const browserB = new CookieJar();
    const ipA = nextClientIp();
    const ipB = nextClientIp();

    // 1. Request OTP in Browser A
    const { data: firstReq, res: firstRes } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': ipA },
        payload: { purpose: 'login', email },
      },
      emailRequestResponseSchema,
      202,
      browserA,
    );
    expect(browserA.get(PREAUTH)).toBeTruthy();
    const preauthCookieMeta = firstRes.cookies.find((c) => c.name === PREAUTH);
    expect(preauthCookieMeta?.httpOnly).toBe(true);
    expect(preauthCookieMeta?.secure).toBe(true);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0].text).toContain('如果不是你本人操作，请忽略本邮件');
    expect(sentMails[0].html).toContain('邮箱登录验证');
    const firstCode = extractOtpCode(email);
    expect(sentMails[0].html).toContain(`>${firstCode}</div>`);

    // 2. Same browser within 60s gets the EXACT same challengeId and sends no extra email
    const { data: sameBrowserReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ipA,
          cookie: browserA.header(),
        },
        payload: { purpose: 'login', email },
      },
      emailRequestResponseSchema,
      202,
      browserA,
    );
    expect(sameBrowserReq.challengeId).toBe(firstReq.challengeId);
    expect(sentMails).toHaveLength(1);

    // 3. Foreign browser within 60s gets a dummy unusable challengeId
    const { data: foreignBrowserReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': ipB },
        payload: { purpose: 'login', email },
      },
      emailRequestResponseSchema,
      202,
      browserB,
    );
    expect(foreignBrowserReq.challengeId).not.toBe(firstReq.challengeId);
    expect(sentMails).toHaveLength(1);

    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ipB,
          cookie: browserB.header(),
        },
        payload: { challengeId: foreignBrowserReq.challengeId, code: firstCode },
      },
      400,
      'otp_invalid',
    );

    // 4. Foreign browser trying to verify Browser A's real challengeId with correct code fails (wrong preauth cookie!)
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ipB,
          cookie: browserB.header(),
        },
        payload: { challengeId: firstReq.challengeId, code: firstCode },
      },
      400,
      'otp_invalid',
    );

    // 5. Remaining 4 wrong attempts lock the challenge (1 wrong preauth + 4 wrong codes = 5 attempts -> locked)
    const wrongCode = firstCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      await apiError(
        {
          method: 'POST',
          url: ROUTES.authEmailVerify,
          headers: {
            origin: ctx.env.siteOrigin,
            'x-forwarded-for': ipA,
            cookie: browserA.header(),
          },
          payload: { challengeId: firstReq.challengeId, code: wrongCode },
        },
        400,
        'otp_invalid',
      );
    }
    const [lockedRow] = await db.query<{ status: string; attempts: number }>(
      'SELECT status, attempts::int FROM email_otps WHERE id = $1',
      [firstReq.challengeId],
    );
    expect(lockedRow).toEqual({ status: 'locked', attempts: 5 });

    // 6th attempt with the actual right code still fails because status is locked
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          'x-forwarded-for': ipA,
          cookie: browserA.header(),
        },
        payload: { challengeId: firstReq.challengeId, code: firstCode },
      },
      400,
      'otp_invalid',
    );

    // 6. Backdate cooldown in DB and complete real OTP login
    await db.query(
      "UPDATE email_otps SET created_at = now() - interval '61 seconds' WHERE id = $1",
      [firstReq.challengeId],
    );
    const { jar: sessionJar1, session: loggedIn } = await loginViaEmailOtp(email, browserA);
    expect(loggedIn.isNewUser).toBe(true);
    expect(loggedIn.linkedProvider).toBeNull();
    expect(emailVerifyResponseSchema.parse(loggedIn)).toBeTruthy();
    expect(sessionJar1.get(SESSION)).toBeTruthy();
  });

  it('covers step_up, link_email, password lifecycle (weak, no_email_identity, session revocation), sessions & logout', async () => {
    const primaryEmail = 'pw-owner@stu.cwnu.edu.cn';
    const { jar: jar1, session: s1 } = await loginViaEmailOtp(primaryEmail);

    // Backdate OTP cooldown and open a second session on another device
    await db.query(
      "UPDATE email_otps SET created_at = now() - interval '65 seconds' WHERE email_normalized = $1",
      [primaryEmail],
    );
    const { jar: jar2, session: s2 } = await loginViaEmailOtp(primaryEmail);
    expect(s2.user.id).toBe(s1.user.id);
    expect(s2.session.id).not.toBe(s1.session.id);

    // Age session 1 past 10 minutes to test step_up OTP flow
    await db.query(
      "UPDATE sessions SET authenticated_at = now() - interval '15 minutes' WHERE id = $1",
      [s1.session.id],
    );
    await apiError(
      {
        method: 'PUT',
        url: ROUTES.authPassword,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { newPassword: 'ValidStr0ngPassword!2026' },
      },
      403,
      'step_up_required',
    );

    // Backdate OTP cooldown and perform step_up (no email parameter required)
    await db.query(
      "UPDATE email_otps SET created_at = now() - interval '65 seconds' WHERE email_normalized = $1",
      [primaryEmail],
    );
    const { data: stepReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { purpose: 'step_up' },
      },
      emailRequestResponseSchema,
      202,
      jar1,
    );
    const stepCode = extractOtpCode(primaryEmail);
    expect(sentMails.at(-1)?.html).toContain('安全操作验证');
    expect(sentMails.at(-1)?.html).toContain(`>${stepCode}</div>`);
    const { data: stepVerified } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { challengeId: stepReq.challengeId, code: stepCode },
      },
      stepUpResponseSchema,
      200,
      jar1,
    );
    expect(emailVerifyResponseSchema.parse(stepVerified)).toBeTruthy();

    // OAuth-only user without email identity gets 409 no_email_identity on step_up and PUT /auth/password
    const oauthOnlyUser = await testUser(ctx, 'student');
    await db.query(
      "INSERT INTO user_identities(user_id, provider, provider_subject, display_name) VALUES ($1, 'github', '9990001', 'octo-only')",
      [oauthOnlyUser.id],
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: oauthOnlyUser.headers,
        payload: { purpose: 'step_up' },
      },
      409,
      'no_email_identity',
    );
    await apiError(
      {
        method: 'PUT',
        url: ROUTES.authPassword,
        headers: oauthOnlyUser.headers,
        payload: { newPassword: 'ValidStr0ngPassword!2026' },
      },
      409,
      'no_email_identity',
    );

    // Weak passwords rejected with 400 weak_password (too short, common list, repeated char)
    for (const weak of ['short123', 'password123', 'zzzzzzzzzzzz']) {
      await apiError(
        {
          method: 'PUT',
          url: ROUTES.authPassword,
          headers: authedHeaders(jar1, s1.csrfToken),
          payload: { newPassword: weak },
        },
        400,
        'weak_password',
      );
    }

    // Set strong password -> revokes session 2!
    const { data: setPw } = await apiSuccess(
      {
        method: 'PUT',
        url: ROUTES.authPassword,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { newPassword: 'ValidStr0ngPassword!2026' },
      },
      setPasswordResponseSchema,
    );
    expect(setPw).toEqual({ hasPassword: true, revokedSessions: 1 });

    // Session 2 is now revoked (unauthenticated)
    await apiError(
      {
        method: 'GET',
        url: ROUTES.authIdentities,
        headers: authedHeaders(jar2, s2.csrfToken),
      },
      401,
      'unauthenticated',
    );

    // Password login: wrong password -> 401 invalid_credentials; unknown email -> 401 invalid_credentials
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authPasswordLogin,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': nextClientIp() },
        payload: { email: primaryEmail, password: 'WrongPassword!999' },
      },
      401,
      'invalid_credentials',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authPasswordLogin,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': nextClientIp() },
        payload: { email: 'nonexistent@stu.cwnu.edu.cn', password: 'ValidStr0ngPassword!2026' },
      },
      401,
      'invalid_credentials',
    );

    // Correct password login -> 200 sessionResponseSchema
    const pwJar = new CookieJar();
    const { data: pwSession } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authPasswordLogin,
        headers: {
          origin: ctx.env.siteOrigin,
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/126.0.0.0',
          'x-forwarded-for': nextClientIp(),
        },
        payload: { email: primaryEmail, password: 'ValidStr0ngPassword!2026' },
      },
      sessionResponseSchema,
      200,
      pwJar,
    );
    expect(pwSession.authenticated).toBe(true);
    if (!pwSession.authenticated) throw new Error('Expected authenticated');
    expect(pwSession.user.hasPassword).toBe(true);
    expect(pwSession.user.isReviewOnly).toBe(false);
    expect(pwSession.session.authMethod).toBe('password');

    // link_email: link a secondary verified email to the account
    const secondaryEmail = 'pw-second@stu.cwnu.edu.cn';
    const { data: linkReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { purpose: 'link_email', email: secondaryEmail },
      },
      emailRequestResponseSchema,
      202,
      jar1,
    );
    const linkCode = extractOtpCode(secondaryEmail);
    expect(sentMails.at(-1)?.html).toContain('绑定邮箱验证');
    expect(sentMails.at(-1)?.html).toContain(`>${linkCode}</div>`);
    const { data: linkedIdentity } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { challengeId: linkReq.challengeId, code: linkCode },
      },
      identityResponseSchema,
      200,
      jar1,
    );
    expect(linkedIdentity.identity.provider).toBe('email');
    expect(linkedIdentity.identity.canUnlink).toBe(true);
    // Notice sent to primary verified email
    expect(
      sentMails.some((m) => m.to === primaryEmail && m.text.includes('新增了一种登录方式：email')),
    ).toBe(true);

    // link_email with an email already belonging to the same user -> 409 identity_in_use (mergeAvailable: false)
    await db.query(
      "UPDATE email_otps SET created_at = now() - interval '65 seconds' WHERE email_normalized = $1",
      [secondaryEmail],
    );
    const { data: dupOwnReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { purpose: 'link_email', email: secondaryEmail },
      },
      emailRequestResponseSchema,
      202,
      jar1,
    );
    const { error: dupOwnErr } = await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: authedHeaders(jar1, s1.csrfToken),
        payload: { challengeId: dupOwnReq.challengeId, code: extractOtpCode(secondaryEmail) },
      },
      409,
      'identity_in_use',
      jar1,
    );
    expect(identityInUseDetailsSchema.parse(dupOwnErr.details)).toEqual({ mergeAvailable: false });

    // Unlink secondary email succeeds; then trying to unlink sole remaining email while password is set -> 409 password_requires_email
    // First attach a github identity so it's not last_identity
    const [ghIdRow] = await db.query<{ id: string }>(
      "INSERT INTO user_identities(user_id, provider, provider_subject, display_name) VALUES ($1, 'github', '7778881', 'pw-octo') RETURNING id",
      [s1.user.id],
    );
    await apiSuccess(
      {
        method: 'DELETE',
        url: ROUTES.authIdentity(linkedIdentity.identity.id),
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      deleteIdentityResponseSchema,
    );

    const { data: idList } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.authIdentities,
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      identitiesResponseSchema,
    );
    const primaryEmailIdentity = idList.items.find((i) => i.provider === 'email')!;
    expect(primaryEmailIdentity.canUnlink).toBe(false);

    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.authIdentity(primaryEmailIdentity.id),
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      409,
      'password_requires_email',
    );

    // DELETE /auth/password removes password, then unlinking github leaves sole email -> 409 last_identity
    const { data: delPw } = await apiSuccess(
      {
        method: 'DELETE',
        url: ROUTES.authPassword,
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      deletePasswordResponseSchema,
    );
    expect(delPw.hasPassword).toBe(false);

    await apiSuccess(
      {
        method: 'DELETE',
        url: ROUTES.authIdentity(ghIdRow.id),
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      deleteIdentityResponseSchema,
    );
    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.authIdentity(primaryEmailIdentity.id),
        headers: authedHeaders(jar1, s1.csrfToken),
      },
      409,
      'last_identity',
    );

    // Sessions list, delete another user's session (404), revoke-others, and logout
    const { data: activeSessions } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.authSessions,
        headers: authedHeaders(pwJar, pwSession.csrfToken),
      },
      sessionsResponseSchema,
    );
    expect(activeSessions.items).toHaveLength(2);
    expect(activeSessions.items.find((item) => item.current)?.device).toBe('Chrome · macOS');

    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.authSessionById(oauthOnlyUser.sessionId),
        headers: authedHeaders(pwJar, pwSession.csrfToken),
      },
      404,
      'not_found',
    );

    // Revoke others from pwJar revokes jar1's session
    const { data: revokedOthers } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authSessionsRevokeOthers,
        headers: authedHeaders(pwJar, pwSession.csrfToken),
        payload: {},
      },
      revokeSessionsResponseSchema,
    );
    expect(revokedOthers.revoked).toBe(1);

    // Logout current session
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authLogout,
        headers: authedHeaders(pwJar, pwSession.csrfToken),
        payload: {},
      },
      logoutResponseSchema,
      200,
      pwJar,
    );
    expect(pwJar.get(SESSION)).toBeUndefined();
  });

  it('exercises OAuth PKCE S256, callback error codes, all 6 B4.2 linking rules, confirm/decline & merge + conflict blocks', async () => {
    // Reject unsafe returnTo
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authOauthStart('github'),
        headers: { origin: ctx.env.siteOrigin },
        payload: { intent: 'login', returnTo: '//evil.example.com' },
      },
      400,
      'validation_failed',
    );

    // Helper to start OAuth and verify PKCE S256 parameters
    async function startOauth(
      provider: 'github' | 'google',
      intent: 'login' | 'link',
      jar: CookieJar,
      csrf?: string,
      returnTo = '/contribute/',
    ) {
      const headers: Record<string, string> = {
        origin: ctx.env.siteOrigin,
        'x-forwarded-for': nextClientIp(),
      };
      if (jar.header()) headers.cookie = jar.header();
      if (csrf) headers['x-csrf-token'] = csrf;

      const { data } = await apiSuccess(
        {
          method: 'POST',
          url: ROUTES.authOauthStart(provider),
          headers,
          payload: { intent, returnTo },
        },
        oauthStartResponseSchema,
        200,
        jar,
      );
      const authUrl = new URL(data.authorizeUrl);
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      const state = authUrl.searchParams.get('state')!;
      const challenge = authUrl.searchParams.get('code_challenge')!;
      const nonce = authUrl.searchParams.get('nonce');
      expect(state.length).toBeGreaterThan(20);
      expect(challenge.length).toBeGreaterThan(20);
      if (provider === 'google') expect(nonce).toBeTruthy();
      else expect(nonce).toBeNull();
      return { state, challenge, nonce };
    }

    // Callback error checks: invalid state, denied, provider unreachable
    const errJar = new CookieJar();
    const invalidStateRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=unknown-state&code=abc`,
      headers: { 'x-forwarded-for': nextClientIp() },
    });
    expect(parseReturnQuery(invalidStateRes)).toEqual({
      status: 'error',
      code: 'oauth_state_invalid',
    });

    const deniedStart = await startOauth('github', 'login', errJar);
    const deniedRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(deniedStart.state)}&error=access_denied`,
      headers: { cookie: errJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    expect(parseReturnQuery(deniedRes)).toEqual({
      status: 'error',
      code: 'oauth_denied',
      returnTo: '/contribute/',
    });

    const unreachStart = await startOauth('github', 'login', errJar);
    currentOauthHandler = async () => {
      throw new ProviderUnreachable();
    };
    const unreachRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(unreachStart.state)}&code=testcode`,
      headers: { cookie: errJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    expect(parseReturnQuery(unreachRes)).toEqual({
      status: 'error',
      code: 'oauth_provider_unreachable',
      returnTo: '/contribute/',
    });

    // Configure GitHub + Google mock handler that also validates PKCE S256 verifier against code_challenge!
    let expectedChallenge: string | null = null;
    let githubMockProfile = {
      id: 500101,
      login: 'octo-rule6',
      emails: [{ email: 'rule6@gmail.com', primary: true, verified: true }],
    };
    let googleMockToken = '';

    currentOauthHandler = async (url, init) => {
      if (url === 'https://github.com/login/oauth/access_token') {
        const params = init.body as URLSearchParams;
        const verifier = params.get('code_verifier')!;
        if (expectedChallenge) {
          expect(sha256Base64Url(verifier)).toBe(expectedChallenge);
        }
        return { access_token: 'gho_mock_token_value' };
      }
      if (url === 'https://api.github.com/user') {
        return { id: githubMockProfile.id, login: githubMockProfile.login };
      }
      if (url.startsWith('https://api.github.com/user/emails')) {
        return githubMockProfile.emails;
      }
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
        return { keys: [googlePublicJwk] };
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        const params = init.body as URLSearchParams;
        const verifier = params.get('code_verifier')!;
        if (expectedChallenge) {
          expect(sha256Base64Url(verifier)).toBe(expectedChallenge);
        }
        return { id_token: googleMockToken };
      }
      throw new Error(`Unexpected OAuth URL: ${url}`);
    };

    // ----- Rule 6: No matching email -> creates new account -----
    const rule6Jar = new CookieJar();
    const s6 = await startOauth('github', 'login', rule6Jar);
    expectedChallenge = s6.challenge;
    const cb6 = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(s6.state)}&code=gh6`,
      headers: { cookie: rule6Jar.header(), 'x-forwarded-for': nextClientIp() },
    });
    rule6Jar.absorb(cb6);
    expect(parseReturnQuery(cb6)).toEqual({ status: 'ok', returnTo: '/contribute/' });
    const { data: rule6Session } = await apiSuccess(
      { method: 'GET', url: ROUTES.authSession, headers: { cookie: rule6Jar.header() } },
      sessionResponseSchema,
    );
    if (!rule6Session.authenticated) throw new Error('Expected rule6 authenticated');
    const rule6UserId = rule6Session.user.id;

    // ----- Rule 1: Existing (provider, subject) logs into the same user -----
    const rule1Jar = new CookieJar();
    const s1 = await startOauth('github', 'login', rule1Jar);
    expectedChallenge = s1.challenge;
    const cb1 = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(s1.state)}&code=gh1`,
      headers: { cookie: rule1Jar.header(), 'x-forwarded-for': nextClientIp() },
    });
    rule1Jar.absorb(cb1);
    expect(parseReturnQuery(cb1)).toEqual({ status: 'ok', returnTo: '/contribute/' });
    const { data: rule1Session } = await apiSuccess(
      { method: 'GET', url: ROUTES.authSession, headers: { cookie: rule1Jar.header() } },
      sessionResponseSchema,
    );
    if (!rule1Session.authenticated) throw new Error('Expected rule1 authenticated');
    expect(rule1Session.user.id).toBe(rule6UserId);

    // ----- Rule 2: Unverified provider email creates a separate account without matching rule6@gmail.com -----
    githubMockProfile = {
      id: 500202,
      login: 'octo-unverified',
      emails: [{ email: 'rule6@gmail.com', primary: true, verified: false }],
    };
    const rule2Jar = new CookieJar();
    const s2 = await startOauth('github', 'login', rule2Jar);
    expectedChallenge = s2.challenge;
    const cb2 = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(s2.state)}&code=gh2`,
      headers: { cookie: rule2Jar.header(), 'x-forwarded-for': nextClientIp() },
    });
    rule2Jar.absorb(cb2);
    expect(parseReturnQuery(cb2)).toEqual({ status: 'ok', returnTo: '/contribute/' });
    const { data: rule2Session } = await apiSuccess(
      { method: 'GET', url: ROUTES.authSession, headers: { cookie: rule2Jar.header() } },
      sessionResponseSchema,
    );
    if (!rule2Session.authenticated) throw new Error('Expected rule2 authenticated');
    expect(rule2Session.user.id).not.toBe(rule6UserId);

    // ----- Rule 3: Verified email matching a suspended account -> 403 account_suspended -----
    const suspendedEmail = 'suspended-student@gmail.com';
    const suspendedUser = await testUser(ctx, 'student');
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', $2, $2, now())`,
      [suspendedUser.id, suspendedEmail],
    );
    await db.query("UPDATE users SET status = 'suspended' WHERE id = $1", [suspendedUser.id]);

    // Rule 3 via Email OTP -> 403 account_suspended
    const suspOtpJar = new CookieJar();
    const { data: suspReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': nextClientIp() },
        payload: { purpose: 'login', email: suspendedEmail },
      },
      emailRequestResponseSchema,
      202,
      suspOtpJar,
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          cookie: suspOtpJar.header(),
          'x-forwarded-for': nextClientIp(),
        },
        payload: { challengeId: suspReq.challengeId, code: extractOtpCode(suspendedEmail) },
      },
      403,
      'account_suspended',
    );

    // Rule 3 via Google OAuth -> 302 status=error&code=account_suspended
    const suspOauthJar = new CookieJar();
    const s3 = await startOauth('google', 'login', suspOauthJar);
    expectedChallenge = s3.challenge;
    googleMockToken = await signGoogleIdToken({
      sub: 'google-sub-rule3',
      email: suspendedEmail,
      emailVerified: true,
      name: 'Suspended Student',
      nonce: s3.nonce!,
    });
    const cb3 = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('google')}?state=${encodeURIComponent(s3.state)}&code=gg3`,
      headers: { cookie: suspOauthJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    expect(parseReturnQuery(cb3)).toEqual({
      status: 'error',
      code: 'account_suspended',
      returnTo: '/contribute/',
    });

    // ----- Rule 4: Fresh verified student + authoritative Google (@gmail.com) -> auto-link (`linked=1`) -----
    const rule4Jar = new CookieJar();
    const s4 = await startOauth('google', 'login', rule4Jar);
    expectedChallenge = s4.challenge;
    googleMockToken = await signGoogleIdToken({
      sub: 'google-sub-rule4',
      email: 'rule6@gmail.com',
      emailVerified: true,
      name: 'Rule4 Student',
      nonce: s4.nonce!,
    });
    const cb4 = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('google')}?state=${encodeURIComponent(s4.state)}&code=gg4`,
      headers: { cookie: rule4Jar.header(), 'x-forwarded-for': nextClientIp() },
    });
    rule4Jar.absorb(cb4);
    expect(parseReturnQuery(cb4)).toEqual({
      status: 'ok',
      linked: '1',
      returnTo: '/contribute/',
    });
    const { data: rule4Session } = await apiSuccess(
      { method: 'GET', url: ROUTES.authSession, headers: { cookie: rule4Jar.header() } },
      sessionResponseSchema,
    );
    if (!rule4Session.authenticated) throw new Error('Expected rule4 authenticated');
    expect(rule4Session.user.id).toBe(rule6UserId);
    expect(
      sentMails.some(
        (m) => m.to === 'rule6@gmail.com' && m.text.includes('新增了一种登录方式：google'),
      ),
    ).toBe(true);

    // ----- Rule 5a: Privileged reviewer account -> link_required + POST /auth/link/confirm -----
    const reviewerEmail = 'priv-reviewer@stu.cwnu.edu.cn';
    const privReviewer = await testUser(ctx, 'reviewer');
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', $2, $2, now())`,
      [privReviewer.id, reviewerEmail],
    );

    githubMockProfile = {
      id: 500501,
      login: 'reviewer-gh',
      emails: [{ email: reviewerEmail, primary: true, verified: true }],
    };
    const rule5aJar = new CookieJar();
    const s5a = await startOauth('github', 'login', rule5aJar);
    expectedChallenge = s5a.challenge;
    const cb5a = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(s5a.state)}&code=gh5a`,
      headers: { cookie: rule5aJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    rule5aJar.absorb(cb5a);
    expect(parseReturnQuery(cb5a)).toEqual({
      status: 'link_required',
      returnTo: '/contribute/',
    });
    expect(rule5aJar.get(TICKET)).toBeTruthy();

    // If a different user (wrong email) tries to confirm this ticket -> 409 email_mismatch (wait: confirm consumes ticket before email check in tx, throwing rolls back so ticket remains unconsumed!)
    const wrongUser = await testUser(ctx, 'student');
    const wrongUserToken = wrongUser.headers.cookie.split('=')[1];
    const mismatchJar = new CookieJar();
    mismatchJar.set(PREAUTH, rule5aJar.get(PREAUTH)!);
    mismatchJar.set(TICKET, rule5aJar.get(TICKET)!);
    mismatchJar.set(SESSION, wrongUserToken);
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authLinkConfirm,
        headers: authedHeaders(mismatchJar, wrongUser.headers['x-csrf-token']),
        payload: {},
      },
      409,
      'email_mismatch',
    );

    // Reviewer logs in and confirms ticket -> attaches GitHub identity!
    rule5aJar.set(SESSION, privReviewer.headers.cookie.split('=')[1]);
    const { data: confirmedLink } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authLinkConfirm,
        headers: authedHeaders(rule5aJar, privReviewer.headers['x-csrf-token']),
        payload: {},
      },
      linkConfirmResponseSchema,
      200,
      rule5aJar,
    );
    expect(confirmedLink.identity.provider).toBe('github');
    expect(rule5aJar.get(TICKET)).toBeUndefined();

    // Reusing consumed/missing ticket -> 410 ticket_expired
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authLinkConfirm,
        headers: authedHeaders(rule5aJar, privReviewer.headers['x-csrf-token']),
        payload: {},
      },
      410,
      'ticket_expired',
    );

    // ----- Rule 5b: Stale (>180d) email_verified_at -> 409 link_required on OTP + POST /auth/link/decline -----
    const staleEmail = 'recycled-box@stu.cwnu.edu.cn';
    const staleStudent = await testUser(ctx, 'student');
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'github', '500502', $2, now() - interval '185 days')`,
      [staleStudent.id, staleEmail],
    );

    const staleJar = new CookieJar();
    const { data: staleOtpReq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': nextClientIp() },
        payload: { purpose: 'login', email: staleEmail },
      },
      emailRequestResponseSchema,
      202,
      staleJar,
    );
    const { error: staleLinkErr } = await apiError(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          cookie: staleJar.header(),
          'x-forwarded-for': nextClientIp(),
        },
        payload: { challengeId: staleOtpReq.challengeId, code: extractOtpCode(staleEmail) },
      },
      409,
      'link_required',
      staleJar,
    );
    expect(linkRequiredDetailsSchema.parse(staleLinkErr.details)).toEqual({
      providers: ['github'],
    });
    expect(staleJar.get(TICKET)).toBeTruthy();

    // Decline link -> creates brand-new separate student account!
    const { data: declinedSession } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authLinkDecline,
        headers: {
          origin: ctx.env.siteOrigin,
          cookie: staleJar.header(),
          'x-forwarded-for': nextClientIp(),
        },
        payload: {},
      },
      linkDeclineResponseSchema,
      200,
      staleJar,
    );
    if (!declinedSession.authenticated) throw new Error('Expected declined session authenticated');
    expect(declinedSession.user.id).not.toBe(staleStudent.id);

    // ----- Rule 5c: Non-authoritative Google email (non-gmail without `hd`) -> link_required -----
    const corpEmail = 'student-corp@custom-domain.org';
    const corpStudent = await testUser(ctx, 'student');
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', $2, $2, now())`,
      [corpStudent.id, corpEmail],
    );
    const rule5cJar = new CookieJar();
    const s5c = await startOauth('google', 'login', rule5cJar);
    expectedChallenge = s5c.challenge;
    googleMockToken = await signGoogleIdToken({
      sub: 'google-sub-non-auth',
      email: corpEmail,
      emailVerified: true,
      name: 'NonAuth Google',
      nonce: s5c.nonce!,
      // no `hd` claim and not @gmail.com -> non-authoritative!
    });
    const cb5c = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('google')}?state=${encodeURIComponent(s5c.state)}&code=gg5c`,
      headers: { cookie: rule5cJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    expect(parseReturnQuery(cb5c)).toEqual({
      status: 'link_required',
      returnTo: '/contribute/',
    });

    // ----- intent='link' + POST /auth/merge (success + Rule 1 merged redirect + role & review conflicts) -----
    const sourceStudent = await testUser(ctx, 'student');
    const survivorStudent = await testUser(ctx, 'student');
    const ledgerAdmin = await testUser(ctx, 'admin');

    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, display_name)
       VALUES ($1, 'github', '600100', 'source-gh-user')`,
      [sourceStudent.id],
    );
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', 'survivor@stu.cwnu.edu.cn', 'survivor@stu.cwnu.edu.cn', now())`,
      [survivorStudent.id],
    );

    // Give sourceStudent a draft submission, a QQ binding, a pending Git claim, and 30 ledger points; give survivorStudent 50 points
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...sourceStudent.headers, 'idempotency-key': idem('merge-sub') },
        payload: {
          creditMode: 'public',
          payload: { type: 'quick_fix', pagePath: '/start/faq' },
        },
      },
      submissionResponseSchema,
      201,
    );

    const botClientRes = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: ledgerAdmin.headers,
        payload: {
          name: 'MergeTestBot',
          kind: 'onebot',
          outputMode: 'standard',
          scopes: ['bot:read', 'bot:bind'],
        },
      },
      createBotClientResponseSchema,
      201,
    );
    const bindId = randomUUID();
    await db.query(
      `INSERT INTO qq_bindings(id, user_id, bot_client_id, platform, external_id_kind, external_user_hmac, external_user_enc, external_user_masked)
       VALUES ($1, $2, $3, 'onebot', 'qq_number', $4, $5, '100***99')`,
      [
        bindId,
        sourceStudent.id,
        botClientRes.data.client.id,
        hmac(ctx.env.piiHmacKey, '1000099'),
        seal(ctx.env, '1000099', `qq_bindings:${bindId}:external_user_enc`),
      ],
    );

    const [mergeGitAuthor] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, 'me***@old.edu', 'merge-git-dev', 3, '{"2025-Fall":3}'::jsonb, now(), now()) RETURNING id`,
      [hmac(ctx.env.piiHmacKey, 'merge-author@old.edu')],
    );
    await db.query(
      `INSERT INTO git_identity_claims(user_id, git_author_id, evidence, status, statement)
       VALUES ($1, $2, 'admin_review', 'pending', '本人旧邮箱提交记录申请合并')`,
      [sourceStudent.id, mergeGitAuthor.id],
    );

    await db.query(
      `INSERT INTO contribution_ledger(user_id, kind, delta_points, semester_key, reviewer_id, note)
       VALUES ($1, 'adjustment', 30, '2026-Fall', $3, '合并前源账号积分'),
              ($2, 'adjustment', 50, '2026-Fall', $3, '合并前主账号积分')`,
      [sourceStudent.id, survivorStudent.id, ledgerAdmin.id],
    );

    // survivorStudent starts OAuth with intent='link' and authenticates as sourceStudent's GitHub identity
    const mergeJar = new CookieJar();
    mergeJar.set(SESSION, survivorStudent.headers.cookie.split('=')[1]);
    const sMerge = await startOauth(
      'github',
      'link',
      mergeJar,
      survivorStudent.headers['x-csrf-token'],
    );
    expectedChallenge = sMerge.challenge;
    githubMockProfile = {
      id: 600100,
      login: 'source-gh-user',
      emails: [],
    };
    const cbMerge = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(sMerge.state)}&code=ghm`,
      headers: { cookie: mergeJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    mergeJar.absorb(cbMerge);
    expect(parseReturnQuery(cbMerge)).toEqual({
      status: 'merge_available',
      returnTo: '/contribute/',
    });
    expect(mergeJar.get(TICKET)).toBeTruthy();

    // Execute POST /auth/merge
    const { data: merged } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...authedHeaders(mergeJar, survivorStudent.headers['x-csrf-token']),
          'idempotency-key': idem('auth-merge'),
        },
        payload: { confirm: true },
      },
      mergeResponseSchema,
      200,
      mergeJar,
    );
    expect(merged).toEqual({
      survivorUserId: survivorStudent.id,
      mergedUserId: sourceStudent.id,
      moved: {
        identities: 1,
        submissions: 1,
        qqBindings: 1,
        gitClaims: 1,
      },
      totalPoints: 80,
    });

    // Source user's old session is revoked
    await apiError(
      { method: 'GET', url: ROUTES.authIdentities, headers: sourceStudent.headers },
      401,
      'unauthenticated',
    );

    // Rule 1 after merge: logging in with the moved GitHub identity logs into survivorStudent
    const postMergeLoginJar = new CookieJar();
    const sPostMerge = await startOauth('github', 'login', postMergeLoginJar);
    expectedChallenge = sPostMerge.challenge;
    const cbPostMerge = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(sPostMerge.state)}&code=ghpm`,
      headers: { cookie: postMergeLoginJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    postMergeLoginJar.absorb(cbPostMerge);
    expect(parseReturnQuery(cbPostMerge).status).toBe('ok');
    const { data: postMergeSession } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.authSession,
        headers: { cookie: postMergeLoginJar.header() },
      },
      sessionResponseSchema,
    );
    if (!postMergeSession.authenticated) throw new Error('Expected authenticated');
    expect(postMergeSession.user.id).toBe(survivorStudent.id);
    expect(postMergeSession.user.totalPoints).toBe(80);

    // ----- 409 merge_role_conflict: source account is reviewer/admin -----
    const targetForRoleConflict = await testUser(ctx, 'student');
    const roleConflictJar = new CookieJar();
    roleConflictJar.set(SESSION, targetForRoleConflict.headers.cookie.split('=')[1]);
    const sRoleConflict = await startOauth(
      'github',
      'link',
      roleConflictJar,
      targetForRoleConflict.headers['x-csrf-token'],
    );
    expectedChallenge = sRoleConflict.challenge;
    // 500501 belongs to privReviewer (role = 'reviewer')!
    githubMockProfile = { id: 500501, login: 'reviewer-gh', emails: [] };
    const cbRoleConflict = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(sRoleConflict.state)}&code=ghrc`,
      headers: { cookie: roleConflictJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    roleConflictJar.absorb(cbRoleConflict);
    expect(parseReturnQuery(cbRoleConflict).status).toBe('merge_available');

    await apiError(
      {
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...authedHeaders(roleConflictJar, targetForRoleConflict.headers['x-csrf-token']),
          'idempotency-key': idem('merge-role-conflict'),
        },
        payload: { confirm: true },
      },
      409,
      'merge_role_conflict',
    );

    // ----- 409 merge_review_conflict: one user has a ledger/review relation with the other -----
    const revConflictSource = await testUser(ctx, 'student');
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, display_name)
       VALUES ($1, 'github', '600299', 'rev-conflict-src')`,
      [revConflictSource.id],
    );
    // ledgerAdmin previously wrote a ledger adjustment for revConflictSource!
    await db.query(
      `INSERT INTO contribution_ledger(user_id, kind, delta_points, semester_key, reviewer_id, note)
       VALUES ($1, 'adjustment', 10, '2026-Fall', $2, '历史人工奖励记录')`,
      [revConflictSource.id, ledgerAdmin.id],
    );
    const revConflictJar = new CookieJar();
    revConflictJar.set(SESSION, ledgerAdmin.headers.cookie.split('=')[1]);
    const sRevConflict = await startOauth(
      'github',
      'link',
      revConflictJar,
      ledgerAdmin.headers['x-csrf-token'],
    );
    expectedChallenge = sRevConflict.challenge;
    githubMockProfile = { id: 600299, login: 'rev-conflict-src', emails: [] };
    const cbRevConflict = await app.inject({
      method: 'GET',
      url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(sRevConflict.state)}&code=ghrvc`,
      headers: { cookie: revConflictJar.header(), 'x-forwarded-for': nextClientIp() },
    });
    revConflictJar.absorb(cbRevConflict);
    expect(parseReturnQuery(cbRevConflict).status).toBe('merge_available');

    await apiError(
      {
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...authedHeaders(revConflictJar, ledgerAdmin.headers['x-csrf-token']),
          'idempotency-key': idem('merge-rev-conflict'),
        },
        payload: { confirm: true },
      },
      409,
      'merge_review_conflict',
    );
  });

  it('auto-claims verified Git history, handles manual admin_review claims, enforces 200-pt legacy cap & legacy_contributor badge', async () => {
    const admin = await testUser(ctx, 'admin');
    const claimEmail = 'legacy-hero@stu.cwnu.edu.cn';

    // 1. Seed 3 git_authors:
    // - authorA matches verified email (3 semesters * 12 commits -> 50 + 50 + 50 = 150 pts)
    // - authorB matches GitHub numeric id '880011' (10 commits -> 50 pts, bringing total to 200 cap)
    // - authorC is name-only ('legacy-manual-hero', 8 commits -> manual admin_review, capped at 0 remaining because 200 cap reached!)
    const [authorA] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, 'le***@stu.cwnu.edu.cn', 'legacy-email-hero', 36,
               '{"2025-Spring":12,"2025-Fall":12,"2026-Spring":12}'::jsonb, now(), now())
       RETURNING id`,
      [hmac(ctx.env.piiHmacKey, claimEmail)],
    );
    const [authorB] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, github_user_id, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, '88***@users.noreply.github.com', 'legacy-gh-hero', '880011', 10,
               '{"2024-Fall":10}'::jsonb, now(), now())
       RETURNING id`,
      [hmac(ctx.env.piiHmacKey, '880011+legacy-gh-hero@users.noreply.github.com')],
    );
    const [authorC] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, 'ol***@alumni.edu', 'legacy-manual-hero', 8,
               '{"2024-Spring":8}'::jsonb, now(), now())
       RETURNING id`,
      [hmac(ctx.env.piiHmacKey, 'oldbox@alumni.edu')],
    );

    // 2. Logging in with verified email auto-claims authorA (150 pts + legacy_contributor badge!)
    const { jar, session } = await loginViaEmailOtp(claimEmail);
    expect(session.user.totalPoints).toBe(150);
    expect(session.user.badges).toEqual(['legacy_contributor']);

    // Attach GitHub numeric id '880011' directly (simulating candidate before auto-claim) to test GET candidates & POST auto-verify
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, display_name)
       VALUES ($1, 'github', '880011', 'legacy-gh-hero')`,
      [session.user.id],
    );

    const { data: claimsBefore } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
      },
      gitClaimsResponseSchema,
    );
    expect(claimsBefore.items.some((c) => c.evidence === 'verified_email')).toBe(true);
    expect(claimsBefore.candidates.some((c) => c.gitAuthorId === authorB.id)).toBe(true);

    // Search git authors by name
    const { data: searchedAuthors } = await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.authGitAuthors}?q=legacy-`,
        headers: authedHeaders(jar, session.csrfToken),
      },
      gitAuthorsResponseSchema,
    );
    expect(searchedAuthors.items.find((a) => a.gitAuthorId === authorA.id)?.isClaimed).toBe(true);
    expect(searchedAuthors.items.find((a) => a.gitAuthorId === authorC.id)?.isClaimed).toBe(false);

    // Claiming already-claimed authorA fails with 409 already_claimed
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
        payload: { gitAuthorId: authorA.id },
      },
      409,
      'already_claimed',
    );

    // Claiming candidate authorB (matching github_noreply_id) verifies immediately & awards remaining 50 pts (150 + 50 = 200)
    const { data: claimedB } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
        payload: { gitAuthorId: authorB.id },
      },
      createGitClaimResponseSchema,
      201,
    );
    expect(claimedB.status).toBe('verified');
    expect(claimedB.evidence).toBe('github_noreply_id');
    expect(claimedB.awardedPoints).toBe(50);

    // Manual claim on authorC without statement -> 400 statement_required
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
        payload: { gitAuthorId: authorC.id },
      },
      400,
      'statement_required',
    );

    // Manual claim on authorC with statement -> 201 pending, 0 awardedPoints
    const { data: claimedC } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
        payload: {
          gitAuthorId: authorC.id,
          statement: '这是我在大一时使用旧校友邮箱提交的文档记录，请管理员核实。',
        },
      },
      createGitClaimResponseSchema,
      201,
    );
    expect(claimedC.status).toBe('pending');
    expect(claimedC.evidence).toBe('admin_review');
    expect(claimedC.awardedPoints).toBe(0);

    // Duplicate manual claim while pending -> 409 claim_pending
    await apiError(
      {
        method: 'POST',
        url: ROUTES.authGitClaims,
        headers: authedHeaders(jar, session.csrfToken),
        payload: {
          gitAuthorId: authorC.id,
          statement: '重复提交同一待审认领申请测试。',
        },
      },
      409,
      'claim_pending',
    );

    // Admin lists pending claims and approves authorC -> 200-pt per-account cap limits extra points to 0!
    const { data: adminClaims } = await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.adminGitClaims}?status=pending`,
        headers: admin.headers,
      },
      adminGitClaimsResponseSchema,
    );
    expect(adminClaims.items.find((c) => c.id === claimedC.id)?.estimatedPoints).toBe(0);

    const { data: decidedC } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminGitClaimDecision(claimedC.id),
        headers: admin.headers,
        payload: { decision: 'verified', note: '核实通过' },
      },
      gitClaimDecisionResponseSchema,
    );
    expect(decidedC.claim.status).toBe('verified');
    expect(decidedC.awardedPoints).toBe(0);

    const { data: contribs } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.meContributions,
        headers: authedHeaders(jar, session.csrfToken),
      },
      contributionsResponseSchema,
    );
    expect(contribs.totalPoints).toBe(200);
  });

  it('covers profiles, 30d handle cooldown, account deletion, tied leaderboard, page contributors, notifications, QQ bindings & admin', async () => {
    const admin1 = await testUser(ctx, 'admin');
    const admin2 = await testUser(ctx, 'admin');
    const tieUserA = await testUser(ctx, 'student');
    const tieUserB = await testUser(ctx, 'student');
    const thirdUser = await testUser(ctx, 'student');

    // ----- Profile updates: disallowed names, github_not_linked, handle cooldown, handle_taken, public vs private -----
    for (const badName of [
      'SCSWiki官方管理员',
      '加我微信abcdef',
      '主页 https://evil.com',
      '联系邮箱 a@b.com',
    ]) {
      await apiError(
        {
          method: 'PATCH',
          url: ROUTES.meProfile,
          headers: tieUserA.headers,
          payload: { displayName: badName },
        },
        400,
        'name_not_allowed',
      );
    }

    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserA.headers,
        payload: { gitAttribution: 'github' },
      },
      409,
      'github_not_linked',
    );

    const handleA = 'lin-open-student';
    const { data: updatedA } = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserA.headers,
        payload: { displayName: '林同学', handle: handleA, bio: '热爱操作系统与开源社区' },
      },
      updateProfileResponseSchema,
    );
    expect(updatedA.user.handle).toBe(handleA);
    expect(updatedA.user.bio).toBe('热爱操作系统与开源社区');

    // Second handle change within 30 days -> 409 handle_change_too_soon
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserA.headers,
        payload: { handle: 'lin-next-student' },
      },
      409,
      'handle_change_too_soon',
    );

    // Another user taking handleA -> 409 handle_taken
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserB.headers,
        payload: { handle: handleA },
      },
      409,
      'handle_taken',
    );

    // Public vs private GET /users/:handle
    const { data: pubProf } = await apiSuccess(
      { method: 'GET', url: ROUTES.user(handleA) },
      publicProfileResponseSchema,
    );
    expect(pubProf.displayName).toBe('林同学');

    await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserA.headers,
        payload: { isProfilePublic: false },
      },
      updateProfileResponseSchema,
    );
    await apiError({ method: 'GET', url: ROUTES.user(handleA) }, 404, 'not_found');
    await apiError({ method: 'GET', url: ROUTES.user('nonexistent-handle-999') }, 404, 'not_found');

    // Restore public profile for tieUserA
    await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.meProfile,
        headers: tieUserA.headers,
        payload: { isProfilePublic: true },
      },
      updateProfileResponseSchema,
    );

    // ----- Leaderboard: semester, all, tie RANK(), invalid_semester, and admin ledger adjustment/reversal -----
    const testSemester = '2029-Spring';
    await apiError(
      { method: 'GET', url: `${ROUTES.leaderboard}?semester=2029-Winter` },
      400,
      'invalid_semester',
    );

    // Admin cannot self-award via ledger adjustment
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminLedgerAdjustments,
        headers: { ...admin1.headers, 'idempotency-key': idem('self-adj') },
        payload: { userId: admin1.id, points: 50, note: '尝试给自己加分', semester: testSemester },
      },
      403,
      'self_award_forbidden',
    );

    // Award 90 pts each to tieUserA and tieUserB, and 40 pts to thirdUser in 2029-Spring
    const { data: adjA } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminLedgerAdjustments,
        headers: { ...admin1.headers, 'idempotency-key': idem('adj-a') },
        payload: {
          userId: tieUserA.id,
          points: 90,
          note: '春季共建特别贡献',
          semester: testSemester,
        },
      },
      ledgerEntryResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminLedgerAdjustments,
        headers: { ...admin1.headers, 'idempotency-key': idem('adj-b') },
        payload: {
          userId: tieUserB.id,
          points: 90,
          note: '春季共建并列贡献',
          semester: testSemester,
        },
      },
      ledgerEntryResponseSchema,
      201,
    );
    const { data: adjThird } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminLedgerAdjustments,
        headers: { ...admin1.headers, 'idempotency-key': idem('adj-c') },
        payload: {
          userId: thirdUser.id,
          points: 40,
          note: '春季文档修订贡献',
          semester: testSemester,
        },
      },
      ledgerEntryResponseSchema,
      201,
    );

    const { data: semBoard, res: semBoardRes } = await apiSuccess(
      { method: 'GET', url: `${ROUTES.leaderboard}?scope=semester&semester=${testSemester}` },
      leaderboardResponseSchema,
    );
    expect(semBoardRes.headers['cache-control']).toBe('public, max-age=60');
    expect(semBoard.semester).toBe(testSemester);
    expect(semBoard.items.map((i) => ({ rank: i.rank, points: i.points }))).toEqual([
      { rank: 1, points: 90 },
      { rank: 1, points: 90 },
      { rank: 3, points: 40 },
    ]);

    const { data: allBoard } = await apiSuccess(
      { method: 'GET', url: `${ROUTES.leaderboard}?scope=all&limit=10` },
      leaderboardResponseSchema,
    );
    expect(allBoard.scope).toBe('all');
    expect(allBoard.semester).toBeNull();
    expect(allBoard.items.length).toBeGreaterThanOrEqual(3);

    // Admin ledger list & reversal (+ duplicate reversal 409 already_reversed + reversing a reversal 409 cannot_reverse_reversal)
    await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.adminLedger}?userId=${tieUserA.id}&semester=${testSemester}`,
        headers: admin1.headers,
      },
      ledgerResponseSchema,
    );
    expect(adjA.entry.points).toBe(90);

    const { data: revEntry } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminLedgerReversal(adjThird.entry.id),
        headers: { ...admin1.headers, 'idempotency-key': idem('rev-1') },
        payload: { note: '核对后冲正该笔积分' },
      },
      ledgerEntryResponseSchema,
      201,
    );
    expect(revEntry.entry.points).toBe(-40);

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminLedgerReversal(adjThird.entry.id),
        headers: { ...admin1.headers, 'idempotency-key': idem('rev-dup') },
        payload: { note: '重复冲正测试' },
      },
      409,
      'already_reversed',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminLedgerReversal(revEntry.entry.id),
        headers: { ...admin1.headers, 'idempotency-key': idem('rev-of-rev') },
        payload: { note: '冲正记录不可再次冲正' },
      },
      409,
      'cannot_reverse_reversal',
    );

    // ----- Page contributors (/pages/contributors): merging verified git claims, masking '@' author names, grouping anonymous -----
    const pagePath = '/events/icpc';
    const [claimedAuthor] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, 'li***@cwnu.edu.cn', 'lin-git', 4, '{"2025-Fall":4}'::jsonb, now(), now()) RETURNING id`,
      [hmac(ctx.env.piiHmacKey, 'lin-page@cwnu.edu.cn')],
    );
    const [emailLookingAuthor] = await db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac, email_masked, author_name, commit_count, commits_by_semester, first_commit_at, last_commit_at)
       VALUES ($1, 'ra***@qq.com', 'raw-email-author@qq.com', 2, '{"2025-Fall":2}'::jsonb, now(), now()) RETURNING id`,
      [hmac(ctx.env.piiHmacKey, 'raw-email-author@qq.com')],
    );
    await db.query(
      `INSERT INTO git_identity_claims(user_id, git_author_id, evidence, status, decided_at)
       VALUES ($1, $2, 'verified_email', 'verified', now())`,
      [tieUserA.id, claimedAuthor.id],
    );

    // Create dummy approved submissions to reference in page_contributors
    const [subPub, subAnon1, subAnon2] = await db.query<{ id: string }>(
      `INSERT INTO submissions(author_user_id, type, status, title, payload, target_key, page_path, credit_mode, current_revision_no, decided_by_user_id, decided_at, awarded_points, git_sync_status)
       VALUES ($1, 'quick_fix', 'approved', '公开修订一', '{"type":"quick_fix"}'::jsonb, $4, $4, 'public', 1, $3, now(), 5, 'not_required'),
              ($2, 'quick_fix', 'approved', '匿名修订一', '{"type":"quick_fix"}'::jsonb, $4, $4, 'anonymous', 1, $3, now(), 5, 'not_required'),
              ($5, 'quick_fix', 'approved', '匿名修订二', '{"type":"quick_fix"}'::jsonb, $4, $4, 'anonymous', 1, $3, now(), 5, 'not_required')
       RETURNING id`,
      [tieUserA.id, tieUserB.id, admin1.id, pagePath, thirdUser.id],
    );

    await db.query(
      `INSERT INTO page_contributors(page_path, source, user_id, submission_id, git_author_id, credit_mode, contribution_count, last_contributed_at)
       VALUES ($1, 'submission', $2, $3, NULL, 'public', 1, now()),
              ($1, 'git_history', NULL, NULL, $4, 'public', 3, now() - interval '1 day'),
              ($1, 'git_history', NULL, NULL, $5, 'public', 2, now() - interval '2 days'),
              ($1, 'submission', $6, $7, NULL, 'anonymous', 1, now() - interval '3 days'),
              ($1, 'submission', $8, $9, NULL, 'anonymous', 2, now() - interval '4 days')`,
      [
        pagePath,
        tieUserA.id,
        subPub.id,
        claimedAuthor.id,
        emailLookingAuthor.id,
        tieUserB.id,
        subAnon1.id,
        thirdUser.id,
        subAnon2.id,
      ],
    );

    const { data: pageContribs, res: pageContribsRes } = await apiSuccess(
      { method: 'GET', url: `${ROUTES.pageContributors}?path=${encodeURIComponent(pagePath)}` },
      pageContributorsResponseSchema,
    );
    expect(pageContribsRes.headers['cache-control']).toBe('public, max-age=300');
    // Verified git claim (3) + submission (1) merged into tieUserA (contributionCount = 4)
    const linEntry = pageContribs.items.find((i) => i.handle === handleA);
    expect(linEntry).toMatchObject({
      displayName: '林同学',
      handle: handleA,
      source: 'submission',
      contributionCount: 4,
    });
    // Git author whose name contained '@' is masked to '历史贡献者' and never leaks '@'
    expect(JSON.stringify(pageContribs)).not.toContain('@');
    expect(
      pageContribs.items.find((i) => i.displayName === '历史贡献者' && i.handle === null),
    ).toMatchObject({
      source: 'git_history',
      contributionCount: 2,
    });
    // Two anonymous users grouped into one '匿名同学' bucket (1 + 2 = 3)
    expect(pageContribs.items.filter((i) => i.displayName === '匿名同学')).toHaveLength(1);
    expect(pageContribs.items.find((i) => i.displayName === '匿名同学')).toMatchObject({
      handle: null,
      contributionCount: 3,
    });

    const { data: unknownPageContribs } = await apiSuccess(
      { method: 'GET', url: `${ROUTES.pageContributors}?path=/unknown/page` },
      pageContributorsResponseSchema,
    );
    expect(unknownPageContribs.items).toEqual([]);

    // ----- Notifications: GET & POST /read (by ids and all:true) -----
    const { data: unreadInbox } = await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.meNotifications}?unread=true`,
        headers: tieUserA.headers,
      },
      notificationsResponseSchema,
    );
    expect(unreadInbox.unreadCount).toBeGreaterThanOrEqual(1);
    const firstNotifId = unreadInbox.items[0].id;

    const { data: readOne } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.meNotificationsRead,
        headers: tieUserA.headers,
        payload: { ids: [firstNotifId] },
      },
      readNotificationsResponseSchema,
    );
    expect(readOne.updated).toBe(1);

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.meNotificationsRead,
        headers: tieUserA.headers,
        payload: { all: true },
      },
      readNotificationsResponseSchema,
    );
    const { data: afterAllRead } = await apiSuccess(
      { method: 'GET', url: ROUTES.meNotifications, headers: tieUserA.headers },
      notificationsResponseSchema,
    );
    expect(afterAllRead.unreadCount).toBe(0);

    // ----- QQ bind code & web bindings -----
    const { data: bindCode1 } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.meQqBindCode,
        headers: tieUserA.headers,
        payload: {},
      },
      createBindCodeResponseSchema,
      201,
    );
    expect(bindCode1.command).toBe(`/bind ${bindCode1.code}`);

    // Creating a second bind code replaces the earlier live code
    const { data: bindCode2 } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.meQqBindCode,
        headers: tieUserA.headers,
        payload: {},
      },
      createBindCodeResponseSchema,
      201,
    );
    expect(bindCode2.code).toHaveLength(6);

    const { data: botForQq } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin1.headers,
        payload: {
          name: '校园群助手',
          kind: 'onebot',
          outputMode: 'standard',
          scopes: ['bot:read', 'bot:bind'],
        },
      },
      createBotClientResponseSchema,
      201,
    );
    const webQqBindId = randomUUID();
    await db.query(
      `INSERT INTO qq_bindings(id, user_id, bot_client_id, platform, external_id_kind, external_user_hmac, external_user_enc, external_user_masked)
       VALUES ($1, $2, $3, 'onebot', 'qq_number', $4, $5, '246***80')`,
      [
        webQqBindId,
        tieUserA.id,
        botForQq.client.id,
        hmac(ctx.env.piiHmacKey, '246813580'),
        seal(ctx.env, '246813580', `qq_bindings:${webQqBindId}:external_user_enc`),
      ],
    );

    const { data: qqBindings } = await apiSuccess(
      { method: 'GET', url: ROUTES.meQqBindings, headers: tieUserA.headers },
      qqBindingsResponseSchema,
    );
    expect(qqBindings.items).toHaveLength(1);
    expect(qqBindings.items[0]).toMatchObject({
      id: webQqBindId,
      botName: '校园群助手',
      platform: 'onebot',
      externalUserMasked: '246***80',
    });

    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.meQqBinding(webQqBindId),
        headers: tieUserB.headers,
      },
      404,
      'not_found',
    );
    await apiSuccess(
      {
        method: 'DELETE',
        url: ROUTES.meQqBinding(webQqBindId),
        headers: tieUserA.headers,
      },
      deleteQqBindingResponseSchema,
    );

    // ----- Admin bot-clients: SSRF webhookUrl block, qq_app_in_use, PATCH, rotate-secret grace & 409 rotation_in_progress, groups -----
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin1.headers,
        payload: {
          name: 'SSRF测试',
          kind: 'custom',
          outputMode: 'standard',
          scopes: ['bot:read'],
          webhookUrl: 'https://127.0.0.1/internal',
        },
      },
      400,
      'webhook_url_not_allowed',
    );

    const qqAppId = `qq-app-${randomUUID().slice(0, 8)}`;
    const { data: qqClientCreated } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin1.headers,
        payload: {
          name: 'QQ官方机器人',
          kind: 'qq_official',
          outputMode: 'qq_official_safe',
          scopes: ['bot:read', 'bot:ask'],
          qqAppId,
          qqAppSecret: 'qq-official-secret-key-123456',
          webhookUrl: 'https://93.184.216.34/webhook',
        },
      },
      createBotClientResponseSchema,
      201,
    );
    expect(qqClientCreated.webhookSecret).toBeTruthy();

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin1.headers,
        payload: {
          name: '重复AppId',
          kind: 'qq_official',
          outputMode: 'qq_official_safe',
          scopes: ['bot:read'],
          qqAppId,
        },
      },
      409,
      'qq_app_in_use',
    );

    const { data: clientList } = await apiSuccess(
      { method: 'GET', url: ROUTES.adminBotClients, headers: admin1.headers },
      botClientsResponseSchema,
    );
    expect(JSON.stringify(clientList)).not.toContain(qqClientCreated.secret);

    const { data: patchedBot } = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminBotClient(botForQq.client.id),
        headers: admin1.headers,
        payload: { name: '校园群助手v2', ipAllowlist: ['127.0.0.0/8', '::1/128'] },
      },
      botClientResponseSchema,
    );
    expect(patchedBot.client.name).toBe('校园群助手v2');

    // Secret rotation with graceSeconds > 0, then 409 rotation_in_progress, then graceSeconds = 0
    const { data: rotated1 } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClientRotateSecret(botForQq.client.id),
        headers: admin1.headers,
        payload: { graceSeconds: 3600 },
      },
      rotateBotSecretResponseSchema,
    );
    expect(rotated1.previousSecretExpiresAt).toBeTruthy();

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminBotClientRotateSecret(botForQq.client.id),
        headers: admin1.headers,
        payload: { graceSeconds: 3600 },
      },
      409,
      'rotation_in_progress',
    );

    const { data: rotatedImmediate } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClientRotateSecret(botForQq.client.id),
        headers: admin1.headers,
        payload: { graceSeconds: 0 },
      },
      rotateBotSecretResponseSchema,
    );
    expect(rotatedImmediate.previousSecretExpiresAt).toBeNull();

    // Trigger auto-creation of a bot group by making one signed GET /bot/materials call, then list & PATCH group
    const groupUrl = `${ROUTES.botMaterials}?q=os&externalUserId=9001&externalGroupId=group-777`;
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce-${randomUUID()}`;
    const sig = botSignature(rotatedImmediate.secret, 'GET', groupUrl, ts, nonce, '');
    const botRes = await app.inject({
      method: 'GET',
      url: groupUrl,
      headers: {
        'x-bot-key': botForQq.client.keyId,
        'x-bot-timestamp': ts,
        'x-bot-nonce': nonce,
        'x-bot-signature': sig,
      },
    });
    expect(botRes.statusCode).toBe(200);

    const { data: botGroups } = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.adminBotClientGroups(botForQq.client.id),
        headers: admin1.headers,
      },
      botGroupsResponseSchema,
    );
    expect(botGroups.items).toHaveLength(1);

    const { data: updatedGroup } = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminBotGroup(botGroups.items[0].id),
        headers: admin1.headers,
        payload: { status: 'muted', askPerMinute: 5, proactiveEnabled: true },
      },
      botGroupResponseSchema,
    );
    expect(updatedGroup.group.status).toBe('muted');
    expect(updatedGroup.group.proactiveEnabled).toBe(true);

    // ----- Admin users (cannot_change_self, role change revokes sessions, suspend revokes sessions, last_admin) -----
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.adminUserRole(admin1.id),
        headers: admin1.headers,
        payload: { role: 'reviewer', reason: '不能修改自己的角色' },
      },
      403,
      'cannot_change_self',
    );
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.adminUserStatus(admin1.id),
        headers: admin1.headers,
        payload: { status: 'suspended', reason: '不能暂停自己' },
      },
      403,
      'cannot_change_self',
    );

    // Promote tieUserB to reviewer -> revokes tieUserB's session
    const { data: promotedB } = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminUserRole(tieUserB.id),
        headers: admin1.headers,
        payload: { role: 'reviewer', reason: '晋升为社区审核员' },
      },
      adminUserResponseSchema,
    );
    expect(promotedB.user.role).toBe('reviewer');
    await apiError(
      { method: 'GET', url: ROUTES.meNotifications, headers: tieUserB.headers },
      401,
      'unauthenticated',
    );

    // Suspend thirdUser -> revokes thirdUser's session
    const { data: suspendedThird } = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminUserStatus(thirdUser.id),
        headers: admin1.headers,
        payload: { status: 'suspended', reason: '测试账号封禁流程' },
      },
      adminUserResponseSchema,
    );
    expect(suspendedThird.user.status).toBe('suspended');
    await apiError(
      { method: 'GET', url: ROUTES.meNotifications, headers: thirdUser.headers },
      401,
      'unauthenticated',
    );

    // Demote all active admins except admin1 so we can verify 409 last_admin on both PATCH and DELETE /me!
    const otherAdmins = await db.query<{ id: string }>(
      "SELECT id FROM users WHERE role = 'admin' AND status = 'active' AND id <> $1",
      [admin1.id],
    );
    for (const row of otherAdmins) {
      if (row.id === admin2.id) continue;
      await db.query("UPDATE users SET role = 'reviewer' WHERE id = $1", [row.id]);
    }
    // Demote admin2 via API so admin1 becomes the sole active admin
    await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminUserRole(admin2.id),
        headers: admin1.headers,
        payload: { role: 'reviewer', reason: '收敛为单一管理员测试保护' },
      },
      adminUserResponseSchema,
    );

    // Sole admin cannot delete their account or be demoted/suspended by another admin -> 409 last_admin
    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.me,
        headers: admin1.headers,
        payload: { confirm: '注销账号' },
      },
      409,
      'last_admin',
    );
    // Test PATCH role/status 409 last_admin when target is the sole active admin (using a suspended admin before status check -> wait: caller must be active admin, so test sole active admin cannot demote self because last_admin fires BEFORE cannot_change_self!)
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.adminUserRole(admin1.id),
        headers: admin1.headers,
        payload: { role: 'student', reason: '最后一个管理员保护优先触发' },
      },
      409,
      'last_admin',
    );
    await apiError(
      {
        method: 'PATCH',
        url: ROUTES.adminUserStatus(admin1.id),
        headers: admin1.headers,
        payload: { status: 'suspended', reason: '最后一个管理员不可封禁保护' },
      },
      409,
      'last_admin',
    );

    // Re-promote admin2 so another admin exists, then confirm last_admin check when admin2 is sole admin
    await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.adminUserRole(admin2.id),
        headers: admin1.headers,
        payload: { role: 'admin', reason: '恢复第二管理员权限' },
      },
      adminUserResponseSchema,
    );

    // ----- DELETE /me: 409 pending_submissions, then withdraw/clean & anonymize to 已注销用户 while preserving ledger -----
    await db.query(
      `INSERT INTO submissions(id, author_user_id, type, status, title, payload, target_key, page_path, credit_mode, current_revision_no, submitted_at)
       VALUES ($1, $2, 'quick_fix', 'submitted', '待审核纠错阻塞注销', '{"type":"quick_fix"}'::jsonb, '/start/faq', '/start/faq', 'public', 1, now())`,
      [randomUUID(), tieUserA.id],
    );
    await apiError(
      {
        method: 'DELETE',
        url: ROUTES.me,
        headers: tieUserA.headers,
        payload: { confirm: '注销账号' },
      },
      409,
      'pending_submissions',
    );

    await db.query(
      "UPDATE submissions SET status = 'withdrawn' WHERE author_user_id = $1 AND status = 'submitted'",
      [tieUserA.id],
    );
    const deleteRes = await app.inject({
      method: 'DELETE',
      url: ROUTES.me,
      headers: tieUserA.headers,
      payload: { confirm: '注销账号' },
    });
    expect(deleteRes.statusCode, deleteRes.body).toBe(200);
    expect(deleteAccountResponseSchema.parse(deleteRes.json())).toEqual({ ok: true });

    const [deletedUserRow] = await db.query<{ status: string; display_name: string }>(
      'SELECT status, display_name FROM users WHERE id = $1',
      [tieUserA.id],
    );
    expect(deletedUserRow).toEqual({ status: 'deleted', display_name: '已注销用户' });

    // Ledger points remain intact even after account deletion
    const [{ ledgerCount }] = await db.query<{ ledgerCount: number }>(
      'SELECT count(*)::int AS "ledgerCount" FROM contribution_ledger WHERE user_id = $1',
      [tieUserA.id],
    );
    expect(ledgerCount).toBeGreaterThanOrEqual(1);

    // Admin audit & system endpoints match shared schemas
    const { data: auditData } = await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.adminAudit}?entityType=user&entityId=${tieUserA.id}`,
        headers: admin1.headers,
      },
      auditResponseSchema,
    );
    expect(auditData.items.some((a) => a.action === 'user.delete')).toBe(true);

    await apiSuccess(
      { method: 'GET', url: ROUTES.adminSystem, headers: admin1.headers },
      systemResponseSchema,
    );
  });

  it('flags review-only sessions at login and links verified email without claiming its Git history', async () => {
    const admin = await testUser(ctx, 'admin');
    const email = 'review@example.test';
    const linkedEmail = 'review-history@example.test';
    await db.query("UPDATE users SET handle='scswiki-admin' WHERE id=$1", [admin.id]);
    await db.query(
      `INSERT INTO user_identities(user_id,provider,provider_subject,email_normalized,email_verified_at)
       VALUES ($1,'email',$2,$2,now())`,
      [admin.id, email],
    );
    await db.query(
      `INSERT INTO git_authors(email_hmac,email_masked,author_name,commit_count,commits_by_semester,first_commit_at,last_commit_at)
       VALUES ($1,'re***@example.test','review',5,'{"2026-Fall":5}',now(),now())`,
      [hmac(ctx.env.piiHmacKey, linkedEmail)],
    );
    const { jar, session } = await loginViaEmailOtp(email);
    expect(session.user).toMatchObject({ id: admin.id, isReviewOnly: true });
    const headers = () => authedHeaders(jar, session.csrfToken);
    const { data: link } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailRequest,
        headers: headers(),
        payload: { purpose: 'link_email', email: linkedEmail },
      },
      emailRequestResponseSchema,
      202,
      jar,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: headers(),
        payload: { challengeId: link.challengeId, code: extractOtpCode(linkedEmail) },
      },
      identityResponseSchema,
    );
    expect(
      await db.query('SELECT id FROM git_identity_claims WHERE user_id=$1', [admin.id]),
    ).toEqual([]);
    const { data: ownClaims } = await apiSuccess(
      { method: 'GET', url: ROUTES.authGitClaims, headers: headers() },
      gitClaimsResponseSchema,
    );
    expect(ownClaims).toEqual({ items: [], nextCursor: null, candidates: [] });
    const password = 'ReviewLogin!2026';
    await apiSuccess(
      {
        method: 'PUT',
        url: ROUTES.authPassword,
        headers: headers(),
        payload: { newPassword: password },
      },
      setPasswordResponseSchema,
    );
    const { data } = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.authPasswordLogin,
        headers: { origin: ctx.env.siteOrigin },
        payload: { email, password },
      },
      sessionResponseSchema,
    );
    expect(data.user).toMatchObject({ id: admin.id, isReviewOnly: true, totalPoints: 0 });
  });
});
