import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import {
  ROUTES,
  adminSubmissionResponseSchema,
  approveResponseSchema,
  assertQqSafe,
  attachmentDownloadResponseSchema,
  attachmentResponseSchema,
  botAskResponseSchema,
  botEventsResponseSchema,
  botMaterialsResponseSchema,
  botPageLookupResponseSchema,
  claimResponseSchema,
  contributionsResponseSchema,
  createAttachmentResponseSchema,
  createBotClientResponseSchema,
  errorEnvelopeSchema,
  gitSyncDetailResponseSchema,
  gitSyncJobResponseSchema,
  gitSyncListResponseSchema,
  leaderboardResponseSchema,
  ledgerEntryResponseSchema,
  notificationsResponseSchema,
  pageContributorsResponseSchema,
  publicProfileResponseSchema,
  queueResponseSchema,
  releaseResponseSchema,
  removalPublishedResponseSchema,
  reviewCommentResponseSchema,
  reviewDecisionResponseSchema,
  submissionResponseSchema,
  submissionsResponseSchema,
  takedownResponseSchema,
} from '@scswiki/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  buildAssistantChunksForPage,
  parseAssistantMarkdown,
} from '../../../../scripts/assistant-index';
import { buildApp } from '../../../src/app';
import { signature as botSignature } from '../../../src/bot/auth';
import { createContext, type Context } from '../../../src/context';
import type { Database } from '../../../src/db/client';
import type { GitHubClient, GitHubPull } from '../../../src/git-sync/github-client';
import { reconcileOpenBatch } from '../../../src/git-sync/reconcile';
import type { AssistantIndexFile } from '../../../src/index-file';
import { promote } from '../../../src/jobs/promote';
import { scan } from '../../../src/jobs/scan';
import { retirePatches } from '../../../src/knowledge/retire';
import type { Storage } from '../../../src/lib/storage';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

const execFileAsync = promisify(execFile);

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

function createFakeStorage() {
  const objects = new Map<string, { bytes: Buffer; mime: string; etag: string; name: string }>();
  const putRaw = (key: string, bytes: Buffer, mime = 'application/pdf', name = 'file.pdf') => {
    objects.set(key, { bytes, mime, etag: `"${sha256Hex(bytes)}"`, name });
  };
  const storage: Storage = {
    status: () => 'ok',
    async head(key) {
      const obj = objects.get(key);
      return obj ? { size: obj.bytes.length, etag: obj.etag } : null;
    },
    async get(key) {
      const obj = objects.get(key);
      if (!obj) throw new Error('missing object: ' + key);
      return { stream: Readable.from(Buffer.from(obj.bytes)), etag: obj.etag };
    },
    async put(key, stream, size, mime, name) {
      const parts: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const bytes = Buffer.concat(parts);
      if (bytes.length !== size) throw new Error('size mismatch');
      putRaw(key, bytes, mime, name);
    },
    async copy(source, target, etag, mime, name) {
      const src = objects.get(source);
      if (!src || src.etag !== etag) throw new Error('etag mismatch');
      putRaw(target, Buffer.from(src.bytes), mime, name);
    },
    async delete(key) {
      objects.delete(key);
    },
    async presignPut(key) {
      return `https://storage.example.com/scs-quarantine/${key}?X-Amz-SignedHeaders=content-length%3Bcontent-type`;
    },
    async presignGet(key, name) {
      return `https://storage.example.com/scs-quarantine/${key}?filename=${encodeURIComponent(name)}`;
    },
  };
  return { storage, objects, putRaw };
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, timeout: 10000 });
  return stdout.trim();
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

本科新生报到日期为 9 月 1 日，具体安排见迎新指南与旧版报到锚点 AlphaLegacyPhrase。

## 2. 宿舍网络怎么办理？

入校后可前往信息化服务中心窗口办理校园网账号。
`;

const sampleShDoc = `---
title: 生活与校园服务速查
description: 食堂、快递、水电与日常校园生活实用指南。
category: start
audience:
  - 本科生
content_type: experience
status: active
maintainers:
  - SCSWiki 维护组
sources:
  - name: 后勤服务指南
    url: https://www.cwnu.edu.cn/campus-life
---

<ContentMeta />

# 生活与校园服务速查

## 校园快递点

西区快递站营业时间为每日 09:00 至 19:30，支持常见物流取件。

## 饮水与洗浴

宿舍楼层均配有直饮水机，夜间热水供应至 23:30。
`;

const sampleCommunityFaqDoc = `---
title: 同学问答
description: 同学们共建补充的常见问答。
category: faq
audience:
  - 本科生
content_type: experience
status: active
maintainers:
  - SCSWiki 维护组
sources: []
---

<ContentMeta />

# 同学问答

这里收录同学们日常补充的经验问答。
`;

async function writeIndexForRepo(repoDir: string, indexPath: string, gitCommit: string) {
  const relFiles = ['docs/start/faq.md', 'docs/start/sh.md', 'docs/faq/community.md'];
  const allChunks: AssistantIndexFile['chunks'] = [];
  for (const rel of relFiles) {
    const raw = await readFile(join(repoDir, rel), 'utf8');
    const page = parseAssistantMarkdown(raw, resolve(rel));
    if (!page) continue;
    for (const chunk of buildAssistantChunksForPage(page)) {
      allChunks.push({ ...chunk, embedding: [0.5, 0.5, 0.5, 0.5] });
    }
  }
  const indexData: AssistantIndexFile = {
    version: 1,
    createdAt: new Date().toISOString(),
    gitCommit,
    embeddingDimensions: 4,
    embeddingModel: 'test-embed',
    chunkCount: allChunks.length,
    chunks: allChunks,
  };
  await writeFile(indexPath, JSON.stringify(indexData, null, 2));
  const bump = new Date(Date.now() + Math.floor(Math.random() * 1000) + 2000);
  await utimes(indexPath, bump, bump);
}

describe('G5 + G9 + G12 submissions, attachments, moderation, takedown, merge rule & <1s overlay', () => {
  let tempDir: string;
  let repoDir: string;
  let indexPath: string;
  let initialCommit: string;
  let db: Database;
  let fakeStorage: ReturnType<typeof createFakeStorage>;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let baseUrl: string;

  let student: Awaited<ReturnType<typeof testUser>>;
  let student2: Awaited<ReturnType<typeof testUser>>;
  let reviewer: Awaited<ReturnType<typeof testUser>>;
  let reviewer2: Awaited<ReturnType<typeof testUser>>;
  let admin: Awaited<ReturnType<typeof testUser>>;
  let admin2: Awaited<ReturnType<typeof testUser>>;
  let botKeyId: string;
  let botSecret: string;

  function idem(prefix = 'idem') {
    return `${prefix}-${randomUUID()}`;
  }

  async function apiSuccess<T>(
    options: InjectOptions,
    schema: z.ZodType<T>,
    expectedStatus = 200,
  ): Promise<T> {
    const res = await app.inject(options);
    expect(res.statusCode, res.body).toBe(expectedStatus);
    return schema.parse(res.json());
  }

  async function apiError(options: InjectOptions, expectedStatus: number, expectedCode: string) {
    const res = await app.inject(options);
    expect(res.statusCode, res.body).toBe(expectedStatus);
    const parsed = errorEnvelopeSchema.parse(res.json());
    expect(parsed.error.code).toBe(expectedCode);
    return parsed;
  }

  async function botCall<T>(
    method: 'GET' | 'POST',
    url: string,
    bodyObj: Record<string, unknown> | undefined,
    schema: z.ZodType<T>,
    checkQqSafe = false,
  ): Promise<T> {
    const rawBody = bodyObj ? JSON.stringify(bodyObj) : '';
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(18).toString('base64url');
    const sig = botSignature(botSecret, method, url, ts, nonce, rawBody);
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(bodyObj ? { 'content-type': 'application/json' } : {}),
        'x-bot-key': botKeyId,
        'x-bot-timestamp': ts,
        'x-bot-nonce': nonce,
        'x-bot-signature': sig,
      },
      ...(bodyObj ? { payload: rawBody } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    if (checkQqSafe) {
      assertQqSafe(res.json());
    }
    return schema.parse(res.json());
  }

  async function legacyChat(message: string) {
    const res = await fetch(`${baseUrl}/api/assistant/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      answer: string;
      sources: { title: string; url: string }[];
      warnings: string[];
    };
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-api-moderation-'));
    repoDir = join(tempDir, 'content-repo');
    indexPath = join(tempDir, 'scswiki-rag-index.json');

    for (const dir of [
      join(repoDir, 'docs/start'),
      join(repoDir, 'docs/faq'),
      join(repoDir, 'docs/events'),
      join(repoDir, 'docs/study'),
      join(repoDir, 'docs/.vitepress/data'),
      join(repoDir, 'packages/shared/src/data'),
    ]) {
      await mkdir(dir, { recursive: true });
    }

    await writeFile(join(repoDir, 'docs/start/faq.md'), sampleFaqDoc);
    await writeFile(join(repoDir, 'docs/start/sh.md'), sampleShDoc);
    await writeFile(join(repoDir, 'docs/faq/community.md'), sampleCommunityFaqDoc);
    await copyFile(
      resolve('docs/.vitepress/data/community-materials.json'),
      join(repoDir, 'docs/.vitepress/data/community-materials.json'),
    );
    await copyFile(
      resolve('docs/.vitepress/data/community-pages.json'),
      join(repoDir, 'docs/.vitepress/data/community-pages.json'),
    );
    await copyFile(
      resolve('packages/shared/src/data/quick-codes.json'),
      join(repoDir, 'packages/shared/src/data/quick-codes.json'),
    );
    await copyFile(resolve('docs/events/icpc.md'), join(repoDir, 'docs/events/icpc.md'));

    await git(repoDir, ['init', '-b', 'main']);
    await git(repoDir, ['config', 'user.name', 'SCSWiki Test']);
    await git(repoDir, ['config', 'user.email', 'test@scswiki.local']);
    await git(repoDir, ['add', '.']);
    await git(repoDir, ['commit', '-m', 'chore: initial content baseline']);
    initialCommit = await git(repoDir, ['rev-parse', 'HEAD']);

    await writeIndexForRepo(repoDir, indexPath, initialCommit);

    db = await testDatabase();
    fakeStorage = createFakeStorage();
    const env = testEnv({
      SCS_CONTENT_REPO_DIR: repoDir,
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
    });

    const assistantOptions = {
      indexPath,
      embeddingModel: 'test-embed',
      embeddingDimensions: 4,
      rateLimitMax: 500,
      embed: async () => [0.5, 0.5, 0.5, 0.5],
      complete: async (messages: { role: string; content: string }[]) => {
        const prompt = messages.at(-1)?.content ?? '';
        return `依据检索内容：${prompt.slice(0, 1200)}`;
      },
    };

    ctx = await createContext({
      env,
      db,
      storage: fakeStorage.storage,
      assistantOptions,
    });
    app = await buildApp({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      overlay: ctx.overlay,
      assistant: ctx.assistant,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const addr = app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    student = await testUser(ctx, 'student');
    student2 = await testUser(ctx, 'student');
    reviewer = await testUser(ctx, 'reviewer');
    reviewer2 = await testUser(ctx, 'reviewer');
    admin = await testUser(ctx, 'admin');
    admin2 = await testUser(ctx, 'admin');

    const botCreated = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminBotClients,
        headers: admin.headers,
        payload: {
          name: '测试机器人',
          kind: 'custom',
          outputMode: 'standard',
          scopes: ['bot:read', 'bot:ask', 'bot:bind'],
        },
      },
      createBotClientResponseSchema,
      201,
    );
    botKeyId = botCreated.client.keyId;
    botSecret = botCreated.secret;
  }, 45000);

  afterAll(async () => {
    await app?.close();
    await db?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('enforces auth, role, CSRF, Origin, step-up and idempotency guards across moderation endpoints', async () => {
    await apiError({ method: 'GET', url: ROUTES.adminQueue }, 401, 'unauthenticated');
    await apiError(
      { method: 'GET', url: ROUTES.adminQueue, headers: student.headers },
      403,
      'forbidden',
    );

    const fakeId = randomUUID();
    // Missing CSRF token
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(fakeId),
        headers: { origin: ctx.env.siteOrigin, cookie: reviewer.headers.cookie },
        payload: {},
      },
      403,
      'csrf_failed',
    );

    // Foreign Origin header
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(fakeId),
        headers: { ...reviewer.headers, origin: 'https://evil.example.com' },
        payload: {},
      },
      403,
      'origin_not_allowed',
    );

    // Missing Idempotency-Key on approve
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(fakeId),
        headers: reviewer.headers,
        payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
      },
      400,
      'validation_failed',
    );

    // Reviewer cannot call admin-only takedown or removal-published
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(fakeId),
        headers: { ...reviewer.headers, 'idempotency-key': idem() },
        payload: { reason: '测试违规内容下架', reverseAward: false },
      },
      403,
      'forbidden',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRemovalPublished(fakeId),
        headers: reviewer.headers,
        payload: { commit: initialCommit },
      },
      403,
      'forbidden',
    );

    // Stale session fails step-up on takedown
    const staleAdmin = await testUser(ctx, 'admin');
    await ctx.db.query(
      "UPDATE sessions SET authenticated_at = now() - interval '15 minutes' WHERE id = $1",
      [staleAdmin.sessionId],
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(fakeId),
        headers: { ...staleAdmin.headers, 'idempotency-key': idem() },
        payload: { reason: '测试需要二次验证', reverseAward: false },
      },
      403,
      'step_up_required',
    );
  });

  it('completes course_material upload, scan, queue, review detail, approval, promotion & <1s bot/chat visibility', async () => {
    // 1. Create course_material draft
    const draft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student.headers, 'idempotency-key': idem('mat-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'course_material',
            courseKey: 'computer-os',
            category: '知识点笔记',
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    expect(draft.status).toBe('draft');
    expect(draft.title).toBe('未命名草稿');

    // 2. Presign & upload a valid PDF attachment
    const pdfBytes = Buffer.from(
      '%PDF-1.7\n操作系统死锁四条件与银行家算法专题讲义 ZetaKernelNote\n%%EOF\n',
    );
    const pdfSha = sha256Hex(pdfBytes);

    const createdAtt = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.attachments,
        headers: { ...student.headers, 'idempotency-key': idem('att-create') },
        payload: {
          submissionId: draft.id,
          fileName: 'os-deadlock-notes.pdf',
          sizeBytes: pdfBytes.length,
          mime: 'application/pdf',
          sha256: pdfSha,
        },
      },
      createAttachmentResponseSchema,
      201,
    );
    const attId = createdAtt.attachment.id;

    // Upload bytes into quarantine key in fake storage, complete & scan
    const [attDbRow] = await ctx.db.query<{ quarantine_key: string }>(
      'SELECT quarantine_key FROM attachments WHERE id = $1',
      [attId],
    );
    fakeStorage.putRaw(
      attDbRow.quarantine_key,
      pdfBytes,
      'application/pdf',
      'os-deadlock-notes.pdf',
    );

    const completedAtt = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.attachmentComplete(attId),
        headers: student.headers,
        payload: {},
      },
      attachmentResponseSchema,
      202,
    );
    expect(completedAtt.attachment.status).toBe('uploaded');

    await scan(ctx, attId);

    const polledAtt = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.attachment(attId),
        headers: student.headers,
      },
      attachmentResponseSchema,
    );
    expect(polledAtt.attachment.status).toBe('quarantined');

    // Reviewer can request presigned download of quarantined attachment
    await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.adminAttachmentDownload(attId),
        headers: reviewer.headers,
      },
      attachmentDownloadResponseSchema,
    );

    // 3. Patch full material payload (with a phone number in note to trigger reviewer warning) & submit
    const patched = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.submission(draft.id),
        headers: student.headers,
        payload: {
          lockVersion: draft.lockVersion,
          payload: {
            type: 'course_material',
            courseKey: 'computer-os',
            category: '知识点笔记',
            title: '操作系统死锁与调度专题讲义 ZetaMat',
            description: '涵盖死锁四个必要条件、预防策略与调度例题。',
            semester: '2026-Fall',
            files: [{ attachmentId: attId, title: '死锁专题讲义', role: '笔记' }],
            rights: {
              basis: 'author',
              statement: '本人独立整理讲义，同意以开源协议公开分享。',
            },
            note: '如有疑问可联系作者手机 13812345678 或核对学号 202412345678',
          },
        },
      },
      submissionResponseSchema,
    );

    const submitted = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(draft.id),
        headers: { ...student.headers, 'idempotency-key': idem('mat-submit') },
        payload: {
          lockVersion: patched.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    expect(submitted.status).toBe('submitted');
    expect(submitted.currentRevisionNo).toBe(1);

    // List author's own submissions
    const myList = await apiSuccess(
      { method: 'GET', url: ROUTES.submissions, headers: student.headers },
      submissionsResponseSchema,
    );
    expect(myList.items.some((item) => item.id === draft.id)).toBe(true);

    // 4. Queue visibility & claiming rules
    const queueAvail = await apiSuccess(
      {
        method: 'GET',
        url: `${ROUTES.adminQueue}?state=available&type=course_material`,
        headers: reviewer.headers,
      },
      queueResponseSchema,
    );
    const queueEntry = queueAvail.items.find((item) => item.id === draft.id);
    expect(queueEntry).toBeDefined();
    expect(queueEntry?.canClaim).toBe(true);
    expect(queueEntry?.attachmentCount).toBe(1);

    // Claiming by reviewer succeeds; second reviewer gets 409 already_claimed
    const claimed = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    expect(claimed.claim.isMine).toBe(true);

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(draft.id),
        headers: reviewer2.headers,
        payload: {},
      },
      409,
      'already_claimed',
    );

    // Release by claim holder makes it available again; releasing again fails with 409 claim_lost
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRelease(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      releaseResponseSchema,
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRelease(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      409,
      'claim_lost',
    );

    // Re-claim by reviewer
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    // 5. Inspect GET /admin/submissions/:id
    const adminDetail = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.adminSubmission(draft.id),
        headers: reviewer.headers,
      },
      adminSubmissionResponseSchema,
    );
    expect(adminDetail.diff).toEqual({ kind: 'none' });
    expect(adminDetail.previousRevision).toBeNull();
    expect(adminDetail.publicNames[attId]).toBe('computer-os-material-1');
    expect(adminDetail.submission.attachments[0].scan).toMatchObject({
      detectedMime: 'application/pdf',
      sha256Verified: true,
      av: 'not_configured',
    });
    const warningCodesFound = adminDetail.warnings.map((w) => w.code);
    expect(warningCodesFound).toContain('phone_number');
    expect(warningCodesFound).toContain('student_number');
    expect(warningCodesFound).toContain('av_not_configured');

    // Add internal comment (201)
    const commentRes = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionComments(draft.id),
        headers: reviewer2.headers,
        payload: { revisionNo: 1, internalNote: '已核验文件板式与作者声明。' },
      },
      reviewCommentResponseSchema,
      201,
    );
    expect(commentRes.review.action).toBe('comment');

    // Approving course_material without publicNames fails with 400 public_name_required
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('mat-no-pubname') },
        payload: {
          revisionNo: 1,
          points: 35,
          pointReason: 'course_material',
        },
      },
      400,
      'public_name_required',
    );

    // 6. Approve course_material & measure <1s live visibility
    const approveKey = idem('mat-approve');
    const startedAt = Date.now();
    const approved = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': approveKey },
        payload: {
          revisionNo: 1,
          points: 35,
          pointReason: 'course_material',
          noteToAuthor: '感谢分享高质量讲义！',
          publicNames: { [attId]: 'computer-os-deadlock-guide' },
        },
      },
      approveResponseSchema,
    );
    expect(approved.submission).toEqual({
      id: draft.id,
      status: 'approved',
      awardedPoints: 35,
      gitSyncStatus: 'pending',
    });
    expect(approved.knowledge.live).toBe(true);
    expect(approved.knowledge.patchId).toBeTruthy();

    // Idempotent replay with same key & body returns identical response; different body -> 409 idempotency_key_reused
    const replayed = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': approveKey },
        payload: {
          revisionNo: 1,
          points: 35,
          pointReason: 'course_material',
          noteToAuthor: '感谢分享高质量讲义！',
          publicNames: { [attId]: 'computer-os-deadlock-guide' },
        },
      },
      approveResponseSchema,
    );
    expect(replayed).toEqual(approved);

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': approveKey },
        payload: {
          revisionNo: 1,
          points: 40,
          pointReason: 'course_material',
          publicNames: { [attId]: 'computer-os-deadlock-guide' },
        },
      },
      409,
      'idempotency_key_reused',
    );

    // Visible in Bot materials endpoint (both standard and qq_official_safe) and legacy /api/assistant/chat in < 1s!
    const botMatStd = await botCall(
      'GET',
      `${ROUTES.botMaterials}?q=ZetaMat&externalUserId=u1001`,
      undefined,
      botMaterialsResponseSchema,
    );
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(botMatStd.items.some((item) => item.title.includes('ZetaMat'))).toBe(true);

    const botMatSafe = await botCall(
      'GET',
      `${ROUTES.botMaterials}?q=ZetaMat&externalUserId=u1001&outputMode=qq_official_safe`,
      undefined,
      botMaterialsResponseSchema,
      true,
    );
    expect(botMatSafe.outputMode).toBe('qq_official_safe');
    expect(botMatSafe.items.some((item) => item.title.includes('ZetaMat'))).toBe(true);

    const chatAnswer = await legacyChat('请介绍操作系统 ZetaMat 死锁专题讲义');
    expect(chatAnswer.answer).toContain('ZetaMat');
    expect(chatAnswer.answer).not.toContain(']()');
    expect(chatAnswer.answer).not.toContain('files.scswiki.com');

    // Run worker promote() -> attachment becomes public with exact CDN URL
    await promote(ctx, attId);
    const publicAtt = await apiSuccess(
      { method: 'GET', url: ROUTES.attachment(attId), headers: student.headers },
      attachmentResponseSchema,
    );
    expect(publicAtt.attachment.status).toBe('public');
    expect(publicAtt.attachment.url).toBe(
      `https://files.scswiki.com/public/materials/computer-os/${pdfSha.slice(0, 12)}-computer-os-deadlock-guide.pdf`,
    );
    const linkedAnswer = await legacyChat('请介绍操作系统 ZetaMat 死锁专题讲义');
    expect(linkedAnswer.answer).toContain(`](${publicAtt.attachment.url})`);
  });

  it('covers request-changes, previousRevision, event_entry, faq_guide (major_guide), credit_trailer & profile/leaderboard/notifications', async () => {
    // Reviewer submits own quick_fix -> appears in queue with canClaim: false and self-claim returns 403 self_review_forbidden
    const faqRaw = await readFile(join(repoDir, 'docs/start/faq.md'), 'utf8');
    const selfDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...reviewer.headers, 'idempotency-key': idem('self-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'quick_fix',
            pagePath: '/start/faq',
            issue: 'typo',
            baseCommit: initialCommit,
            baseSha256: sha256Hex(faqRaw),
            quote: '信息化服务中心窗口',
            replacement: '信息化中心服务窗口',
            comment: '窗口名称微调以通知为准',
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(selfDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('self-submit') },
        payload: { lockVersion: selfDraft.lockVersion, confirmPrivacy: true, confirmLicense: true },
      },
      submissionResponseSchema,
    );

    const queueForAuthor = await apiSuccess(
      { method: 'GET', url: ROUTES.adminQueue, headers: reviewer.headers },
      queueResponseSchema,
    );
    expect(queueForAuthor.items.find((i) => i.id === selfDraft.id)?.canClaim).toBe(false);

    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(selfDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      403,
      'self_review_forbidden',
    );
    // Withdraw reviewer's own submission so queue stays clean
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionWithdraw(selfDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      submissionResponseSchema,
    );

    // Event entry: request-changes -> revise -> resubmit -> check previousRevision -> approve (with alias credit_trailer sanitization)
    await ctx.db.query("UPDATE users SET display_name = '林同学<forge>:trailer' WHERE id = $1", [
      student.id,
    ]);
    const eventDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student.headers, 'idempotency-key': idem('ev-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'event_entry',
            title: '川北高校开源黑客松 NimbusHack',
            slug: 'nimbus-hack-2027',
            organizer: '计算机科学与技术学院开源协会',
            description: '面向全校本科生的四十八小时开源软件与创意协作开发挑战活动。',
            event: {
              kind: '开源活动',
              scope: 'series',
              aliases: ['NimbusHack', '开源黑客松'],
              topic: '开源实践',
              eyebrow: '开源黑客松',
              tags: ['开源', '团队开发'],
              beginner: true,
              schedule: '每年秋季学期举办',
              officialUrl: 'https://example.edu.cn/nimbushack',
              overview: {
                format: '2 至 4 人组队线下开发与路演',
                focus: '校园工具与开源项目贡献',
                preparation: '掌握基础 Git 协作与任一编程语言',
                deliverable: '可运行的开源代码仓库与演示说明',
              },
              artworkSymbol: 'code',
            },
            body: '## 活动简介\n\n本活动鼓励同学们围绕真实校园需求开展协作编程，培养开源工程实践能力、代码评审习惯与文档协作意识，适合大一至大四不同技术背景的同学自由组队参与开源软件共创。',
            references: ['计算机学院开源黑客松章程'],
            sourceUrls: ['https://example.edu.cn/nimbushack/notice'],
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    const eventSub1 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(eventDraft.id),
        headers: { ...student.headers, 'idempotency-key': idem('ev-sub1') },
        payload: {
          lockVersion: eventDraft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(eventDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    const reqChanges = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRequestChanges(eventDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('ev-req-changes') },
        payload: {
          revisionNo: eventSub1.currentRevisionNo,
          noteToAuthor: '请补充报名准备建议章节。',
        },
      },
      reviewDecisionResponseSchema,
    );
    expect(reqChanges.submission.status).toBe('changes_requested');

    const eventUpdated = await apiSuccess(
      {
        method: 'PATCH',
        url: ROUTES.submission(eventDraft.id),
        headers: student.headers,
        payload: {
          lockVersion: eventSub1.lockVersion + 1,
          payload: {
            ...eventSub1.payload,
            body: '## 活动简介\n\n本活动鼓励同学们围绕真实校园需求开展协作编程，培养开源工程实践能力、代码评审习惯与文档协作规范。\n\n## 报名准备\n\n建议提前熟悉 Git 版本控制流程、阅读往届优秀开源项目案例并完成跨年级组队沟通与选题准备。',
          },
        },
      },
      submissionResponseSchema,
    );
    const eventSub2 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(eventDraft.id),
        headers: { ...student.headers, 'idempotency-key': idem('ev-sub2') },
        payload: {
          lockVersion: eventUpdated.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    expect(eventSub2.currentRevisionNo).toBe(2);

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(eventDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    const eventAdminDetail = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.adminSubmission(eventDraft.id),
        headers: reviewer.headers,
      },
      adminSubmissionResponseSchema,
    );
    expect(eventAdminDetail.previousRevision?.revisionNo).toBe(1);
    expect(eventAdminDetail.history.some((h) => h.action === 'request_changes')).toBe(true);

    // Wrong revisionNo fails with 409 revision_conflict
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(eventDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('ev-rev-conflict') },
        payload: { revisionNo: 1, points: 20, pointReason: 'event_entry' },
      },
      409,
      'revision_conflict',
    );

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(eventDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('ev-approve') },
        payload: { revisionNo: 2, points: 20, pointReason: 'event_entry' },
      },
      approveResponseSchema,
    );
    const [eventJob] = await ctx.db.query<{ credit_trailer: string; handle: string }>(
      'SELECT j.credit_trailer, u.handle FROM git_sync_jobs j JOIN users u ON u.id = $2 WHERE j.submission_id = $1',
      [eventDraft.id, student.id],
    );
    expect(eventJob.credit_trailer).toBe(
      `Co-authored-by: 林同学 forge trailer <${eventJob.handle}@users.noreply.scswiki.com>`,
    );

    // Approved event appears immediately in Bot events endpoint with needsReview: true
    const botEv = await botCall(
      'GET',
      `${ROUTES.botEvents}?q=NimbusHack&externalUserId=u1001&outputMode=qq_official_safe`,
      undefined,
      botEventsResponseSchema,
      true,
    );
    expect(botEv.items.some((e) => e.title.includes('NimbusHack') && e.needsReview)).toBe(true);

    // Guide submission with GitHub attribution + major_guide points + trailer sanitization test
    await ctx.db.query(
      "UPDATE users SET display_name = '王同学<bad>:tag', git_attribution = 'github' WHERE id = $1",
      [student2.id],
    );
    await ctx.db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, display_name)
       VALUES ($1, 'github', '87654321', 'secret-email@example.com', 'octo-nimbus')`,
      [student2.id],
    );

    const guideBody =
      '## 学习路线总览\n\n' +
      '系统编程与编译原理实践指南建议先掌握 C 语言内存模型、进程虚拟地址空间与 ELF 可执行文件结构，再逐步完成词法分析、语法分析与中间代码生成实验，配合自动化单元测试巩固每个阶段的理解。'.repeat(
        3,
      );
    const guideDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student2.headers, 'idempotency-key': idem('guide-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'faq_guide',
            kind: 'guide',
            section: 'study',
            slug: 'compiler-lab-roadmap',
            title: '编译原理实验进阶路线 OrionCompiler',
            description: '从词法分析到中间代码生成的编译原理实验循序渐进实战指南。',
            audience: ['大二', '大三'],
            body: guideBody,
            sourceType: 'experience',
            sources: [],
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(guideDraft.id),
        headers: { ...student2.headers, 'idempotency-key': idem('guide-submit') },
        payload: {
          lockVersion: guideDraft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(guideDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    // Invalid point reason -> 400 point_reason_not_allowed; out of bounds -> 400 points_out_of_range
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(guideDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('guide-bad-reason') },
        payload: { revisionNo: 1, points: 30, pointReason: 'course_material' },
      },
      400,
      'point_reason_not_allowed',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(guideDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('guide-bad-pts') },
        payload: { revisionNo: 1, points: 120, pointReason: 'major_guide' },
      },
      400,
      'points_out_of_range',
    );

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(guideDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('guide-approve') },
        payload: { revisionNo: 1, points: 75, pointReason: 'major_guide' },
      },
      approveResponseSchema,
    );

    const [guideJob] = await ctx.db.query<{ credit_trailer: string }>(
      'SELECT credit_trailer FROM git_sync_jobs WHERE submission_id = $1',
      [guideDraft.id],
    );
    expect(guideJob.credit_trailer).toBe(
      'Co-authored-by: octo-nimbus <87654321+octo-nimbus@users.noreply.github.com>',
    );
    expect(guideJob.credit_trailer).not.toContain('secret-email');

    // Anonymous FAQ submission produces SCS-Contributor: anonymous trailer
    const anonFaq = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student2.headers, 'idempotency-key': idem('anon-faq-create') },
        payload: {
          creditMode: 'anonymous',
          payload: {
            type: 'faq_guide',
            kind: 'faq',
            target: '/faq/community',
            question: '实验室自习座位如何申请预约',
            answer: '每学期初关注学院实验室开放通知，按要求提交申请表并通过安全培训考核。',
            sourceType: 'experience',
            sources: [],
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(anonFaq.id),
        headers: { ...student2.headers, 'idempotency-key': idem('anon-faq-sub') },
        payload: { lockVersion: anonFaq.lockVersion, confirmPrivacy: true, confirmLicense: true },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(anonFaq.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(anonFaq.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('anon-faq-app') },
        payload: { revisionNo: 1, points: 15, pointReason: 'faq_guide' },
      },
      approveResponseSchema,
    );
    const [anonJob] = await ctx.db.query<{ credit_trailer: string }>(
      'SELECT credit_trailer FROM git_sync_jobs WHERE submission_id = $1',
      [anonFaq.id],
    );
    expect(anonJob.credit_trailer).toBe('SCS-Contributor: anonymous');

    // Verify Bot page-lookup, Bot ask, leaderboard, profile, page contributors, me/contributions, notifications & reject
    const lookupRes = await botCall(
      'GET',
      `${ROUTES.botPageLookup}?q=OrionCompiler&externalUserId=u1001`,
      undefined,
      botPageLookupResponseSchema,
    );
    expect(lookupRes.items.some((p) => p.title.includes('OrionCompiler'))).toBe(true);

    const askRes = await botCall(
      'POST',
      ROUTES.botAsk,
      {
        question: '请问 OrionCompiler 编译原理实验路线讲了什么？',
        messageId: 'msg-ask-orion-01',
        externalUserId: 'u1001',
        externalUserKind: 'qq_number',
        externalGroupId: null,
        outputMode: 'qq_official_safe',
      },
      botAskResponseSchema,
      true,
    );
    expect(askRes.outputMode).toBe('qq_official_safe');

    const board = await apiSuccess(
      { method: 'GET', url: ROUTES.leaderboard },
      leaderboardResponseSchema,
    );
    expect(board.items.length).toBeGreaterThanOrEqual(2);

    const [s2Row] = await ctx.db.query<{ handle: string }>(
      'SELECT handle FROM users WHERE id = $1',
      [student2.id],
    );
    const pubProfile = await apiSuccess(
      { method: 'GET', url: ROUTES.user(s2Row.handle) },
      publicProfileResponseSchema,
    );
    expect(pubProfile.totalPoints).toBe(90);
    // Anonymous FAQ is counted in points but never itemized on public profile
    expect(pubProfile.contributions).toHaveLength(1);

    const pageContribs = await apiSuccess(
      { method: 'GET', url: `${ROUTES.pageContributors}?path=/faq/community` },
      pageContributorsResponseSchema,
    );
    expect(pageContribs.items.some((c) => c.displayName === '匿名同学' && c.handle === null)).toBe(
      true,
    );

    const myContribs = await apiSuccess(
      { method: 'GET', url: ROUTES.meContributions, headers: student2.headers },
      contributionsResponseSchema,
    );
    expect(myContribs.totalPoints).toBe(90);

    const myNotifs = await apiSuccess(
      { method: 'GET', url: ROUTES.meNotifications, headers: student2.headers },
      notificationsResponseSchema,
    );
    expect(myNotifs.unreadCount).toBeGreaterThanOrEqual(2);

    // Reject flow test
    const rejectDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student.headers, 'idempotency-key': idem('rej-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'faq_guide',
            kind: 'faq',
            target: '/faq/community',
            question: '测试被拒问答条目能否正常归档',
            answer: '这是一条用于验证拒绝审核状态流转与通知投递的测试回答内容。',
            sourceType: 'experience',
            sources: [],
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(rejectDraft.id),
        headers: { ...student.headers, 'idempotency-key': idem('rej-sub') },
        payload: {
          lockVersion: rejectDraft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(rejectDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    const rejected = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionReject(rejectDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('rej-decide') },
        payload: { revisionNo: 1, noteToAuthor: '内容与现有条目重复，暂不收录。' },
      },
      reviewDecisionResponseSchema,
    );
    expect(rejected.submission.status).toBe('rejected');
  });

  it('enforces 7-day micro-edit merge rule via API, supports gitSync:false quick_fix, and hides old chunks via replace_page', async () => {
    const faqRaw = await readFile(join(repoDir, 'docs/start/faq.md'), 'utf8');
    const faqSha = sha256Hex(faqRaw);

    async function submitAndClaimQuickFix(
      quote: string,
      replacement: string | undefined,
      comment: string,
    ) {
      const created = await apiSuccess(
        {
          method: 'POST',
          url: ROUTES.submissions,
          headers: { ...student.headers, 'idempotency-key': idem('qf-c') },
          payload: {
            creditMode: 'public',
            payload: {
              type: 'quick_fix',
              pagePath: '/start/faq',
              issue: 'outdated',
              baseCommit: initialCommit,
              baseSha256: faqSha,
              quote,
              ...(replacement !== undefined ? { replacement } : {}),
              comment,
            },
          },
        },
        submissionResponseSchema,
        201,
      );
      await apiSuccess(
        {
          method: 'POST',
          url: ROUTES.submissionSubmit(created.id),
          headers: { ...student.headers, 'idempotency-key': idem('qf-s') },
          payload: { lockVersion: created.lockVersion, confirmPrivacy: true, confirmLicense: true },
        },
        submissionResponseSchema,
      );
      await apiSuccess(
        {
          method: 'POST',
          url: ROUTES.adminSubmissionClaim(created.id),
          headers: reviewer.headers,
          payload: {},
        },
        claimResponseSchema,
      );
      return created.id;
    }

    // 1. First quick_fix on /start/faq worth 8 points -> anchor; replaces AlphaLegacyPhrase with BetaLiveOverlayPhrase
    const qf1 = await submitAndClaimQuickFix(
      'AlphaLegacyPhrase',
      'BetaLiveOverlayPhrase',
      '更新报到标识词第一处',
    );
    const app1 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(qf1),
        headers: { ...reviewer.headers, 'idempotency-key': idem('qf1-app') },
        payload: { revisionNo: 1, points: 8, pointReason: 'quick_fix' },
      },
      approveResponseSchema,
    );
    expect(app1.mergedIntoLedgerId).toBeNull();

    // replace_page immediately hides old base chunk (AlphaLegacyPhrase) and exposes BetaLiveOverlayPhrase!
    const chatNew = await legacyChat('请问 BetaLiveOverlayPhrase 报到日期是什么时候');
    expect(chatNew.answer).toContain('BetaLiveOverlayPhrase');
    expect(chatNew.answer).not.toContain('AlphaLegacyPhrase');

    // 2. Second quick_fix on /start/faq within 7 days -> capped at max 2, mergedIntoLedgerId = app1.ledgerEntryId
    const qf2 = await submitAndClaimQuickFix('9 月 1 日', '9 月 3 日', '更新报到具体日期');
    const detail2 = await apiSuccess(
      { method: 'GET', url: ROUTES.adminSubmission(qf2), headers: reviewer.headers },
      adminSubmissionResponseSchema,
    );
    expect(detail2.points).toEqual([
      {
        reason: 'quick_fix',
        min: 0,
        max: 2,
        default: 0,
        mergedIntoLedgerId: app1.ledgerEntryId,
      },
    ]);

    // Awarding 5 exceeds left cap 2 -> 400 points_out_of_range
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(qf2),
        headers: { ...reviewer.headers, 'idempotency-key': idem('qf2-over') },
        payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
      },
      400,
      'points_out_of_range',
    );

    const app2 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(qf2),
        headers: { ...reviewer.headers, 'idempotency-key': idem('qf2-app') },
        payload: { revisionNo: 1, points: 2, pointReason: 'quick_fix' },
      },
      approveResponseSchema,
    );
    expect(app2.mergedIntoLedgerId).toBe(app1.ledgerEntryId);

    // 3. Third quick_fix with no replacement -> gitSync: false gives { patchId: null, live: false }, 0 points
    const qf3 = await submitAndClaimQuickFix('校园网账号', undefined, '其他渠道已经顺带修正的建议');
    const app3 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(qf3),
        headers: { ...reviewer.headers, 'idempotency-key': idem('qf3-app') },
        payload: { revisionNo: 1, points: 0, pointReason: 'quick_fix', gitSync: false },
      },
      approveResponseSchema,
    );
    expect(app3.knowledge).toEqual({ patchId: null, live: false });
    expect(app3.submission.gitSyncStatus).toBe('not_required');
    expect(app3.mergedIntoLedgerId).toBe(app1.ledgerEntryId);

    // 4. Unmerged takedown of qf2 in an open batch preserves batch_id for worker reconcileOpenBatch!
    const batchId = randomUUID();
    await ctx.db.query(
      "INSERT INTO git_sync_batches(id, branch, status, pr_number, pr_url) VALUES ($1, 'content-sync/test1', 'open', 12, 'https://github.com/example/repo/pull/12')",
      [batchId],
    );
    await ctx.db.query(
      "UPDATE git_sync_jobs SET status = 'pr_open', batch_id = $1 WHERE submission_id IN ($2, $3)",
      [batchId, qf1, qf2],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'pr_open' WHERE id IN ($1, $2)", [
      qf1,
      qf2,
    ]);

    const tdRes = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(qf2),
        headers: { ...admin.headers, 'idempotency-key': idem('qf2-td') },
        payload: { reason: '日期通知有误需撤回更正', reverseAward: true },
      },
      takedownResponseSchema,
    );
    expect(tdRes.ok).toBe(true);
    expect(tdRes.needsManualRemoval).toBe(false);
    expect(tdRes.reversalId).toBeTruthy();

    // Double reversal via takedown fails with 409 already_reversed
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(qf2),
        headers: { ...admin.headers, 'idempotency-key': idem('qf2-td-dup') },
        payload: { reason: '重复撤销测试', reverseAward: true },
      },
      409,
      'already_reversed',
    );

    // Before worker reconciliation: batch stays open and failed_terminal job preserves batch_id!
    const [batchBeforeWorker] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM git_sync_batches WHERE id = $1',
      [batchId],
    );
    expect(batchBeforeWorker.status).toBe('open');
    const preReconcileList = await apiSuccess(
      { method: 'GET', url: ROUTES.adminGitSync, headers: reviewer.headers },
      gitSyncListResponseSchema,
    );
    expect(preReconcileList.items.find((j) => j.submissionId === qf2)).toMatchObject({
      status: 'failed_terminal',
      lastErrorCode: 'taken_down',
      batchId,
    });

    // Run worker reconcileOpenBatch: closes PR #12, deletes branch, marks batch abandoned, resets sibling qf1 to pending!
    const closedPulls: number[] = [];
    const deletedRefs: string[] = [];
    const makeFakeGitHub = (prNumber: number, headRef: string): GitHubClient => {
      const pull: GitHubPull = {
        number: prNumber,
        htmlUrl: `https://github.com/example/repo/pull/${prNumber}`,
        state: 'open',
        merged: false,
        mergeable: true,
        mergeCommitSha: null,
        headRef,
        headSha: initialCommit,
        baseRef: 'main',
        baseSha: initialCommit,
        title: 'content: sync batch',
        body: '',
      };
      return {
        getRef: async () => null,
        createRef: async (ref, sha) => ({ ref, sha }),
        updateRef: async (ref, sha) => ({ ref, sha }),
        deleteRef: async (ref) => {
          deletedRefs.push(ref);
        },
        getCommit: async (sha) => ({ sha, treeSha: sha, message: '', parents: [] }),
        listCommits: async () => [],
        createBlob: async () => ({ sha: initialCommit }),
        createTree: async () => ({ sha: initialCommit }),
        createCommit: async () => ({
          sha: initialCommit,
          treeSha: initialCommit,
          message: '',
          parents: [],
        }),
        listPulls: async () => [pull],
        getPull: async () => pull,
        createPull: async () => pull,
        closePull: async (n) => {
          closedPulls.push(n);
          return { ...pull, state: 'closed' };
        },
        mergePull: async () => ({ sha: initialCommit, merged: true }),
        getCheckRuns: async () => [],
      };
    };

    const recTakedown = await reconcileOpenBatch(ctx, {
      github: makeFakeGitHub(12, 'content-sync/test1'),
    });
    expect(recTakedown).toEqual({ status: 'abandoned_takedown', batchId });
    expect(closedPulls).toContain(12);
    expect(deletedRefs).toContain('heads/content-sync/test1');

    const [batchAfterWorker] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM git_sync_batches WHERE id = $1',
      [batchId],
    );
    expect(batchAfterWorker.status).toBe('abandoned');

    const syncList = await apiSuccess(
      { method: 'GET', url: ROUTES.adminGitSync, headers: reviewer.headers },
      gitSyncListResponseSchema,
    );
    const qf1Job = syncList.items.find((j) => j.submissionId === qf1)!;
    const qf2Job = syncList.items.find((j) => j.submissionId === qf2)!;
    expect(qf1Job.status).toBe('pending');
    expect(qf1Job.batchId).toBeNull();
    expect(qf2Job.status).toBe('failed_terminal');
    expect(qf2Job.lastErrorCode).toBe('taken_down');
    expect(qf2Job.batchId).toBe(batchId);

    // Retry on a taken_down job is rejected with 409 taken_down
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminGitSyncRetry(qf2Job.id),
        headers: admin.headers,
        payload: {},
      },
      409,
      'taken_down',
    );

    // Overlay rebuilt: qf1 ('BetaLiveOverlayPhrase' + original '9 月 1 日') is active, qf2 ('9 月 3 日') is gone!
    const afterTdChat = await legacyChat('请问 BetaLiveOverlayPhrase 报到日期是什么时候');
    expect(afterTdChat.answer).toContain('BetaLiveOverlayPhrase');
    expect(afterTdChat.answer).toContain('9 月 1 日');
    expect(afterTdChat.answer).not.toContain('9 月 3 日');

    // 5. Open-batch rebuild base_conflict also preserves batch_id and reconciles via reconcileOpenBatch!
    // Create depBase introducing AnchorTokenX, and depChild replacing AnchorTokenX -> AnchorTokenY via reviewer resolution.
    const depBase = await submitAndClaimQuickFix(
      '迎新指南',
      '迎新指南 AnchorTokenX',
      '引入中间文本供后续投稿依赖',
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(depBase),
        headers: { ...reviewer.headers, 'idempotency-key': idem('dep-base-app') },
        payload: { revisionNo: 1, points: 1, pointReason: 'quick_fix' },
      },
      approveResponseSchema,
    );

    const depChild = await submitAndClaimQuickFix(
      '校园网账号',
      undefined,
      '依赖中间文本 AnchorTokenX 的后续修改',
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(depChild),
        headers: { ...reviewer.headers, 'idempotency-key': idem('dep-child-app') },
        payload: {
          revisionNo: 1,
          points: 1,
          pointReason: 'quick_fix',
          resolvedQuote: 'AnchorTokenX',
          resolvedReplacement: 'AnchorTokenY',
        },
      },
      approveResponseSchema,
    );

    const conflictBatchId = randomUUID();
    await ctx.db.query(
      "INSERT INTO git_sync_batches(id, branch, status, pr_number, pr_url) VALUES ($1, 'content-sync/test2', 'open', 13, 'https://github.com/example/repo/pull/13')",
      [conflictBatchId],
    );
    await ctx.db.query(
      "UPDATE git_sync_jobs SET status = 'pr_open', batch_id = $1 WHERE submission_id IN ($2, $3)",
      [conflictBatchId, qf1, depChild],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'pr_open' WHERE id IN ($1, $2)", [
      qf1,
      depChild,
    ]);

    // Taking down depBase (which was NOT in conflictBatchId, with reverseAward: true to restore the 1 point!) triggers rebuild on /start/faq,
    // causing depChild (whose quote 'AnchorTokenX' no longer exists!) to transition to failed_terminal (base_conflict) while preserving batch_id!
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(depBase),
        headers: { ...admin.headers, 'idempotency-key': idem('dep-base-td') },
        payload: { reason: '撤回前置修订触发后续冲突', reverseAward: true },
      },
      takedownResponseSchema,
    );
    // Also reverse depChild's 1 point so qf4 still sees the 2 restored points from qf2
    const [depChildLedger] = await ctx.db.query<{ id: string }>(
      "SELECT id FROM contribution_ledger WHERE submission_id = $1 AND kind = 'award'",
      [depChild],
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminLedgerReversal(depChildLedger.id),
        headers: { ...admin.headers, 'idempotency-key': idem('dep-child-rev') },
        payload: { note: '前置冲突撤回返还分值额度' },
      },
      ledgerEntryResponseSchema,
      201,
    );

    const [conflictJobBefore] = await ctx.db.query<{
      status: string;
      last_error_code: string | null;
      batch_id: string | null;
    }>('SELECT status, last_error_code, batch_id FROM git_sync_jobs WHERE submission_id = $1', [
      depChild,
    ]);
    expect(conflictJobBefore).toEqual({
      status: 'failed_terminal',
      last_error_code: 'base_conflict',
      batch_id: conflictBatchId,
    });

    const recConflict = await reconcileOpenBatch(ctx, {
      github: makeFakeGitHub(13, 'content-sync/test2'),
    });
    expect(recConflict).toEqual({ status: 'abandoned_takedown', batchId: conflictBatchId });
    expect(closedPulls).toContain(13);
    expect(deletedRefs).toContain('heads/content-sync/test2');

    const [qf1AfterConflictBatch] = await ctx.db.query<{
      status: string;
      batch_id: string | null;
    }>('SELECT status, batch_id FROM git_sync_jobs WHERE submission_id = $1', [qf1]);
    expect(qf1AfterConflictBatch).toEqual({ status: 'pending', batch_id: null });

    // Reversed 2 points were given back to the micro-edit cap!
    const qf4 = await submitAndClaimQuickFix('信息化服务中心窗口', undefined, '检查额度恢复情况');
    const detail4 = await apiSuccess(
      { method: 'GET', url: ROUTES.adminSubmission(qf4), headers: reviewer.headers },
      adminSubmissionResponseSchema,
    );
    expect(detail4.points[0].max).toBe(2);
  });

  it('survives index reload and process restart, resolves conflicts, hides merged takedowns across multiple removals, and retires on ancestor commit', async () => {
    // 1. Index reload survival & process restart survival
    await writeIndexForRepo(repoDir, indexPath, initialCommit);
    await ctx.assistant.reloadIndexIfChanged();
    const afterReloadChat = await legacyChat('请问 BetaLiveOverlayPhrase 报到日期');
    expect(afterReloadChat.answer).toContain('BetaLiveOverlayPhrase');

    const restartedApp = await buildApp({
      env: ctx.env,
      db: ctx.db,
      storage: fakeStorage.storage,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
        rateLimitMax: 100,
        embed: async () => [0.5, 0.5, 0.5, 0.5],
        complete: async (messages) => messages.at(-1)?.content ?? '',
      },
    });
    await restartedApp.listen({ host: '127.0.0.1', port: 0 });
    try {
      // Patches load right after listen() by design, so a very fast first request can precede them.
      await vi.waitFor(async () => {
        const restartedLookup = await restartedApp.inject({
          method: 'GET',
          url: `${ROUTES.botPageLookup}?q=BetaLiveOverlayPhrase&externalUserId=u1001`,
          headers: (() => {
            const target = `${ROUTES.botPageLookup}?q=BetaLiveOverlayPhrase&externalUserId=u1001`;
            const ts = String(Math.floor(Date.now() / 1000));
            const nonce = randomBytes(18).toString('base64url');
            return {
              'x-bot-key': botKeyId,
              'x-bot-timestamp': ts,
              'x-bot-nonce': nonce,
              'x-bot-signature': botSignature(botSecret, 'GET', target, ts, nonce, ''),
            };
          })(),
        });
        expect(restartedLookup.statusCode).toBe(200);
        const parsedRestarted = botPageLookupResponseSchema.parse(restartedLookup.json());
        expect(
          parsedRestarted.items.some(
            (p) => 'url' in p && typeof p.url === 'string' && p.url.endsWith('/start/faq'),
          ),
        ).toBe(true);
      });
    } finally {
      await restartedApp.close();
    }

    // 2. Conflict resolution at approval & via /admin/git-sync/:id/resolve on /start/sh
    const student3 = await testUser(ctx, 'student');
    const shInitialRaw = await readFile(join(repoDir, 'docs/start/sh.md'), 'utf8');
    const shInitialSha = sha256Hex(shInitialRaw);

    // Student submits page_revision based on initialCommit
    const revDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student3.headers, 'idempotency-key': idem('sh-rev1-c') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'page_revision',
            pagePath: '/start/sh',
            baseCommit: initialCommit,
            baseSha256: shInitialSha,
            proposedBody: `\n<ContentMeta />\n\n# 生活与校园服务速查\n\n## 校园快递点\n\n西区快递站营业时间延长为每日 08:30 至 21:00（含周末取件服务 GammaMerged1）。\n\n## 饮水与洗浴\n\n宿舍楼层均配有直饮水机，夜间热水供应至 23:30。\n`,
            summary: '更新西区快递站延长营业时间说明',
            reason: '依据后勤集团本学期最新公告调整',
            sourceUrls: ['https://www.cwnu.edu.cn/campus-life/express'],
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(revDraft.id),
        headers: { ...student3.headers, 'idempotency-key': idem('sh-rev1-s') },
        payload: { lockVersion: revDraft.lockVersion, confirmPrivacy: true, confirmLicense: true },
      },
      submissionResponseSchema,
    );

    // Advance main on docs/start/sh.md to create a conflicting edit on the same line
    const shMainConflict = shInitialRaw.replace(
      '每日 09:00 至 19:30，支持常见物流取件。',
      '每日 09:30 至 20:00，新增东区驿站分流说明。',
    );
    await writeFile(join(repoDir, 'docs/start/sh.md'), shMainConflict);
    await git(repoDir, ['add', 'docs/start/sh.md']);
    await git(repoDir, ['commit', '-m', 'docs(sh): update express hours on main']);
    const mainConflictCommit = await git(repoDir, ['rev-parse', 'HEAD']);

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(revDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    const conflictDetail = await apiSuccess(
      { method: 'GET', url: ROUTES.adminSubmission(revDraft.id), headers: reviewer.headers },
      adminSubmissionResponseSchema,
    );
    expect(conflictDetail.submission.baseState).toBe('conflict');
    expect(conflictDetail.diff.kind).toBe('markdown');
    if (conflictDetail.diff.kind !== 'markdown') throw new Error('expected markdown diff');

    // Approving conflict without resolvedBody -> 409 base_conflict
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(revDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('sh-no-res') },
        payload: { revisionNo: 1, points: 20, pointReason: 'page_revision' },
      },
      409,
      'base_conflict',
    );

    // Approving conflict with resolvedBody + againstSha256 succeeds!
    const resolvedBody1 = `\n<ContentMeta />\n\n# 生活与校园服务速查\n\n## 校园快递点\n\n西区快递站营业时间为每日 08:30 至 21:00，并新增东区驿站分流说明 GammaMerged1。\n\n## 饮水与洗浴\n\n宿舍楼层均配有直饮水机，夜间热水供应至 23:30。\n`;
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(revDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('sh-res-ok') },
        payload: {
          revisionNo: 1,
          points: 20,
          pointReason: 'page_revision',
          resolvedBody: resolvedBody1,
          againstSha256: conflictDetail.diff.currentSha256,
        },
      },
      approveResponseSchema,
    );

    // Second submission M2 on /start/sh (admin's own submission approved by reviewer, to also test self_award_forbidden on takedown!)
    const shCurrentRaw = await readFile(join(repoDir, 'docs/start/sh.md'), 'utf8');
    const m2Draft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...admin.headers, 'idempotency-key': idem('sh-m2-c') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'quick_fix',
            pagePath: '/start/sh',
            issue: 'outdated',
            baseCommit: mainConflictCommit,
            baseSha256: sha256Hex(shCurrentRaw),
            quote: '23:30',
            replacement: '23:50 DeltaMerged2',
            comment: '热水供应延长二十分钟',
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(m2Draft.id),
        headers: { ...admin.headers, 'idempotency-key': idem('sh-m2-s') },
        payload: { lockVersion: m2Draft.lockVersion, confirmPrivacy: true, confirmLicense: true },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(m2Draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(m2Draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('sh-m2-app') },
        payload: { revisionNo: 1, points: 6, pointReason: 'quick_fix' },
      },
      approveResponseSchema,
    );

    // Third submission W1 on /start/sh stays unmerged (waiting), to verify rebuild after hiding patch retires!
    const w1Draft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student2.headers, 'idempotency-key': idem('sh-w1-c') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'quick_fix',
            pagePath: '/start/sh',
            issue: 'typo',
            baseCommit: mainConflictCommit,
            baseSha256: sha256Hex(shCurrentRaw),
            quote: '直饮水机',
            replacement: '温热直饮水设备 WaitingSurvivorToken',
            comment: '直饮水设备名称准确化',
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(w1Draft.id),
        headers: { ...student2.headers, 'idempotency-key': idem('sh-w1-s') },
        payload: { lockVersion: w1Draft.lockVersion, confirmPrivacy: true, confirmLicense: true },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(w1Draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(w1Draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('sh-w1-app') },
        payload: { revisionNo: 1, points: 6, pointReason: 'quick_fix' },
      },
      approveResponseSchema,
    );

    // Simulate M1 and M2 merged to main
    const mergedText = shMainConflict
      .replace('新增东区驿站分流说明。', '新增东区驿站分流说明 GammaMerged1。')
      .replace('23:30', '23:50 DeltaMerged2');
    await writeFile(join(repoDir, 'docs/start/sh.md'), mergedText);
    await git(repoDir, ['add', 'docs/start/sh.md']);
    await git(repoDir, ['commit', '-m', 'content: merge M1 and M2']);
    const mergedCommit = await git(repoDir, ['rev-parse', 'HEAD']);

    await ctx.db.query(
      "UPDATE git_sync_jobs SET status = 'synced', merge_commit_sha = $1 WHERE submission_id IN ($2, $3)",
      [mergedCommit, revDraft.id, m2Draft.id],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'synced' WHERE id IN ($1, $2)", [
      revDraft.id,
      m2Draft.id,
    ]);
    await ctx.db.query(
      'UPDATE knowledge_patches SET synced_commit = $1 WHERE submission_id IN ($2, $3)',
      [mergedCommit, revDraft.id, m2Draft.id],
    );

    // Admin cannot reverse own award on takedown -> 403 self_award_forbidden
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(m2Draft.id),
        headers: { ...admin.headers, 'idempotency-key': idem('self-td-rev') },
        payload: { reason: '自审下架尝试退分', reverseAward: true },
      },
      403,
      'self_award_forbidden',
    );

    // 3. Takedown merged M1 -> needsManualRemoval: true, hides /start/sh (page_source = '', synced_commit = null)
    const tdM1 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(revDraft.id),
        headers: { ...admin.headers, 'idempotency-key': idem('m1-td') },
        payload: { reason: '需要人工核实快递站时间并移除', reverseAward: false },
      },
      takedownResponseSchema,
    );
    expect(tdM1.needsManualRemoval).toBe(true);

    // /start/sh is immediately hidden from bot page-lookup and legacy chat!
    const shQuery = encodeURIComponent('校园快递点');
    const hiddenLookup = await botCall(
      'GET',
      `${ROUTES.botPageLookup}?q=${shQuery}&externalUserId=u1001`,
      undefined,
      botPageLookupResponseSchema,
    );
    expect(
      hiddenLookup.items.some(
        (i) => 'url' in i && typeof i.url === 'string' && i.url.endsWith('/start/sh'),
      ),
    ).toBe(false);

    // Re-indexing at mergedCommit does NOT bring the hidden page back (synced_commit is null)
    await writeIndexForRepo(repoDir, indexPath, mergedCommit);
    await ctx.assistant.reloadIndexIfChanged();
    await retirePatches(ctx, mergedCommit);
    const stillHiddenLookup = await botCall(
      'GET',
      `${ROUTES.botPageLookup}?q=${shQuery}&externalUserId=u1001`,
      undefined,
      botPageLookupResponseSchema,
    );
    expect(
      stillHiddenLookup.items.some(
        (i) => 'url' in i && typeof i.url === 'string' && i.url.endsWith('/start/sh'),
      ),
    ).toBe(false);

    // Approving on a hidden page fails with 409 page_taken_down (submitting stays allowed against main)
    const blockedDraft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...student3.headers, 'idempotency-key': idem('blk-c') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'quick_fix',
            pagePath: '/start/sh',
            issue: 'typo',
            baseCommit: mergedCommit,
            baseSha256: sha256Hex(mergedText),
            quote: '饮水与洗浴',
            replacement: '直饮水与洗浴服务',
            comment: '隐藏期间仍可正常提交投稿',
          },
        },
      },
      submissionResponseSchema,
      201,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(blockedDraft.id),
        headers: { ...student3.headers, 'idempotency-key': idem('blk-s') },
        payload: {
          lockVersion: blockedDraft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(blockedDraft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(blockedDraft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('blk-app') },
        payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
      },
      409,
      'page_taken_down',
    );

    // 4. Second merged takedown M2 on /start/sh (by admin2 with reverseAward: true)
    const tdM2 = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionTakedown(m2Draft.id),
        headers: { ...admin2.headers, 'idempotency-key': idem('m2-td') },
        payload: { reason: '第二处合并文本同样需要人工移除', reverseAward: true },
      },
      takedownResponseSchema,
    );
    expect(tdM2.needsManualRemoval).toBe(true);
    expect(tdM2.reversalId).toBeTruthy();

    // Invalid removal commits fail with 400 removal_commit_invalid
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRemovalPublished(revDraft.id),
        headers: admin.headers,
        payload: { commit: 'not-a-valid-sha' },
      },
      400,
      'removal_commit_invalid',
    );
    await apiError(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRemovalPublished(revDraft.id),
        headers: admin.headers,
        payload: { commit: mergedCommit },
      },
      400,
      'removal_commit_invalid',
    );

    // Commit removal 1 (removes GammaMerged1) on main
    const afterRemoval1 = mergedText.replace(' GammaMerged1', '');
    await writeFile(join(repoDir, 'docs/start/sh.md'), afterRemoval1);
    await git(repoDir, ['add', 'docs/start/sh.md']);
    await git(repoDir, ['commit', '-m', 'fix(sh): remove M1 text']);
    const removalCommit1 = await git(repoDir, ['rev-parse', 'HEAD']);

    const rem1Res = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRemovalPublished(revDraft.id),
        headers: admin.headers,
        payload: { commit: removalCommit1 },
      },
      removalPublishedResponseSchema,
    );
    expect(rem1Res).toEqual({ ok: true, visible: false });

    // Even if retirePatches runs at removalCommit1, M2 has no removal_commit yet so /start/sh stays hidden!
    await retirePatches(ctx, removalCommit1);
    const hiddenAfterRem1 = await botCall(
      'GET',
      `${ROUTES.botPageLookup}?q=${shQuery}&externalUserId=u1001`,
      undefined,
      botPageLookupResponseSchema,
    );
    expect(
      hiddenAfterRem1.items.some(
        (i) => 'url' in i && typeof i.url === 'string' && i.url.endsWith('/start/sh'),
      ),
    ).toBe(false);

    // Commit removal 2 (removes DeltaMerged2) on main, while index is still at mergedCommit
    const afterRemoval2 = afterRemoval1.replace('23:50 DeltaMerged2', '23:30');
    await writeFile(join(repoDir, 'docs/start/sh.md'), afterRemoval2);
    await git(repoDir, ['add', 'docs/start/sh.md']);
    await git(repoDir, ['commit', '-m', 'fix(sh): remove M2 text']);
    const removalCommit2 = await git(repoDir, ['rev-parse', 'HEAD']);

    const rem2Res = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRemovalPublished(m2Draft.id),
        headers: admin.headers,
        payload: { commit: removalCommit2 },
      },
      removalPublishedResponseSchema,
    );
    expect(rem2Res).toEqual({ ok: true, visible: false });

    // retirePatches on an older commit (removalCommit1) does NOT retire M2 (synced_commit = removalCommit2)
    await retirePatches(ctx, removalCommit1);
    const [m2PatchBefore] = await ctx.db.query<{ status: string; synced_commit: string | null }>(
      'SELECT status, synced_commit FROM knowledge_patches WHERE submission_id = $1',
      [m2Draft.id],
    );
    expect(m2PatchBefore).toEqual({ status: 'active', synced_commit: removalCommit2 });

    // Update index to removalCommit2, reload, and retirePatches(ctx, removalCommit2) -> retires M2 AND rebuilds waiting W1!
    await writeIndexForRepo(repoDir, indexPath, removalCommit2);
    await ctx.assistant.reloadIndexIfChanged();
    await retirePatches(ctx, removalCommit2);

    const [m2PatchAfter] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM knowledge_patches WHERE submission_id = $1',
      [m2Draft.id],
    );
    expect(m2PatchAfter.status).toBe('retired');

    const visibleAgain = await legacyChat('请问宿舍 WaitingSurvivorToken 饮水设备');
    expect(visibleAgain.answer).toContain('WaitingSurvivorToken');
    expect(visibleAgain.answer).not.toContain('DeltaMerged2');

    // Finally test /admin/git-sync/:id and /admin/git-sync/:id/resolve on a base_conflict job
    const [w1JobRow] = await ctx.db.query<{ id: string }>(
      'SELECT id FROM git_sync_jobs WHERE submission_id = $1',
      [w1Draft.id],
    );
    await ctx.db.query(
      "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'base_conflict' WHERE id = $1",
      [w1JobRow.id],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'failed_terminal' WHERE id = $1", [
      w1Draft.id,
    ]);

    const syncJobDetail = await apiSuccess(
      { method: 'GET', url: ROUTES.adminGitSyncJob(w1JobRow.id), headers: reviewer.headers },
      gitSyncDetailResponseSchema,
    );
    expect(syncJobDetail.conflict).not.toBeNull();

    const resolvedJob = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminGitSyncResolve(w1JobRow.id),
        headers: reviewer.headers,
        payload: {
          resolvedQuote: '直饮水机',
          resolvedReplacement: '智能温热直饮水机 ResolvedOverlayToken',
        },
      },
      gitSyncJobResponseSchema,
    );
    expect(resolvedJob.job.status).toBe('pending');

    const resolvedChat = await legacyChat('请问宿舍 ResolvedOverlayToken 饮水机');
    expect(resolvedChat.answer).toContain('ResolvedOverlayToken');
  });

  it('preserves multiline newlines in review comments, request-changes, and reject notes across API and notifications', async () => {
    const mlStudent = await testUser(ctx, 'student');
    const draft = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissions,
        headers: { ...mlStudent.headers, 'idempotency-key': idem('ml-create') },
        payload: {
          creditMode: 'public',
          payload: {
            type: 'faq_guide',
            kind: 'faq',
            target: '/start/faq',
            question: '多行审核意见换行保留测试问题',
            answer:
              '这是一条用于验证多行审核意见、内部备注和站内通知完整保留换行符的测试问答正文内容。',
            sourceType: 'experience',
          },
        },
      },
      submissionResponseSchema,
      201,
    );

    const submitted = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(draft.id),
        headers: { ...mlStudent.headers, 'idempotency-key': idem('ml-submit') },
        payload: {
          lockVersion: draft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );

    const multilineInternal = '内部核验记录：\n1. 已核对来源页面\n2. 需请作者补充操作步骤';
    const commentRes = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionComments(draft.id),
        headers: reviewer.headers,
        payload: {
          revisionNo: submitted.currentRevisionNo,
          internalNote: multilineInternal,
        },
      },
      reviewCommentResponseSchema,
      201,
    );
    expect(commentRes.review.internalNote).toBe(multilineInternal);

    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );

    const multilineFeedback =
      '请按以下两点补充修改：\n1. 补充具体报错信息与排查步骤\n2. 移除失效外部链接\n\n修改后可直接重新提交。';
    const reqChanges = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionRequestChanges(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('ml-req-changes') },
        payload: {
          revisionNo: submitted.currentRevisionNo,
          noteToAuthor: multilineFeedback,
        },
      },
      reviewDecisionResponseSchema,
    );
    expect(reqChanges.submission.status).toBe('changes_requested');

    const adminDetail = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.adminSubmission(draft.id),
        headers: reviewer.headers,
      },
      adminSubmissionResponseSchema,
    );
    expect(
      adminDetail.history.find((entry) => entry.action === 'request_changes')?.noteToAuthor,
    ).toBe(multilineFeedback);

    const authorDetail = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.submission(draft.id),
        headers: mlStudent.headers,
      },
      submissionResponseSchema,
    );
    expect(authorDetail.latestReview?.noteToAuthor).toBe(multilineFeedback);

    const notifs = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.meNotifications,
        headers: mlStudent.headers,
      },
      notificationsResponseSchema,
    );
    const matchedNotif = notifs.items.find(
      (item) =>
        item.kind === 'submission.changes_requested' && item.payload.submissionId === draft.id,
    );
    expect(matchedNotif?.payload.noteToAuthor).toBe(multilineFeedback);

    // Resubmit and reject with multiline note -> verify newline preservation on reject as well
    const resubmitted = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.submissionSubmit(draft.id),
        headers: { ...mlStudent.headers, 'idempotency-key': idem('ml-resubmit') },
        payload: {
          lockVersion: authorDetail.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
      submissionResponseSchema,
    );
    await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(draft.id),
        headers: reviewer.headers,
        payload: {},
      },
      claimResponseSchema,
    );
    const multilineReject = '不予收录原因：\n- 与现有条目高度重复\n- 缺少公开来源依据';
    const rejected = await apiSuccess(
      {
        method: 'POST',
        url: ROUTES.adminSubmissionReject(draft.id),
        headers: { ...reviewer.headers, 'idempotency-key': idem('ml-reject') },
        payload: {
          revisionNo: resubmitted.currentRevisionNo,
          noteToAuthor: multilineReject,
        },
      },
      reviewDecisionResponseSchema,
    );
    expect(rejected.submission.status).toBe('rejected');

    const authorAfterReject = await apiSuccess(
      {
        method: 'GET',
        url: ROUTES.submission(draft.id),
        headers: mlStudent.headers,
      },
      submissionResponseSchema,
    );
    expect(authorAfterReject.latestReview?.noteToAuthor).toBe(multilineReject);
  });
});
