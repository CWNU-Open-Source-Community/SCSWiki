import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ROUTES,
  assertQqSafe,
  botAskResponseSchema,
  botEventsResponseSchema,
  botMaterialsResponseSchema,
  botPageLookupResponseSchema,
  createBindCodeResponseSchema,
  createBotClientResponseSchema,
  errorEnvelopeSchema,
} from '@scswiki/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../../src/app';
import { signature as botSignature } from '../../../src/bot/auth';
import { createContext } from '../../../src/context';
import { DatabaseUnavailable, type Database } from '../../../src/db/client';
import { readEnv } from '../../../src/env';
import type { AssistantIndexFile } from '../../../src/index-file';
import { createRedis } from '../../../src/lib/redis';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

async function allocateClosedPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function signBot(
  client: { keyId: string; secret: string },
  method: 'GET' | 'POST',
  url: string,
  rawBody = '',
  fixedNonce?: string,
) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = fixedNonce ?? randomBytes(18).toString('base64url');
  const sig = botSignature(client.secret, method, url, ts, nonce, rawBody);
  return {
    headers: {
      ...(rawBody ? { 'content-type': 'application/json' } : {}),
      'x-bot-key': client.keyId,
      'x-bot-timestamp': ts,
      'x-bot-nonce': nonce,
      'x-bot-signature': sig,
    },
    nonce,
  };
}

describe('G8 failure & resilience: unconfigured/unreachable PG+Redis+S3 boot, cached Bot with PG down, Redis memory fallback & <3500ms ask deadlines', () => {
  let tempDir: string;
  let indexPath: string;
  let closedPort: number;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-api-resilience-'));
    indexPath = join(tempDir, 'scswiki-rag-index.json');
    closedPort = await allocateClosedPort();

    const longDeadlockBody =
      '死锁与资源分配核心讲义\n' +
      '操作系统死锁产生的四个必要条件依次为互斥条件、占有并等待条件、不可抢占条件和循环等待条件。' +
      '当系统中多个进程同时竞争有限资源且形成环形等待链时就会陷入死锁状态；' +
      '通过破坏除互斥以外的任意一个必要条件即可实现死锁预防，而银行家算法则属于典型的动态死锁避免策略，' +
      '详见示例代码 banker_check.py 与 https://scswiki.com/materials/computer-os 及补充章节练习。';

    const indexData: AssistantIndexFile = {
      version: 1,
      createdAt: new Date().toISOString(),
      gitCommit: '6c2540612ff007233d6d580cef2b3338e4205373',
      embeddingDimensions: 4,
      embeddingModel: 'test-embed',
      chunkCount: 2,
      chunks: [
        {
          id: 'resilience:os:deadlock',
          file: 'docs/materials/computer-os.md',
          url: '/materials/computer-os',
          title: '计算机操作系统',
          description: '操作系统死锁四条件、预防与银行家算法专题',
          category: 'study',
          content_type: 'experience',
          status: 'active',
          sources: [],
          headingPath: ['计算机操作系统', '死锁与资源分配'],
          text: longDeadlockBody,
          embedding: [0.5, 0.5, 0.5, 0.5],
        },
        {
          id: 'resilience:start:faq',
          file: 'docs/start/faq.md',
          url: '/start/faq',
          title: '新生常见问题',
          description: '新生入学报到与校园网办理常见疑问汇总',
          category: 'start',
          content_type: 'official-source',
          status: 'active',
          sources: [{ name: '学校迎新通知', url: 'https://www.cwnu.edu.cn/welcome' }],
          headingPath: ['新生常见问题', '报到时间'],
          text: '报到时间\n本科新生报到日期通常为 9 月初，入校后可前往信息化服务中心办理校园网。',
          embedding: [0.5, 0.5, 0.5, 0.5],
        },
      ],
    };
    await writeFile(indexPath, JSON.stringify(indexData));
  });

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('boots immediately when unconfigured (readEnv({})) while legacy /health & /api/assistant/chat succeed and /api/v1/* returns 503 not_configured', async () => {
    const t0 = performance.now();
    const app = await buildApp({
      env: readEnv({
        SCS_ASSISTANT_INDEX_PATH: indexPath,
        SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
        SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
      }),
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        embed: async () => [0.5, 0.5, 0.5, 0.5],
        complete: async () => '死锁有互斥、占有并等待、不可抢占、循环等待四个必要条件。',
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const bootMs = performance.now() - t0;
    expect(bootMs).toBeLessThan(1500);

    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;

      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        api: { ok: boolean };
        index: { loaded: boolean; chunks: number };
      };
      expect(healthJson.api.ok).toBe(true);
      expect(healthJson.index.loaded).toBe(true);
      expect(healthJson.index.chunks).toBe(2);

      const chatRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: '死锁的必要条件是什么？' }),
      });
      expect(chatRes.status).toBe(200);
      const chatJson = (await chatRes.json()) as { answer: string };
      expect(chatJson.answer).toContain('死锁');

      // /api/v1/* returns 503 not_configured
      for (const path of [
        ROUTES.authSession,
        ROUTES.leaderboard,
        `${ROUTES.botMaterials}?q=os&externalUserId=u1`,
      ]) {
        const res = await app.inject({ method: 'GET', url: path });
        expect(res.statusCode).toBe(503);
        const parsed = errorEnvelopeSchema.parse(res.json());
        expect(parsed.error.code).toBe('not_configured');
        if (path.startsWith('/api/v1/bot/')) {
          expect(assertQqSafe(res.json())).toBe(res.body);
        }
      }
    } finally {
      await app.close();
    }
  });

  it('boots immediately when Postgres, Redis and S3 are all unreachable; legacy /health & chat (JSON + SSE) succeed while /api/v1/* returns 503 database_unavailable with Retry-After: 10', async () => {
    const unreachableEnv = testEnv({
      SCS_DATABASE_URL: `postgres://scs:unreachable@127.0.0.1:${closedPort}/scswiki`,
      SCS_REDIS_URL: `redis://127.0.0.1:${closedPort}`,
      SCS_STORAGE_ENDPOINT: `http://127.0.0.1:${closedPort}`,
      SCS_STORAGE_ACCESS_KEY_ID: 'unreachable-ak',
      SCS_STORAGE_SECRET_ACCESS_KEY: 'unreachable-sk',
      SCS_STORAGE_PUBLIC_BUCKET: 'scs-public',
      SCS_STORAGE_QUARANTINE_BUCKET: 'scs-quarantine',
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });

    const t0 = performance.now();
    const app = await buildApp({
      env: unreachableEnv,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        embed: async () => [0.5, 0.5, 0.5, 0.5],
        complete: async () => '新生报到时间通常在九月初，可前往信息化中心办理校园网。',
        completeStream: async (_messages, onDelta) => {
          onDelta('新生报到在九月初。');
        },
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const bootMs = performance.now() - t0;
    // buildApp + listen MUST NOT await Postgres, Redis, or S3 during boot!
    expect(bootMs).toBeLessThan(1500);

    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;

      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);

      const chatJsonRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: '新生报到时间是什么时候？' }),
      });
      expect(chatJsonRes.status).toBe(200);

      const chatSseRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify({ message: '新生报到时间是什么时候？', stream: true }),
      });
      expect(chatSseRes.status).toBe(200);
      const sseText = await chatSseRes.text();
      expect(sseText).toContain('event: done');

      // /api/v1/* endpoints hitting unreachable Postgres return 503 database_unavailable + Retry-After: 10
      for (const url of [ROUTES.authSession, ROUTES.authProviders, ROUTES.leaderboard]) {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode).toBe(503);
        expect(res.headers['retry-after']).toBe('10');
        expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe('database_unavailable');
      }

      // Uncached bot key also returns QQ-safe 503 database_unavailable with Retry-After: 10
      const uncachedBotUrl = `${ROUTES.botMaterials}?q=os&externalUserId=u1`;
      const uncachedSigned = signBot(
        { keyId: 'bk_UNCACHED0001', secret: 'secret-not-in-cache' },
        'GET',
        uncachedBotUrl,
      );
      const uncachedRes = await app.inject({
        method: 'GET',
        url: uncachedBotUrl,
        headers: uncachedSigned.headers,
      });
      expect(uncachedRes.statusCode).toBe(503);
      expect(uncachedRes.headers['retry-after']).toBe('10');
      expect(assertQqSafe(uncachedRes.json())).toBe(uncachedRes.body);
      expect(errorEnvelopeSchema.parse(uncachedRes.json()).error.code).toBe('database_unavailable');
    } finally {
      await app.close();
    }
  });

  it('keeps Bot materials, events, page-lookup & ask returning 200 when Postgres goes down after client cache warm, and falls back to memory when Redis is down', async () => {
    const rawDb = await testDatabase();
    let pgDown = false;
    const toggleDb: Database = {
      async query<T>(text: string, params?: readonly unknown[]) {
        if (pgDown) throw new DatabaseUnavailable();
        return rawDb.query<T>(text, params);
      },
      async tx<T>(work: Parameters<Database['tx']>[0]) {
        if (pgDown) throw new DatabaseUnavailable();
        return rawDb.tx(work) as Promise<T>;
      },
      withLock: (name, work) => rawDb.withLock(name, work),
      close: () => rawDb.close(),
    };

    // Real Redis pointed at closed port so Redis is genuinely down (`available === false`)
    const downRedis = createRedis(`redis://127.0.0.1:${closedPort}`);
    expect(downRedis.available).toBe(false);

    const env = testEnv({
      SCS_CONTENT_REPO_DIR: process.cwd(),
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });
    const ctx = await createContext({
      env,
      db: toggleDb,
      redis: downRedis,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        embed: async () => [0.5, 0.5, 0.5, 0.5],
        completeStream: async (_messages, onDelta) => {
          onDelta('死锁的四个必要条件为互斥、占有并等待、不可抢占与循环等待。');
        },
      },
    });
    const app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });

    try {
      const admin = await testUser(ctx, 'admin');
      const botRes = await app.inject({
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin.headers,
        payload: {
          name: 'PG断连容灾机器人',
          kind: 'qq_official',
          outputMode: 'qq_official_safe',
          scopes: ['bot:read', 'bot:ask', 'bot:bind'],
          qqAppId: '9988776655',
          qqAppSecret: 'resilience-qq-secret-12345',
        },
      });
      const created = createBotClientResponseSchema.parse(botRes.json());
      const botClient = { keyId: created.client.keyId, secret: created.secret };

      // 1. Warm the bot_clients cache AND verify Redis-down in-memory nonce replay + rate limiting (zero 5xx!)
      const warmUrl = `${ROUTES.botMaterials}?q=${encodeURIComponent('操作系统')}&externalUserId=warm-u1&externalUserKind=user_openid`;
      const warmSigned = signBot(botClient, 'GET', warmUrl);
      const warmRes = await app.inject({
        method: 'GET',
        url: warmUrl,
        headers: warmSigned.headers,
      });
      expect(warmRes.statusCode).toBe(200);
      botMaterialsResponseSchema.parse(warmRes.json());

      // Replaying the exact same nonce while Redis is down hits in-memory replay protection -> 401 bot_replayed
      const replayRes = await app.inject({
        method: 'GET',
        url: warmUrl,
        headers: warmSigned.headers,
      });
      expect(replayRes.statusCode).toBe(401);
      expect(errorEnvelopeSchema.parse(replayRes.json()).error.code).toBe('bot_replayed');

      // Exceeding 10/min per-user read limit while Redis is down hits in-memory fallback -> 429 rate_limited (zero 5xx)
      for (let i = 0; i < 10; i++) {
        const u = `${ROUTES.botEvents}?q=ICPC&externalUserId=redis-down-rl-user&externalUserKind=user_openid`;
        const r = await app.inject({
          method: 'GET',
          url: u,
          headers: signBot(botClient, 'GET', u).headers,
        });
        expect(r.statusCode).toBe(200);
      }
      const overLimitUrl = `${ROUTES.botEvents}?q=ICPC&externalUserId=redis-down-rl-user&externalUserKind=user_openid`;
      const overLimitRes = await app.inject({
        method: 'GET',
        url: overLimitUrl,
        headers: signBot(botClient, 'GET', overLimitUrl).headers,
      });
      expect(overLimitRes.statusCode).toBe(429);
      expect(errorEnvelopeSchema.parse(overLimitRes.json()).error.code).toBe('rate_limited');

      // 2. Take Postgres DOWN!
      pgDown = true;

      // DB-backed endpoints return 503 database_unavailable with Retry-After: 10
      const boardDown = await app.inject({ method: 'GET', url: ROUTES.leaderboard });
      expect(boardDown.statusCode).toBe(503);
      expect(boardDown.headers['retry-after']).toBe('10');

      // Cached Bot structured endpoints AND POST /bot/ask STILL return HTTP 200!
      const matUrl = `${ROUTES.botMaterials}?q=${encodeURIComponent('操作系统')}&externalUserId=pgdown-u1&externalUserKind=user_openid`;
      const matRes = await app.inject({
        method: 'GET',
        url: matUrl,
        headers: signBot(botClient, 'GET', matUrl).headers,
      });
      expect(matRes.statusCode, matRes.body).toBe(200);
      expect(assertQqSafe(matRes.json())).toBe(matRes.body);
      expect(botMaterialsResponseSchema.parse(matRes.json()).items.length).toBeGreaterThan(0);

      const evtUrl = `${ROUTES.botEvents}?q=ICPC&externalUserId=pgdown-u1&externalUserKind=user_openid`;
      const evtRes = await app.inject({
        method: 'GET',
        url: evtUrl,
        headers: signBot(botClient, 'GET', evtUrl).headers,
      });
      expect(evtRes.statusCode, evtRes.body).toBe(200);
      expect(assertQqSafe(evtRes.json())).toBe(evtRes.body);
      expect(botEventsResponseSchema.parse(evtRes.json()).items.length).toBeGreaterThan(0);

      const pageUrl = `${ROUTES.botPageLookup}?q=${encodeURIComponent('报到')}&externalUserId=pgdown-u1&externalUserKind=user_openid`;
      const pageRes = await app.inject({
        method: 'GET',
        url: pageUrl,
        headers: signBot(botClient, 'GET', pageUrl).headers,
      });
      expect(pageRes.statusCode, pageRes.body).toBe(200);
      expect(assertQqSafe(pageRes.json())).toBe(pageRes.body);
      expect(botPageLookupResponseSchema.parse(pageRes.json()).items.length).toBeGreaterThan(0);

      const askBody = JSON.stringify({
        question: '死锁的四个必要条件是什么？',
        messageId: `pgdown-ask-${randomUUID()}`,
        externalUserId: 'pgdown-u1',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      });
      const askRes = await app.inject({
        method: 'POST',
        url: ROUTES.botAsk,
        headers: signBot(botClient, 'POST', ROUTES.botAsk, askBody).headers,
        payload: askBody,
      });
      expect(askRes.statusCode, askRes.body).toBe(200);
      expect(assertQqSafe(askRes.json())).toBe(askRes.body);
      const parsedAsk = botAskResponseSchema.parse(askRes.json());
      expect(parsedAsk.meta.degraded).toBe(false);
    } finally {
      pgDown = false;
      await app.close();
      downRedis.close();
      await rawDb.close();
    }
  });

  it('bounds hung embedding & hung LLM stream (empty hang and >40-char partial sentence) on POST /bot/ask with degraded:true, <=600 code points & assertQqSafe', async () => {
    let embedMode: 'fast' | 'hang' = 'fast';
    let streamMode: 'empty_hang' | 'partial_sentence_hang' = 'empty_hang';

    const db = await testDatabase();
    const env = testEnv({
      SCS_CONTENT_REPO_DIR: process.cwd(),
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });

    const ctx = await createContext({
      env,
      db,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        botTimeouts: {
          totalBudgetMs: 260,
          generationBudgetMs: 180,
          embedTimeoutMs: 90,
        },
        embed: () => {
          if (embedMode === 'hang') {
            return new Promise<number[]>(() => {});
          }
          return Promise.resolve([0.5, 0.5, 0.5, 0.5]);
        },
        completeStream: (_messages, onDelta) => {
          if (streamMode === 'partial_sentence_hang') {
            onDelta(
              '死锁的四个必要条件分别是互斥条件、占有并等待条件、不可抢占条件和循环等待条件，破坏其中任意一个条件即可有效预防系统死锁，详见 https://scswiki.com 与 banker.py。此外银行家算法还正在继续输出未完半句',
            );
          }
          // Never settles and deliberately ignores AbortSignal!
          return new Promise<void>(() => {});
        },
      },
    });
    const app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });

    try {
      const admin = await testUser(ctx, 'admin');
      const student = await testUser(ctx, 'student');

      const botRes = await app.inject({
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin.headers,
        payload: {
          name: '超时降级验证机器人',
          kind: 'qq_official',
          outputMode: 'qq_official_safe',
          scopes: ['bot:read', 'bot:ask', 'bot:bind'],
          qqAppId: '7766554433',
          qqAppSecret: 'deadline-qq-secret-12345',
        },
      });
      const created = createBotClientResponseSchema.parse(botRes.json());
      const botClient = { keyId: created.client.keyId, secret: created.secret };

      // Bind externalUserId 'bound-hang-user' to student and queue a celebration notice to verify notices don't violate <=180 main budget or assertQqSafe!
      const codeWeb = await app.inject({
        method: 'POST',
        url: ROUTES.meQqBindCode,
        headers: student.headers,
        payload: {},
      });
      const { code } = createBindCodeResponseSchema.parse(codeWeb.json());
      const bindRaw = JSON.stringify({
        code,
        messageId: `hang-bind-${randomUUID()}`,
        externalUserId: 'bound-hang-user',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      });
      const bindRes = await app.inject({
        method: 'POST',
        url: ROUTES.botQqBinding,
        headers: signBot(botClient, 'POST', ROUTES.botQqBinding, bindRaw).headers,
        payload: bindRaw,
      });
      expect(bindRes.statusCode).toBe(200);

      await db.query(
        `INSERT INTO notifications(user_id, kind, dedupe_key, payload)
         VALUES ($1, 'submission.approved', $2, $3::jsonb)`,
        [
          student.id,
          `submission.approved:${randomUUID()}`,
          JSON.stringify({ title: '操作系统 https://scswiki.com 讲义 deadlock.py', points: 30 }),
        ],
      );

      // 1. Hung embedding (never-settling promise) -> degrades to lexical extract in ~700ms (< 3500ms)!
      embedMode = 'hang';
      const ask1Raw = JSON.stringify({
        question: '操作系统死锁的四个必要条件和银行家算法是什么？',
        messageId: `hang-embed-${randomUUID()}`,
        externalUserId: 'bound-hang-user',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      });
      const tEmbed0 = performance.now();
      const ask1Res = await app.inject({
        method: 'POST',
        url: ROUTES.botAsk,
        headers: signBot(botClient, 'POST', ROUTES.botAsk, ask1Raw).headers,
        payload: ask1Raw,
      });
      const embedElapsed = performance.now() - tEmbed0;

      expect(embedElapsed).toBeLessThan(1500);
      expect(ask1Res.statusCode, ask1Res.body).toBe(200);
      expect(assertQqSafe(ask1Res.json())).toBe(ask1Res.body);
      const ask1 = botAskResponseSchema.parse(ask1Res.json());
      expect(ask1.meta.degraded).toBe(true);
      expect(ask1.text).toContain('📄 站内原文摘录');
      expect(ask1.meta.notices).toHaveLength(1);
      const mainText1 = ask1.text.split('\n\n🎉')[0];
      expect([...mainText1].length).toBeLessThanOrEqual(600);

      // 2. Fast embedding + Hung LLM stream with empty output -> degrades to extract under budget!
      embedMode = 'fast';
      streamMode = 'empty_hang';
      const ask2Raw = JSON.stringify({
        question: '操作系统死锁的四个必要条件和银行家算法是什么？',
        messageId: `hang-llm-empty-${randomUUID()}`,
        externalUserId: 'hang-user-2',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      });
      const tLlmEmpty0 = performance.now();
      const ask2Res = await app.inject({
        method: 'POST',
        url: ROUTES.botAsk,
        headers: signBot(botClient, 'POST', ROUTES.botAsk, ask2Raw).headers,
        payload: ask2Raw,
      });
      const llmEmptyElapsed = performance.now() - tLlmEmpty0;

      expect(llmEmptyElapsed).toBeLessThan(1500);
      expect(ask2Res.statusCode, ask2Res.body).toBe(200);
      expect(assertQqSafe(ask2Res.json())).toBe(ask2Res.body);
      const ask2 = botAskResponseSchema.parse(ask2Res.json());
      expect(ask2.meta.degraded).toBe(true);
      expect(ask2.text).toContain('📄 站内原文摘录');
      expect([...ask2.text].length).toBeLessThanOrEqual(600);

      // 3. Fast embedding + Hung LLM stream after >40-char complete sentence + unfinished tail -> cuts at full sentence, degraded: true!
      embedMode = 'fast';
      streamMode = 'partial_sentence_hang';
      const ask3Raw = JSON.stringify({
        question: '操作系统死锁的四个必要条件和银行家算法是什么？',
        messageId: `hang-llm-partial-${randomUUID()}`,
        externalUserId: 'hang-user-3',
        externalUserKind: 'user_openid',
        externalGroupId: null,
      });
      const tLlmPartial0 = performance.now();
      const ask3Res = await app.inject({
        method: 'POST',
        url: ROUTES.botAsk,
        headers: signBot(botClient, 'POST', ROUTES.botAsk, ask3Raw).headers,
        payload: ask3Raw,
      });
      const llmPartialElapsed = performance.now() - tLlmPartial0;

      expect(llmPartialElapsed).toBeLessThan(1500);
      expect(ask3Res.statusCode, ask3Res.body).toBe(200);
      expect(assertQqSafe(ask3Res.json())).toBe(ask3Res.body);
      const ask3 = botAskResponseSchema.parse(ask3Res.json());
      expect(ask3.meta.degraded).toBe(true);
      expect(ask3.text).toContain('💡 知识库解答');
      expect(ask3.text).toContain('死锁的四个必要条件分别是互斥条件');
      expect(ask3.text).not.toContain('此外银行家算法还正在继续输出未完半句');
      expect(ask3.text).not.toContain('📄 站内原文摘录');
      expect([...ask3.text].length).toBeLessThanOrEqual(600);
    } finally {
      await app.close();
      await db.close();
    }
  }, 20000);
});
