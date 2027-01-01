import { randomUUID } from 'node:crypto';
import { API_PREFIX, ROUTES, type TokenScope } from '@scswiki/shared';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import surface from '../../../../packages/shared/test/fixtures/contract-surface.json';
import { buildApp } from '../../../src/app';
import { closeContext, type Context } from '../../../src/context';
import * as errors from '../../../src/http/errors';
import { TOKEN_ROUTES } from '../../../src/http/token';
import { hmac, sha256 } from '../../../src/lib/hmac';
import { randomToken } from '../../../src/modules/auth/repo';
import { testContext, testUser } from '../../fixtures/app';

// Deliberately independent of ROUTES and the implementation.
const allowed = new Map<string, TokenScope | 'any'>([
  ['GET /api/v1/me/whoami', 'contribute:read'],
  ['GET /api/v1/catalog/courses', 'contribute:read'],
  ['GET /api/v1/catalog/search', 'contribute:read'],
  ['GET /api/v1/pages/source', 'contribute:read'],
  ['GET /api/v1/submissions', 'contribute:read'],
  ['GET /api/v1/submissions/:id', 'contribute:read'],
  ['GET /api/v1/attachments/:id', 'contribute:read'],
  ['POST /api/v1/submissions', 'contribute:write'],
  ['PATCH /api/v1/submissions/:id', 'contribute:write'],
  ['POST /api/v1/submissions/:id/submit', 'contribute:write'],
  ['POST /api/v1/submissions/:id/withdraw', 'contribute:write'],
  ['POST /api/v1/attachments', 'contribute:write'],
  ['POST /api/v1/attachments/:id/complete', 'contribute:write'],
  ['DELETE /api/v1/attachments/:id', 'contribute:write'],
  ['POST /api/v1/auth/token/revoke', 'any'],
]);

// HEAD has no wire body. Capture its error code before Fastify strips the payload.
const headErrors = new Map<string, string>();
let ctx: Context;
let app: Awaited<ReturnType<typeof buildApp>>;
let admin: Awaited<ReturnType<typeof testUser>>;

async function issue(userId: string, write = true) {
  const token = 'scs_pat_' + randomToken();
  await ctx.db.query(
    `INSERT INTO personal_access_tokens(user_id,name,kind,token_hash,token_prefix,scopes)
     VALUES($1,'测试','manual',$2,$3,$4)`,
    [
      userId,
      sha256(token),
      token.slice(0, 12),
      write ? ['contribute:read', 'contribute:write'] : ['contribute:read'],
    ],
  );
  return 'Bearer ' + token;
}

beforeAll(async () => {
  ctx = await testContext();
  admin = await testUser(ctx, 'admin');
  const handle = errors.handleError;
  vi.spyOn(errors, 'handleError').mockImplementation((error, req, reply) => {
    if (req.method === 'HEAD' && error instanceof errors.ApiError)
      headErrors.set(req.id, error.code);
    return handle(error, req, reply);
  });
  app = await buildApp(ctx);
  await app.ready();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await app.close();
  await closeContext(ctx);
});

function request(key: string, authorization: string) {
  const [method, pattern] = key.split(' ');
  return app.inject({
    method: method as InjectOptions['method'],
    url: pattern.replace(/:\w+/g, randomUUID()),
    headers: { ...admin.headers, authorization },
    payload: ['GET', 'HEAD'].includes(method) ? undefined : {},
  });
}

function expectDenied(key: string, res: LightMyRequestResponse) {
  expect(res.statusCode, key).toBe(403);
  if (key.startsWith('HEAD ')) {
    expect(res.body).toBe('');
    expect(headErrors.get(String(res.headers['x-request-id'])), key).toBe('token_scope_forbidden');
  } else {
    expect(res.json().error.code, key).toBe('token_scope_forbidden');
    // /admin/bot/* are human session routes. Only root machine endpoints carry QQ text.
    if (/^\S+ \/api\/v1\/(bot|webhooks)\//.test(key))
      expect(res.json().error.details.text, key).toBeTruthy();
    if (key.includes(' /api/v1/admin/bot/')) expect(res.json().error.details, key).toBeUndefined();
  }
}

// Check the contents (including touches and revocations), not just row counts.
async function state() {
  const tables = [
    'users',
    'sessions',
    'personal_access_tokens',
    'device_auth_requests',
    'submissions',
    'submission_ai_prereviews',
    'attachments',
    'audit_logs',
    'idempotency_keys',
    'bot_groups',
    'bot_broadcasts',
    'bot_broadcast_deliveries',
  ];
  const columns = tables.map(
    (t) => `(SELECT jsonb_agg(r ORDER BY to_jsonb(r)::text) FROM ${t} r) AS ${t}`,
  );
  return sha256(JSON.stringify(await ctx.db.query('SELECT ' + columns.join(','))));
}

describe('root bearer gate', () => {
  it('covers the full API surface and distinguishes methods on the same path', () => {
    const patterns = new Set(
      [...app.routeKeys].map((key) => key.split(' ')[1].replace(/:\w+/g, ':id')),
    );
    for (const route of Object.values(ROUTES))
      expect(patterns).toContain(typeof route === 'string' ? route : route(':id'));
    for (const endpoint of surface.endpoints)
      expect(app.routeKeys).toContain(endpoint.replace(' /', ' ' + API_PREFIX + '/'));
    expect(TOKEN_ROUTES).toEqual(allowed);
    for (const key of allowed.keys()) expect(app.routeKeys).toContain(key);
  });

  it('rejects a valid admin bearer plus its own session before any unlisted handler can act', async () => {
    const authorization = await issue(admin.id);
    const before = await state();
    for (const key of app.routeKeys) {
      if (allowed.has(key)) continue;
      const res = await request(key, authorization);
      expectDenied(key, res);
      expect(await state(), key).toBe(before);
    }
    // Exercise the listed handlers as well. Leave self-revocation until last.
    for (const key of allowed.keys()) {
      const res = await request(key, authorization);
      expect([200, 400, 404], key).toContain(res.statusCode);
      if (key === 'GET ' + ROUTES.meWhoami || key === 'POST ' + ROUTES.authTokenRevoke)
        expect(res.statusCode, key).toBe(200);
    }
  });

  it('denies aliases, unknown routes, HEAD, empty and non-Bearer authorization', async () => {
    const valid = await issue(admin.id);
    for (const key of [
      'GET /api/v1/%61dmin/queue',
      'GET /api/v1//admin/queue',
      'GET /api/v1/admin//queue',
      'GET /api/v1/admin/queue/',
      'HEAD /api/v1/admin/queue',
      'GET /api/v1/admin/queue/unknown',
      'HEAD /api/v1/submissions',
      'GET /unknown',
    ]) {
      const res = await request(key, valid);
      expectDenied(key, res);
    }
    for (const header of ['', 'Basic abc', 'Bearer bad', valid + ' extra']) {
      expect((await request('GET ' + ROUTES.adminQueue, header)).json().error.code).toBe(
        'token_scope_forbidden',
      );
      expect((await request('GET ' + ROUTES.submissions, header)).json().error.code).toBe(
        'token_invalid',
      );
    }
  });

  it('does not fall back to a cookie on any listed route or inherit admin reads', async () => {
    const invalid = 'Bearer scs_pat_' + randomToken();
    const read = await issue(admin.id, false);
    for (const [key, scope] of allowed) {
      const res = await request(key, invalid);
      expect(res.statusCode, key).toBe(401);
      expect(res.json().error.code, key).toBe('token_invalid');
      if (scope === 'contribute:write') {
        const denied = await request(key, read);
        expect(denied.statusCode, key).toBe(403);
        expect(denied.json().error.code, key).toBe('token_scope_forbidden');
      }
    }
    const other = await testUser(ctx);
    const submission = randomUUID(),
      attachment = randomUUID();
    await ctx.db.query(
      `INSERT INTO submissions(id,author_user_id,type,title,payload)
       VALUES($1,$2,'course_material','他人草稿','{"type":"course_material"}')`,
      [submission, other.id],
    );
    await ctx.db.query(
      `INSERT INTO attachments(id,uploader_user_id,original_name,extension,declared_mime,size_bytes,sha256,quarantine_key)
       VALUES($1,$2,'a.pdf','pdf','application/pdf',42,$3,'quarantine/test')`,
      [attachment, other.id, sha256('a')],
    );
    const authorization = await issue(admin.id);
    for (const url of [ROUTES.submission(submission), ROUTES.attachment(attachment)]) {
      expect((await app.inject({ url, headers: admin.headers })).statusCode).toBe(200);
      for (const headers of [{ authorization }, { ...admin.headers, authorization }]) {
        const res = await app.inject({ url, headers });
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe('not_found');
      }
    }
  });

  it('keeps browser CSRF and CORS protections, and accepts only the header for PAT writes', async () => {
    const authorization = (await issue(admin.id)).replace('Bearer ', 'bEaReR   ');
    const url = ROUTES.submissions;
    const create = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url,
        headers: { ...headers, 'idempotency-key': randomUUID() },
        payload: { payload: { type: 'quick_fix' } },
      });
    const { cookie, origin } = admin.headers;
    expect((await create({ origin, cookie })).json().error.code).toBe('csrf_failed');
    expect((await create({ cookie })).json().error.code).toBe('origin_not_allowed');
    const created = await create({ authorization, 'x-scswiki-client': 'mcp/not-a-version' });
    expect(created.statusCode).toBe(201);
    expect(created.json().submittedVia).toBe('cli');
    const web = await create({ ...admin.headers, 'x-scswiki-client': 'mcp/1.2.3' });
    expect(web.statusCode).toBe(201);
    expect(web.json().submittedVia).toBe('web');
    const token = authorization.split(' ').at(-1)!;
    const anonymous = await app.inject({ url, query: { token }, cookies: { token } });
    expect(anonymous.statusCode).toBe(401);
    const preflight = await app.inject({
      url,
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(String(preflight.headers['access-control-allow-headers']).toLowerCase()).not.toContain(
      'authorization',
    );
  });

  it('shares per-user read and write limits across tokens and rate limits misses per IP', async () => {
    const user = await testUser(ctx);
    const a = await issue(user.id),
      b = await issue(user.id);
    const ip = '192.0.2.82';
    async function fill(rule: string, subject: string, count: number) {
      const key = 'scs:rl:' + rule + ':' + hmac(ctx.env.piiHmacKey, subject);
      for (let i = 0; i < count - 1; i++) await ctx.redis.count(key, 60);
    }
    await fill('token-read', user.id, 240);
    expect((await request('GET ' + ROUTES.meWhoami, a)).statusCode).toBe(200);
    expect((await request('GET ' + ROUTES.catalogCourses, b)).statusCode).toBe(429);
    await fill('token-write', user.id, 60);
    expect((await request('POST ' + ROUTES.submissions, a)).statusCode).toBe(400);
    expect((await request('POST ' + ROUTES.submissions, b)).statusCode).toBe(429);
    await fill('token-fail', ip, 60);
    const invalid = () =>
      app.inject({
        url: ROUTES.submissions,
        remoteAddress: ip,
        headers: { authorization: 'Bearer scs_pat_' + randomToken() },
      });
    expect((await invalid()).statusCode).toBe(401);
    expect((await invalid()).statusCode).toBe(429);
  });
});
