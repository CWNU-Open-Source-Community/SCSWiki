import { randomBytes, randomUUID } from 'node:crypto';
import {
  ROUTES,
  adminUserResponseSchema,
  attachmentResponseSchema,
  createAttachmentResponseSchema,
  createTokenResponseSchema,
  deleteAccountResponseSchema,
  deleteAttachmentResponseSchema,
  deleteTokenResponseSchema,
  deviceAuthorizeResponseSchema,
  deviceDenyResponseSchema,
  deviceInspectResponseSchema,
  devicePollResponseSchema,
  deviceStartResponseSchema,
  errorEnvelopeSchema,
  errorStatusByCode,
  mergeResponseSchema,
  queueResponseSchema,
  revokeOwnTokenResponseSchema,
  revokeSessionsResponseSchema,
  setPasswordResponseSchema,
  submissionResponseSchema,
  tokensResponseSchema,
  whoamiResponseSchema,
  type HttpErrorCode,
} from '@scswiki/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { buildApp } from '../../../src/app';
import { closeContext, type Context } from '../../../src/context';
import { PREAUTH, TICKET } from '../../../src/http/session';
import { sweep } from '../../../src/jobs/sweep';
import { hmac, sha256 } from '../../../src/lib/hmac';
import { testContext, testUser } from '../../fixtures/app';

type Headers = Record<string, string>;
type User = Awaited<ReturnType<typeof testUser>>;
const read = ['contribute:read'];
const write = [...read, 'contribute:write'];
const client = { name: 'scswiki', version: '0.1.0', os: 'macos' };
const day = 86_400_000;
const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
const retryable = (headers: Headers) => ({ ...headers, 'idempotency-key': randomUUID() });
const post = (url: string, payload: object, headers?: Headers): InjectOptions => ({
  method: 'POST',
  url,
  payload,
  headers,
});
const identity = (token: string): InjectOptions => ({
  method: 'GET',
  url: ROUTES.meWhoami,
  headers: bearer(token),
});

describe('G4 — device authorization and personal access tokens', () => {
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    ctx = await testContext();
    // The attachment audit test needs a signed URL and a successful HEAD only.
    ctx.storage.presignPut = async () => 'https://storage.example.test/upload';
    ctx.storage.head = async () => ({ size: 5, etag: 'test' });
    app = await buildApp(ctx);
  }, 30000);

  afterAll(async () => {
    await app?.close();
    if (ctx) await closeContext(ctx);
  });

  async function success<T>(options: InjectOptions, schema: z.ZodType<T>, status = 200) {
    const res = await app.inject(options);
    expect(res.statusCode, String(options.url)).toBe(status);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    const parsed = schema.parse(body);
    // Zod strips unknown keys, which could otherwise hide a role, secret or hash.
    expect(body).toEqual(parsed);
    return parsed;
  }

  async function failure(options: InjectOptions, code: HttpErrorCode) {
    const res = await app.inject(options);
    expect(res.statusCode, String(options.url)).toBe(errorStatusByCode[code]);
    expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe(code);
  }

  const start = (scopes = read) =>
    success(post(ROUTES.authDeviceStart, { client, scopes }), deviceStartResponseSchema, 201);
  const poll = (deviceCode: string, headers?: Headers) =>
    success(post(ROUTES.authDevicePoll, { deviceCode }, headers), devicePollResponseSchema);
  const authorize = (headers: Headers, userCode: string, scopes = read) =>
    success(
      post(ROUTES.authDeviceAuthorize, { userCode, scopes }, headers),
      deviceAuthorizeResponseSchema,
    );
  const manual = (headers: Headers, scopes = read, expiresInDays?: number | null) =>
    success(
      post(ROUTES.meTokens, { name: '终端', scopes, expiresInDays }, headers),
      createTokenResponseSchema,
      201,
    );
  const list = (headers: Headers, query = '') =>
    success({ method: 'GET', url: ROUTES.meTokens + query, headers }, tokensResponseSchema);

  async function collect(deviceCode: string, headers?: Headers) {
    const result = await poll(deviceCode, headers);
    if (result.status !== 'approved') throw new Error('Expected approval, got ' + result.status);
    return result;
  }

  async function approvedDevice(headers: Headers) {
    const device = await start();
    await authorize(headers, device.userCode);
    return device;
  }

  it('starts anonymously, normalizes the user code, shows network and scopes, and issues the reduced grant once', async () => {
    const { headers, id } = await testUser(ctx);
    const device = await start(write);
    const { deviceCode, userCode } = device;
    const uri = ctx.env.siteOrigin + '/account/device';
    expect(device).toMatchObject({
      verificationUri: uri,
      verificationUriComplete: uri + '?code=' + userCode,
      expiresInSeconds: 600,
      intervalSeconds: 5,
    });
    const inspect = post(
      ROUTES.authDeviceInspect,
      { userCode: userCode.toLowerCase().replace('-', ' ') },
      headers,
    );
    const info = await success(inspect, deviceInspectResponseSchema);
    expect(info).toMatchObject({
      client,
      requestedScopes: write,
      sameNetwork: true,
      tokenExpiresInDays: 90,
    });
    expect(Date.parse(info.expiresAt) - Date.parse(info.createdAt)).toBe(600_000);
    const other = await success(
      { ...inspect, remoteAddress: '192.0.2.11' },
      deviceInspectResponseSchema,
    );
    expect(other.sameNetwork).toBe(false);
    expect(
      await ctx.db.query(
        'SELECT user_code_hmac, request_ip_hash FROM device_auth_requests WHERE device_code_hash=$1',
        [sha256(deviceCode)],
      ),
    ).toEqual([
      {
        user_code_hmac: hmac(ctx.env.otpPepper, 'device:' + userCode.replace('-', '')),
        request_ip_hash: hmac(ctx.env.piiHmacKey, '127.0.0.1'),
      },
    ]);

    expect(await poll(deviceCode)).toEqual({ status: 'pending', intervalSeconds: 5 });
    await authorize(headers, userCode.replace('-', ''), read);
    await failure(inspect, 'user_code_invalid');
    await failure(post(ROUTES.authDeviceDeny, { userCode }, headers), 'user_code_invalid');
    expect(
      await ctx.db.query('SELECT 1 FROM personal_access_tokens WHERE user_id=$1', [id]),
    ).toEqual([]);
    const key = retryable({});
    const { token, tokenId, scopes, expiresAt } = await collect(deviceCode, key);
    expect(scopes).toEqual(read);
    expect(await poll(deviceCode, key)).toEqual({ status: 'expired' });
    expect(await poll(deviceCode)).toEqual({ status: 'expired' });
    const tokens = await list(headers);
    expect(tokens).toMatchObject({ activeCount: 1, activeLimit: 10, nextCursor: null });
    expect(tokens.items).toMatchObject([
      {
        id: tokenId,
        name: 'scswiki · macOS',
        kind: 'device',
        scopes: read,
        clientInfo: client,
        tokenPrefix: token.slice(0, 12),
        status: 'active',
        lastUsedAt: null,
        expiresAt,
      },
    ]);
    expect(Date.parse(expiresAt!) - Date.parse(tokens.items[0].createdAt)).toBe(90 * day);
    const account = await success(identity(token), whoamiResponseSchema);
    expect(account.token).toMatchObject({ id: tokenId, kind: 'device', scopes: read });
    await failure(
      post(ROUTES.submissions, { payload: { type: 'quick_fix' } }, retryable(bearer(token))),
      'token_scope_forbidden',
    );
    expect(
      await ctx.db.query('SELECT action FROM audit_logs WHERE actor_user_id=$1 ORDER BY id', [id]),
    ).toEqual([{ action: 'token.device_approve' }, { action: 'token.create' }]);
  });

  it('backs off early polls in five-second steps up to 60 and treats denial as final', async () => {
    const { headers, id } = await testUser(ctx);
    const { userCode, deviceCode } = await start();
    expect(await poll(deviceCode)).toEqual({ status: 'pending', intervalSeconds: 5 });
    for (let interval = 10; interval <= 65; interval += 5)
      expect(await poll(deviceCode)).toEqual({
        status: 'slow_down',
        intervalSeconds: Math.min(interval, 60),
      });
    await ctx.db.query(
      "UPDATE device_auth_requests SET last_polled_at=now()-interval '61 seconds' WHERE device_code_hash=$1",
      [sha256(deviceCode)],
    );
    expect(await poll(deviceCode)).toEqual({ status: 'pending', intervalSeconds: 60 });
    const deny = post(ROUTES.authDeviceDeny, { userCode }, headers);
    await success(deny, deviceDenyResponseSchema);
    await failure(deny, 'user_code_invalid');
    await failure(
      post(ROUTES.authDeviceAuthorize, { userCode, scopes: read }, headers),
      'user_code_invalid',
    );
    expect(await poll(deviceCode)).toEqual({ status: 'denied' });
    expect(
      await ctx.db.query('SELECT action FROM audit_logs WHERE actor_user_id=$1', [id]),
    ).toEqual([{ action: 'token.device_deny' }]);
  });

  it('rejects unknown, expired pending and expired approved codes without issuing tokens', async () => {
    const { headers } = await testUser(ctx);
    const pending = await start();
    const approved = await approvedDevice(headers);
    await ctx.db.query(
      `UPDATE device_auth_requests SET created_at=created_at-interval '11 minutes',
       expires_at=expires_at-interval '11 minutes' WHERE device_code_hash IN ($1,$2)`,
      [sha256(pending.deviceCode), sha256(approved.deviceCode)],
    );
    for (const userCode of [pending.userCode, 'KKKK-KKKK']) {
      await failure(post(ROUTES.authDeviceInspect, { userCode }, headers), 'user_code_invalid');
      await failure(
        post(ROUTES.authDeviceAuthorize, { userCode, scopes: read }, headers),
        'user_code_invalid',
      );
      await failure(post(ROUTES.authDeviceDeny, { userCode }, headers), 'user_code_invalid');
    }
    for (const code of [pending.deviceCode, approved.deviceCode, 'X'.repeat(43)])
      expect(await poll(code)).toEqual({ status: 'expired' });
    expect((await list(headers)).items).toEqual([]);
  });

  it('requires session, Origin, CSRF, step-up and an active user on both paths and forbids scope expansion', async () => {
    const { headers, id, sessionId } = await testUser(ctx);
    const { userCode, deviceCode } = await start();
    const issue = [
      post(ROUTES.authDeviceAuthorize, { userCode, scopes: read }, headers),
      post(ROUTES.meTokens, { name: '终端', scopes: read }, headers),
    ];
    for (const req of [
      ...issue,
      post(ROUTES.authDeviceInspect, { userCode }, headers),
      post(ROUTES.authDeviceDeny, { userCode }, headers),
    ]) {
      await failure({ ...req, headers: {} }, 'unauthenticated');
      await failure(
        { ...req, headers: { ...headers, origin: 'https://other.example' } },
        'origin_not_allowed',
      );
      await failure(
        { ...req, headers: { cookie: headers.cookie, origin: headers.origin } },
        'csrf_failed',
      );
    }
    await failure(
      post(ROUTES.authDeviceAuthorize, { userCode, scopes: write }, headers),
      'validation_failed',
    );
    await ctx.db.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE id=$1",
      [sessionId],
    );
    for (const req of issue) await failure(req, 'step_up_required');
    await success(
      post(ROUTES.authDeviceInspect, { userCode }, headers),
      deviceInspectResponseSchema,
    );
    await ctx.db.query('UPDATE sessions SET authenticated_at=now() WHERE id=$1', [sessionId]);
    await ctx.db.query("UPDATE users SET status='suspended' WHERE id=$1", [id]);
    for (const req of issue) await failure(req, 'account_suspended');
    expect(await poll(deviceCode)).toEqual({ status: 'pending', intervalSeconds: 5 });
    expect(
      await ctx.db.query('SELECT 1 FROM personal_access_tokens WHERE user_id=$1', [id]),
    ).toEqual([]);
  });

  it('persists hashes and display prefixes, never plaintext in any relation or hash in audit data', async () => {
    const { headers, id } = await testUser(ctx);
    const key = retryable(headers);
    const manualToken = await manual(key, write);
    const request = await approvedDevice(headers);
    const device = await collect(request.deviceCode, key);
    const issued = [
      [manualToken.accessToken.id, manualToken.token],
      [device.tokenId, device.token],
    ];
    const audit = await ctx.db.query(
      "SELECT * FROM audit_logs WHERE actor_user_id=$1 AND action='token.create' ORDER BY id",
      [id],
    );
    expect(audit).toMatchObject([
      {
        entity_id: manualToken.accessToken.id,
        after: {
          name: '终端',
          kind: 'manual',
          scopes: write,
          expiresAt: manualToken.accessToken.expiresAt,
        },
      },
      {
        entity_id: device.tokenId,
        after: {
          name: 'scswiki · macOS',
          kind: 'device',
          scopes: read,
          expiresAt: device.expiresAt,
        },
      },
    ]);
    for (const [tokenId, token] of issued) {
      await success(identity(token), whoamiResponseSchema);
      expect(
        await ctx.db.query(
          'SELECT token_hash, token_prefix FROM personal_access_tokens WHERE id=$1 AND user_id=$2',
          [tokenId, id],
        ),
      ).toEqual([{ token_hash: sha256(token), token_prefix: token.slice(0, 12) }]);
      expect(JSON.stringify(audit)).not.toContain(sha256(token));
    }
    expect(
      await ctx.db.query('SELECT 1 FROM idempotency_keys WHERE key=$1', [key['idempotency-key']]),
    ).toEqual([]);

    // Scan whole rows, including nested JSON, arrays and any future text columns.
    // Only report the relation name on failure, never the matching row or the secret.
    const tables = await ctx.db.query<{ relation: string }>(
      `SELECT format('%I.%I', table_schema, table_name) AS relation
       FROM information_schema.tables WHERE table_type='BASE TABLE'
       AND table_schema NOT IN ('pg_catalog','information_schema')`,
    );
    expect(tables.map((t) => t.relation)).toEqual(
      expect.arrayContaining([
        'public.personal_access_tokens',
        'public.device_auth_requests',
        'public.idempotency_keys',
        'public.audit_logs',
      ]),
    );
    const secrets = [
      manualToken.token,
      device.token,
      request.deviceCode,
      request.userCode,
      request.userCode.replace('-', ''),
    ];
    for (const { relation } of tables) {
      const leaked = await ctx.db.query(
        `SELECT 1 FROM ${relation} AS r, unnest($1::text[]) AS s(value)
         WHERE strpos(to_jsonb(r)::text, s.value)>0 LIMIT 1`,
        [secrets],
      );
      expect(leaked, relation).toEqual([]);
    }
  });

  it('lists only the owner’s tokens, pages without changing counts, and exposes a role-free identity', async () => {
    const { headers, id } = await testUser(ctx, 'admin');
    const other = await testUser(ctx);
    const { token, accessToken } = await manual(headers);
    expect(accessToken).toMatchObject({
      name: '终端',
      scopes: read,
      tokenPrefix: token.slice(0, 12),
      kind: 'manual',
      clientInfo: null,
      status: 'active',
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(Date.parse(accessToken.expiresAt!) - Date.parse(accessToken.createdAt)).toBe(90 * day);
    const permanent = await manual(headers, write, null);
    expect(permanent.accessToken.expiresAt).toBeNull();
    const short = await manual(headers, read, 7);
    expect(Date.parse(short.accessToken.expiresAt!) - Date.parse(short.accessToken.createdAt)).toBe(
      7 * day,
    );
    await ctx.db.query(
      `UPDATE personal_access_tokens SET created_at=now()-interval '8 days', expires_at=now()-interval '1 day' WHERE id=$1`,
      [short.accessToken.id],
    );
    await failure(identity(short.token), 'token_invalid');
    const who = await success(identity(token), whoamiResponseSchema);
    expect(who.user).toMatchObject({
      handle: 'u-' + id.slice(0, 8),
      displayName: '测试同学',
      totalPoints: 0,
      semesterPoints: 0,
    });
    expect(who.token).toEqual({
      id: accessToken.id,
      name: '终端',
      kind: 'manual',
      tokenPrefix: token.slice(0, 12),
      scopes: read,
      expiresAt: accessToken.expiresAt,
    });
    await failure({ method: 'GET', url: ROUTES.meWhoami, headers }, 'unauthenticated');
    await failure(post(ROUTES.authTokenRevoke, {}, headers), 'unauthenticated');
    const first = await list(headers, '?limit=2');
    expect(first).toMatchObject({
      activeCount: 2,
      activeLimit: 10,
      nextCursor: expect.any(String),
    });
    expect(first.items).toHaveLength(2);
    expect(first.items.find((t) => t.id === accessToken.id)?.lastUsedAt).toEqual(
      expect.any(String),
    );
    const last = await list(headers, '?limit=2&cursor=' + encodeURIComponent(first.nextCursor!));
    expect(last).toMatchObject({
      activeCount: 2,
      nextCursor: null,
      items: [{ id: short.accessToken.id, status: 'expired' }],
    });
    expect((await list(other.headers)).items).toEqual([]);
    const revoke = { method: 'DELETE', url: ROUTES.meToken(accessToken.id), headers } as const;
    await failure({ ...revoke, headers: other.headers }, 'not_found');
    await failure(
      { ...revoke, headers: { origin: headers.origin, cookie: headers.cookie } },
      'csrf_failed',
    );
    await success(identity(token), whoamiResponseSchema);
    await success(revoke, deleteTokenResponseSchema);
    await failure(revoke, 'not_found');
    await failure(identity(token), 'token_invalid');
    const logout = post(ROUTES.authTokenRevoke, {}, bearer(permanent.token));
    await success(logout, revokeOwnTokenResponseSchema);
    await failure(logout, 'token_invalid');
    const final = await list(headers);
    expect(final.activeCount).toBe(0);
    expect(final.items.filter((item) => item.status === 'revoked' && item.revokedAt)).toHaveLength(
      2,
    );
    expect(
      await ctx.db.query(
        `SELECT t.id AS token, t.revoked_reason AS reason FROM personal_access_tokens t
       JOIN audit_logs a ON a.entity_id=t.id::text AND a.action='token.revoke'
       WHERE t.user_id=$1 ORDER BY a.id`,
        [id],
      ),
    ).toEqual([
      { token: accessToken.id, reason: 'user' },
      { token: permanent.accessToken.id, reason: 'logout' },
    ]);
  });

  it('checks account state at use and collection time, and touches a token at most once every five minutes', async () => {
    const { headers, id } = await testUser(ctx);
    const { token, accessToken } = await manual(headers);
    const { deviceCode } = await approvedDevice(headers);
    for (const minutes of [4, 6]) {
      const [old] = await ctx.db.query<{ last_used_at: Date }>(
        `UPDATE personal_access_tokens SET last_used_at=now()-make_interval(mins=>$2)
         WHERE id=$1 RETURNING last_used_at`,
        [accessToken.id, minutes],
      );
      await success(identity(token), whoamiResponseSchema);
      const touched = (await list(headers)).items[0].lastUsedAt;
      expect(touched).toEqual(expect.any(String));
      expect(touched === old.last_used_at.toISOString()).toBe(minutes === 4);
    }
    // Simulate a status transition without the normal bulk revocation hook.
    await ctx.db.query("UPDATE users SET status='suspended' WHERE id=$1", [id]);
    await failure(identity(token), 'account_suspended');
    expect(await poll(deviceCode)).toEqual({ status: 'denied' });
    expect(
      await ctx.db.query(
        'SELECT status,granted_scopes FROM device_auth_requests WHERE user_id=$1',
        [id],
      ),
    ).toEqual([{ status: 'denied', granted_scopes: null }]);
    await ctx.db.query("UPDATE users SET status='deleted' WHERE id=$1", [id]);
    await failure(identity(token), 'token_invalid');
  });

  it('counts pending collections against both issuance paths, honors their slots and stops both at 10 active tokens', async () => {
    const { headers } = await testUser(ctx);
    for (let i = 0; i < 8; i++) await manual(headers);
    const first = await approvedDevice(headers);
    const second = await approvedDevice(headers);
    const { userCode } = await start();
    const excessManual = post(ROUTES.meTokens, { name: '额外令牌', scopes: read }, headers);
    const excessDevice = post(ROUTES.authDeviceAuthorize, { userCode, scopes: read }, headers);
    await failure(excessManual, 'token_limit');
    await failure(excessDevice, 'token_limit');
    const claimed = await collect(first.deviceCode);
    await collect(second.deviceCode);
    expect((await list(headers)).activeCount).toBe(10);
    await failure(excessManual, 'token_limit');
    await failure(excessDevice, 'token_limit');
    await success(
      post(ROUTES.authTokenRevoke, {}, bearer(claimed.token)),
      revokeOwnTokenResponseSchema,
    );
    await authorize(headers, userCode);
  });

  async function merge(source: User) {
    const target = await testUser(ctx);
    const survivor = await manual(target.headers);
    const preauth = randomBytes(32).toString('base64url');
    const ticket = randomBytes(32).toString('base64url');
    const providerId = randomUUID();
    await ctx.db.query(
      "INSERT INTO user_identities(user_id,provider,provider_subject) VALUES($1,'github',$2)",
      [source.id, providerId],
    );
    await ctx.db.query(
      `INSERT INTO identity_tickets(kind,ticket_hash,binding_hash,provider,provider_subject,
         email_verified,source_user_id,target_user_id,expires_at)
       VALUES('merge',$1,$2,'github',$3,false,$4,$5,now()+interval '10 minutes')`,
      [sha256(ticket), sha256(preauth), providerId, source.id, target.id],
    );
    const headers = retryable({
      ...target.headers,
      cookie: `${target.headers.cookie}; ${PREAUTH}=${preauth}; ${TICKET}=${ticket}`,
    });
    await success(post(ROUTES.authMerge, { confirm: true }, headers), mergeResponseSchema);
    await success(identity(survivor.token), whoamiResponseSchema);
    expect((await list(target.headers)).items.map((t) => t.id)).toEqual([survivor.accessToken.id]);
  }

  it.each(['password_changed', 'role_changed', 'suspended', 'merged', 'deleted'])(
    'invalidates both kinds and outstanding approvals when the account changes (%s)',
    async (reason) => {
      const user = await testUser(ctx);
      const { id, headers } = user;
      const pat = await manual(headers);
      const device = await collect((await approvedDevice(headers)).deviceCode);
      const outstanding = await approvedDevice(headers);
      if (reason === 'password_changed') {
        await ctx.db.query(
          `INSERT INTO user_identities(user_id,provider,provider_subject,email_normalized,email_verified_at)
           VALUES($1,'email',$2,$2,now())`,
          [id, id + '@example.test'],
        );
        await success(
          {
            method: 'PUT',
            url: ROUTES.authPassword,
            headers,
            payload: { newPassword: randomUUID() },
          },
          setPasswordResponseSchema,
        );
      } else if (reason === 'merged') {
        await merge(user);
      } else if (reason === 'deleted') {
        await success(
          { method: 'DELETE', url: ROUTES.me, headers, payload: { confirm: '注销账号' } },
          deleteAccountResponseSchema,
        );
      } else {
        const admin = await testUser(ctx, 'admin');
        const changeRole = reason === 'role_changed';
        await success(
          {
            method: 'PATCH',
            url: changeRole ? ROUTES.adminUserRole(id) : ROUTES.adminUserStatus(id),
            headers: admin.headers,
            payload: {
              reason: '验证令牌撤销',
              ...(changeRole ? { role: 'reviewer' } : { status: 'suspended' }),
            },
          },
          adminUserResponseSchema,
        );
      }

      // Read storage before polling: a later denial by the poll handler is not a bulk revocation.
      const tokens = await ctx.db.query(
        `SELECT id,revoked_reason,revoked_at IS NOT NULL AS revoked
         FROM personal_access_tokens WHERE user_id=$1 ORDER BY kind`,
        [id],
      );
      const requests = await ctx.db.query(
        'SELECT status,granted_scopes,token_id FROM device_auth_requests WHERE user_id=$1 ORDER BY status',
        [id],
      );
      if (reason === 'deleted') {
        expect(tokens).toEqual([]);
        expect(requests).toEqual([]);
      } else {
        expect(tokens).toEqual(
          [device.tokenId, pat.accessToken.id].map((tokenId) => ({
            id: tokenId,
            revoked_reason: reason,
            revoked: true,
          })),
        );
        expect(requests).toEqual([
          { status: 'denied', granted_scopes: null, token_id: null },
          { status: 'consumed', granted_scopes: read, token_id: device.tokenId },
        ]);
      }
      expect(await poll(outstanding.deviceCode)).toEqual({
        status: reason === 'deleted' ? 'expired' : 'denied',
      });
      await failure(identity(pat.token), 'token_invalid');
      await failure(identity(device.token), 'token_invalid');
    },
  );

  it('revoking other sessions leaves existing tokens and uncollected approvals usable', async () => {
    const { id, headers } = await testUser(ctx);
    await ctx.db.query(
      `INSERT INTO sessions(user_id,token_hash,auth_method,idle_expires_at,expires_at)
       VALUES($1,$2,'email_otp',now()+interval '1 day',now()+interval '2 days')`,
      [id, sha256(randomUUID())],
    );
    const { token } = await manual(headers);
    const { deviceCode } = await approvedDevice(headers);
    const result = await success(
      post(ROUTES.authSessionsRevokeOthers, {}, headers),
      revokeSessionsResponseSchema,
    );
    expect(result.revoked).toBe(1);
    await success(identity(token), whoamiResponseSchema);
    await success(identity((await collect(deviceCode)).token), whoamiResponseSchema);
    expect((await list(headers)).activeCount).toBe(2);
  });

  it('sweeps device rows after one day and tokens after 30 days from revocation or expiry, keeping audit', async () => {
    const { id, headers } = await testUser(ctx);
    const old = await approvedDevice(headers);
    const collected = await collect(old.deviceCode);
    const recent = await approvedDevice(headers);
    const expired = await manual(headers);
    const revoked = await manual(headers);
    const active = await manual(headers, read, null);
    await ctx.db.query(
      `UPDATE device_auth_requests SET created_at=now()-interval '2 days',
         expires_at=CASE WHEN token_id IS NULL THEN now()-interval '23 hours' ELSE now()-interval '25 hours' END
       WHERE user_id=$1`,
      [id],
    );
    await ctx.db.query(
      `UPDATE personal_access_tokens SET created_at=now()-interval '100 days',
         expires_at=CASE WHEN id IN ($2,$3) THEN now()-interval '31 days' ELSE expires_at END,
         revoked_at=CASE WHEN id=$3 THEN now()-interval '29 days' WHEN id=$4 THEN now()-interval '31 days' END,
         revoked_reason=CASE WHEN id IN ($3,$4) THEN 'user' END
       WHERE user_id=$1`,
      [id, expired.accessToken.id, revoked.accessToken.id, collected.tokenId],
    );
    await sweep(ctx);
    expect(
      await ctx.db.query('SELECT device_code_hash FROM device_auth_requests WHERE user_id=$1', [
        id,
      ]),
    ).toEqual([{ device_code_hash: sha256(recent.deviceCode) }]);
    expect((await list(headers)).items.map((item) => item.id).sort()).toEqual(
      [revoked.accessToken.id, active.accessToken.id].sort(),
    );
    expect(
      await ctx.db.query(
        "SELECT 1 FROM audit_logs WHERE action='token.create' AND actor_user_id=$1",
        [id],
      ),
    ).toHaveLength(4);
  });

  it('advances submitted_via monotonically, exposes submittedVia in detail and queue, and records channel origin across submission and attachment audits', async () => {
    const author = await testUser(ctx);
    const reviewer = await testUser(ctx, 'reviewer');
    const cliToken = await manual(author.headers, write);
    const mcpDevice = await start(write);
    await authorize(author.headers, mcpDevice.userCode, write);
    const mcpToken = await collect(mcpDevice.deviceCode);

    const web = author.headers;
    const cli = { ...bearer(cliToken.token), 'x-scswiki-client': 'cli/0.1.0' };
    const cliDefault = bearer(cliToken.token);
    const mcp = { ...bearer(mcpToken.token), 'x-scswiki-client': 'mcp/0.1.0' };
    const cliId = cliToken.accessToken.id;
    const mcpId = mcpToken.tokenId;

    const materialPayload = (title: string, attachmentId: string) => ({
      type: 'course_material' as const,
      courseKey: 'computer-os',
      category: '知识点笔记',
      title,
      description: '按章节整理的期末复习笔记，含进程调度与死锁例题。',
      semester: '2026-Fall',
      files: [{ attachmentId, title: '复习笔记', role: '笔记' }],
      rights: { basis: 'author' as const, statement: '本人整理，同意按许可公开' },
    });

    const patch = (id: string, payload: object, headers: Headers) =>
      success(
        { method: 'PATCH', url: ROUTES.submission(id), payload, headers },
        submissionResponseSchema,
      );
    const detailOf = (id: string, headers: Headers) =>
      success({ method: 'GET', url: ROUTES.submission(id), headers }, submissionResponseSchema);
    const submitWithRequestId = async (id: string, lockVersion: number, headers: Headers) => {
      const res = await app.inject(
        post(
          ROUTES.submissionSubmit(id),
          { lockVersion, confirmPrivacy: true, confirmLicense: true },
          retryable(headers),
        ),
      );
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const requestId = res.headers['x-request-id'];
      expect(requestId).toEqual(expect.any(String));
      const body = res.json();
      const parsed = submissionResponseSchema.parse(body);
      expect(body).toEqual(parsed);
      return { submission: parsed, requestId: String(requestId) };
    };

    // Cookie sessions ignore X-Scswiki-Client and start at 'web'.
    const sub1 = await success(
      post(
        ROUTES.submissions,
        { payload: { type: 'course_material', courseKey: 'computer-os' } },
        retryable({ ...web, 'x-scswiki-client': 'mcp/0.1.0' }),
      ),
      submissionResponseSchema,
      201,
    );
    expect(sub1.submittedVia).toBe('web');
    expect((await detailOf(sub1.id, cliDefault)).submittedVia).toBe('web');

    // Attachment 1: create (web) -> complete (cli) -> delete (mcp).
    const att1 = (
      await success(
        post(
          ROUTES.attachments,
          {
            submissionId: sub1.id,
            fileName: 'draft.pdf',
            sizeBytes: 5,
            mime: 'application/pdf',
            sha256: sha256('att-1'),
          },
          retryable(web),
        ),
        createAttachmentResponseSchema,
        201,
      )
    ).attachment;
    await success(post(ROUTES.attachmentComplete(att1.id), {}, cli), attachmentResponseSchema, 202);
    await success(
      { method: 'GET', url: ROUTES.attachment(att1.id), headers: cliDefault },
      attachmentResponseSchema,
    );
    await success(
      { method: 'DELETE', url: ROUTES.attachment(att1.id), headers: mcp },
      deleteAttachmentResponseSchema,
    );

    // Attachment 2: create (mcp) -> complete (web) -> quarantined for sub1 submit.
    const att2 = (
      await success(
        post(
          ROUTES.attachments,
          {
            submissionId: sub1.id,
            fileName: 'final.pdf',
            sizeBytes: 5,
            mime: 'application/pdf',
            sha256: sha256('att-2'),
          },
          retryable(mcp),
        ),
        createAttachmentResponseSchema,
        201,
      )
    ).attachment;
    await success(post(ROUTES.attachmentComplete(att2.id), {}, web), attachmentResponseSchema, 202);
    await ctx.db.query("UPDATE attachments SET status='quarantined' WHERE id=$1", [att2.id]);

    // Monotonic edit progression: web -> cli -> (web stays cli) -> mcp -> (cli & web stay mcp).
    expect(
      (
        await patch(
          sub1.id,
          { lockVersion: 1, payload: { type: 'course_material', courseKey: 'computer-os' } },
          cli,
        )
      ).submittedVia,
    ).toBe('cli');
    expect(
      (await patch(sub1.id, { lockVersion: 2, creditMode: 'anonymous' }, web)).submittedVia,
    ).toBe('cli');
    expect((await detailOf(sub1.id, web)).submittedVia).toBe('cli');
    expect(
      (
        await patch(
          sub1.id,
          { lockVersion: 3, payload: materialPayload('操作系统渠道审计笔记一', att2.id) },
          mcp,
        )
      ).submittedVia,
    ).toBe('mcp');
    expect(
      (await patch(sub1.id, { lockVersion: 4, creditMode: 'public' }, cliDefault)).submittedVia,
    ).toBe('mcp');
    expect((await patch(sub1.id, { lockVersion: 5, creditMode: 'public' }, web)).submittedVia).toBe(
      'mcp',
    );

    // Submitting via cli never downgrades mcp -> cli.
    const submitted1 = await submitWithRequestId(sub1.id, 6, cliDefault);
    expect(submitted1.submission).toMatchObject({
      id: sub1.id,
      status: 'submitted',
      submittedVia: 'mcp',
    });
    expect((await detailOf(sub1.id, cliDefault)).submittedVia).toBe('mcp');

    // sub2: created via web, upgraded web -> cli on submit.
    const sub2 = await success(
      post(
        ROUTES.submissions,
        { payload: { type: 'course_material', courseKey: 'computer-os' } },
        retryable(web),
      ),
      submissionResponseSchema,
      201,
    );
    const att3 = (
      await success(
        post(
          ROUTES.attachments,
          {
            submissionId: sub2.id,
            fileName: 'sub2.pdf',
            sizeBytes: 5,
            mime: 'application/pdf',
            sha256: sha256('att-3'),
          },
          retryable(cli),
        ),
        createAttachmentResponseSchema,
        201,
      )
    ).attachment;
    await success(post(ROUTES.attachmentComplete(att3.id), {}, mcp), attachmentResponseSchema, 202);
    await ctx.db.query("UPDATE attachments SET status='quarantined' WHERE id=$1", [att3.id]);
    expect(
      (
        await patch(
          sub2.id,
          { lockVersion: 1, payload: materialPayload('操作系统渠道审计笔记二', att3.id) },
          web,
        )
      ).submittedVia,
    ).toBe('web');
    const submitted2 = await submitWithRequestId(sub2.id, 2, cli);
    expect(submitted2.submission.submittedVia).toBe('cli');
    expect((await detailOf(sub2.id, mcp)).submittedVia).toBe('cli');

    // sub3: created via cli, submitted via web without downgrading cli -> web.
    const sub3 = await success(
      post(
        ROUTES.submissions,
        { payload: { type: 'course_material', courseKey: 'computer-os' } },
        retryable(cli),
      ),
      submissionResponseSchema,
      201,
    );
    expect(sub3.submittedVia).toBe('cli');
    const att4 = (
      await success(
        post(
          ROUTES.attachments,
          {
            submissionId: sub3.id,
            fileName: 'sub3.pdf',
            sizeBytes: 5,
            mime: 'application/pdf',
            sha256: sha256('att-4'),
          },
          retryable(web),
        ),
        createAttachmentResponseSchema,
        201,
      )
    ).attachment;
    await success(post(ROUTES.attachmentComplete(att4.id), {}, web), attachmentResponseSchema, 202);
    await ctx.db.query("UPDATE attachments SET status='quarantined' WHERE id=$1", [att4.id]);
    expect(
      (
        await patch(
          sub3.id,
          { lockVersion: 1, payload: materialPayload('操作系统渠道审计笔记三', att4.id) },
          web,
        )
      ).submittedVia,
    ).toBe('cli');
    const submitted3 = await submitWithRequestId(sub3.id, 2, web);
    expect(submitted3.submission.submittedVia).toBe('cli');

    // Moderator queue exposes submittedVia for each submitted item.
    const queue = await success(
      { method: 'GET', url: ROUTES.adminQueue, headers: reviewer.headers },
      queueResponseSchema,
    );
    const byId = new Map(queue.items.map((item) => [item.id, item.submittedVia]));
    expect(byId.get(sub1.id)).toBe('mcp');
    expect(byId.get(sub2.id)).toBe('cli');
    expect(byId.get(sub3.id)).toBe('cli');

    // Withdraw leaves submitted_via untouched: neither downgrading mcp via web nor upgrading cli via mcp.
    const withdrawn1 = await success(
      post(ROUTES.submissionWithdraw(sub1.id), {}, web),
      submissionResponseSchema,
    );
    expect(withdrawn1).toMatchObject({ status: 'withdrawn', submittedVia: 'mcp' });
    expect((await detailOf(sub1.id, web)).submittedVia).toBe('mcp');

    const withdrawn2 = await success(
      post(ROUTES.submissionWithdraw(sub2.id), {}, mcp),
      submissionResponseSchema,
    );
    expect(withdrawn2).toMatchObject({ status: 'withdrawn', submittedVia: 'cli' });
    expect((await detailOf(sub2.id, reviewer.headers)).submittedVia).toBe('cli');

    const submissionAudits = await ctx.db.query<{
      action: string;
      entity_id: string;
      after: Record<string, unknown>;
      request_id: string | null;
    }>(
      `SELECT action, entity_id, after, request_id
         FROM audit_logs
        WHERE actor_user_id = $1 AND entity_type = 'submission'
        ORDER BY id`,
      [author.id],
    );
    expect(submissionAudits).toEqual([
      {
        action: 'submission.create',
        entity_id: sub1.id,
        after: { status: 'draft', via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub1.id,
        after: { lockVersion: 2, via: 'cli', tokenId: cliId },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub1.id,
        after: { lockVersion: 3, via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub1.id,
        after: { lockVersion: 4, via: 'mcp', tokenId: mcpId },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub1.id,
        after: { lockVersion: 5, via: 'cli', tokenId: cliId },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub1.id,
        after: { lockVersion: 6, via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.submit',
        entity_id: sub1.id,
        after: { revisionNo: 1, via: 'cli', tokenId: cliId },
        request_id: submitted1.requestId,
      },
      {
        action: 'submission.create',
        entity_id: sub2.id,
        after: { status: 'draft', via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub2.id,
        after: { lockVersion: 2, via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.submit',
        entity_id: sub2.id,
        after: { revisionNo: 1, via: 'cli', tokenId: cliId },
        request_id: submitted2.requestId,
      },
      {
        action: 'submission.create',
        entity_id: sub3.id,
        after: { status: 'draft', via: 'cli', tokenId: cliId },
        request_id: expect.any(String),
      },
      {
        action: 'submission.edit',
        entity_id: sub3.id,
        after: { lockVersion: 2, via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.submit',
        entity_id: sub3.id,
        after: { revisionNo: 1, via: 'web' },
        request_id: submitted3.requestId,
      },
      {
        action: 'submission.withdraw',
        entity_id: sub1.id,
        after: { via: 'web' },
        request_id: expect.any(String),
      },
      {
        action: 'submission.withdraw',
        entity_id: sub2.id,
        after: { via: 'mcp', tokenId: mcpId },
        request_id: expect.any(String),
      },
    ]);

    const attachmentAudits = await ctx.db.query<{
      action: string;
      entity_id: string;
      after: Record<string, unknown>;
    }>(
      `SELECT action, entity_id, after
         FROM audit_logs
        WHERE actor_user_id = $1 AND entity_type = 'attachment'
        ORDER BY id`,
      [author.id],
    );
    expect(attachmentAudits).toEqual([
      {
        action: 'attachment.create',
        entity_id: att1.id,
        after: { status: 'pending_upload', via: 'web' },
      },
      {
        action: 'attachment.uploaded',
        entity_id: att1.id,
        after: { status: 'uploaded', via: 'cli', tokenId: cliId },
      },
      {
        action: 'attachment.deleted',
        entity_id: att1.id,
        after: { status: 'deleted', via: 'mcp', tokenId: mcpId },
      },
      {
        action: 'attachment.create',
        entity_id: att2.id,
        after: { status: 'pending_upload', via: 'mcp', tokenId: mcpId },
      },
      {
        action: 'attachment.uploaded',
        entity_id: att2.id,
        after: { status: 'uploaded', via: 'web' },
      },
      {
        action: 'attachment.create',
        entity_id: att3.id,
        after: { status: 'pending_upload', via: 'cli', tokenId: cliId },
      },
      {
        action: 'attachment.uploaded',
        entity_id: att3.id,
        after: { status: 'uploaded', via: 'mcp', tokenId: mcpId },
      },
      {
        action: 'attachment.create',
        entity_id: att4.id,
        after: { status: 'pending_upload', via: 'web' },
      },
      {
        action: 'attachment.uploaded',
        entity_id: att4.id,
        after: { status: 'uploaded', via: 'web' },
      },
      {
        action: 'attachment.deleted',
        entity_id: att2.id,
        after: { status: 'deleted', via: 'web' },
      },
      {
        action: 'attachment.deleted',
        entity_id: att3.id,
        after: { status: 'deleted', via: 'mcp', tokenId: mcpId },
      },
    ]);
  });
});
