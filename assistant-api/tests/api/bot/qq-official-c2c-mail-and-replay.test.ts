import { execFile } from 'node:child_process';
import { createPrivateKey, randomUUID, sign as edSign } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  ROUTES,
  approveResponseSchema,
  claimResponseSchema,
  createBindCodeResponseSchema,
  createBotClientResponseSchema,
  qqBindingsResponseSchema,
  qqOfficialAckSchema,
  reviewDecisionResponseSchema,
  submissionResponseSchema,
} from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type CapturedMail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
};
const { sentMails, failNextMailPredicate } = vi.hoisted(() => ({
  sentMails: [] as CapturedMail[],
  failNextMailPredicate: { current: null as ((mail: CapturedMail) => boolean) | null },
}));

vi.mock('../../../src/lib/mailer', () => ({
  sendMail: vi.fn(async (_env: unknown, mail: CapturedMail) => {
    if (failNextMailPredicate.current?.(mail)) {
      failNextMailPredicate.current = null;
      throw new Error('Transient SMTP 421 connection timeout');
    }
    sentMails.push(mail);
  }),
  afterResponse: vi.fn((_reply: unknown, _env: unknown, mail: CapturedMail) => {
    sentMails.push(mail);
  }),
}));

import { buildApp } from '../../../src/app';
import { replaySubmissionNotify } from '../../../src/cli/replay-submission-notify';
import { createContext, type Context } from '../../../src/context';
import { resetQqDeliveryState } from '../../../src/integrations/qq-official';
import { claimJobs, runJob } from '../../../src/jobs/runner';
import { seal } from '../../../src/lib/crypto-box';
import { hmac } from '../../../src/lib/hmac';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, timeout: 10000 });
  return stdout.trim();
}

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

const sampleFaqDoc = `---
title: 新生常见问题
description: 新生入学与报到常见疑问汇总。
category: start
audience:
  - 本科新生
content_type: official-source
status: active
maintainers:
  - SCSWiki 维护组
sources:
  - name: 学校迎新通知
    url: https://www.cwnu.edu.cn/welcome
---

<ContentMeta />

# 新生常见问题

## 1. 报到时间是什么时候？

本科新生报到日期详见迎新通知。
`;

type OutgoingHttpCall = {
  url: string;
  body: Record<string, unknown>;
  rawBody: string;
};

describe('QQ Official changes_requested group reminder, C2C user_openid binding & maintainer DM, email fallback, and replay CLI', () => {
  let tempDir: string;
  let repoDir: string;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;

  let admin: Awaited<ReturnType<typeof testUser>>;
  let reviewerC2c: Awaited<ReturnType<typeof testUser>>;
  let reviewerOneBot: Awaited<ReturnType<typeof testUser>>;
  let studentDual: Awaited<ReturnType<typeof testUser>>;

  let qqClient: { id: string; qqAppId: string; qqSecret: string };
  let qqPublicGroupId: string;
  let onebotClientId: string;

  const QQ_PUBLIC_GROUP_OPENID = 'GROUP_OPENID_PUBLIC_HK_01';
  const STUDENT_MEMBER_OPENID = 'MEMBER_OPENID_STUDENT_DUAL_99AA';
  const STUDENT_USER_OPENID = 'USER_OPENID_STUDENT_DUAL_77BB';
  const REVIEWER_C2C_OPENID = 'USER_OPENID_PPPWOLF_C2C_55CC';
  const REVIEWER_ONEBOT_QQ = '395847201';

  let qqApiCalls: OutgoingHttpCall[] = [];
  let onebotCalls: OutgoingHttpCall[] = [];
  let qqApiResponder: ((call: OutgoingHttpCall) => Response | Promise<Response>) | null = null;
  let onebotResponder: ((call: OutgoingHttpCall) => Response | Promise<Response>) | null = null;

  async function linkVerifiedEmail(
    userId: string,
    email: string,
    provider: 'email' | 'github' = 'email',
  ) {
    const norm = email.toLowerCase();
    await ctx.db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, $2, $3, $4, now())`,
      [userId, provider, provider === 'email' ? norm : `gh-${randomUUID()}`, norm],
    );
  }

  async function sendSignedQqWebhook(eventPayload: Record<string, unknown>) {
    const raw = JSON.stringify(eventPayload);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = edSign(
      null,
      Buffer.concat([Buffer.from(ts), Buffer.from(raw)]),
      qqEd25519PrivateKey(qqClient.qqSecret),
    ).toString('hex');
    const res = await app.inject({
      method: 'POST',
      url: ROUTES.webhookQqOfficial(qqClient.id),
      headers: {
        'content-type': 'application/json',
        'x-bot-appid': qqClient.qqAppId,
        'x-signature-timestamp': ts,
        'x-signature-ed25519': sig,
      },
      payload: raw,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(qqOfficialAckSchema.parse(res.json())).toEqual({ op: 12 });

    const msgId = (eventPayload.d as { id: string }).id;
    for (let i = 0; i < 40; i++) {
      const [row] = await ctx.db.query<{ status: string }>(
        'SELECT status FROM bot_inbound_events WHERE bot_client_id = $1 AND external_message_id = $2',
        [qqClient.id, msgId],
      );
      if (row?.status === 'done' || row?.status === 'dead') break;
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  async function drainNotifyJobs(customCtx: Context = ctx) {
    await customCtx.db.query(
      "DELETE FROM outbox_jobs WHERE topic NOT IN ('bot.submission_status', 'bot.review_alert')",
    );
    for (let pass = 0; pass < 4; pass++) {
      const claimed = await claimJobs(customCtx.db, `c2c-mail-worker-${pass}`);
      if (claimed.length === 0) break;
      for (const job of claimed) {
        await runJob(customCtx, job);
      }
    }
  }

  async function createFaqSubmission(
    author: Awaited<ReturnType<typeof testUser>>,
    options: {
      question: string;
      creditMode?: 'public' | 'anonymous';
      note?: string;
      submit?: boolean;
    },
  ) {
    const createRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissions,
      headers: { ...author.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        creditMode: options.creditMode ?? 'public',
        payload: {
          type: 'faq_guide',
          kind: 'faq',
          sourceType: 'experience',
          target: '/start/faq',
          question: options.question,
          answer: '同学们可在教务公开通知页面核对办理流程与时间节点，不含任何个人隐私信息。',
          sources: [],
          ...(options.note ? { note: options.note } : {}),
        },
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const draft = submissionResponseSchema.parse(createRes.json());
    if (options.submit === false) return draft;

    const submitRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissionSubmit(draft.id),
      headers: { ...author.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        lockVersion: draft.lockVersion,
        confirmPrivacy: true,
        confirmLicense: true,
      },
    });
    expect(submitRes.statusCode, submitRes.body).toBe(200);
    return submissionResponseSchema.parse(submitRes.json());
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-qq-c2c-mail-'));
    repoDir = join(tempDir, 'repo');
    await mkdir(join(repoDir, 'docs/start'), { recursive: true });
    await mkdir(join(repoDir, 'docs/.vitepress/data'), { recursive: true });
    await mkdir(join(repoDir, 'packages/shared/src/data'), { recursive: true });

    await writeFile(join(repoDir, 'docs/start/faq.md'), sampleFaqDoc, 'utf8');
    await copyFile(
      resolve('docs/.vitepress/data/community-materials.json'),
      join(repoDir, 'docs/.vitepress/data/community-materials.json'),
    );
    await copyFile(
      resolve('packages/shared/src/data/quick-codes.json'),
      join(repoDir, 'packages/shared/src/data/quick-codes.json'),
    );

    await git(repoDir, ['init', '-b', 'main']);
    await git(repoDir, ['add', '.']);
    await git(repoDir, [
      '-c',
      'user.name=SCSWiki Test',
      '-c',
      'user.email=test@scswiki.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'docs: seed faq repo',
    ]);

    const db = await testDatabase();
    const env = testEnv({
      SCS_SITE_ORIGIN: 'https://scswiki.com',
      SCS_CONTENT_REPO_DIR: repoDir,
      SCS_SMTP_URL: 'smtp://127.0.0.1:2525',
      SCS_MAIL_FROM: 'SCSWiki <admin@scswiki.com>',
      SCS_REVIEW_EMAIL_NOTIFY_ENABLED: 'true',
      SCS_ONEBOT_HTTP_URL: 'http://127.0.0.1:3000',
      SCS_ONEBOT_ACCESS_TOKEN: 'onebot-tok-test',
      SCS_BOT_SUBMISSION_NOTIFY_ENABLED: 'true',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });

    ctx = await createContext({
      env,
      db,
      assistantOptions: { embeddingDimensions: 4, embed: async () => [0.5, 0.5, 0.5, 0.5] },
    });
    app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });
    await app.ready();

    admin = await testUser(ctx, 'admin');
    reviewerC2c = await testUser(ctx, 'reviewer');
    reviewerOneBot = await testUser(ctx, 'reviewer');
    studentDual = await testUser(ctx, 'student');

    await ctx.db.query("UPDATE users SET display_name = '陈思源' WHERE id = $1", [admin.id]);
    await ctx.db.query("UPDATE users SET display_name = '周明远' WHERE id = $1", [reviewerC2c.id]);
    await ctx.db.query("UPDATE users SET display_name = '祁远' WHERE id = $1", [reviewerOneBot.id]);
    await ctx.db.query("UPDATE users SET display_name = '林知行' WHERE id = $1", [studentDual.id]);

    // Emails:
    // - admin: real email (no QQ bound -> tests email-only maintainer fallback!)
    // - reviewerC2c: real email + QQ Official C2C user_openid
    // - reviewerOneBot: GitHub noreply placeholder email (must be skipped!) + OneBot qq_number
    // - studentDual: real email + BOTH member_openid & user_openid
    await linkVerifiedEmail(admin.id, 'chensiyuan@stu.cwnu.edu.cn', 'email');
    await linkVerifiedEmail(reviewerC2c.id, 'pppwolf@foxmail.com', 'email');
    await linkVerifiedEmail(
      reviewerOneBot.id,
      '889900+qiyuanqiii@users.noreply.github.com',
      'github',
    );
    await linkVerifiedEmail(studentDual.id, 'linzhixing@stu.cwnu.edu.cn', 'email');

    // Create QQ Official bot client (matches production vps-hk setup: 1 active public group with submission_notify_enabled=true, review_notify_enabled=false)
    const qqSecret = 'qq-official-hk-secret-key-2027';
    const qqAppId = '1029384756';
    const qqRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: 'SCSWiki 官方机器人',
        kind: 'qq_official',
        outputMode: 'qq_official_safe',
        scopes: ['bot:read', 'bot:ask', 'bot:bind'],
        qqAppId,
        qqAppSecret: qqSecret,
      },
    });
    expect(qqRes.statusCode, qqRes.body).toBe(201);
    const createdQq = createBotClientResponseSchema.parse(qqRes.json());
    qqClient = { id: createdQq.client.id, qqAppId, qqSecret };

    qqPublicGroupId = randomUUID();
    await ctx.db.query(
      `INSERT INTO bot_groups(id, bot_client_id, external_group_id, display_name, status, proactive_enabled, submission_notify_enabled, review_notify_enabled)
       VALUES ($1, $2, $3, '西华师大计科院知识库交流群', 'active', true, true, false)`,
      [qqPublicGroupId, qqClient.id, QQ_PUBLIC_GROUP_OPENID],
    );

    // Create OneBot client and bind reviewerOneBot's qq_number
    const obRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: 'OneBot 测试网关',
        kind: 'onebot',
        outputMode: 'standard',
        scopes: ['bot:read', 'bot:bind'],
      },
    });
    expect(obRes.statusCode).toBe(201);
    onebotClientId = createBotClientResponseSchema.parse(obRes.json()).client.id;
    const obBindId = randomUUID();
    await ctx.db.query(
      `INSERT INTO qq_bindings(id, user_id, bot_client_id, platform, external_id_kind, external_user_hmac, external_user_enc, external_user_masked)
       VALUES ($1, $2, $3, 'onebot', 'qq_number', $4, $5, '395***01')`,
      [
        obBindId,
        reviewerOneBot.id,
        onebotClientId,
        hmac(ctx.env.piiHmacKey, REVIEWER_ONEBOT_QQ),
        seal(ctx.env, REVIEWER_ONEBOT_QQ, `qq_bindings:${obBindId}:external_user_enc`),
      ],
    );
  }, 30_000);

  beforeEach(() => {
    qqApiCalls = [];
    onebotCalls = [];
    qqApiResponder = null;
    onebotResponder = null;
    sentMails.length = 0;
    failNextMailPredicate.current = null;
    resetQqDeliveryState();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const rawBody = String(init?.body ?? '{}');
      if (url === 'https://api.bot.qq.com/app/getAppAccessToken') {
        return Response.json({ access_token: 'qq-official-token-mock', expires_in: 7200 });
      }
      if (url.startsWith('https://api.bot.qq.com/v2/')) {
        const call: OutgoingHttpCall = { url, body: JSON.parse(rawBody), rawBody };
        qqApiCalls.push(call);
        if (qqApiResponder) return qqApiResponder(call);
        return Response.json({ id: `qq-msg-${qqApiCalls.length}` }, { status: 200 });
      }
      if (url.startsWith('http://127.0.0.1:3000/')) {
        const call: OutgoingHttpCall = { url, body: JSON.parse(rawBody), rawBody };
        onebotCalls.push(call);
        if (onebotResponder) return onebotResponder(call);
        return Response.json({
          status: 'ok',
          retcode: 0,
          data: { message_id: onebotCalls.length },
        });
      }
      throw new Error(`Unexpected external fetch in test: ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    ctx.redis.close();
    await ctx.db.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('binds member_openid via GROUP_AT_MESSAGE_CREATE and user_openid via C2C_MESSAGE_CREATE (including bare 绑定 <code>) concurrently for the same user', async () => {
    // 1. Student binds group member_openid via GROUP_AT_MESSAGE_CREATE
    const code1Res = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: studentDual.headers,
      payload: {},
    });
    expect(code1Res.statusCode).toBe(201);
    const code1 = createBindCodeResponseSchema.parse(code1Res.json()).code;

    await sendSignedQqWebhook({
      op: 0,
      id: `evt-grp-bind-${randomUUID()}`,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: `msg-grp-bind-${randomUUID()}`,
        content: `<@!1029384756> /bind ${code1}`,
        group_openid: QQ_PUBLIC_GROUP_OPENID,
        author: { member_openid: STUDENT_MEMBER_OPENID },
      },
    });
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/groups/${QQ_PUBLIC_GROUP_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain('账号绑定成功');

    // 2. Same student binds C2C user_openid via C2C_MESSAGE_CREATE using natural `绑定 <验证码>` without leading `/`
    qqApiCalls = [];
    const code2Res = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: studentDual.headers,
      payload: {},
    });
    expect(code2Res.statusCode).toBe(201);
    const code2 = createBindCodeResponseSchema.parse(code2Res.json()).code;

    await sendSignedQqWebhook({
      op: 0,
      id: `evt-c2c-bind-${randomUUID()}`,
      t: 'C2C_MESSAGE_CREATE',
      d: {
        id: `msg-c2c-bind-${randomUUID()}`,
        content: `绑定 ${code2.toLowerCase()}`,
        author: { user_openid: STUDENT_USER_OPENID },
      },
    });
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/users/${STUDENT_USER_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain('账号绑定成功');
    expect(qqApiCalls[0]?.rawBody).toContain('已开通 QQ 单聊通知');

    // Verify GET /api/v1/me/qq/bindings returns BOTH active bindings with externalIdKind!
    const listRes = await app.inject({
      method: 'GET',
      url: ROUTES.meQqBindings,
      headers: studentDual.headers,
    });
    expect(listRes.statusCode, listRes.body).toBe(200);
    const bindingsList = qqBindingsResponseSchema.parse(listRes.json());
    expect(bindingsList.items).toHaveLength(2);
    expect(bindingsList.items.map((b) => b.externalIdKind).sort()).toEqual([
      'member_openid',
      'user_openid',
    ]);

    // 3. ReviewerC2c also binds their C2C user_openid via C2C_MESSAGE_CREATE (author.id fallback also tested)
    qqApiCalls = [];
    const revCodeRes = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: reviewerC2c.headers,
      payload: {},
    });
    const revCode = createBindCodeResponseSchema.parse(revCodeRes.json()).code;
    await sendSignedQqWebhook({
      op: 0,
      id: `evt-rev-c2c-${randomUUID()}`,
      t: 'C2C_MESSAGE_CREATE',
      d: {
        id: `msg-rev-c2c-${randomUUID()}`,
        content: `/bind ${revCode}`,
        author: { id: REVIEWER_C2C_OPENID, user_openid: REVIEWER_C2C_OPENID },
      },
    });
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/users/${REVIEWER_C2C_OPENID}/messages`,
    );
  });

  it('delivers maintainer review alerts via QQ Official C2C DM, OneBot private DM, and email fallback while excluding self-author, skipping noreply emails, and handling 304045 monthly quota gracefully', async () => {
    // 1. Student submits rev 1 with private author note -> triggers bot.review_alert even with review_notify_enabled=false on all groups!
    const sub1 = await createFaqSubmission(studentDual, {
      question: '计算机学院转专业面试常见准备事项？',
      note: 'PRIVATE_AUTHOR_SUBMISSION_NOTE_9001',
    });
    await drainNotifyJobs();

    // Expect:
    // - QQ Official C2C DM to reviewerC2c (`POST /v2/users/USER_OPENID_PPPWOLF_C2C_55CC/messages`), ZERO group review post
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/users/${REVIEWER_C2C_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain('📋 新投稿待审');
    expect(qqApiCalls[0]?.rawBody).toContain(`https://scswiki.com/review/item?id=${sub1.id}`);
    expect(qqApiCalls[0]?.rawBody).not.toContain('PRIVATE_AUTHOR_SUBMISSION_NOTE_9001');

    // - OneBot private DM to reviewerOneBot (`/send_private_msg`), ZERO group post
    expect(onebotCalls).toHaveLength(1);
    expect(onebotCalls[0]?.url).toBe('http://127.0.0.1:3000/send_private_msg');
    expect(String(onebotCalls[0]?.body.user_id)).toBe(REVIEWER_ONEBOT_QQ);
    expect(onebotCalls[0]?.rawBody).not.toContain('PRIVATE_AUTHOR_SUBMISSION_NOTE_9001');

    // - Emails sent ONLY to admin (`chensiyuan@stu.cwnu.edu.cn`) and reviewerC2c (`pppwolf@foxmail.com`);
    //   reviewerOneBot's `users.noreply.github.com` placeholder email MUST be skipped!
    expect(sentMails.map((m) => m.to).sort()).toEqual([
      'chensiyuan@stu.cwnu.edu.cn',
      'pppwolf@foxmail.com',
    ]);
    for (const mail of sentMails) {
      expect(mail.subject).toContain('[SCSWiki 待审]');
      expect(mail.text).toContain('首次提交（第 1 版）');
      expect(mail.text).toContain(`https://scswiki.com/review/item?id=${sub1.id}`);
      expect(mail.text).not.toContain('PRIVATE_AUTHOR_SUBMISSION_NOTE_9001');
      expect(mail.html).not.toContain('PRIVATE_AUTHOR_SUBMISSION_NOTE_9001');
    }

    // 2. When reviewerC2c submits their OWN contribution AND Tencent C2C monthly quota is exhausted (304045) + OneBot returns non-friend (1200):
    //    - reviewerC2c MUST NOT receive their own review alert (neither C2C DM nor email!)
    //    - admin still receives pending-review email reliably!
    //    - OneBot non-friend quietly marks skipped without failing job!
    qqApiCalls = [];
    onebotCalls = [];
    sentMails.length = 0;
    onebotResponder = () =>
      Response.json({ status: 'failed', retcode: 1200, message: 'not friend' });

    const selfReviewerSub = await createFaqSubmission(reviewerC2c, {
      question: '维护者本人提交的词条补充工单？',
    });
    await drainNotifyJobs();

    // reviewerC2c was the author, so ZERO QQ C2C call to REVIEWER_C2C_OPENID and ZERO email to pppwolf@foxmail.com!
    expect(qqApiCalls).toHaveLength(0);
    expect(sentMails.map((m) => m.to)).toEqual(['chensiyuan@stu.cwnu.edu.cn']);
    expect(onebotCalls).toHaveLength(1);

    const [onebotSkipped] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
      [`review:${selfReviewerSub.id}:1`, `onebot:dm:${reviewerOneBot.id}`],
    );
    expect(onebotSkipped?.status).toBe('skipped');

    // 3. Simulate Tencent C2C monthly quota exhausted (304045) for reviewerC2c on a new student submission:
    //    - qq_official:dm:<reviewerC2c> is marked skipped ('qq_quota_exhausted_304045') with 0 retries
    //    - email:reviewer:<reviewerC2c> STILL delivers reliably as zero-risk fallback!
    qqApiCalls = [];
    onebotCalls = [];
    sentMails.length = 0;
    onebotResponder = null;
    qqApiResponder = () =>
      Response.json({ code: 304045, message: 'proactive message monthly limit' }, { status: 400 });

    const quotaSub = await createFaqSubmission(studentDual, {
      question: '测试官方私聊月配额耗尽后邮件兜底工单？',
    });
    await drainNotifyJobs();

    expect(qqApiCalls).toHaveLength(1);
    const [c2cQuotaRow] = await ctx.db.query<{ status: string; last_error: string | null }>(
      'SELECT status, last_error FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
      [`review:${quotaSub.id}:1`, `qq_official:dm:${reviewerC2c.id}`],
    );
    expect(c2cQuotaRow).toEqual({
      status: 'skipped',
      last_error: 'qq_quota_exhausted_304045',
    });
    const [quotaJob] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM outbox_jobs WHERE dedupe_key = $1',
      [`bot.review_alert:${quotaSub.id}:1`],
    );
    expect(quotaJob?.status).toBe('done');
    expect(sentMails.map((m) => m.to).sort()).toEqual([
      'chensiyuan@stu.cwnu.edu.cn',
      'pppwolf@foxmail.com',
    ]);
  });

  it('delivers qq_official group changes_requested reminders safely (zero noteToAuthor leak), isolates email retries from QQ resends, respects anonymity/opt-out, and skips on 304023/11253', async () => {
    // 1. Public bound student -> changes_requested:
    //    Simulate transient SMTP failure on pass 1 AFTER qq_official group succeeds, then pass 2 retries ONLY email!
    const sub = await createFaqSubmission(studentDual, {
      question: '实验室开放时间补充说明？',
      creditMode: 'public',
    });
    await drainNotifyJobs();
    qqApiCalls = [];
    onebotCalls = [];
    sentMails.length = 0;

    const claimRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(sub.id),
      headers: reviewerC2c.headers,
      payload: {},
    });
    expect(claimRes.statusCode).toBe(200);
    claimResponseSchema.parse(claimRes.json());

    const PRIVATE_RETURN_REASON =
      '私密退回原因_NEVER_IN_GROUP_7788：<script>请补充教务处来源链接</script>';
    const PRIVATE_INTERNAL_NOTE = '内部审核备注_NEVER_ANYWHERE_6655';
    const rcRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(sub.id),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: PRIVATE_RETURN_REASON,
        internalNote: PRIVATE_INTERNAL_NOTE,
      },
    });
    expect(rcRes.statusCode, rcRes.body).toBe(200);
    reviewDecisionResponseSchema.parse(rcRes.json());

    // Fail author email once on pass 1
    failNextMailPredicate.current = (mail) => mail.to === 'linzhixing@stu.cwnu.edu.cn';
    const statusJobDedupe = `bot.submission_status:${sub.id}:1:request_changes`;
    await ctx.db.query('DELETE FROM outbox_jobs WHERE dedupe_key <> $1', [statusJobDedupe]);

    const [pass1Job] = await claimJobs(ctx.db, 'rc-worker-1');
    expect(pass1Job).toBeDefined();
    await runJob(ctx, pass1Job!);

    // Pass 1: QQ Official group message WAS sent once with <qqbot-at-user id="MEMBER_OPENID" /> + 林知行, deep link to /account/contribution?id=..., and ZERO noteToAuthor!
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/groups/${QQ_PUBLIC_GROUP_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain(
      `<qqbot-at-user id=\\"${STUDENT_MEMBER_OPENID}\\" /> 林知行`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain(
      `https://scswiki.com/account/contribution?id=${sub.id}`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain('实验室开放时间补充说明');
    expect(qqApiCalls[0]?.rawBody).not.toContain('NEVER_IN_GROUP_7788');
    expect(qqApiCalls[0]?.rawBody).not.toContain('教务处来源链接');
    expect(qqApiCalls[0]?.rawBody).not.toContain('NEVER_ANYWHERE_6655');
    expect(sentMails).toHaveLength(0);

    // Job is failed_retryable because email failed
    const [afterPass1] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM outbox_jobs WHERE dedupe_key = $1',
      [statusJobDedupe],
    );
    expect(afterPass1?.status).toBe('failed_retryable');

    // Pass 2: advance next_attempt_at -> ONLY author email is sent; ZERO duplicate QQ Official group message!
    qqApiCalls = [];
    await ctx.db.query('UPDATE outbox_jobs SET next_attempt_at = now() WHERE dedupe_key = $1', [
      statusJobDedupe,
    ]);
    const [pass2Job] = await claimJobs(ctx.db, 'rc-worker-2');
    await runJob(ctx, pass2Job!);

    expect(qqApiCalls).toHaveLength(0);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.to).toBe('linzhixing@stu.cwnu.edu.cn');
    expect(sentMails[0]?.messageId).toMatch(/^<scswiki-[0-9a-f]{32}@scswiki\.com>$/);
    expect(sentMails[0]?.text).toContain('NEVER_IN_GROUP_7788');
    expect(sentMails[0]?.text).toContain(`https://scswiki.com/contribute/faq?draft=${sub.id}`);
    expect(sentMails[0]?.text).toContain(`https://scswiki.com/account/contribution?id=${sub.id}`);
    expect(sentMails[0]?.text).toContain('请直接在原工单上修改重交');
    expect(sentMails[0]?.html).toContain('&lt;script&gt;请补充教务处来源链接&lt;/script&gt;');
    expect(sentMails[0]?.html).not.toContain('<script>请补充教务处来源链接</script>');
    expect(sentMails[0]?.text).not.toContain('NEVER_ANYWHERE_6655');
    expect(sentMails[0]?.html).not.toContain('NEVER_ANYWHERE_6655');

    // 2. Anonymous submission -> ZERO qq_official group reminder on changes_requested (author email still sent!)
    const anonSub = await createFaqSubmission(studentDual, {
      question: '匿名投稿退回不发公开群测试？',
      creditMode: 'anonymous',
    });
    await drainNotifyJobs();
    qqApiCalls = [];
    sentMails.length = 0;

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(anonSub.id),
      headers: reviewerC2c.headers,
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(anonSub.id),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: { revisionNo: 1, noteToAuthor: '匿名投稿请补充具体办理窗口说明' },
    });
    await drainNotifyJobs();

    expect(qqApiCalls).toHaveLength(0);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.to).toBe('linzhixing@stu.cwnu.edu.cn');

    // 3. Monthly quota exhausted (`304023`) on qq_official group changes_requested -> marks skipped, no retry loop!
    const quotaGroupSub = await createFaqSubmission(studentDual, {
      question: '群月度主动配额耗尽退回提醒优雅跳过测试？',
      creditMode: 'public',
    });
    await drainNotifyJobs();
    qqApiCalls = [];
    sentMails.length = 0;
    qqApiResponder = () =>
      Response.json({ code: 304023, message: 'group push quota exhausted' }, { status: 400 });

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(quotaGroupSub.id),
      headers: reviewerC2c.headers,
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(quotaGroupSub.id),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: { revisionNo: 1, noteToAuthor: '测试群配额耗尽时仍正常发邮件不死磕' },
    });
    await drainNotifyJobs();

    expect(qqApiCalls).toHaveLength(1);
    const [grpSkipped] = await ctx.db.query<{ status: string; last_error: string | null }>(
      'SELECT status, last_error FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
      [`status:${quotaGroupSub.id}:1:request_changes`, `qq_official:group:${qqPublicGroupId}`],
    );
    expect(grpSkipped).toEqual({
      status: 'skipped',
      last_error: 'qq_quota_exhausted_304023',
    });
    expect(sentMails).toHaveLength(1);
  });

  it('sends neutral C2C DM + private email on rejected (never to any group), sends approved celebration + email, and silently skips email when mailer is unconfigured', async () => {
    // 1. Rejected submission -> sends QQ Official C2C DM to studentDual's user_openid + private email, ZERO group message!
    const rejSub = await createFaqSubmission(studentDual, {
      question: '直接驳回单聊通知与邮件兜底测试？',
    });
    await drainNotifyJobs();
    qqApiCalls = [];
    sentMails.length = 0;

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(rejSub.id),
      headers: reviewerC2c.headers,
      payload: {},
    });
    const rejRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionReject(rejSub.id),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '驳回具体说明_ONLY_IN_PRIVATE_EMAIL_3322',
      },
    });
    expect(rejRes.statusCode, rejRes.body).toBe(200);
    await drainNotifyJobs();

    // Verify ONLY /v2/users/<STUDENT_USER_OPENID>/messages was called (zero /v2/groups/... calls!)
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/users/${STUDENT_USER_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).not.toContain('ONLY_IN_PRIVATE_EMAIL_3322');
    expect(qqApiCalls.some((c) => c.url.includes('/v2/groups/'))).toBe(false);

    // Private author email receives the polite status + escaped note + contributions link
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.to).toBe('linzhixing@stu.cwnu.edu.cn');
    expect(sentMails[0]?.text).toContain('ONLY_IN_PRIVATE_EMAIL_3322');
    expect(sentMails[0]?.text).toContain('https://scswiki.com/account/contributions');

    // 2. Approved submission with unconfigured mailer (`smtpUrl: undefined`) -> QQ group celebration succeeds, email silently skipped without error!
    const appSub = await createFaqSubmission(studentDual, {
      question: '审核通过邮件与未配置发信器静默跳过测试？',
    });
    const noMailCtx: Context = {
      ...ctx,
      env: { ...ctx.env, smtpUrl: undefined, mailFrom: undefined },
    };
    await drainNotifyJobs(noMailCtx);
    qqApiCalls = [];
    sentMails.length = 0;

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(appSub.id),
      headers: reviewerC2c.headers,
      payload: {},
    });
    const appRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionApprove(appSub.id),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        points: 15,
        pointReason: 'faq_guide',
        noteToAuthor: '欢迎继续参与共建！',
      },
    });
    expect(appRes.statusCode, appRes.body).toBe(200);
    approveResponseSchema.parse(appRes.json());

    await drainNotifyJobs(noMailCtx);
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/groups/${QQ_PUBLIC_GROUP_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain(
      `<qqbot-at-user id=\\"${STUDENT_MEMBER_OPENID}\\" /> 林知行`,
    );
    expect(sentMails).toHaveLength(0);

    // Now replay with configured mailer ctx -> QQ group is already_settled (0 extra QQ posts!), while author approved email sends (+15 贡献值)!
    qqApiCalls = [];
    await replaySubmissionNotify(
      { submissionId: appSub.id, operator: 'pppwolf' },
      {
        env: ctx.env,
        db: ctx.db,
        redis: ctx.redis,
        log: () => {},
      },
    );
    await drainNotifyJobs(ctx);
    expect(qqApiCalls).toHaveLength(0);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.to).toBe('linzhixing@stu.cwnu.edu.cn');
    expect(sentMails[0]?.text).toContain('+15 贡献值');
    expect(sentMails[0]?.text).toContain('https://scswiki.com/start/faq');
  });

  it('replays historical returned ticket #SUB-194DDD safely via replay-submission-notify (--dry-run preview & idempotent outbox enqueue)', async () => {
    const SUB_194DDD_ID = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
    // Seed #SUB-194DDD in `changes_requested` state where historical `outbox_jobs` already finished before qq_official support existed
    await ctx.db.query(
      `INSERT INTO submissions(id, author_user_id, type, status, title, payload, target_key, page_path, credit_mode, current_revision_no, submitted_at)
       VALUES ($1, $2, 'course_material', 'changes_requested', '计算机网络期末复习思维导图', '{"type":"course_material"}'::jsonb, 'computer-network', '/materials/computer-network', 'public', 1, now())`,
      [SUB_194DDD_ID, studentDual.id],
    );
    await ctx.db.query(
      `INSERT INTO submission_revisions(submission_id, revision_no, title, payload, payload_version, payload_sha256, created_by_user_id)
       VALUES ($1, 1, '计算机网络期末复习思维导图', '{"type":"course_material"}'::jsonb, 1, $2, $3)`,
      [SUB_194DDD_ID, 'a'.repeat(64), studentDual.id],
    );
    await ctx.db.query(
      `INSERT INTO moderation_reviews(submission_id, revision_no, reviewer_user_id, action, note_to_author)
       VALUES ($1, 1, $2, 'request_changes', '历史退回私密意见_SUB194DDD_PRIVATE_NOTE')`,
      [SUB_194DDD_ID, reviewerC2c.id],
    );
    await ctx.db.query(
      `INSERT INTO outbox_jobs(topic, dedupe_key, payload, status, attempts, finished_at)
       VALUES ('bot.submission_status', $1, $2::jsonb, 'done', 1, now())`,
      [
        `bot.submission_status:${SUB_194DDD_ID}:1:request_changes`,
        JSON.stringify({
          submissionId: SUB_194DDD_ID,
          revisionNo: '1',
          action: 'request_changes',
        }),
      ],
    );

    // 1. --dry-run prints sanitized preview, masks OpenID & email, leaks ZERO noteToAuthor, and mutates ZERO rows
    const loggedLines: string[] = [];
    const dryReport = await replaySubmissionNotify(
      ['--submission-id', SUB_194DDD_ID, '--dry-run'],
      {
        env: ctx.env,
        db: ctx.db,
        redis: ctx.redis,
        log: (line) => loggedLines.push(line),
      },
    );
    expect(dryReport.mode).toBe('dry_run');
    expect(dryReport.ticketCode).toBe('#SUB-194DDD');
    expect(dryReport.enqueued).toBe(false);
    const qqGrpPlan = dryReport.targets.find((t) => t.channel === 'qq_official_group')!;
    expect(qqGrpPlan.state).toBe('will_send');
    expect(qqGrpPlan.previewText).toContain('林知行');
    expect(qqGrpPlan.previewText).not.toContain(STUDENT_MEMBER_OPENID);
    expect(qqGrpPlan.previewText).not.toContain('SUB194DDD_PRIVATE_NOTE');
    const emailPlan = dryReport.targets.find((t) => t.channel === 'author_email')!;
    expect(emailPlan.state).toBe('will_send');
    expect(emailPlan.recipientMasked).toBe('li***@stu.cwnu.edu.cn');
    expect(loggedLines.join('\n')).not.toContain('SUB194DDD_PRIVATE_NOTE');
    expect(loggedLines.join('\n')).not.toContain(STUDENT_MEMBER_OPENID);

    // 2. Real enqueue without --dry-run inserts a new outbox_jobs row, wakes worker, and delivers once!
    qqApiCalls = [];
    sentMails.length = 0;
    const publishSpy = vi.spyOn(ctx.redis, 'publish');
    const applyReport = await replaySubmissionNotify(
      ['--submission-id', SUB_194DDD_ID, '--operator', 'pppwolf'],
      {
        env: ctx.env,
        db: ctx.db,
        redis: ctx.redis,
        log: () => {},
      },
    );
    expect(applyReport.mode).toBe('enqueue');
    expect(applyReport.enqueued).toBe(true);
    expect(applyReport.outboxJobId).toBeTruthy();
    expect(publishSpy).toHaveBeenCalledWith('scs:worker', '{"type":"wake"}');

    await drainNotifyJobs();
    expect(qqApiCalls).toHaveLength(1);
    expect(qqApiCalls[0]?.url).toBe(
      `https://api.bot.qq.com/v2/groups/${QQ_PUBLIC_GROUP_OPENID}/messages`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain(
      `<qqbot-at-user id=\\"${STUDENT_MEMBER_OPENID}\\" /> 林知行`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain(
      `https://scswiki.com/account/contribution?id=${SUB_194DDD_ID}`,
    );
    expect(qqApiCalls[0]?.rawBody).toContain('计算机网络期末复习思维导图');
    expect(qqApiCalls[0]?.rawBody).not.toContain('SUB194DDD_PRIVATE_NOTE');
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0]?.to).toBe('linzhixing@stu.cwnu.edu.cn');
    expect(sentMails[0]?.text).toContain(
      `https://scswiki.com/contribute/material?draft=${SUB_194DDD_ID}`,
    );

    // 3. Replaying #SUB-194DDD a second time sees already_sent in --dry-run and sends ZERO duplicate messages even if enqueued!
    qqApiCalls = [];
    sentMails.length = 0;
    const secondDry = await replaySubmissionNotify(
      ['--submission-id', SUB_194DDD_ID, '--dry-run'],
      { env: ctx.env, db: ctx.db, redis: ctx.redis, log: () => {} },
    );
    expect(secondDry.targets.every((t) => t.state === 'already_sent')).toBe(true);

    await replaySubmissionNotify(['--submission-id', SUB_194DDD_ID], {
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      log: () => {},
    });
    await drainNotifyJobs();
    expect(qqApiCalls).toHaveLength(0);
    expect(sentMails).toHaveLength(0);

    // 4. Verify replay --dry-run resolves DB-configured OneBot groups and excludes muted env groups identically to worker
    const dbEnabledObGroup = '765432188';
    const mutedEnvObGroup = '765432199';
    await ctx.db.query(
      `INSERT INTO bot_groups(id, bot_client_id, external_group_id, display_name, status, submission_notify_enabled)
       VALUES ($1, $2, $3, 'DB开启OneBot群', 'active', true),
              ($4, $2, $5, '静音OneBot群', 'muted', true)`,
      [randomUUID(), onebotClientId, dbEnabledObGroup, randomUUID(), mutedEnvObGroup],
    );
    const [approvedPreviewSub] = await ctx.db.query<{ id: string }>(
      `INSERT INTO submissions(author_user_id, type, status, title, payload, target_key, page_path, credit_mode, current_revision_no, decided_by_user_id, decided_at, awarded_points)
       VALUES ($1, 'quick_fix', 'approved', 'OneBot群预览一致性测试', '{"type":"quick_fix"}'::jsonb, '/start/faq', '/start/faq', 'public', 1, $2, now(), 5)
       RETURNING id`,
      [studentDual.id, reviewerC2c.id],
    );
    const obDry = await replaySubmissionNotify(
      ['--submission-id', approvedPreviewSub!.id, '--dry-run'],
      {
        env: { ...ctx.env, botSubmissionGroupIds: [mutedEnvObGroup] },
        db: ctx.db,
        redis: ctx.redis,
        log: () => {},
      },
    );
    const obTargets = obDry.targets.filter((t) => t.channel === 'onebot_group');
    expect(obTargets.map((t) => t.recipientMasked)).toEqual([dbEnabledObGroup]);

    // 5. Rejects undecidable draft / submitted tickets cleanly
    const pendingDraft = await createFaqSubmission(studentDual, {
      question: '未审结工单禁止补发状态通知测试？',
      submit: false,
    });
    await expect(
      replaySubmissionNotify(['--submission-id', pendingDraft.id], {
        env: ctx.env,
        db: ctx.db,
        redis: ctx.redis,
        log: () => {},
      }),
    ).rejects.toThrow(/expected approved, changes_requested, or rejected/);
  });

  it('excludes reviewOnlyHandles (scswiki-admin) from maintainer alerts, deduplicates normalized maintainer emails, and closes #SUB-194DDD cleanly via supersede endpoint', async () => {
    // 1. Seed a dedicated review-only admin (`scswiki-admin`) sharing or owning an admin email,
    //    plus a second active reviewer identity sharing `pppwolf@foxmail.com`:
    const [reviewOnlyAdmin] = await ctx.db.query<{ id: string }>(
      `INSERT INTO users(handle, display_name, role, status, is_profile_public, is_on_leaderboard)
       VALUES ('scswiki-admin', '专职全局审核', 'admin', 'active', false, false)
       RETURNING id`,
    );
    await ctx.db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', 'admin@scswiki.com', 'admin@scswiki.com', now())`,
      [reviewOnlyAdmin!.id],
    );

    const [dupEmailReviewer] = await ctx.db.query<{ id: string }>(
      `INSERT INTO users(handle, display_name, role, status)
       VALUES ('pppwolf-alt', '维护者副号', 'reviewer', 'active')
       RETURNING id`,
    );
    // Attach the same normalized email to dupEmailReviewer via an oauth identity row
    await ctx.db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'google', 'google-sub-dup-pppwolf', 'pppwolf@foxmail.com', now())`,
      [dupEmailReviewer!.id],
    );

    qqApiCalls = [];
    onebotCalls = [];
    sentMails.length = 0;
    qqApiResponder = null;
    onebotResponder = null;

    const newTicket = await createFaqSubmission(studentDual, {
      question: '数据库系统索引优化补充问答？',
    });
    await drainNotifyJobs();

    // scswiki-admin (`admin@scswiki.com`) is excluded by reviewOnlyHandles,
    // AND `pppwolf@foxmail.com` is sent ONCE despite two active reviewer accounts resolving to it!
    expect(sentMails.map((m) => m.to).sort()).toEqual([
      'chensiyuan@stu.cwnu.edu.cn',
      'pppwolf@foxmail.com',
    ]);
    expect(
      sentMails.every((m) => /^<scswiki-[0-9a-f]{32}@scswiki\.com>$/.test(m.messageId ?? '')),
    ).toBe(true);

    // Also verify graceful no-crash if ALL active maintainers are in reviewOnlyHandles
    const activeHandles = await ctx.db.query<{ handle: string }>(
      "SELECT lower(handle) AS handle FROM users WHERE role IN ('reviewer', 'admin')",
    );
    const allReviewOnlyCtx: Context = {
      ...ctx,
      env: {
        ...ctx.env,
        reviewOnlyHandles: new Set(activeHandles.map((r) => r.handle)),
      },
    };
    sentMails.length = 0;
    const onlyChairSub = await createFaqSubmission(studentDual, {
      question: '全部维护者均为专职审核号时优雅跳过测试？',
    });
    await expect(drainNotifyJobs(allReviewOnlyCtx)).resolves.toBeUndefined();
    expect(sentMails).toHaveLength(0);
    expect(onlyChairSub.id).toBeTruthy();

    // 2. Verify GET /admin/submissions/:newTicketId exposes studentDual's open changes_requested ticket(s)
    //    and POST /admin/submissions/:oldId/supersede closes #SUB-194DDD cleanly to withdrawn!
    const SUB_194DDD_ID = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
    const detailBefore = await app.inject({
      method: 'GET',
      url: ROUTES.adminSubmission(newTicket.id),
      headers: reviewerC2c.headers,
    });
    expect(detailBefore.statusCode, detailBefore.body).toBe(200);
    const openBefore =
      (detailBefore.json() as { authorOpenChangesRequested?: Array<{ id: string }> })
        .authorOpenChangesRequested ?? [];
    expect(openBefore.some((item) => item.id === SUB_194DDD_ID)).toBe(true);

    // Author cannot self-supersede even if promoted or attempting -> student gets 403 forbidden
    const studentTry = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionSupersede(SUB_194DDD_ID),
      headers: { ...studentDual.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {},
    });
    expect(studentTry.statusCode).toBe(403);

    // Reviewer closes #SUB-194DDD as superseded by newTicket.id
    const supersedeRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionSupersede(SUB_194DDD_ID),
      headers: { ...reviewerC2c.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        supersededBySubmissionId: newTicket.id,
        internalNote: '投稿同学通过 CLI 重新创建了新工单，归并关闭原退回单。',
        noteToAuthor: '你新提交的工单已进入审核，本旧单已代为归档关闭。',
      },
    });
    expect(supersedeRes.statusCode, supersedeRes.body).toBe(200);
    expect(reviewDecisionResponseSchema.parse(supersedeRes.json())).toEqual({
      submission: {
        id: SUB_194DDD_ID,
        status: 'withdrawn',
        awardedPoints: null,
        gitSyncStatus: 'not_required',
      },
    });

    // Audit log records submission.superseded and authorOpenChangesRequested no longer lists #SUB-194DDD
    const [supAudit] = await ctx.db.query<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_logs
       WHERE entity_type = 'submission' AND entity_id = $1 AND action = 'submission.superseded'`,
      [SUB_194DDD_ID],
    );
    expect(supAudit?.action).toBe('submission.superseded');
    expect(supAudit?.after.supersededBySubmissionId).toBe(newTicket.id);

    // Author-facing GET /submissions/:id exposes supersede closure note in latestReview (not stale request_changes!)
    const authorDetailRes = await app.inject({
      method: 'GET',
      url: ROUTES.submission(SUB_194DDD_ID),
      headers: studentDual.headers,
    });
    expect(authorDetailRes.statusCode, authorDetailRes.body).toBe(200);
    const authorDetail = authorDetailRes.json() as {
      status: string;
      latestReview: { action: string; noteToAuthor: string | null } | null;
    };
    expect(authorDetail.status).toBe('withdrawn');
    expect(authorDetail.latestReview?.action).toBe('comment');
    expect(authorDetail.latestReview?.noteToAuthor).toContain('你新提交的工单已进入审核');
    expect(authorDetail.latestReview?.noteToAuthor).toContain(
      `#SUB-${newTicket.id
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .slice(-6)}`,
    );

    // Author-facing GET /me/notifications exposes unread in-site supersede closure notification
    const authorNotifsRes = await app.inject({
      method: 'GET',
      url: ROUTES.meNotifications,
      headers: studentDual.headers,
    });
    expect(authorNotifsRes.statusCode, authorNotifsRes.body).toBe(200);
    const authorNotifs = (
      authorNotifsRes.json() as {
        items: Array<{
          kind: string;
          readAt: string | null;
          payload: Record<string, unknown>;
        }>;
      }
    ).items;
    const supersedeNotif = authorNotifs.find(
      (n) => n.payload.submissionId === SUB_194DDD_ID && n.payload.resolution === 'superseded',
    );
    expect(supersedeNotif).toBeTruthy();
    expect(supersedeNotif?.readAt).toBeNull();
    expect(String(supersedeNotif?.payload.noteToAuthor)).toContain('你新提交的工单已进入审核');

    const detailAfter = await app.inject({
      method: 'GET',
      url: ROUTES.adminSubmission(newTicket.id),
      headers: reviewerC2c.headers,
    });
    const openAfter =
      (detailAfter.json() as { authorOpenChangesRequested?: Array<{ id: string }> })
        .authorOpenChangesRequested ?? [];
    expect(openAfter.some((item) => item.id === SUB_194DDD_ID)).toBe(false);
  });
});
