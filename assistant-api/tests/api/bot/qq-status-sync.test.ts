import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import {
  ROUTES,
  adminSubmissionResponseSchema,
  approveResponseSchema,
  botBindResponseSchema,
  botGroupsResponseSchema,
  botPushGroupResponseSchema,
  botPushGroupsResponseSchema,
  claimResponseSchema,
  createAttachmentResponseSchema,
  createBindCodeResponseSchema,
  createBotClientResponseSchema,
  notificationsResponseSchema,
  queueResponseSchema,
  reviewCommentResponseSchema,
  reviewDecisionResponseSchema,
  sessionResponseSchema,
  submissionResponseSchema,
  updateProfileResponseSchema,
} from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../../src/app';
import { signature as botSignature } from '../../../src/bot/auth';
import { createContext, type Context } from '../../../src/context';
import { limit } from '../../../src/http/rate-limit';
import { deliver, fanout } from '../../../src/jobs/fanout';
import { runMaintainerReviewAlert } from '../../../src/jobs/qq-notify';
import { claimJobs, runJob } from '../../../src/jobs/runner';
import { scan } from '../../../src/jobs/scan';
import { seal } from '../../../src/lib/crypto-box';
import type { Storage } from '../../../src/lib/storage';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

const execFileAsync = promisify(execFile);

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, timeout: 10000 });
  return stdout.trim();
}

function createMemoryStorage() {
  const objects = new Map<string, { bytes: Buffer; etag: string }>();
  const putRaw = (key: string, bytes: Buffer) => {
    objects.set(key, { bytes, etag: `"${sha256Hex(bytes)}"` });
  };
  const storage: Storage = {
    status: () => 'ok',
    async head(key) {
      const obj = objects.get(key);
      return obj ? { size: obj.bytes.length, etag: obj.etag } : null;
    },
    async get(key) {
      const obj = objects.get(key);
      if (!obj) throw new Error(`missing object ${key}`);
      return { stream: Readable.from(Buffer.from(obj.bytes)), etag: obj.etag };
    },
    async put(key, stream, size) {
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== size) throw new Error('size mismatch');
      putRaw(key, bytes);
    },
    async copy(source, target, etag) {
      const src = objects.get(source);
      if (!src || src.etag !== etag) throw new Error('etag mismatch');
      putRaw(target, Buffer.from(src.bytes));
    },
    async delete(key) {
      objects.delete(key);
    },
    async presignPut(key) {
      return `https://storage.example.com/quarantine/${key}`;
    },
    async presignGet(key) {
      return `https://storage.example.com/quarantine/${key}?download=1`;
    },
  };
  return { storage, objects, putRaw };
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

type OutgoingOneBotCall = {
  endpoint: string;
  auth: string | undefined;
  payload: {
    group_id?: number | string;
    user_id?: number | string;
    message: Array<{ type: string; data: Record<string, string> }>;
  };
  rawBody: string;
};

describe('QQ Bot submission status sync, maintainer review alerts & multi-status review queue filters', () => {
  let tempDir: string;
  let repoDir: string;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let memStorage: ReturnType<typeof createMemoryStorage>;

  let admin: Awaited<ReturnType<typeof testUser>>;
  let reviewer: Awaited<ReturnType<typeof testUser>>;
  let reviewer2: Awaited<ReturnType<typeof testUser>>;
  let boundStudent: Awaited<ReturnType<typeof testUser>>;
  let unboundStudent: Awaited<ReturnType<typeof testUser>>;
  let onebotClient: { id: string; keyId: string; secret: string };

  const BOUND_STUDENT_QQ = '284759301';
  const PUBLIC_GROUP_A = '765432101';
  const PUBLIC_GROUP_B = '765432102';
  const REVIEW_GROUP_ID = '889900112';

  let onebotCalls: OutgoingOneBotCall[] = [];
  let onebotResponder: ((call: OutgoingOneBotCall) => Response | Promise<Response>) | null = null;

  async function drainRelevantJobs(): Promise<void> {
    // Only run our QQ notification jobs so AI/embed background jobs do not need external LLM mocks
    await ctx.db.query(
      "DELETE FROM outbox_jobs WHERE topic NOT IN ('bot.submission_status', 'bot.review_alert')",
    );
    for (let pass = 0; pass < 4; pass++) {
      const claimed = await claimJobs(ctx.db, `qq-test-worker-${pass}`);
      if (claimed.length === 0) break;
      for (const job of claimed) {
        await runJob(ctx, job);
      }
    }
  }

  function signBotPost(url: string, bodyJson: string) {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce_${randomUUID().replace(/-/g, '')}`;
    const sig = botSignature(onebotClient.secret, 'POST', url, ts, nonce, bodyJson);
    return {
      'content-type': 'application/json',
      'x-bot-key': onebotClient.keyId,
      'x-bot-timestamp': ts,
      'x-bot-nonce': nonce,
      'x-bot-signature': sig,
    };
  }

  async function createFaqSubmission(
    author: Awaited<ReturnType<typeof testUser>>,
    options: {
      question: string;
      answer?: string;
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
          answer:
            options.answer ??
            '同学们可携带校园一卡通前往图书馆自助服务终端办理手续，全程无需提交个人隐私信息。',
          sources: [],
          ...(options.note ? { note: options.note } : {}),
        },
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const draft = submissionResponseSchema.parse(createRes.json());

    if (options.submit === false) {
      return draft;
    }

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
    tempDir = await mkdtemp(join(tmpdir(), 'scs-qq-sync-'));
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

    memStorage = createMemoryStorage();
    const db = await testDatabase();
    const env = testEnv({
      SCS_SITE_ORIGIN: 'https://scswiki.com',
      SCS_CONTENT_REPO_DIR: repoDir,
      SCS_ONEBOT_HTTP_URL: 'http://127.0.0.1:3000',
      SCS_ONEBOT_ACCESS_TOKEN: 'onebot-test-token',
      SCS_BOT_SUBMISSION_NOTIFY_ENABLED: 'true',
      SCS_BOT_SUBMISSION_GROUP_IDS: PUBLIC_GROUP_A,
      SCS_BOT_REVIEW_GROUP_ID: REVIEW_GROUP_ID,
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });

    ctx = await createContext({
      env,
      db,
      storage: memStorage.storage,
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
    reviewer = await testUser(ctx, 'reviewer');
    reviewer2 = await testUser(ctx, 'reviewer');
    boundStudent = await testUser(ctx, 'student');
    unboundStudent = await testUser(ctx, 'student');

    await ctx.db.query("UPDATE users SET display_name = '林知行' WHERE id = $1", [boundStudent.id]);
    await ctx.db.query("UPDATE users SET display_name = '陈未绑' WHERE id = $1", [
      unboundStudent.id,
    ]);
    await ctx.db.query("UPDATE users SET display_name = '周明远' WHERE id = $1", [reviewer.id]);

    // Register an active OneBot client via admin API
    const clientRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminBotClients,
      headers: admin.headers,
      payload: {
        name: 'NapCat 学院交流群机器人',
        kind: 'onebot',
        outputMode: 'standard',
        scopes: ['bot:read', 'bot:ask', 'bot:bind'],
      },
    });
    expect(clientRes.statusCode, clientRes.body).toBe(201);
    const createdClient = createBotClientResponseSchema.parse(clientRes.json());
    onebotClient = {
      id: createdClient.client.id,
      keyId: createdClient.client.keyId,
      secret: createdClient.secret,
    };

    // Seed OneBot groups in bot_groups (PUBLIC_GROUP_B enabled via DB flag; REVIEW_GROUP_ID also in DB to test dedupe)
    await ctx.db.query(
      `INSERT INTO bot_groups(id, bot_client_id, external_group_id, display_name, status, submission_notify_enabled, review_notify_enabled)
       VALUES ($1, $2, $3, '计算机学院二群', 'active', true, false),
              ($4, $2, $5, '维护者审核群', 'active', false, true)`,
      [randomUUID(), onebotClient.id, PUBLIC_GROUP_B, randomUUID(), REVIEW_GROUP_ID],
    );

    // Bind boundStudent's real QQ number end-to-end via /me/qq/bind-code + /bot/qq-binding
    const codeRes = await app.inject({
      method: 'POST',
      url: ROUTES.meQqBindCode,
      headers: boundStudent.headers,
      payload: {},
    });
    expect(codeRes.statusCode, codeRes.body).toBe(201);
    const { code } = createBindCodeResponseSchema.parse(codeRes.json());

    const bindBody = JSON.stringify({
      code,
      messageId: 'msg-bind-1',
      externalUserId: BOUND_STUDENT_QQ,
      externalUserKind: 'qq_number',
      externalGroupId: PUBLIC_GROUP_A,
      outputMode: 'standard',
    });
    const bindRes = await app.inject({
      method: 'POST',
      url: ROUTES.botQqBinding,
      headers: signBotPost(ROUTES.botQqBinding, bindBody),
      payload: bindBody,
    });
    expect(bindRes.statusCode, bindRes.body).toBe(200);
    botBindResponseSchema.parse(bindRes.json());
  }, 30_000);

  beforeEach(() => {
    onebotCalls = [];
    onebotResponder = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawBody = String(init?.body ?? '{}');
      const call: OutgoingOneBotCall = {
        endpoint: url,
        auth: headers.authorization,
        payload: JSON.parse(rawBody),
        rawBody,
      };
      onebotCalls.push(call);
      if (onebotResponder) {
        return onebotResponder(call);
      }
      return Response.json({ status: 'ok', retcode: 0, data: { message_id: onebotCalls.length } });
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

  it('exposes qqGroupNotifyEnabled in /auth/session and /me/profile and group flags in /admin/bot/groups', async () => {
    const sessionRes = await app.inject({
      method: 'GET',
      url: ROUTES.authSession,
      headers: boundStudent.headers,
    });
    expect(sessionRes.statusCode).toBe(200);
    const sessionBody = sessionResponseSchema.parse(sessionRes.json());
    expect(sessionBody.authenticated && sessionBody.user.qqGroupNotifyEnabled).toBe(true);

    const clientGroupsRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminBotClientGroups(onebotClient.id),
      headers: admin.headers,
    });
    expect(clientGroupsRes.statusCode, clientGroupsRes.body).toBe(200);
    const clientGroups = botGroupsResponseSchema.parse(clientGroupsRes.json()).items;
    const secondGroup = clientGroups.find((g) => g.displayName === '计算机学院二群')!;
    const reviewGroup = clientGroups.find((g) => g.displayName === '维护者审核群')!;
    expect(secondGroup.submissionNotifyEnabled).toBe(true);
    expect(secondGroup.reviewNotifyEnabled).toBe(false);
    expect(reviewGroup.submissionNotifyEnabled).toBe(false);
    expect(reviewGroup.reviewNotifyEnabled).toBe(true);

    // Also verify qq_official push group endpoint accepts submissionNotifyEnabled toggle
    const qqClientId = randomUUID();
    const qqGroupId = randomUUID();
    await ctx.db.query(
      `INSERT INTO bot_clients(id,key_id,name,kind,output_mode,scopes,secret_enc,qq_app_id,qq_app_secret_enc,created_by_user_id)
       VALUES($1,'bk_QQSYNC000001','QQ Official','qq_official','qq_official_safe','{bot:read}','unused',$2,'unused',$3)`,
      [qqClientId, randomUUID(), admin.id],
    );
    await ctx.db.query(
      `INSERT INTO bot_groups(id,bot_client_id,external_group_id,display_name,status,submission_notify_enabled)
       VALUES($1,$2,'OPEN_GROUP_001','官方交流群','active',false)`,
      [qqGroupId, qqClientId],
    );
    const pushListRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminBotGroups,
      headers: reviewer.headers,
    });
    expect(pushListRes.statusCode).toBe(200);
    expect(
      botPushGroupsResponseSchema.parse(pushListRes.json()).items.find((g) => g.id === qqGroupId)
        ?.submissionNotifyEnabled,
    ).toBe(false);

    const toggleRes = await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotGroupPush(qqGroupId),
      headers: reviewer.headers,
      payload: { submissionNotifyEnabled: true },
    });
    expect(toggleRes.statusCode, toggleRes.body).toBe(200);
    expect(botPushGroupResponseSchema.parse(toggleRes.json()).group.submissionNotifyEnabled).toBe(
      true,
    );
    // Reset qqGroupId back to false so OneBot-only assertions below don't trigger QQ Official OAuth token calls
    await app.inject({
      method: 'PATCH',
      url: ROUTES.adminBotGroupPush(qqGroupId),
      headers: reviewer.headers,
      payload: { submissionNotifyEnabled: false },
    });
  });

  it('sends maintainer review alerts on rev 1 (with attachment count & CQ neutralization) and rev 2 resubmit without leaking body/notes', async () => {
    // 1. Create course_material draft with 1 PDF attachment and CQ-injection title + private author note
    const draftRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissions,
      headers: { ...boundStudent.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        creditMode: 'public',
        payload: {
          type: 'course_material',
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '操作系统进程调度笔记 [CQ:at,qq=all]',
          description: '整理了进程状态转换与信号量同步题型总结，全文不含任何隐私信息。',
          semester: '2026-Fall',
          files: [],
          rights: {
            basis: 'author',
            statement: '本人独立整理，授权说明书 BODY_SECRET_STATEMENT_1122',
          },
          note: '给审核员的私密留言 AUTHOR_NOTE_SECRET_3344',
        },
      },
    });
    expect(draftRes.statusCode, draftRes.body).toBe(201);
    const draft = submissionResponseSchema.parse(draftRes.json());

    const pdfBytes = Buffer.from('%PDF-1.4\n% OS Process Scheduling Notes\n%%EOF\n');
    const attRes = await app.inject({
      method: 'POST',
      url: ROUTES.attachments,
      headers: { ...boundStudent.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        submissionId: draft.id,
        fileName: 'os-notes.pdf',
        mime: 'application/pdf',
        sizeBytes: pdfBytes.length,
        sha256: sha256Hex(pdfBytes),
      },
    });
    expect(attRes.statusCode, attRes.body).toBe(201);
    const createdAtt = createAttachmentResponseSchema.parse(attRes.json());
    const [attRow] = await ctx.db.query<{ quarantine_key: string }>(
      'SELECT quarantine_key FROM attachments WHERE id = $1',
      [createdAtt.attachment.id],
    );
    memStorage.putRaw(attRow.quarantine_key, pdfBytes);

    const completeRes = await app.inject({
      method: 'POST',
      url: ROUTES.attachmentComplete(createdAtt.attachment.id),
      headers: boundStudent.headers,
      payload: {},
    });
    expect(completeRes.statusCode, completeRes.body).toBe(202);
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic = 'attachment.scan'");
    await scan(ctx, createdAtt.attachment.id);

    const patchDraftRes = await app.inject({
      method: 'PATCH',
      url: ROUTES.submission(draft.id),
      headers: boundStudent.headers,
      payload: {
        lockVersion: draft.lockVersion,
        payload: {
          type: 'course_material',
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '操作系统进程调度笔记 [CQ:at,qq=all]',
          description: '整理了进程状态转换与信号量同步题型总结，全文不含任何隐私信息。',
          semester: '2026-Fall',
          files: [{ attachmentId: createdAtt.attachment.id, title: '进程调度笔记 PDF' }],
          rights: {
            basis: 'author',
            statement: '本人独立整理，授权说明书 BODY_SECRET_STATEMENT_1122',
          },
          note: '给审核员的私密留言 AUTHOR_NOTE_SECRET_3344',
        },
      },
    });
    expect(patchDraftRes.statusCode, patchDraftRes.body).toBe(200);
    const updatedDraft = submissionResponseSchema.parse(patchDraftRes.json());

    // Submit rev 1 -> HTTP response returns immediately before OneBot worker runs!
    const submit1Res = await app.inject({
      method: 'POST',
      url: ROUTES.submissionSubmit(draft.id),
      headers: { ...boundStudent.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        lockVersion: updatedDraft.lockVersion,
        confirmPrivacy: true,
        confirmLicense: true,
      },
    });
    expect(submit1Res.statusCode, submit1Res.body).toBe(200);
    expect(onebotCalls).toHaveLength(0);

    await drainRelevantJobs();

    // REVIEW_GROUP_ID was configured in BOTH SCS_BOT_REVIEW_GROUP_ID and bot_groups; must send exactly once!
    expect(onebotCalls).toHaveLength(1);
    expect(onebotCalls[0]!.endpoint).toBe('http://127.0.0.1:3000/send_group_msg');
    expect(String(onebotCalls[0]!.payload.group_id)).toBe(REVIEW_GROUP_ID);
    const rev1MsgText = onebotCalls[0]!.payload.message.map((s) => s.data.text ?? '').join('');
    expect(rev1MsgText).toContain('📋 新投稿待审');
    expect(rev1MsgText).toContain('操作系统进程调度笔记 ［CQ:at,qq=all]');
    expect(rev1MsgText).not.toContain('[CQ:at,qq=all]');
    expect(rev1MsgText).toContain('• 类型：补充课程资料');
    expect(rev1MsgText).toContain('• 投稿人：林知行');
    expect(rev1MsgText).toContain('• 附件：1 个');
    expect(rev1MsgText).toContain(`https://scswiki.com/review/item?id=${draft.id}`);
    expect(onebotCalls[0]!.rawBody).not.toContain('BODY_SECRET_STATEMENT_1122');
    expect(onebotCalls[0]!.rawBody).not.toContain('AUTHOR_NOTE_SECRET_3344');

    // Reviewer claims & requests changes with sensitive noteToAuthor + internalNote
    onebotCalls = [];
    const claimRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(draft.id),
      headers: reviewer.headers,
      payload: {},
    });
    expect(claimRes.statusCode).toBe(200);
    claimResponseSchema.parse(claimRes.json());

    const SENSITIVE_RETURN_NOTE =
      '退回原因隐私红线_SENSITIVE_9981：\n1. 第 2 页底部疑似残留个人学号\n2. 请裁剪后重新上传';
    const INTERNAL_ONLY_NOTE = '维护组内部记录_INTERNAL_7712：已核对非扫描件';
    const reqChangesRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(draft.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: SENSITIVE_RETURN_NOTE,
        internalNote: INTERNAL_ONLY_NOTE,
      },
    });
    expect(reqChangesRes.statusCode, reqChangesRes.body).toBe(200);
    reviewDecisionResponseSchema.parse(reqChangesRes.json());

    // Async decouple check: zero synchronous OneBot calls during HTTP request!
    expect(onebotCalls).toHaveLength(0);

    await drainRelevantJobs();

    // Sent lightweight @boundStudent to PUBLIC_GROUP_A and PUBLIC_GROUP_B, ZERO leak of noteToAuthor or internalNote!
    expect(onebotCalls).toHaveLength(2);
    expect(onebotCalls.map((c) => String(c.payload.group_id)).sort()).toEqual([
      PUBLIC_GROUP_A,
      PUBLIC_GROUP_B,
    ]);
    for (const call of onebotCalls) {
      expect(call.endpoint).toBe('http://127.0.0.1:3000/send_group_msg');
      expect(call.payload.message[0]).toEqual({
        type: 'at',
        data: { qq: BOUND_STUDENT_QQ },
      });
      expect(call.payload.message[1]?.data.text).toContain(
        `https://scswiki.com/account/contribution?id=${draft.id}`,
      );
      expect(call.rawBody).not.toContain('SENSITIVE_9981');
      expect(call.rawBody).not.toContain('个人学号');
      expect(call.rawBody).not.toContain('INTERNAL_7712');
    }

    // Meanwhile, web inbox notification + author submission detail DO preserve full noteToAuthor for the author
    const inboxRes = await app.inject({
      method: 'GET',
      url: ROUTES.meNotifications,
      headers: boundStudent.headers,
    });
    expect(inboxRes.statusCode).toBe(200);
    const inbox = notificationsResponseSchema.parse(inboxRes.json());
    expect(inbox.items.some((n) => n.kind === 'submission.changes_requested')).toBe(true);

    const authorSubDetailRes = await app.inject({
      method: 'GET',
      url: ROUTES.submission(draft.id),
      headers: boundStudent.headers,
    });
    expect(authorSubDetailRes.statusCode).toBe(200);
    const authorSubDetail = submissionResponseSchema.parse(authorSubDetailRes.json());
    expect((authorSubDetail.latestReview?.noteToAuthor ?? '').includes('SENSITIVE_9981')).toBe(
      true,
    );
    expect(authorSubDetailRes.body).not.toContain('INTERNAL_7712');

    // Student revises and resubmits -> rev 2 maintainer review alert!
    onebotCalls = [];
    const currentSubRes = await app.inject({
      method: 'GET',
      url: ROUTES.submission(draft.id),
      headers: boundStudent.headers,
    });
    expect(currentSubRes.statusCode).toBe(200);
    const currentSub = submissionResponseSchema.parse(currentSubRes.json());

    const reviseRes = await app.inject({
      method: 'PATCH',
      url: ROUTES.submission(draft.id),
      headers: boundStudent.headers,
      payload: {
        lockVersion: currentSub.lockVersion,
        payload: {
          ...currentSub.payload,
          description: '已按审核意见检查脱敏后的进程状态转换与信号量同步题型总结。',
        },
      },
    });
    expect(reviseRes.statusCode, reviseRes.body).toBe(200);
    const rev2Draft = submissionResponseSchema.parse(reviseRes.json());

    const submit2Res = await app.inject({
      method: 'POST',
      url: ROUTES.submissionSubmit(draft.id),
      headers: { ...boundStudent.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        lockVersion: rev2Draft.lockVersion,
        confirmPrivacy: true,
        confirmLicense: true,
      },
    });
    expect(submit2Res.statusCode, submit2Res.body).toBe(200);
    await drainRelevantJobs();

    expect(onebotCalls).toHaveLength(1);
    expect(String(onebotCalls[0]!.payload.group_id)).toBe(REVIEW_GROUP_ID);
    const rev2MsgText = onebotCalls[0]!.payload.message.map((s) => s.data.text ?? '').join('');
    expect(rev2MsgText).toContain('🔄 退回重交（第 2 版）待审');
    expect(rev2MsgText).toContain(`https://scswiki.com/review/item?id=${draft.id}`);
  });

  it('delivers approved celebrations with @mention, retries partial multi-group failures idempotently, and protects anonymous or opted-out authors', async () => {
    // 1. Bound public author: simulate transient 503 on PUBLIC_GROUP_B during attempt 1 -> retry delivers ONLY to PUBLIC_GROUP_B!
    const pubSub = await createFaqSubmission(boundStudent, {
      question: '图书馆研讨间如何预约使用？',
      creditMode: 'public',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(pubSub.id),
      headers: reviewer.headers,
      payload: {},
    });

    const approveRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionApprove(pubSub.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        points: 15,
        pointReason: 'faq_guide',
        noteToAuthor: '解答清晰实用，感谢共建！',
      },
    });
    expect(approveRes.statusCode, approveRes.body).toBe(200);
    approveResponseSchema.parse(approveRes.json());
    expect(onebotCalls).toHaveLength(0);

    let failGroupBOnce = true;
    onebotResponder = (call) => {
      if (failGroupBOnce && String(call.payload.group_id) === PUBLIC_GROUP_B) {
        failGroupBOnce = false;
        return new Response('Bad Gateway', { status: 502 });
      }
      return Response.json({ status: 'ok', retcode: 0, data: { message_id: 777 } });
    };

    // First worker pass: PUBLIC_GROUP_A succeeds, PUBLIC_GROUP_B fails 502 -> job becomes failed_retryable
    const approveDedupeKey = `bot.submission_status:${pubSub.id}:1:approve`;
    await ctx.db.query('DELETE FROM outbox_jobs WHERE dedupe_key <> $1', [approveDedupeKey]);
    const pass1Claimed = await claimJobs(ctx.db, 'worker-pass-1');
    expect(pass1Claimed).toHaveLength(1);
    await runJob(ctx, pass1Claimed[0]!);

    const [retryableJob] = await ctx.db.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM outbox_jobs WHERE dedupe_key = $1',
      [approveDedupeKey],
    );
    expect(retryableJob).toEqual({ status: 'failed_retryable', attempts: 1 });
    expect(onebotCalls.map((c) => String(c.payload.group_id)).sort()).toEqual([
      PUBLIC_GROUP_A,
      PUBLIC_GROUP_B,
    ]);

    // Advance next_attempt_at and run pass 2 -> PUBLIC_GROUP_A is NOT spammed a second time!
    onebotCalls = [];
    await ctx.db.query('UPDATE outbox_jobs SET next_attempt_at = now() WHERE dedupe_key = $1', [
      approveDedupeKey,
    ]);
    const pass2Claimed = await claimJobs(ctx.db, 'worker-pass-2');
    expect(pass2Claimed).toHaveLength(1);
    await runJob(ctx, pass2Claimed[0]!);

    expect(onebotCalls).toHaveLength(1);
    expect(String(onebotCalls[0]!.payload.group_id)).toBe(PUBLIC_GROUP_B);
    expect(onebotCalls[0]!.payload.message[0]).toEqual({
      type: 'at',
      data: { qq: BOUND_STUDENT_QQ },
    });
    const celebText = onebotCalls[0]!.payload.message[1]!.data.text;
    expect(celebText).toContain('图书馆研讨间如何预约使用？');
    expect(celebText).toContain('补充问答/指南');
    expect(celebText).toContain('+15 贡献值');
    expect(celebText).toContain('https://scswiki.com/start/faq');

    const [notifStamped] = await ctx.db.query<{ bot_delivered_at: Date | null }>(
      'SELECT bot_delivered_at FROM notifications WHERE dedupe_key = $1',
      [`submission.approved:${pubSub.id}`],
    );
    expect(notifStamped?.bot_delivered_at).not.toBeNull();

    // 2. Anonymous submission by boundStudent -> approved celebration NEVER includes @mention, QQ number, or author name!
    const anonSub = await createFaqSubmission(boundStudent, {
      question: '校园卡挂失后如何补办？',
      creditMode: 'anonymous',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(anonSub.id),
      headers: reviewer.headers,
      payload: {},
    });
    const anonApprove = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionApprove(anonSub.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        points: 15,
        pointReason: 'faq_guide',
      },
    });
    expect(anonApprove.statusCode, anonApprove.body).toBe(200);
    await drainRelevantJobs();

    expect(onebotCalls).toHaveLength(2);
    for (const call of onebotCalls) {
      expect(call.payload.message).toHaveLength(1);
      expect(call.payload.message[0]?.type).toBe('text');
      expect(call.rawBody).not.toContain(BOUND_STUDENT_QQ);
      expect(call.rawBody).not.toContain('林知行');
      expect(call.payload.message[0]?.data.text).toContain('🎉 SCSWiki 新贡献已上线！');
    }

    // 3. Opted-out boundStudent (qqGroupNotifyEnabled = false):
    //    - changes_requested sends ZERO group messages
    //    - approved sends unattributed celebration without @mention
    const optOutRes = await app.inject({
      method: 'PATCH',
      url: ROUTES.meProfile,
      headers: boundStudent.headers,
      payload: { qqGroupNotifyEnabled: false },
    });
    expect(optOutRes.statusCode).toBe(200);
    expect(updateProfileResponseSchema.parse(optOutRes.json()).user.qqGroupNotifyEnabled).toBe(
      false,
    );

    const optOutSub = await createFaqSubmission(boundStudent, {
      question: '教学楼自习室开放时间说明？',
      creditMode: 'public',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(optOutSub.id),
      headers: reviewer.headers,
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(optOutSub.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '请补充期末周延长开放说明',
      },
    });
    await drainRelevantJobs();
    expect(onebotCalls).toHaveLength(0);

    // Re-enable qqGroupNotifyEnabled for boundStudent
    await app.inject({
      method: 'PATCH',
      url: ROUTES.meProfile,
      headers: boundStudent.headers,
      payload: { qqGroupNotifyEnabled: true },
    });
  });

  it('never posts rejected submissions to public QQ groups and quietly degrades when private message fails', async () => {
    // Case A: Bound QQ student, private message succeeds -> ONLY /send_private_msg called, zero leak of noteToAuthor
    const rejSubA = await createFaqSubmission(boundStudent, {
      question: '测试直接驳回私聊通知工单 A？',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(rejSubA.id),
      headers: reviewer.headers,
      payload: {},
    });
    const rejResA = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionReject(rejSubA.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '直接驳回敏感原因_PRIVATE_REJECT_SECRET_5566',
      },
    });
    expect(rejResA.statusCode, rejResA.body).toBe(200);
    await drainRelevantJobs();

    expect(onebotCalls).toHaveLength(1);
    expect(onebotCalls[0]!.endpoint).toBe('http://127.0.0.1:3000/send_private_msg');
    expect(String(onebotCalls[0]!.payload.user_id)).toBe(BOUND_STUDENT_QQ);
    expect(onebotCalls[0]!.rawBody).not.toContain('PRIVATE_REJECT_SECRET_5566');
    expect(onebotCalls[0]!.rawBody).toContain('https://scswiki.com/account/contributions');

    // Case B: Bound QQ student, OneBot private message fails (non-friend / HTTP 500) -> quiet skip, job done, ZERO group fallback!
    const rejSubB = await createFaqSubmission(boundStudent, {
      question: '测试非好友私聊失败静默降级工单 B？',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    onebotResponder = () =>
      new Response(JSON.stringify({ status: 'failed', retcode: 1200, message: 'not friend' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(rejSubB.id),
      headers: reviewer.headers,
      payload: {},
    });
    const rejResB = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionReject(rejSubB.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '非好友私聊降级站内通知说明',
      },
    });
    expect(rejResB.statusCode, rejResB.body).toBe(200);
    await drainRelevantJobs();

    expect(onebotCalls).toHaveLength(1);
    expect(onebotCalls[0]!.endpoint).toBe('http://127.0.0.1:3000/send_private_msg');
    expect(onebotCalls.some((c) => c.endpoint.includes('send_group_msg'))).toBe(false);

    const [doneJob] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM outbox_jobs WHERE dedupe_key = $1',
      [`bot.submission_status:${rejSubB.id}:1:reject`],
    );
    expect(doneJob?.status).toBe('done');

    const [deliveryRow] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM bot_submission_deliveries WHERE dedupe_key = $1',
      [`status:${rejSubB.id}:1:reject`],
    );
    expect(deliveryRow?.status).toBe('skipped');

    // Case C: Unbound student rejected -> zero OneBot calls at all
    const rejSubC = await createFaqSubmission(unboundStudent, {
      question: '未绑定同学直接驳回工单 C？',
    });
    await drainRelevantJobs();
    onebotCalls = [];

    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(rejSubC.id),
      headers: reviewer.headers,
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionReject(rejSubC.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '重复问题，站内已有解答',
      },
    });
    await drainRelevantJobs();
    expect(onebotCalls).toHaveLength(0);
  });

  it('filters GET /admin/submissions & /admin/queue across available, mine, changes_requested, and resolved while isolating pendingTotal and persisting internal notes', async () => {
    // Seed 1 unclaimed pending ticket and 1 claimed-by-reviewer pending ticket
    const pendingUnclaimed = await createFaqSubmission(unboundStudent, {
      question: '待审核队列未认领测试工单？',
    });
    const pendingClaimed = await createFaqSubmission(boundStudent, {
      question: '待审核队列我认领测试工单？',
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(pendingClaimed.id),
      headers: reviewer.headers,
      payload: {},
    });
    // Also 1 withdrawn ticket so resolved status=withdrawn is exercised
    const withdrawnSub = await createFaqSubmission(unboundStudent, {
      question: '提交后主动撤回历史工单？',
    });
    const withdrawRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissionWithdraw(withdrawnSub.id),
      headers: unboundStudent.headers,
      payload: {},
    });
    expect(withdrawRes.statusCode, withdrawRes.body).toBe(200);

    // 1. Default GET /admin/submissions (available) strictly lists unclaimed/other-claimed pending items
    //    and reports counts.pendingTotal strictly as submitted + in_review!
    const availRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminSubmissions,
      headers: reviewer.headers,
    });
    expect(availRes.statusCode, availRes.body).toBe(200);
    const availQueue = queueResponseSchema.parse(availRes.json());
    expect(
      availQueue.items.every((i) => i.status === 'submitted' || i.status === 'in_review'),
    ).toBe(true);
    expect(availQueue.items.some((i) => i.id === pendingUnclaimed.id)).toBe(true);
    expect(availQueue.items.some((i) => i.id === pendingClaimed.id)).toBe(false);

    const counts = availQueue.counts!;
    expect(counts.pendingTotal).toBe(counts.available + counts.mine);
    expect(counts.changesRequested).toBeGreaterThanOrEqual(1);
    expect(counts.resolved).toBeGreaterThanOrEqual(4);

    // Legacy /admin/queue returns identical schema & counts
    const legacyRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminQueue,
      headers: reviewer.headers,
    });
    expect(legacyRes.statusCode).toBe(200);
    expect(queueResponseSchema.parse(legacyRes.json()).counts).toEqual(counts);

    // 2. state=mine returns only reviewer's active claim
    const mineRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.adminSubmissions}?state=mine`,
      headers: reviewer.headers,
    });
    expect(mineRes.statusCode).toBe(200);
    const mineQueue = queueResponseSchema.parse(mineRes.json());
    expect(mineQueue.items.map((i) => i.id)).toContain(pendingClaimed.id);
    expect(mineQueue.counts?.pendingTotal).toBe(counts.pendingTotal);

    // 3. state=changes_requested lists returned tickets awaiting author revision
    const changesRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.adminSubmissions}?state=changes_requested`,
      headers: reviewer.headers,
    });
    expect(changesRes.statusCode).toBe(200);
    const changesQueue = queueResponseSchema.parse(changesRes.json());
    expect(changesQueue.items.length).toBe(counts.changesRequested);
    expect(changesQueue.items.every((i) => i.status === 'changes_requested')).toBe(true);
    expect(changesQueue.items.every((i) => i.canClaim === false)).toBe(true);

    // Inspect detail of a changes_requested ticket and append a follow-up internal note
    const returnedId = changesQueue.items[0]!.id;
    const addCommentRes = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionComments(returnedId),
      headers: reviewer2.headers,
      payload: {
        revisionNo: 1,
        internalNote: '补充回查备注：\n已联系课程助教核实大纲版本',
      },
    });
    expect(addCommentRes.statusCode, addCommentRes.body).toBe(201);
    reviewCommentResponseSchema.parse(addCommentRes.json());

    const returnedDetailRes = await app.inject({
      method: 'GET',
      url: ROUTES.adminSubmission(returnedId),
      headers: reviewer.headers,
    });
    expect(returnedDetailRes.statusCode).toBe(200);
    const returnedDetail = adminSubmissionResponseSchema.parse(returnedDetailRes.json());
    expect(
      returnedDetail.history.some((h) =>
        (h.internalNote ?? '').includes('已联系课程助教核实大纲版本'),
      ),
    ).toBe(true);

    // 4. state=resolved & status sub-filters (approved / rejected / withdrawn) + cursor pagination
    const resolvedPage1Res = await app.inject({
      method: 'GET',
      url: `${ROUTES.adminSubmissions}?state=resolved&limit=2`,
      headers: reviewer.headers,
    });
    expect(resolvedPage1Res.statusCode).toBe(200);
    const resolvedPage1 = queueResponseSchema.parse(resolvedPage1Res.json());
    expect(resolvedPage1.items).toHaveLength(2);
    expect(resolvedPage1.nextCursor).toBeTruthy();

    const resolvedPage2Res = await app.inject({
      method: 'GET',
      url: `${ROUTES.adminSubmissions}?state=resolved&limit=10&cursor=${encodeURIComponent(resolvedPage1.nextCursor!)}`,
      headers: reviewer.headers,
    });
    expect(resolvedPage2Res.statusCode).toBe(200);
    const resolvedPage2 = queueResponseSchema.parse(resolvedPage2Res.json());
    const page1Ids = new Set(resolvedPage1.items.map((i) => i.id));
    expect(resolvedPage2.items.every((i) => !page1Ids.has(i.id))).toBe(true);

    for (const subStatus of ['approved', 'rejected', 'withdrawn'] as const) {
      const subRes = await app.inject({
        method: 'GET',
        url: `${ROUTES.adminSubmissions}?state=resolved&status=${subStatus}`,
        headers: reviewer.headers,
      });
      expect(subRes.statusCode).toBe(200);
      const subQueue = queueResponseSchema.parse(subRes.json());
      expect(subQueue.items.length).toBeGreaterThanOrEqual(1);
      expect(subQueue.items.every((i) => i.status === subStatus)).toBe(true);
      expect(subQueue.counts?.pendingTotal).toBe(counts.pendingTotal);
    }

    // status=draft never leaks private drafts to admin queue
    const draftFilterRes = await app.inject({
      method: 'GET',
      url: `${ROUTES.adminSubmissions}?status=draft`,
      headers: reviewer.headers,
    });
    expect(draftFilterRes.statusCode).toBe(200);
    expect(queueResponseSchema.parse(draftFilterRes.json()).items).toEqual([]);
  });

  it('enforces qqGroupNotifyEnabled opt-out on legacy webhook fanout (both before fanout and on already-queued webhook_deliveries) and retries pre-send QQ Official rate limits', async () => {
    // 1. Configure webhook_url on onebotClient so legacy fanout path is active
    const whSecretEnc = seal(
      ctx.env,
      'webhook-secret-test',
      `bot_clients:${onebotClient.id}:webhook_secret_enc`,
    );
    await ctx.db.query(
      `UPDATE bot_clients SET webhook_url = 'https://webhook.example.com/onebot', webhook_secret_enc = $2 WHERE id = $1`,
      [onebotClient.id, whSecretEnc],
    );

    // Approve a public submission while qqGroupNotifyEnabled = true -> fanout queues a webhook_deliveries row
    const subQueued = await createFaqSubmission(boundStudent, {
      question: '测试旧版 Webhook 队列退订拦截工单？',
      creditMode: 'public',
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(subQueued.id),
      headers: reviewer.headers,
      payload: {},
    });
    const appRes1 = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionApprove(subQueued.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: { revisionNo: 1, points: 15, pointReason: 'faq_guide' },
    });
    expect(appRes1.statusCode, appRes1.body).toBe(200);

    const [notif1] = await ctx.db.query<{ id: string }>(
      'SELECT id FROM notifications WHERE dedupe_key = $1',
      [`submission.approved:${subQueued.id}`],
    );
    await fanout(ctx, notif1!.id);
    const queuedBeforeOptOut = await ctx.db.query<{ id: string; status: string }>(
      'SELECT id, status FROM webhook_deliveries WHERE notification_id = $1',
      [notif1!.id],
    );
    expect(queuedBeforeOptOut).toHaveLength(1);
    expect(queuedBeforeOptOut[0]!.status).toBe('pending');

    // User opts out BEFORE deliver() runs -> already-queued delivery must be skipped ('dead' / 'inactive') without sending!
    await app.inject({
      method: 'PATCH',
      url: ROUTES.meProfile,
      headers: boundStudent.headers,
      payload: { qqGroupNotifyEnabled: false },
    });
    await deliver(ctx);

    const [afterDeliver] = await ctx.db.query<{ status: string; last_error: string | null }>(
      'SELECT status, last_error FROM webhook_deliveries WHERE notification_id = $1',
      [notif1!.id],
    );
    expect(afterDeliver).toEqual({ status: 'dead', last_error: 'inactive' });

    // While opted out, fanout() on a new approved submission creates ZERO webhook_deliveries rows
    const subWhileOptedOut = await createFaqSubmission(boundStudent, {
      question: '测试退订期间旧版 Webhook 零入队工单？',
      creditMode: 'public',
    });
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(subWhileOptedOut.id),
      headers: reviewer.headers,
      payload: {},
    });
    const appRes2 = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionApprove(subWhileOptedOut.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: { revisionNo: 1, points: 15, pointReason: 'faq_guide' },
    });
    expect(appRes2.statusCode, appRes2.body).toBe(200);
    const [notif2] = await ctx.db.query<{ id: string }>(
      'SELECT id FROM notifications WHERE dedupe_key = $1',
      [`submission.approved:${subWhileOptedOut.id}`],
    );
    await fanout(ctx, notif2!.id);
    const queuedWhileOptOut = await ctx.db.query(
      'SELECT id FROM webhook_deliveries WHERE notification_id = $1',
      [notif2!.id],
    );
    expect(queuedWhileOptOut).toHaveLength(0);

    // Restore user opt-in & clear webhook_url
    await app.inject({
      method: 'PATCH',
      url: ROUTES.meProfile,
      headers: boundStudent.headers,
      payload: { qqGroupNotifyEnabled: true },
    });
    await ctx.db.query(
      'UPDATE bot_clients SET webhook_url = NULL, webhook_secret_enc = NULL WHERE id = $1',
      [onebotClient.id],
    );

    // 2. Pre-send rate-limit failure on QQ Official review group stays retryable ('failed'), NOT 'skipped'!
    const qqOfficialClientId = randomUUID();
    const qqOfficialReviewGroupId = randomUUID();
    await ctx.db.query(
      `INSERT INTO bot_clients(id,key_id,name,kind,output_mode,scopes,secret_enc,qq_app_id,qq_app_secret_enc,created_by_user_id)
       VALUES($1,'bk_QQRLIMIT0001','QQ Official Review','qq_official','qq_official_safe','{bot:read}','unused',$2,$3,$4)`,
      [
        qqOfficialClientId,
        randomUUID(),
        seal(ctx.env, 'qq-secret', `bot_clients:${qqOfficialClientId}:qq_app_secret_enc`),
        admin.id,
      ],
    );
    await ctx.db.query(
      `INSERT INTO bot_groups(id,bot_client_id,external_group_id,display_name,status,review_notify_enabled)
       VALUES($1,$2,'OPEN_REVIEW_GRP_RL','官方审核群','active',true)`,
      [qqOfficialReviewGroupId, qqOfficialClientId],
    );

    const rlSub = await createFaqSubmission(unboundStudent, {
      question: '测试官方群限流可重试不丢单工单？',
    });
    // Exhaust the 20/min local rate limit bucket BEFORE sendQqProactiveGroup runs
    for (let i = 0; i < 20; i++) {
      await limit(ctx, 'qq.proactive.group', qqOfficialReviewGroupId, 20, 60);
    }

    await expect(runMaintainerReviewAlert(ctx, rlSub.id, 1)).rejects.toThrow(
      /review_alert_delivery_retryable/,
    );
    const [rlDelivery] = await ctx.db.query<{ status: string; last_error: string | null }>(
      'SELECT status, last_error FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
      [`review:${rlSub.id}:1`, `qq_official:group:${qqOfficialReviewGroupId}`],
    );
    expect(rlDelivery).toEqual({
      status: 'failed',
      last_error: 'qq_presend_rate_or_redis',
    });
    // Disable temporary QQ Official review group so subsequent tests stay isolated
    await ctx.db.query('UPDATE bot_groups SET review_notify_enabled = false WHERE id = $1', [
      qqOfficialReviewGroupId,
    ]);

    // 3. Unclaimed in-flight pending target stays retryable (does NOT prematurely complete outbox_jobs) until lease expires
    const pendingLeaseSub = await createFaqSubmission(unboundStudent, {
      question: '测试未到期 pending 锁保持可重试工单？',
    });
    const pendingJobKey = `bot.review_alert:${pendingLeaseSub.id}:1`;
    const pendingTargetKey = `onebot:group:${REVIEW_GROUP_ID}`;
    await ctx.db.query('DELETE FROM outbox_jobs WHERE dedupe_key <> $1', [pendingJobKey]);
    await ctx.db.query(
      `INSERT INTO bot_submission_deliveries(dedupe_key, target_key, status, attempts, updated_at)
       VALUES ($1, $2, 'pending', 1, now())`,
      [`review:${pendingLeaseSub.id}:1`, pendingTargetKey],
    );

    onebotCalls = [];
    const [inFlightJob] = await claimJobs(ctx.db, 'worker-inflight-1');
    await runJob(ctx, inFlightJob!);

    // Must remain failed_retryable (NOT done!) while target is still pending within active lease
    expect(onebotCalls).toHaveLength(0);
    const [jobAfterInFlight] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM outbox_jobs WHERE dedupe_key = $1',
      [pendingJobKey],
    );
    expect(jobAfterInFlight?.status).toBe('failed_retryable');

    // Still within 45s lease at 30s -> stays failed_retryable without racing slow SMTP
    await ctx.db.query(
      `UPDATE bot_submission_deliveries SET updated_at = now() - interval '30 seconds'
       WHERE dedupe_key = $1 AND target_key = $2`,
      [`review:${pendingLeaseSub.id}:1`, pendingTargetKey],
    );
    await ctx.db.query('UPDATE outbox_jobs SET next_attempt_at = now() WHERE dedupe_key = $1', [
      pendingJobKey,
    ]);
    const [stillInFlightJob] = await claimJobs(ctx.db, 'worker-inflight-1b');
    await runJob(ctx, stillInFlightJob!);
    expect(onebotCalls).toHaveLength(0);

    // Once pending lease ages past 45s and outbox next_attempt_at arrives, retry reclaims and delivers!
    await ctx.db.query(
      `UPDATE bot_submission_deliveries SET updated_at = now() - interval '50 seconds'
       WHERE dedupe_key = $1 AND target_key = $2`,
      [`review:${pendingLeaseSub.id}:1`, pendingTargetKey],
    );
    await ctx.db.query('UPDATE outbox_jobs SET next_attempt_at = now() WHERE dedupe_key = $1', [
      pendingJobKey,
    ]);
    const [reclaimJob] = await claimJobs(ctx.db, 'worker-inflight-2');
    await runJob(ctx, reclaimJob!);

    expect(onebotCalls).toHaveLength(1);
    const [jobAfterReclaim] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM outbox_jobs WHERE dedupe_key = $1',
      [pendingJobKey],
    );
    expect(jobAfterReclaim?.status).toBe('done');
  });
});
