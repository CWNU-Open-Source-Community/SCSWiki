import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  randomUUID,
  sign as edSign,
  verify as edVerify,
} from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  API_PREFIX,
  ROUTES,
  assertQqSafe,
  botAskResponseSchema,
  botBindResponseSchema,
  botCommandResponseSchema,
  botErrorDetailsSchema,
  botEventsResponseSchema,
  botGroupsResponseSchema,
  botHelpResponseSchema,
  botLeaderboardResponseSchema,
  botMaterialsResponseSchema,
  botPageLookupResponseSchema,
  botQqBindingResponseSchema,
  botUnbindResponseSchema,
  createBindCodeResponseSchema,
  createBotClientResponseSchema,
  errorEnvelopeSchema,
  okResponseSchema,
  qqOfficialAckSchema,
  qqOfficialValidationResponseSchema,
  rotateBotSecretResponseSchema,
} from '@scswiki/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  buildAssistantChunksForPage,
  parseAssistantMarkdown,
} from '../../../../scripts/assistant-index';
import { buildApp } from '../../../src/app';
import { signature as botSignature } from '../../../src/bot/auth';
import { createContext, type Context } from '../../../src/context';
import { DatabaseUnavailable, type Database } from '../../../src/db/client';
import type { AssistantIndexFile } from '../../../src/index-file';
import { resetQqDeliveryState } from '../../../src/integrations/qq-official';
import { hmac } from '../../../src/lib/hmac';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

function qqEd25519PrivateKey(secret: string) {
  const seed = Buffer.from(secret.repeat(Math.ceil(32 / Buffer.byteLength(secret)))).subarray(
    0,
    32,
  );
  return createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
}

function assertSafeHttpResponse(res: LightMyRequestResponse) {
  expect(res.body.length).toBeGreaterThan(0);
  const parsed: unknown = res.json();
  const serialized = assertQqSafe(parsed);
  expect(serialized).toBe(res.body);
  assertQqSafe(res.body);
}

function p95Of(samplesMs: number[]): number {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

describe('G5 + G11 Bot API routes, HMAC/rotation/replay/scopes/CIDR/limits, qq_official_safe assertQqSafe, webhooks & p95 < 100ms', () => {
  let tempDir: string;
  let indexPath: string;
  let db: Database;
  let dbDown = false;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let llmCallCount = 0;

  let admin: Awaited<ReturnType<typeof testUser>>;
  let stdClient: { id: string; keyId: string; secret: string };
  let safeClient: { id: string; keyId: string; secret: string; qqAppId: string; qqSecret: string };

  async function writeFullTestIndex(targetPath: string) {
    const relFiles = [
      'docs/start/faq.md',
      'docs/start/sh.md',
      'docs/services/transfer-major.md',
      'docs/events/icpc.md',
    ];
    const chunks: AssistantIndexFile['chunks'] = [];
    for (const rel of relFiles) {
      try {
        const raw = await readFile(resolve(rel), 'utf8');
        const page = parseAssistantMarkdown(raw, resolve(rel));
        if (!page) continue;
        for (const chunk of buildAssistantChunksForPage(page)) {
          chunks.push({ ...chunk, embedding: [0.5, 0.5, 0.5, 0.5] });
        }
      } catch {
        // Optional file if absent in checkout
      }
    }
    chunks.push({
      id: 'course:computer-os:deadlock',
      file: 'docs/materials/computer-os.md',
      url: '/materials/computer-os',
      title: '计算机操作系统',
      description: '操作系统核心概念、进程同步与死锁讲义',
      category: 'study',
      content_type: 'experience',
      status: 'active',
      sources: [],
      headingPath: ['计算机操作系统', '死锁必要条件'],
      text: '死锁必要条件\n死锁的四个必要条件包括互斥条件、占有并等待、不可抢占和循环等待，实验脚本见 deadlock.py 与 https://scswiki.com/materials/computer-os。',
      embedding: [0.5, 0.5, 0.5, 0.5],
    });
    const indexFile: AssistantIndexFile = {
      version: 1,
      createdAt: new Date().toISOString(),
      gitCommit: '6c2540612ff007233d6d580cef2b3338e4205373',
      embeddingDimensions: 4,
      embeddingModel: 'test-embed',
      chunkCount: chunks.length,
      chunks,
    };
    await writeFile(targetPath, JSON.stringify(indexFile));
  }

  function signBotHeaders(
    client: { keyId: string; secret: string },
    method: 'GET' | 'POST',
    url: string,
    rawBody = '',
    overrides: {
      ts?: string;
      nonce?: string;
      sig?: string;
      ip?: string;
      origin?: string;
    } = {},
  ) {
    const ts = overrides.ts ?? String(Math.floor(Date.now() / 1000));
    const nonce = overrides.nonce ?? randomBytes(18).toString('base64url');
    const sig = overrides.sig ?? botSignature(client.secret, method, url, ts, nonce, rawBody);
    return {
      headers: {
        ...(rawBody ? { 'content-type': 'application/json' } : {}),
        'x-bot-key': client.keyId,
        'x-bot-timestamp': ts,
        'x-bot-nonce': nonce,
        'x-bot-signature': sig,
        ...(overrides.ip ? { 'x-forwarded-for': overrides.ip } : {}),
        ...(overrides.origin ? { origin: overrides.origin } : {}),
      },
      ts,
      nonce,
      sig,
    };
  }

  async function botRequest<T>(
    client: { keyId: string; secret: string },
    method: 'GET' | 'POST',
    url: string,
    bodyObj: Record<string, unknown> | undefined,
    schema: z.ZodType<T>,
    expectSafe: boolean,
    ip?: string,
  ): Promise<{ data: T; res: LightMyRequestResponse }> {
    const rawBody = bodyObj ? JSON.stringify(bodyObj) : '';
    const { headers } = signBotHeaders(client, method, url, rawBody, {
      ip,
      origin: 'https://scswiki.com',
    });
    const res = await app.inject({
      method,
      url,
      headers,
      ...(bodyObj ? { payload: rawBody } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    // Machine routes must NEVER return CORS headers even when Origin is sent
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    if (expectSafe) {
      assertSafeHttpResponse(res);
    }
    return { data: schema.parse(res.json()), res };
  }

  async function botErrorRequest(
    client: { keyId: string; secret: string },
    method: 'GET' | 'POST',
    url: string,
    bodyObj: Record<string, unknown> | undefined,
    expectedStatus: number,
    expectedCode: string,
    overrides: {
      ts?: string;
      nonce?: string;
      sig?: string;
      ip?: string;
    } = {},
  ) {
    const rawBody = bodyObj ? JSON.stringify(bodyObj) : '';
    const { headers } = signBotHeaders(client, method, url, rawBody, {
      ...overrides,
      origin: 'https://scswiki.com',
    });
    const res = await app.inject({
      method,
      url,
      headers,
      ...(bodyObj ? { payload: rawBody } : {}),
    });
    expect(res.statusCode, res.body).toBe(expectedStatus);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    // Every bot error response passes assertQqSafe AND carries details.text
    assertSafeHttpResponse(res);
    const env = errorEnvelopeSchema.parse(res.json());
    expect(env.error.code).toBe(expectedCode);
    const details = botErrorDetailsSchema.parse(env.error.details);
    expect(details.text.length).toBeGreaterThan(0);
    return { error: env.error, res };
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-api-bot-'));
    indexPath = join(tempDir, 'scswiki-rag-index.json');
    await writeFullTestIndex(indexPath);

    const rawDb = await testDatabase();
    db = {
      async query<T>(text: string, params?: readonly unknown[]) {
        if (dbDown) throw new DatabaseUnavailable();
        return rawDb.query<T>(text, params);
      },
      async tx<T>(work: Parameters<Database['tx']>[0]) {
        if (dbDown) throw new DatabaseUnavailable();
        return rawDb.tx(work) as Promise<T>;
      },
      withLock: (name, work) => rawDb.withLock(name, work),
      close: () => rawDb.close(),
    };

    const env = testEnv({
      SCS_CONTENT_REPO_DIR: process.cwd(),
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
      SCS_GITHUB_WEBHOOK_SECRET: 'github-webhook-test-secret-2026',
    });

    ctx = await createContext({
      env,
      db,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        rateLimitMax: 1000,
        dailyCap: 5000,
        embed: async (q) =>
          q.includes('量子引力') ? [-0.5, -0.5, -0.5, -0.5] : [0.5, 0.5, 0.5, 0.5],
        completeStream: async (_messages, onDelta) => {
          llmCallCount += 1;
          onDelta(
            '死锁的四个必要条件如下：\n- **互斥条件**：资源一次仅限一个进程占用\n- **占有并等待**：进程保持至少 $1$ 个资源并等待其他资源（耗时约 $06:00\\sim 08:30$ 批处理窗口）\n- **不可抢占**：已分配资源不可强行剥夺\n- **循环等待**：存在进程资源的循环等待链，详见 https://scswiki.com 与 `deadlock.py`。',
          );
        },
      },
    });
    app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });

    admin = await testUser(ctx, 'admin');

    const stdRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: 'OneBot标准机器人',
        kind: 'onebot',
        outputMode: 'standard',
        scopes: ['bot:read', 'bot:ask', 'bot:bind'],
      },
    });
    const stdParsed = createBotClientResponseSchema.parse(stdRes.json());
    stdClient = {
      id: stdParsed.client.id,
      keyId: stdParsed.client.keyId,
      secret: stdParsed.secret,
    };

    const qqSecret = 'qq-official-app-secret-ed25519-test';
    const qqAppId = '1020304050';
    const safeRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: 'QQ官方安全机器人',
        kind: 'qq_official',
        outputMode: 'qq_official_safe',
        scopes: ['bot:read', 'bot:ask', 'bot:bind'],
        qqAppId,
        qqAppSecret: qqSecret,
      },
    });
    const safeParsed = createBotClientResponseSchema.parse(safeRes.json());
    safeClient = {
      id: safeParsed.client.id,
      keyId: safeParsed.client.keyId,
      secret: safeParsed.secret,
      qqAppId,
      qqSecret,
    };
  }, 30000);

  afterEach(() => {
    dbDown = false;
    resetQqDeliveryState();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    dbDown = false;
    await app?.close();
    await db?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('verifies B3.8 HMAC vector, auth failures, nonce replay, scopes, CIDR, group mute/block, rate limits & secret rotation grace', async () => {
    // 1. Exact Frozen Contract B3.8 test vector
    const vectorBody =
      '{"text":"/资料 操作系统","messageId":"msg-0001","externalUserId":"10001","externalGroupId":"20002"}';
    expect(
      botSignature(
        'test-secret-do-not-use',
        'POST',
        '/api/v1/bot/command',
        '1798300800',
        'Zk3vQ1x9Lr7TnB2c',
        vectorBody,
      ),
    ).toBe('v1=b35ccbca50658e387abb65cc4b0d076ede30c7fd947235fe5ab1954040bbbedc');

    const targetUrl = `${ROUTES.botMaterials}?q=${encodeURIComponent('操作系统')}&externalUserId=auth-u1`;

    // 2. Unknown key -> 401 bot_auth_failed (and passes assertQqSafe)
    await botErrorRequest(
      { keyId: 'bk_UNKNOWNKEY00', secret: stdClient.secret },
      'GET',
      targetUrl,
      undefined,
      401,
      'bot_auth_failed',
    );

    // 3. Bad signature -> 401 bot_auth_failed, and does NOT consume the nonce!
    const preservedNonce = randomBytes(18).toString('base64url');
    await botErrorRequest(stdClient, 'GET', targetUrl, undefined, 401, 'bot_auth_failed', {
      nonce: preservedNonce,
      sig: 'v1=' + '0'.repeat(64),
    });

    // Using preservedNonce now with valid signature succeeds, and replaying it immediately fails with 401 bot_replayed!
    const validTs = String(Math.floor(Date.now() / 1000));
    const validSig = botSignature(stdClient.secret, 'GET', targetUrl, validTs, preservedNonce, '');
    const firstValid = await app.inject({
      method: 'GET',
      url: targetUrl,
      headers: {
        'x-bot-key': stdClient.keyId,
        'x-bot-timestamp': validTs,
        'x-bot-nonce': preservedNonce,
        'x-bot-signature': validSig,
      },
    });
    expect(firstValid.statusCode).toBe(200);

    await botErrorRequest(stdClient, 'GET', targetUrl, undefined, 401, 'bot_replayed', {
      ts: validTs,
      nonce: preservedNonce,
      sig: validSig,
    });

    // 4. Stale timestamp (>300s old and >300s future) -> 401 bot_auth_failed
    for (const delta of [-305, 305]) {
      const staleTs = String(Math.floor(Date.now() / 1000) + delta);
      await botErrorRequest(stdClient, 'GET', targetUrl, undefined, 401, 'bot_auth_failed', {
        ts: staleTs,
      });
    }

    // 5. Scope check (read-only client), CIDR allowlist, disabled client & secret rotation grace
    const createScoped = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: '受限测试机器人',
        kind: 'custom',
        outputMode: 'qq_official_safe',
        scopes: ['bot:read'],
        ipAllowlist: ['198.51.100.0/24'],
      },
    });
    const scopedParsed = createBotClientResponseSchema.parse(createScoped.json());
    const scopedClient = {
      id: scopedParsed.client.id,
      keyId: scopedParsed.client.keyId,
      secret: scopedParsed.secret,
    };

    // Disallowed IP -> 403 ip_not_allowed
    await botErrorRequest(scopedClient, 'GET', targetUrl, undefined, 403, 'ip_not_allowed', {
      ip: '203.0.113.9',
    });

    // Allowed IP + read endpoint -> 200
    await botRequest(
      scopedClient,
      'GET',
      targetUrl,
      undefined,
      botMaterialsResponseSchema,
      true,
      '198.51.100.42',
    );

    // Missing scope (`bot:ask` and `bot:bind`) -> 403 scope_missing
    await botErrorRequest(
      scopedClient,
      'POST',
      ROUTES.botAsk,
      {
        question: '什么是死锁？',
        messageId: `msg-${randomUUID()}`,
        externalUserId: 'u-scope-1',
      },
      403,
      'scope_missing',
      { ip: '198.51.100.42' },
    );
    await botErrorRequest(
      scopedClient,
      'POST',
      ROUTES.botQqUnbind,
      {
        messageId: `msg-${randomUUID()}`,
        externalUserId: 'u-scope-1',
      },
      403,
      'scope_missing',
      { ip: '198.51.100.42' },
    );

    // Secret rotation with graceSeconds: 3600 accepts BOTH old and new secrets!
    const oldSecret = scopedClient.secret;
    const rotGraceRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClientRotateSecret(scopedClient.id),
      headers: admin.headers,
      payload: { graceSeconds: 3600 },
    });
    const rotGrace = rotateBotSecretResponseSchema.parse(rotGraceRes.json());
    const newSecret = rotGrace.secret;
    expect(newSecret).not.toBe(oldSecret);

    await botRequest(
      { keyId: scopedClient.keyId, secret: oldSecret },
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=rot-u1`,
      undefined,
      botMaterialsResponseSchema,
      true,
      '198.51.100.42',
    );
    await botRequest(
      { keyId: scopedClient.keyId, secret: newSecret },
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=rot-u2`,
      undefined,
      botMaterialsResponseSchema,
      true,
      '198.51.100.42',
    );

    // Rotate with graceSeconds: 0 revokes previous secret immediately
    const rotZeroRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClientRotateSecret(scopedClient.id),
      headers: admin.headers,
      payload: { graceSeconds: 0 },
    });
    const rotZero = rotateBotSecretResponseSchema.parse(rotZeroRes.json());
    await botErrorRequest(
      { keyId: scopedClient.keyId, secret: newSecret },
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=rot-u3`,
      undefined,
      401,
      'bot_auth_failed',
      { ip: '198.51.100.42' },
    );
    scopedClient.secret = rotZero.secret;

    // Disable client -> 401 bot_auth_failed
    await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotClient(scopedClient.id),
      headers: admin.headers,
      payload: { status: 'disabled' },
    });
    await botErrorRequest(
      scopedClient,
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=rot-u4`,
      undefined,
      401,
      'bot_auth_failed',
      { ip: '198.51.100.42' },
    );

    // 6. Group statuses: active -> muted (204 empty body) -> blocked (403 group_blocked)
    const grpExternalId = 'grp-status-101';
    await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=grp-u1&externalUserKind=member_openid&externalGroupId=${grpExternalId}`,
      undefined,
      botMaterialsResponseSchema,
      true,
    );

    const groupsRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminBotClientGroups(safeClient.id),
      headers: admin.headers,
    });
    const grpRow = botGroupsResponseSchema
      .parse(groupsRes.json())
      .items.find((g) => g.externalGroupId === grpExternalId)!;

    await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotGroup(grpRow.id),
      headers: admin.headers,
      payload: { status: 'muted' },
    });
    const mutedUrl = `${ROUTES.botMaterials}?q=os&externalUserId=grp-u2&externalUserKind=member_openid&externalGroupId=${grpExternalId}`;
    const mutedHeaders = signBotHeaders(safeClient, 'GET', mutedUrl).headers;
    const mutedRes = await app.inject({ method: 'GET', url: mutedUrl, headers: mutedHeaders });
    expect(mutedRes.statusCode).toBe(204);
    expect(mutedRes.body).toBe('');

    await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotGroup(grpRow.id),
      headers: admin.headers,
      payload: { status: 'blocked' },
    });
    await botErrorRequest(
      safeClient,
      'GET',
      `${ROUTES.botMaterials}?q=os&externalUserId=grp-u3&externalUserKind=member_openid&externalGroupId=${grpExternalId}`,
      undefined,
      403,
      'group_blocked',
    );

    // 7. Rate limits: per-user read limit (10/min -> 11th 429) & per-group ask limit (askPerMinute: 2 -> 3rd 429)
    for (let i = 0; i < 10; i++) {
      await botRequest(
        safeClient,
        'GET',
        `${ROUTES.botEvents}?q=ICPC&externalUserId=rl-read-user&externalUserKind=user_openid`,
        undefined,
        botEventsResponseSchema,
        true,
      );
    }
    const rlReadErr = await botErrorRequest(
      safeClient,
      'GET',
      `${ROUTES.botEvents}?q=ICPC&externalUserId=rl-read-user&externalUserKind=user_openid`,
      undefined,
      429,
      'rate_limited',
    );
    expect(Number(rlReadErr.res.headers['retry-after'])).toBeGreaterThan(0);

    // Create a group with askPerMinute = 2 and verify 3rd ask across distinct users hits 429
    const rlGroupExt = 'grp-rl-ask-202';
    await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botEvents}?q=ICPC&externalUserId=rl-init&externalUserKind=member_openid&externalGroupId=${rlGroupExt}`,
      undefined,
      botEventsResponseSchema,
      true,
    );
    const groupsRes2 = await app.inject({
      method: 'GET',
      url: ROUTES.adminBotClientGroups(safeClient.id),
      headers: admin.headers,
    });
    const rlGrpRow = botGroupsResponseSchema
      .parse(groupsRes2.json())
      .items.find((g) => g.externalGroupId === rlGroupExt)!;
    await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotGroup(rlGrpRow.id),
      headers: admin.headers,
      payload: { askPerMinute: 2 },
    });

    for (let i = 0; i < 2; i++) {
      await botRequest(
        safeClient,
        'POST',
        ROUTES.botAsk,
        {
          question: '死锁的四个必要条件是什么？',
          messageId: `msg-grp-rl-${i}-${randomUUID()}`,
          externalUserId: `grp-ask-member-${i}`,
          externalUserKind: 'member_openid',
          externalGroupId: rlGroupExt,
        },
        botAskResponseSchema,
        true,
      );
    }
    await botErrorRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      {
        question: '死锁的四个必要条件是什么？',
        messageId: `msg-grp-rl-2-${randomUUID()}`,
        externalUserId: 'grp-ask-member-2',
        externalUserKind: 'member_openid',
        externalGroupId: rlGroupExt,
      },
      429,
      'rate_limited',
    );
  });

  it('exercises all Bot endpoints, aliases, /bot/command variants, standard vs forced qq_official_safe, unsafe names, celebrations & 4xx/5xx assertQqSafe', async () => {
    // 1. Seed a user whose displayName deliberately contains URLs, domains, IPv4, and email to test safe sanitization!
    const unsafeStudent = await testUser(ctx, 'student');
    await db.query(
      "UPDATE users SET display_name = '林https://a.cn 10.0.0.1 Node.js' WHERE id = $1",
      [unsafeStudent.id],
    );
    await db.query(
      `INSERT INTO contribution_ledger(user_id, kind, delta_points, semester_key, reviewer_id, note)
       VALUES ($1, 'adjustment', 120, '2026-Fall', $2, '测试机器人榜单积分')`,
      [unsafeStudent.id, admin.id],
    );

    // 2. Test qq_official client FORCES qq_official_safe even when caller explicitly requests outputMode=standard!
    const { data: forcedSafeMat } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botMaterials}?q=${encodeURIComponent('操作系统')}&externalUserId=safe-u1&externalUserKind=user_openid&outputMode=standard`,
      undefined,
      botMaterialsResponseSchema,
      true,
    );
    expect(forcedSafeMat.outputMode).toBe('qq_official_safe');
    expect(forcedSafeMat.items.length).toBeGreaterThan(0);
    expect('url' in forcedSafeMat.items[0]).toBe(false);

    // Standard client returns standard by default (with url) and can opt into qq_official_safe
    const { data: stdMat } = await botRequest(
      stdClient,
      'GET',
      `${ROUTES.botMaterials}?q=%23M-OS&externalUserId=std-u1`,
      undefined,
      botMaterialsResponseSchema,
      false,
    );
    expect(stdMat.outputMode).toBe('standard');
    if (stdMat.outputMode === 'standard') {
      expect(stdMat.items[0].url).toContain('/materials/computer-os');
    }

    const { data: noMatchMat } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botMaterials}?q=${encodeURIComponent('绝不存在的课程XYZ')}&externalUserId=safe-u1&externalUserKind=user_openid`,
      undefined,
      botMaterialsResponseSchema,
      true,
    );
    expect(noMatchMat.items).toEqual([]);

    // 3. GET /bot/events (keyword, empty q, #E-ICPC) in standard & safe mode
    const { data: stdEvt } = await botRequest(
      stdClient,
      'GET',
      `${ROUTES.botEvents}?q=ICPC&externalUserId=std-u2`,
      undefined,
      botEventsResponseSchema,
      false,
    );
    expect(stdEvt.items.length).toBeGreaterThan(0);

    const { data: safeEvt } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botEvents}?q=%23E-ICPC&externalUserId=safe-u2&externalUserKind=user_openid`,
      undefined,
      botEventsResponseSchema,
      true,
    );
    expect(safeEvt.outputMode).toBe('qq_official_safe');
    expect(safeEvt.items[0].searchCode).toBe('#E-ICPC');

    // 4. GET /bot/page-lookup and alias GET /bot/page
    const { data: stdPage } = await botRequest(
      stdClient,
      'GET',
      `${ROUTES.botPageLookup}?q=${encodeURIComponent('报到')}&externalUserId=std-u3`,
      undefined,
      botPageLookupResponseSchema,
      false,
    );
    expect(stdPage.items.length).toBeGreaterThan(0);

    const { data: aliasSafePage } = await botRequest(
      safeClient,
      'GET',
      `${API_PREFIX}/bot/page?q=%23P-START-SH&externalUserId=safe-u3&externalUserKind=user_openid`,
      undefined,
      botPageLookupResponseSchema,
      true,
    );
    expect(aliasSafePage.command).toBe('page_lookup');
    expect(aliasSafePage.items[0].searchCode).toBe('#P-START-SH');

    // 5. GET /bot/leaderboard (with unsafe user displayName sanitized in safe mode!) + 400 invalid_semester
    const { data: safeBoard } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botLeaderboard}?scope=semester&semester=2026-Fall&externalUserId=safe-u4&externalUserKind=user_openid`,
      undefined,
      botLeaderboardResponseSchema,
      true,
    );
    expect(safeBoard.items.length).toBeGreaterThan(0);
    expect(safeBoard.items[0].displayName).toContain('Node·js');
    expect(safeBoard.items[0].displayName).not.toContain('https://');

    await botErrorRequest(
      safeClient,
      'GET',
      `${ROUTES.botLeaderboard}?semester=2026-Invalid&externalUserId=safe-u4&externalUserKind=user_openid`,
      undefined,
      400,
      'invalid_semester',
    );

    // 6. QQ Binding lifecycle: unbound GET, POST bind (with NFKC lowercase), idempotent replay, celebration delivery, group privacy, unbind
    const { data: unboundMe } = await botRequest(
      safeClient,
      'GET',
      `${API_PREFIX}/bot/qq/me?externalUserId=openid-bind-1&externalUserKind=user_openid`,
      undefined,
      botQqBindingResponseSchema,
      true,
    );
    expect(unboundMe.items).toEqual([]);
    expect(unboundMe.text).toContain('还没有绑定 SCSWiki 账号');
    expect(unboundMe.text).toContain('/bind 6位码');

    // Generate bind code on web for unsafeStudent
    const bindCodeWeb = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: unsafeStudent.headers,
      payload: {},
    });
    const { code, command: webBindCommand } = createBindCodeResponseSchema.parse(
      bindCodeWeb.json(),
    );
    expect(webBindCommand).toBe(`/bind ${code}`);

    // Bind via alias POST /api/v1/bot/qq/bind with lowercase code & unsafe displayName -> passes assertQqSafe!
    const bindMsgId = `qq-bind-msg-${randomUUID()}`;
    const bindPayload = {
      code: code.toLowerCase(),
      messageId: bindMsgId,
      externalUserId: 'openid-bind-1',
      externalUserKind: 'user_openid' as const,
      externalGroupId: null,
    };
    const { data: boundRes } = await botRequest(
      safeClient,
      'POST',
      `${API_PREFIX}/bot/qq/bind`,
      bindPayload,
      botBindResponseSchema,
      true,
    );
    expect(boundRes.command).toBe('bind');
    expect(boundRes.items).toHaveLength(1);
    expect(boundRes.text).toContain('发送 /me 查看贡献');

    // Idempotent replay with same messageId & payload returns identical bound response; different payload -> 409 idempotency_key_reused
    const { data: boundReplay } = await botRequest(
      safeClient,
      'POST',
      `${API_PREFIX}/bot/qq/bind`,
      bindPayload,
      botBindResponseSchema,
      true,
    );
    expect(boundReplay.meta.requestId).toBe(boundRes.meta.requestId);

    await botErrorRequest(
      safeClient,
      'POST',
      `${API_PREFIX}/bot/qq/bind`,
      { ...bindPayload, externalUserId: 'openid-bind-other' },
      409,
      'idempotency_key_reused',
    );

    // Trying to bind the already-bound external user to another user's code -> 409 external_already_bound
    const otherStudent = await testUser(ctx, 'student');
    const otherCodeRes = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: otherStudent.headers,
      payload: {},
    });
    const otherCode = createBindCodeResponseSchema.parse(otherCodeRes.json()).code;
    await botErrorRequest(
      safeClient,
      'POST',
      ROUTES.botQqBinding,
      {
        code: otherCode,
        messageId: `qq-bind-conflict-${randomUUID()}`,
        externalUserId: 'openid-bind-1',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      409,
      'external_already_bound',
    );

    // Insert a pending submission.approved celebration containing URLs/domains/IPs!
    await db.query(
      `INSERT INTO notifications(user_id, kind, dedupe_key, payload)
       VALUES ($1, 'submission.approved', $2, $3::jsonb)`,
      [
        unsafeStudent.id,
        `submission.approved:${randomUUID()}`,
        JSON.stringify({
          title: '访问 https://scswiki.com 与 www.test.cn 及 192.168.1.1 的 main.py 讲义',
          points: 35,
        }),
      ],
    );

    // Private chat GET /bot/qq-binding delivers celebration notice once, sanitized by assertQqSafe!
    const { data: boundProfile } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botQqBinding}?externalUserId=openid-bind-1&externalUserKind=user_openid`,
      undefined,
      botQqBindingResponseSchema,
      true,
    );
    expect(boundProfile.items).toHaveLength(1);
    expect(boundProfile.meta.notices).toHaveLength(1);
    expect(boundProfile.meta.notices[0]).toContain('🎉 恭喜');
    expect(boundProfile.text).toContain('🎉 恭喜');

    // Second GET /bot/qq-binding has empty notices (at-most-once delivery)
    const { data: boundProfileSecond } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botQqBinding}?externalUserId=openid-bind-1&externalUserKind=user_openid`,
      undefined,
      botQqBindingResponseSchema,
      true,
    );
    expect(boundProfileSecond.meta.notices).toEqual([]);

    // Group chat GET /bot/qq-binding omits private account items & pending count
    const { data: groupBoundProfile } = await botRequest(
      safeClient,
      'GET',
      `${ROUTES.botQqBinding}?externalUserId=openid-bind-1&externalUserKind=user_openid&externalGroupId=grp-privacy-1`,
      undefined,
      botQqBindingResponseSchema,
      true,
    );
    expect(groupBoundProfile.items).toEqual([]);

    // Invalid bind code -> 400 bind_code_invalid, and 5 failures per external user -> 429 rate_limited
    for (let i = 0; i < 5; i++) {
      await botErrorRequest(
        safeClient,
        'POST',
        ROUTES.botQqBinding,
        {
          code: '234567',
          messageId: `bad-code-${i}-${randomUUID()}`,
          externalUserId: 'openid-brute-user',
          externalUserKind: 'user_openid',
          externalGroupId: null,
        },
        400,
        'bind_code_invalid',
      );
    }
    await botErrorRequest(
      safeClient,
      'POST',
      ROUTES.botQqBinding,
      {
        code: '234567',
        messageId: `bad-code-6-${randomUUID()}`,
        externalUserId: 'openid-brute-user',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      429,
      'rate_limited',
    );

    // Unbind bound user -> 200, unbind again when unbound -> still 200
    const { data: unbind1 } = await botRequest(
      safeClient,
      'POST',
      ROUTES.botQqUnbind,
      {
        messageId: `unbind-1-${randomUUID()}`,
        externalUserId: 'openid-bind-1',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      botUnbindResponseSchema,
      true,
    );
    expect(unbind1.text).toContain('已解除绑定');

    const { data: unbind2 } = await botRequest(
      safeClient,
      'POST',
      ROUTES.botQqUnbind,
      {
        messageId: `unbind-2-${randomUUID()}`,
        externalUserId: 'openid-bind-1',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      botUnbindResponseSchema,
      true,
    );
    expect(unbind2.text).toContain('当前没有绑定的账号');

    // 7. POST /bot/ask: normal >180-char structured answer (LaTeX/Markdown stripped, never truncated at 180!), no-basis prompt, idempotency replay, privacy boundary, 400 question_invalid
    const beforeLlm = llmCallCount;
    const askMsgId = `ask-idem-${randomUUID()}`;
    const askPayload = {
      question: '死锁的四个必要条件是什么？',
      messageId: askMsgId,
      externalUserId: 'ask-u-main',
      externalUserKind: 'user_openid' as const,
      externalGroupId: null,
    };
    const { data: askAns } = await botRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      askPayload,
      botAskResponseSchema,
      true,
    );
    expect(askAns.meta.degraded).toBe(false);
    expect(askAns.meta.truncated).toBe(false);
    expect([...askAns.text].length).toBeGreaterThan(180);
    expect([...askAns.text].length).toBeLessThanOrEqual(600);
    expect(askAns.text).toContain('💡 知识库解答\n');
    expect(askAns.text).toContain('• 占有并等待：进程保持至少 1 个资源');
    expect(askAns.text).toContain('06:00~08:30');
    expect(askAns.text).not.toContain('$');
    expect(askAns.text).not.toContain('\\sim');
    expect(askAns.text).toContain('📍 来源：SCSWiki 资料库 › 操作系统\n🔎 站内搜索码：#M-OS');
    expect(llmCallCount).toBe(beforeLlm + 1);

    const { data: askReplay } = await botRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      askPayload,
      botAskResponseSchema,
      true,
    );
    expect(askReplay.text).toBe(askAns.text);
    expect(llmCallCount).toBe(beforeLlm + 1);

    // No-basis question returns friendly scswiki guidance without `.com` and passes assertQqSafe
    const { data: askNoBasis } = await botRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      {
        question: '量子引力曲率引擎怎么维修？',
        messageId: `ask-nobasis-${randomUUID()}`,
        externalUserId: 'ask-u-nobasis',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      botAskResponseSchema,
      true,
    );
    expect(askNoBasis.text).toContain('🔎 暂未在 SCSWiki 找到相关记录');
    expect(askNoBasis.text).toContain('/ask 转专业条件');
    expect(llmCallCount).toBe(beforeLlm + 1);

    // Privacy boundary question skips LLM
    await botRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      {
        question: '帮我查一下某位同学的学号、身份证号和手机号',
        messageId: `ask-priv-${randomUUID()}`,
        externalUserId: 'ask-u-priv',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      botAskResponseSchema,
      true,
    );
    expect(llmCallCount).toBe(beforeLlm + 1);

    await botErrorRequest(
      safeClient,
      'POST',
      ROUTES.botAsk,
      {
        question: '啊',
        messageId: `ask-short-${randomUUID()}`,
        externalUserId: 'ask-u-short',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      },
      400,
      'question_invalid',
    );

    // 404 and 503 error responses on /api/v1/bot/* ALSO pass assertQqSafe!
    await botErrorRequest(
      safeClient,
      'GET',
      `${API_PREFIX}/bot/nonexistent-route`,
      undefined,
      404,
      'not_found',
    );

    dbDown = true;
    await botErrorRequest(
      safeClient,
      'GET',
      `${ROUTES.botLeaderboard}?externalUserId=dbdown-u1&externalUserKind=user_openid`,
      undefined,
      503,
      'database_unavailable',
    );
    dbDown = false;

    // 8. POST /bot/command across ALL English & Chinese command patterns in standard + qq_official_safe modes!
    const expectedSafeHelpText = [
      '📖 SCSWiki 助手指令',
      '• /docs 操作系统 — 检索课程资料',
      '• /events ICPC — 查询竞赛与活动',
      '• /guide 转专业 — 检索校园办事指南',
      '• /ask 门禁时间 — AI 知识库问答',
      '• /rank — 查看共建贡献榜（总榜：/rank all）',
      '• /me ｜ /bind 6位码 ｜ /unbind — 账号与积分',
    ].join('\n');

    const { data: stdHelpRes } = await botRequest(
      stdClient,
      'POST',
      ROUTES.botCommand,
      {
        text: '/help',
        messageId: `cmd-std-help-${randomUUID()}`,
        externalUserId: 'cmd-std-help-u1',
        externalGroupId: null,
      },
      botHelpResponseSchema,
      false,
    );
    expect(stdHelpRes.outputMode).toBe('standard');
    expect(stdHelpRes.text).toBe(`${expectedSafeHelpText}\n\n👉 ${ctx.env.siteOrigin}`);

    const freshBindWeb = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: otherStudent.headers,
      payload: {},
    });
    const freshCmdCode = createBindCodeResponseSchema.parse(freshBindWeb.json()).code;

    const enBindStudent = await testUser(ctx, 'student');
    const enBindWeb = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: enBindStudent.headers,
      payload: {},
    });
    const enCmdCode = createBindCodeResponseSchema.parse(enBindWeb.json()).code;

    const commandCases: Array<{
      text: string;
      expectedCommand: string;
      user: string;
      expectTextContains?: string;
    }> = [
      // English primary commands, aliases, case-insensitivity, NFKC & missing-arg fallbacks
      {
        text: '/help',
        expectedCommand: 'help',
        user: 'en-u1',
        expectTextContains: expectedSafeHelpText,
      },
      { text: '/HELP', expectedCommand: 'help', user: 'en-u1' },
      { text: '/docs 操作系统', expectedCommand: 'materials', user: 'en-u1' },
      { text: '/DOCS 操作系统', expectedCommand: 'materials', user: 'en-u1' },
      { text: '/materials 操作系统', expectedCommand: 'materials', user: 'en-u2' },
      { text: '/course 操作系统', expectedCommand: 'materials', user: 'en-u2' },
      { text: '/docs', expectedCommand: 'help', user: 'en-u2' },
      { text: '/events ICPC', expectedCommand: 'events', user: 'en-u2' },
      { text: '/events', expectedCommand: 'events', user: 'en-u3' },
      { text: '/event ICPC', expectedCommand: 'events', user: 'en-u3' },
      { text: '/guide 转专业', expectedCommand: 'page_lookup', user: 'en-u3' },
      { text: '/service 报到', expectedCommand: 'page_lookup', user: 'en-u3' },
      { text: '/find 报到', expectedCommand: 'page_lookup', user: 'en-u4' },
      { text: '/search 转专业', expectedCommand: 'page_lookup', user: 'en-u4' },
      { text: '/guide', expectedCommand: 'help', user: 'en-u4' },
      {
        text: '/rank',
        expectedCommand: 'leaderboard',
        user: 'en-u4',
        expectTextContains: '学期贡献榜',
      },
      {
        text: '/rank all',
        expectedCommand: 'leaderboard',
        user: 'en-u5',
        expectTextContains: '贡献总榜',
      },
      {
        text: '/RANK ALL',
        expectedCommand: 'leaderboard',
        user: 'en-u5',
        expectTextContains: '贡献总榜',
      },
      { text: '/top', expectedCommand: 'leaderboard', user: 'en-u5' },
      {
        text: '/leaderboard all',
        expectedCommand: 'leaderboard',
        user: 'en-u5',
        expectTextContains: '贡献总榜',
      },
      {
        text: '/me',
        expectedCommand: 'qq_binding',
        user: 'en-u6',
        expectTextContains: '/bind 6位码',
      },
      { text: '/points', expectedCommand: 'qq_binding', user: 'en-u6' },
      { text: '/profile', expectedCommand: 'qq_binding', user: 'en-u6' },
      {
        text: `/Bind ${enCmdCode.toLowerCase()}`,
        expectedCommand: 'bind',
        user: 'en-u6',
        expectTextContains: '发送 /me 查看贡献',
      },
      { text: '/bind 234567', expectedCommand: 'bind', user: 'en-u7' }, // user-level error -> HTTP 200!
      { text: '/bind', expectedCommand: 'help', user: 'en-u7' },
      { text: '/unbind', expectedCommand: 'unbind', user: 'en-u6' },
      { text: '/ask 死锁的四个必要条件', expectedCommand: 'ask', user: 'en-ask-u1' },
      { text: '/q 死锁的四个必要条件', expectedCommand: 'ask', user: 'en-ask-u2' },
      { text: '/ask', expectedCommand: 'help', user: 'en-u7' },

      // Existing Chinese commands & quick codes (100% backward compatibility)
      { text: '/资料 操作系统', expectedCommand: 'materials', user: 'cmd-u1' },
      { text: '#M-OS', expectedCommand: 'materials', user: 'cmd-u1' },
      { text: '/活动 ICPC', expectedCommand: 'events', user: 'cmd-u1' },
      { text: '#E-ICPC', expectedCommand: 'events', user: 'cmd-u1' },
      { text: '/服务 报到', expectedCommand: 'page_lookup', user: 'cmd-u1' },
      { text: '#P-START-SH', expectedCommand: 'page_lookup', user: 'cmd-u1' },
      { text: '/榜', expectedCommand: 'leaderboard', user: 'cmd-u2' },
      {
        text: '/榜 总榜',
        expectedCommand: 'leaderboard',
        user: 'cmd-u2',
        expectTextContains: '贡献总榜',
      },
      { text: '/我的贡献', expectedCommand: 'qq_binding', user: 'cmd-u3' },
      { text: `/绑定 ${freshCmdCode}`, expectedCommand: 'bind', user: 'cmd-u3' },
      { text: '/绑定 234567', expectedCommand: 'bind', user: 'cmd-u4' }, // user-level error -> HTTP 200!
      { text: '/解绑', expectedCommand: 'unbind', user: 'cmd-u3' },
      { text: '/问 死锁的四个必要条件', expectedCommand: 'ask', user: 'cmd-u5' },
      { text: '@机器人 死锁的四个必要条件', expectedCommand: 'ask', user: 'cmd-u6' },
      {
        text: '/帮助',
        expectedCommand: 'help',
        user: 'cmd-u2',
        expectTextContains: expectedSafeHelpText,
      },
      {
        text: '/不存在的未知指令 参数',
        expectedCommand: 'help',
        user: 'cmd-u2',
        expectTextContains: expectedSafeHelpText,
      },
    ];

    for (const tc of commandCases) {
      const { data } = await botRequest(
        safeClient,
        'POST',
        ROUTES.botCommand,
        {
          text: tc.text,
          messageId: `cmd-${randomUUID()}`,
          externalUserId: tc.user,
          externalUserKind: 'user_openid',
          externalGroupId: null,
        },
        botCommandResponseSchema,
        true,
      );
      expect(data.command, `input: ${tc.text}`).toBe(tc.expectedCommand);
      if (tc.expectedCommand === 'help') {
        const helpData = botHelpResponseSchema.parse(data);
        expect(helpData.text).toBe(expectedSafeHelpText);
      }
      if (tc.expectTextContains) {
        expect(data.text, `input: ${tc.text}`).toContain(tc.expectTextContains);
      }
    }
  });

  it('validates QQ Official webhook (op:13 Ed25519, forged plain_token 400, op:0 ACK/dedupe/passive reply) & GitHub webhook', async () => {
    const privKey = qqEd25519PrivateKey(safeClient.qqSecret);
    const pubKey = createPublicKey(privKey);
    const qqWebhookUrl = ROUTES.webhookQqOfficial(safeClient.id);

    // 1. Unknown botClientId -> 404 not_found (passes assertQqSafe)
    const unknownRes = await app.inject({
      method: 'POST',
      url: ROUTES.webhookQqOfficial(randomUUID()),
      payload: { op: 13, d: { plain_token: 'AbCdEf123456', event_ts: '1798300800' } },
    });
    expect(unknownRes.statusCode).toBe(404);
    assertSafeHttpResponse(unknownRes);

    // 2. Mismatching X-Bot-Appid -> 401 signature_invalid
    const badAppIdRes = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: { 'x-bot-appid': 'wrong-app-id' },
      payload: { op: 13, d: { plain_token: 'AbCdEf123456', event_ts: '1798300800' } },
    });
    expect(badAppIdRes.statusCode).toBe(401);
    assertSafeHttpResponse(badAppIdRes);
    expect(errorEnvelopeSchema.parse(badAppIdRes.json()).error.code).toBe('signature_invalid');

    // 3. op: 13 valid callback verification -> Ed25519 signature verified with public key!
    const validOp13 = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: { 'x-bot-appid': safeClient.qqAppId },
      payload: { op: 13, d: { plain_token: 'PlainToken2026XYZ', event_ts: '1798300800' } },
    });
    expect(validOp13.statusCode).toBe(200);
    const op13Data = qqOfficialValidationResponseSchema.parse(validOp13.json());
    expect(op13Data.plain_token).toBe('PlainToken2026XYZ');
    expect(
      edVerify(
        null,
        Buffer.from('1798300800PlainToken2026XYZ'),
        pubKey,
        Buffer.from(op13Data.signature, 'hex'),
      ),
    ).toBe(true);

    // 4. op: 13 forged plain_token (attempting signing oracle with event JSON or punctuation) -> 400 validation_failed!
    for (const forgedToken of ['{"op":0,"t":"C2C_MESSAGE_CREATE"}', 'short', 'bad_token!']) {
      const forgedRes = await app.inject({
        method: 'POST',
        url: qqWebhookUrl,
        headers: { 'x-bot-appid': safeClient.qqAppId },
        payload: { op: 13, d: { plain_token: forgedToken, event_ts: '1798300800' } },
      });
      expect(forgedRes.statusCode).toBe(400);
      assertSafeHttpResponse(forgedRes);
      expect(errorEnvelopeSchema.parse(forgedRes.json()).error.code).toBe('validation_failed');
    }

    // 5. op: 0 bad signature -> 401 signature_invalid
    const badSigOp0 = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-signature-ed25519': 'a'.repeat(128),
      },
      payload: { op: 0, t: 'C2C_MESSAGE_CREATE', d: { id: 'msg-bad' } },
    });
    expect(badSigOp0.statusCode).toBe(401);
    assertSafeHttpResponse(badSigOp0);

    // 6. op: 0 valid Ed25519 event -> immediate { op: 12 } ACK, async passive reply to api.bot.qq.com, and deduplication!
    const sentPassivePayloads: Array<{ url: string; body: string }> = [];
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.bot.qq.com/app/getAppAccessToken') {
        return new Response(
          JSON.stringify({ access_token: 'qq-mock-access-token', expires_in: 7200 }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      if (url.startsWith('https://api.bot.qq.com/v2/')) {
        const bodyStr = String(init?.body ?? '');
        const parsedBody = JSON.parse(bodyStr) as {
          msg_type: number;
          keyboard?: unknown;
        };
        if (bodyStr.includes('ROBOT1.ab_FAIL_DELIVERY')) {
          return new Response(JSON.stringify({ code: 304023 }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (bodyStr.includes('ROBOT1.ab_KB_BLOCK') && parsedBody.keyboard) {
          return new Response(JSON.stringify({ code: 304037, message: '没有按钮组件权限' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (bodyStr.includes('ROBOT1.ab_URL_BLOCK') && bodyStr.includes('https://')) {
          return new Response(JSON.stringify({ code: 304003, message: '不允许发送URL' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (bodyStr.includes('ROBOT1.ab_MD_BLOCK') && parsedBody.msg_type === 2) {
          return new Response(JSON.stringify({ code: 304036, message: '不允许发送原生markdown' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        sentPassivePayloads.push({ url, body: bodyStr });
        return new Response(JSON.stringify({ id: 'reply-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    });

    const deliveredTelemetryLogs: Array<{
      event: string;
      command: string;
      tier: string;
      fallbackCode: number | null;
    }> = [];
    const origConsoleInfo = console.info;
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('"qq.webhook.delivered"')) {
        deliveredTelemetryLogs.push(
          JSON.parse(args[0]) as {
            event: string;
            command: string;
            tier: string;
            fallbackCode: number | null;
          },
        );
      }
      origConsoleInfo(...args);
    });

    const msgId = `qq-inbound-${randomUUID()}`;
    const eventRaw = JSON.stringify({
      op: 0,
      id: `evt-${randomUUID()}`,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: msgId,
        content: '<@!12345> /资料 操作系统',
        group_openid: 'GROUP_OPENID_888',
        author: { member_openid: 'MEMBER_OPENID_999' },
        message_scene: {
          source: 'default',
          ext: ['msg_idx=REFIDX_GroupQuoteToken01=='],
        },
      },
    });
    const eventTs = String(Math.floor(Date.now() / 1000));
    const eventSig = edSign(
      null,
      Buffer.concat([Buffer.from(eventTs), Buffer.from(eventRaw)]),
      privKey,
    ).toString('hex');

    const op0Res = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': eventTs,
        'x-signature-ed25519': eventSig,
      },
      payload: eventRaw,
    });
    expect(op0Res.statusCode).toBe(200);
    expect(qqOfficialAckSchema.parse(op0Res.json())).toEqual({ op: 12 });

    // Wait for background processEvent to finish
    for (let attempt = 0; attempt < 40; attempt++) {
      const [row] = await db.query<{ status: string }>(
        'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [safeClient.id, msgId],
      );
      if (row?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(sentPassivePayloads).toHaveLength(1);
    expect(sentPassivePayloads[0].url).toBe(
      'https://api.bot.qq.com/v2/groups/GROUP_OPENID_888/messages',
    );
    const passiveJson = JSON.parse(sentPassivePayloads[0].body) as {
      msg_type: number;
      msg_id: string;
      msg_seq: number;
      markdown: { content: string };
      keyboard: {
        content: {
          rows: Array<{
            buttons: Array<{
              render_data: { label: string; style: number };
              action: { type: number; data: string; enter?: boolean };
            }>;
          }>;
        };
      };
      message_reference?: { message_id: string };
      content?: string;
    };
    expect('content' in passiveJson).toBe(false);
    expect(passiveJson.msg_type).toBe(2);
    expect(passiveJson.msg_id).toBe(msgId);
    expect(passiveJson.msg_seq).toBe(1);
    expect(passiveJson.message_reference).toEqual({
      message_id: 'REFIDX_GroupQuoteToken01==',
    });
    expect(passiveJson.markdown.content.startsWith('### 📚 课程资料 · ')).toBe(true);
    expect(passiveJson.markdown.content).toContain('操作系统');
    expect(passiveJson.markdown.content).toContain(
      '[🔗SCSWiki 资料库 › 操作系统](https://scswiki.com/materials/computer-os)（搜索码 **#M-OS**）',
    );
    const matRows = passiveJson.keyboard.content.rows;
    expect(matRows.map((row) => row.buttons.map((b) => b.render_data.label))).toEqual([
      ['看资料页', '换门课程'],
      ['贡献排行'],
    ]);
    expect(matRows[0]!.buttons[1]!.action.enter).toBe(false);
    expect(deliveredTelemetryLogs[0]).toEqual({
      event: 'qq.webhook.delivered',
      command: 'materials',
      tier: 'markdown_links_kb',
      fallbackCode: null,
    });

    const [inboundDone] = await db.query<{
      status: string;
      replies_sent: number;
      payload: unknown;
    }>(
      'SELECT status, replies_sent::int, payload FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
      [safeClient.id, msgId],
    );
    expect(inboundDone).toEqual({ status: 'done', replies_sent: 1, payload: null });

    // Redelivering the exact same event returns { op: 12 } and does NOT send a second reply!
    const dupOp0Res = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': eventTs,
        'x-signature-ed25519': eventSig,
      },
      payload: eventRaw,
    });
    expect(dupOp0Res.statusCode).toBe(200);
    expect(qqOfficialAckSchema.parse(dupOp0Res.json())).toEqual({ op: 12 });
    await new Promise((r) => setTimeout(r, 40));
    expect(sentPassivePayloads).toHaveLength(1);

    // 6b. Regression: 140-char Tencent d.id containing `.ab` on GROUP_AT_MESSAGE_CREATE (@bot /help & @bot /帮助) + C2C private reply without leading newline + payload_invalid vs delivery_failed last_error!
    const expectedHelpReply = [
      '📖 SCSWiki 助手指令',
      '• /docs 操作系统 — 检索课程资料',
      '• /events ICPC — 查询竞赛与活动',
      '• /guide 转专业 — 检索校园办事指南',
      '• /ask 门禁时间 — AI 知识库问答',
      '• /rank — 查看共建贡献榜（总榜：/rank all）',
      '• /me ｜ /bind 6位码 ｜ /unbind — 账号与积分',
    ].join('\n');
    const longGroupOpenId = 'GROUP_OPENID_' + 'G'.repeat(130);
    const longMemberOpenId = 'MEMBER_OPENID_' + 'M'.repeat(130);

    for (const [idx, rawCmd] of [
      ['X', '<@!12345> /help'],
      ['Y', '<@!12345> /帮助'],
    ] as const) {
      const longMsgId = 'ROBOT1.ab_' + idx.repeat(130);
      expect(longMsgId).toHaveLength(140);
      const beforeCount = sentPassivePayloads.length;
      const longEventRaw = JSON.stringify({
        op: 0,
        id: `evt-long-${idx}-${randomUUID()}`,
        t: 'GROUP_AT_MESSAGE_CREATE',
        d: {
          id: longMsgId,
          content: rawCmd,
          group_openid: longGroupOpenId,
          author: { member_openid: longMemberOpenId },
        },
      });
      const longTs = String(Math.floor(Date.now() / 1000));
      const longSig = edSign(
        null,
        Buffer.concat([Buffer.from(longTs), Buffer.from(longEventRaw)]),
        privKey,
      ).toString('hex');

      const longRes = await app.inject({
        method: 'POST',
        url: qqWebhookUrl,
        headers: {
          'content-type': 'application/json',
          'x-bot-appid': safeClient.qqAppId,
          'x-signature-timestamp': longTs,
          'x-signature-ed25519': longSig,
        },
        payload: longEventRaw,
      });
      expect(longRes.statusCode).toBe(200);
      expect(qqOfficialAckSchema.parse(longRes.json())).toEqual({ op: 12 });

      for (let attempt = 0; attempt < 40; attempt++) {
        const [row] = await db.query<{ status: string }>(
          'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
          [safeClient.id, longMsgId],
        );
        if (row?.status === 'done' || row?.status === 'dead') break;
        await new Promise((r) => setTimeout(r, 20));
      }

      expect(sentPassivePayloads).toHaveLength(beforeCount + 1);
      const delivered = sentPassivePayloads[beforeCount]!;
      expect(delivered.url).toBe(
        `https://api.bot.qq.com/v2/groups/${encodeURIComponent(longGroupOpenId)}/messages`,
      );
      const deliveredJson = JSON.parse(delivered.body) as {
        msg_type: number;
        msg_id: string;
        msg_seq: number;
        markdown: { content: string };
        content?: string;
      };
      expect('content' in deliveredJson).toBe(false);
      expect(deliveredJson.msg_type).toBe(2);
      expect(deliveredJson.msg_id).toBe(longMsgId);
      expect(deliveredJson.msg_seq).toBe(1);
      expect(deliveredJson.markdown.content.startsWith('### 📖 SCSWiki 知识库助手\n\n')).toBe(true);
      expect(deliveredJson.markdown.content).toContain('#### 📚 课程与办事');
      expect(deliveredJson.markdown.content).toContain(
        '• **/docs 课程名** — 检索试卷、笔记与实训包',
      );
      expect(deliveredJson.markdown.content).toContain(
        '[🔗打开 SCSWiki 首页](https://scswiki.com)',
      );
      expect(deliveredJson.markdown.content.includes('`')).toBe(false);

      const [longRow] = await db.query<{
        status: string;
        replies_sent: number;
        last_error: string | null;
        payload: unknown;
      }>(
        'SELECT status, replies_sent::int, last_error, payload FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [safeClient.id, longMsgId],
      );
      expect(longRow).toEqual({
        status: 'done',
        replies_sent: 1,
        last_error: null,
        payload: null,
      });
    }

    // C2C_MESSAGE_CREATE (private chat) does NOT prepend a leading newline
    const c2cMsgId = `qq-c2c-${randomUUID()}`;
    const c2cBefore = sentPassivePayloads.length;
    const c2cEventRaw = JSON.stringify({
      op: 0,
      id: `evt-c2c-${randomUUID()}`,
      t: 'C2C_MESSAGE_CREATE',
      d: {
        id: c2cMsgId,
        content: '/help',
        author: { user_openid: 'USER_OPENID_C2C_1' },
      },
    });
    const c2cTs = String(Math.floor(Date.now() / 1000));
    const c2cSig = edSign(
      null,
      Buffer.concat([Buffer.from(c2cTs), Buffer.from(c2cEventRaw)]),
      privKey,
    ).toString('hex');
    const c2cRes = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': c2cTs,
        'x-signature-ed25519': c2cSig,
      },
      payload: c2cEventRaw,
    });
    expect(c2cRes.statusCode).toBe(200);
    for (let attempt = 0; attempt < 40; attempt++) {
      const [row] = await db.query<{ status: string }>(
        'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [safeClient.id, c2cMsgId],
      );
      if (row?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const c2cDelivered = JSON.parse(sentPassivePayloads[c2cBefore]!.body) as {
      msg_type: number;
      markdown: { content: string };
      keyboard: {
        content: {
          rows: Array<{ buttons: Array<{ action: { type: number; enter?: boolean } }> }>;
        };
      };
      content?: string;
    };
    expect('content' in c2cDelivered).toBe(false);
    expect(c2cDelivered.msg_type).toBe(2);
    expect(c2cDelivered.markdown.content.startsWith('### 📖 SCSWiki 知识库助手\n\n')).toBe(true);
    expect(c2cDelivered.markdown.content).toContain('[🔗打开 SCSWiki 首页](https://scswiki.com)');
    // In C2C single chat, action.type === 2 command buttons MUST set enter: true!
    const c2cCmdBtns = c2cDelivered.keyboard.content.rows
      .flatMap((r) => r.buttons)
      .filter((b) => b.action.type === 2);
    expect(c2cCmdBtns.length).toBeGreaterThan(0);
    expect(c2cCmdBtns.every((b) => b.action.enter === true)).toBe(true);

    // 6c. Smart 5-tier webhook fallback + bare /docs onboarding card:
    // Bare /docs -> dedicated onboarding card; KB_BLOCK (304037) -> Tier 1B markdown_links (msg_seq: 2);
    // URL-block (304003) -> Tier 2A markdown_safe_kb (command-only keyboard, msg_seq: 2) + cached Tier 2A (msg_seq: 1) ->
    // Markdown-block (304036) -> Tier 3 plain text (msg_type: 0, leading \n in group, incremented msg_seq)!
    const sendSignedWebhookEvent = async (msgIdToUse: string, cmdText: string, isGroup = true) => {
      const raw = JSON.stringify({
        op: 0,
        id: `evt-tier-${randomUUID()}`,
        t: isGroup ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE',
        d: isGroup
          ? {
              id: msgIdToUse,
              content: `<@!12345> ${cmdText}`,
              group_openid: longGroupOpenId,
              author: { member_openid: longMemberOpenId },
            }
          : {
              id: msgIdToUse,
              content: cmdText,
              author: { user_openid: 'USER_OPENID_C2C_1' },
            },
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = edSign(
        null,
        Buffer.concat([Buffer.from(ts), Buffer.from(raw)]),
        privKey,
      ).toString('hex');
      const res = await app.inject({
        method: 'POST',
        url: qqWebhookUrl,
        headers: {
          'content-type': 'application/json',
          'x-bot-appid': safeClient.qqAppId,
          'x-signature-timestamp': ts,
          'x-signature-ed25519': sig,
        },
        payload: raw,
      });
      expect(res.statusCode).toBe(200);
      for (let attempt = 0; attempt < 40; attempt++) {
        const [row] = await db.query<{ status: string }>(
          'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
          [safeClient.id, msgIdToUse],
        );
        if (row?.status === 'done' || row?.status === 'dead') break;
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    // Bare /docs tapped from `/` menu + keyboard blocked (304037) -> degrades Tier 1A -> Tier 1B (markdown_links without keyboard, msg_seq: 2)
    const bareDocsKbBlockMsg = 'ROBOT1.ab_KB_BLOCK_1_' + 'K'.repeat(119);
    const beforeKbBlock = sentPassivePayloads.length;
    await sendSignedWebhookEvent(bareDocsKbBlockMsg, '/docs');
    expect(sentPassivePayloads).toHaveLength(beforeKbBlock + 1);
    const tier1bDelivered = JSON.parse(sentPassivePayloads[beforeKbBlock]!.body) as {
      msg_type: number;
      msg_id: string;
      msg_seq: number;
      markdown: { content: string };
      keyboard?: unknown;
    };
    expect(tier1bDelivered.msg_type).toBe(2);
    expect(tier1bDelivered.msg_id).toBe(bareDocsKbBlockMsg);
    expect(tier1bDelivered.msg_seq).toBe(2);
    expect('keyboard' in tier1bDelivered).toBe(false);
    expect(tier1bDelivered.markdown.content.startsWith('### 📚 课程资料快捷检索\n\n')).toBe(true);
    resetQqDeliveryState();

    // URL blocked on Tier 1A -> automatically retries Tier 2A (markdown_safe_kb with command-only keyboard, msg_seq: 2)!
    const urlBlockMsg1 = 'ROBOT1.ab_URL_BLOCK_1_' + 'A'.repeat(118);
    const beforeUrlBlock1 = sentPassivePayloads.length;
    await sendSignedWebhookEvent(urlBlockMsg1, '/docs 操作系统');
    expect(sentPassivePayloads).toHaveLength(beforeUrlBlock1 + 1);
    const tier2Delivered = JSON.parse(sentPassivePayloads[beforeUrlBlock1]!.body) as {
      msg_type: number;
      msg_id: string;
      msg_seq: number;
      markdown: { content: string };
      keyboard: unknown;
      content?: string;
    };
    expect('content' in tier2Delivered).toBe(false);
    expect(tier2Delivered.msg_type).toBe(2);
    expect(tier2Delivered.msg_id).toBe(urlBlockMsg1);
    expect(tier2Delivered.msg_seq).toBe(2);
    expect(tier2Delivered.keyboard).toBeDefined();
    assertQqSafe({
      markdown: tier2Delivered.markdown.content,
      keyboard: tier2Delivered.keyboard,
    });
    expect(tier2Delivered.markdown.content).toContain('### 📚 课程资料 · ');
    expect(tier2Delivered.markdown.content).toContain('**#M-OS**');

    // Subsequent call uses cached urlBlockedUntil and sends Tier 2A immediately with msg_seq: 1!
    const urlBlockMsg2 = 'ROBOT1.ab_URL_BLOCK_2_' + 'B'.repeat(118);
    const beforeUrlBlock2 = sentPassivePayloads.length;
    await sendSignedWebhookEvent(urlBlockMsg2, '/help');
    expect(sentPassivePayloads).toHaveLength(beforeUrlBlock2 + 1);
    const tier2Cached = JSON.parse(sentPassivePayloads[beforeUrlBlock2]!.body) as {
      msg_type: number;
      msg_seq: number;
      markdown: { content: string };
      keyboard: unknown;
    };
    expect(tier2Cached.msg_type).toBe(2);
    expect(tier2Cached.msg_seq).toBe(1);
    assertQqSafe({
      markdown: tier2Cached.markdown.content,
      keyboard: tier2Cached.keyboard,
    });

    // Markdown blocked (304036) -> automatically falls back to Tier 3 plain text (msg_type: 0, NO markdown field, msg_seq: 2)!
    const mdBlockGroupMsg = 'ROBOT1.ab_MD_BLOCK_1_' + 'C'.repeat(119);
    const beforeMdBlock1 = sentPassivePayloads.length;
    await sendSignedWebhookEvent(mdBlockGroupMsg, '/help', true);
    expect(sentPassivePayloads).toHaveLength(beforeMdBlock1 + 1);
    const tier3Group = JSON.parse(sentPassivePayloads[beforeMdBlock1]!.body) as {
      msg_type: number;
      msg_id: string;
      msg_seq: number;
      content: string;
      markdown?: unknown;
    };
    expect('markdown' in tier3Group).toBe(false);
    expect(tier3Group).toEqual({
      msg_type: 0,
      msg_id: mdBlockGroupMsg,
      msg_seq: 2,
      content: '\n' + expectedHelpReply,
    });
    assertQqSafe({ content: tier3Group.content });

    // Subsequent C2C call uses cached markdownBlockedUntil -> sends Tier 3 directly with msg_seq: 1 and NO leading newline!
    const mdBlockC2cMsg = 'ROBOT1.ab_MD_BLOCK_2_' + 'D'.repeat(119);
    const beforeMdBlock2 = sentPassivePayloads.length;
    await sendSignedWebhookEvent(mdBlockC2cMsg, '/help', false);
    expect(sentPassivePayloads).toHaveLength(beforeMdBlock2 + 1);
    const tier3C2c = JSON.parse(sentPassivePayloads[beforeMdBlock2]!.body) as {
      msg_type: number;
      msg_seq: number;
      content: string;
      markdown?: unknown;
    };
    expect('markdown' in tier3C2c).toBe(false);
    expect(tier3C2c.msg_type).toBe(0);
    expect(tier3C2c.msg_seq).toBe(1);
    expect(tier3C2c.content).toBe(expectedHelpReply);

    resetQqDeliveryState();

    // Verify last_error records safe 'payload_invalid' (without leaking message text) when inbound payload fails validation
    const invalidMsgId = 'ROBOT1.ab_' + 'Z'.repeat(130);
    const invalidEventRaw = JSON.stringify({
      op: 0,
      id: `evt-invalid-${randomUUID()}`,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: invalidMsgId,
        content: '<@!12345> 敏感原文不应出现在错误字段',
        group_openid: longGroupOpenId,
        author: {},
      },
    });
    const invalidTs = String(Math.floor(Date.now() / 1000));
    const invalidSig = edSign(
      null,
      Buffer.concat([Buffer.from(invalidTs), Buffer.from(invalidEventRaw)]),
      privKey,
    ).toString('hex');
    const invalidRes = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': invalidTs,
        'x-signature-ed25519': invalidSig,
      },
      payload: invalidEventRaw,
    });
    expect(invalidRes.statusCode).toBe(200);
    for (let attempt = 0; attempt < 40; attempt++) {
      const [row] = await db.query<{ status: string }>(
        'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [safeClient.id, invalidMsgId],
      );
      if (row?.status === 'dead') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const [invalidRow] = await db.query<{
      status: string;
      replies_sent: number;
      last_error: string | null;
      payload: unknown;
    }>(
      'SELECT status, replies_sent::int, last_error, payload FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
      [safeClient.id, invalidMsgId],
    );
    expect(invalidRow).toEqual({
      status: 'dead',
      replies_sent: 0,
      last_error: 'payload_invalid',
      payload: null,
    });

    // Verify last_error records safe 'delivery_failed' when Tencent send API fails
    const failDeliveryMsgId = 'ROBOT1.ab_FAIL_DELIVERY_' + 'W'.repeat(116);
    const failDeliveryRaw = JSON.stringify({
      op: 0,
      id: `evt-fail-send-${randomUUID()}`,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: failDeliveryMsgId,
        content: '<@!12345> /help',
        group_openid: longGroupOpenId,
        author: { member_openid: longMemberOpenId },
      },
    });
    const failDeliveryTs = String(Math.floor(Date.now() / 1000));
    const failDeliverySig = edSign(
      null,
      Buffer.concat([Buffer.from(failDeliveryTs), Buffer.from(failDeliveryRaw)]),
      privKey,
    ).toString('hex');
    const failDeliveryRes = await app.inject({
      method: 'POST',
      url: qqWebhookUrl,
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': safeClient.qqAppId,
        'x-signature-timestamp': failDeliveryTs,
        'x-signature-ed25519': failDeliverySig,
      },
      payload: failDeliveryRaw,
    });
    expect(failDeliveryRes.statusCode).toBe(200);
    for (let attempt = 0; attempt < 40; attempt++) {
      const [row] = await db.query<{ status: string }>(
        'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [safeClient.id, failDeliveryMsgId],
      );
      if (row?.status === 'dead') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const [failDeliveryRow] = await db.query<{
      status: string;
      replies_sent: number;
      last_error: string | null;
      payload: unknown;
    }>(
      'SELECT status, replies_sent::int, last_error, payload FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
      [safeClient.id, failDeliveryMsgId],
    );
    expect(failDeliveryRow).toEqual({
      status: 'dead',
      replies_sent: 0,
      last_error: 'delivery_failed',
      payload: null,
    });

    // 7. POST /api/v1/webhooks/github (X-Hub-Signature-256 verification & PR closed acceleration)
    const badGhRes = await app.inject({
      method: 'POST',
      url: ROUTES.webhookGithub,
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-hub-signature-256': 'sha256=' + 'f'.repeat(64),
      },
      payload: JSON.stringify({ action: 'closed', number: 88 }),
    });
    expect(badGhRes.statusCode).toBe(401);
    assertSafeHttpResponse(badGhRes);
    expect(errorEnvelopeSchema.parse(badGhRes.json()).error.code).toBe('signature_invalid');

    // Seed an open git_sync_batches (pr_number = 88) + pr_open git_sync_jobs scheduled in the future
    const whAuthor = await testUser(ctx, 'student');
    const [whSub] = await db.query<{ id: string }>(
      `INSERT INTO submissions(author_user_id, type, status, title, payload, target_key, page_path, credit_mode, current_revision_no, decided_by_user_id, decided_at, awarded_points, git_sync_status)
       VALUES ($1, 'quick_fix', 'approved', 'Webhook同步加速测试', '{"type":"quick_fix"}'::jsonb, '/start/faq', '/start/faq', 'public', 1, $2, now(), 5, 'pr_open')
       RETURNING id`,
      [whAuthor.id, admin.id],
    );
    const [whBatch] = await db.query<{ id: string }>(
      `INSERT INTO git_sync_batches(branch, status, pr_number)
       VALUES ('content-sync/abcdef123456', 'open', 88) RETURNING id`,
    );
    const [whJob] = await db.query<{ id: string }>(
      `INSERT INTO git_sync_jobs(submission_id, status, batch_id, credit_trailer, next_attempt_at)
       VALUES ($1, 'pr_open', $2, 'SCS-Contributor: anonymous', now() + interval '1 hour')
       RETURNING id`,
      [whSub.id, whBatch.id],
    );

    const ghRaw = JSON.stringify({ action: 'closed', number: 88 });
    const ghSig = 'sha256=' + hmac(ctx.env.githubWebhookSecret!, ghRaw);
    const validGhRes = await app.inject({
      method: 'POST',
      url: ROUTES.webhookGithub,
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-hub-signature-256': ghSig,
      },
      payload: ghRaw,
    });
    expect(validGhRes.statusCode).toBe(202);
    expect(okResponseSchema.parse(validGhRes.json())).toEqual({ ok: true });

    const [{ dueNow }] = await db.query<{ dueNow: boolean }>(
      'SELECT next_attempt_at <= now() + interval \'2 seconds\' AS "dueNow" FROM git_sync_jobs WHERE id = $1',
      [whJob.id],
    );
    expect(dueNow).toBe(true);
  });

  it('passes Gate G11 benchmark: 200 requests each to GET /bot/materials, /bot/events & /bot/page-lookup under p95 < 100ms', async () => {
    async function makeBenchClient(name: string) {
      const res = await app.inject({
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin.headers,
        payload: {
          name,
          kind: 'custom',
          outputMode: 'qq_official_safe',
          scopes: ['bot:read'],
        },
      });
      const parsed = createBotClientResponseSchema.parse(res.json());
      return { keyId: parsed.client.keyId, secret: parsed.secret };
    }

    const matClient = await makeBenchClient('G11-Materials');
    const evtClient = await makeBenchClient('G11-Events');
    const pageClient = await makeBenchClient('G11-PageLookup');

    const materialQueries = ['操作系统', '计算机网络', '数据结构', '#M-OS', '#M-CN'];
    const eventQueries = ['ICPC', '蓝桥杯', '开源', '#E-ICPC', ''];
    const pageQueries = ['报到', '转专业', '快递', '#P-START-SH', '#P-SERVICES-TRANSFER-MAJOR'];

    async function measure200(
      client: { keyId: string; secret: string },
      basePath: string,
      queries: string[],
    ): Promise<number[]> {
      const latencies: number[] = [];
      for (let i = 0; i < 200; i++) {
        const q = queries[i % queries.length];
        const url = `${basePath}?q=${encodeURIComponent(q)}&limit=3&externalUserId=g11-user-${i}&externalUserKind=user_openid`;
        const ts = String(Math.floor(Date.now() / 1000));
        const nonce = `g11-nonce-${basePath.slice(-5)}-${String(i).padStart(4, '0')}-abcdef`;
        const sig = botSignature(client.secret, 'GET', url, ts, nonce, '');

        const t0 = performance.now();
        const res = await app.inject({
          method: 'GET',
          url,
          headers: {
            'x-bot-key': client.keyId,
            'x-bot-timestamp': ts,
            'x-bot-nonce': nonce,
            'x-bot-signature': sig,
          },
        });
        const elapsed = performance.now() - t0;
        expect(res.statusCode).toBe(200);
        latencies.push(elapsed);
      }
      return latencies;
    }

    const matLatencies = await measure200(matClient, ROUTES.botMaterials, materialQueries);
    const evtLatencies = await measure200(evtClient, ROUTES.botEvents, eventQueries);
    const pageLatencies = await measure200(pageClient, ROUTES.botPageLookup, pageQueries);

    const matP95 = p95Of(matLatencies);
    const evtP95 = p95Of(evtLatencies);
    const pageP95 = p95Of(pageLatencies);

    console.info(
      `[G11 Benchmark] 200-req p95 latencies -> materials: ${matP95.toFixed(2)}ms, events: ${evtP95.toFixed(2)}ms, page-lookup: ${pageP95.toFixed(2)}ms`,
    );

    expect(matP95).toBeLessThan(100);
    expect(evtP95).toBeLessThan(100);
    expect(pageP95).toBeLessThan(100);
  });
});
