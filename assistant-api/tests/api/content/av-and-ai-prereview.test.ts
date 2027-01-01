import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  ROUTES,
  adminAiPrereviewTriggerResponseSchema,
  adminAttachmentRescanResponseSchema,
  adminSubmissionResponseSchema,
  createAttachmentResponseSchema,
  reviewDecisionResponseSchema,
  submissionResponseSchema,
} from '@scswiki/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../../src/app';
import { createContext, type Context } from '../../../src/context';
import { runAiPrereview } from '../../../src/jobs/ai-prereview';
import { claimJobs, runJob } from '../../../src/jobs/runner';
import { scan } from '../../../src/jobs/scan';
import { sha256 } from '../../../src/lib/hmac';
import type { Storage } from '../../../src/lib/storage';
import { randomToken } from '../../../src/modules/auth/repo';
import type { FetchLike } from '../../../src/model-client';
import { testEnv, testUser } from '../../fixtures/app';
import { testDatabase } from '../../fixtures/database';

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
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

describe('Layer 2 & Layer 3 API, Worker & Moderation end-to-end integration', () => {
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let memStorage: ReturnType<typeof createMemoryStorage>;
  let student: Awaited<ReturnType<typeof testUser>>;
  let reviewer: Awaited<ReturnType<typeof testUser>>;

  beforeAll(async () => {
    memStorage = createMemoryStorage();
    const db = await testDatabase();
    const env = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-integration-key',
      SCS_AV_ENGINE: 'auto',
      SCS_AV_FAIL_OPEN: 'true',
      SCS_AI_PREREVIEW_ENABLED: 'true',
      SCS_AI_PREREVIEW_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
      SCS_AI_PREREVIEW_MODEL: 'gemini-3.5-flash-lite',
      SCS_AI_PREREVIEW_API_KEY: 'gemini-integration-key',
      SCS_AI_PREREVIEW_MAX_IMAGES: '4',
    });
    ctx = await createContext({
      env,
      db,
      storage: memStorage.storage,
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
    student = await testUser(ctx, 'student');
    reviewer = await testUser(ctx, 'reviewer');
  });

  afterAll(async () => {
    await app.close();
    ctx.redis.close();
    await ctx.db.close();
  });

  it('handles VirusTotal 429 fail-open into review queue, maintainer manual rescan to 0/72 clean, and malware auto-rejection', async () => {
    // 1. Create course_material draft
    const createRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissions,
      headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        creditMode: 'public',
        payload: {
          type: 'course_material',
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '操作系统内存管理复习讲义',
          description: '包含分页与分段机制对比推导，全文已脱敏，未发现群号或手机号。',
          semester: '2026-Fall',
          files: [],
          rights: { basis: 'author', statement: '本人独立整理，同意 CC BY-SA 4.0 共享' },
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const draft = submissionResponseSchema.parse(createRes.json());

    // 2. Upload clean PDF first hitting VT 429 rate-limit -> fail-open to quarantined!
    const pdfBytes = Buffer.from('%PDF-1.4\n% OS Memory Management Notes\n%%EOF\n');
    const pdfSha = sha256Hex(pdfBytes);
    const attCreate = await app.inject({
      method: 'POST',
      url: ROUTES.attachments,
      headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        submissionId: draft.id,
        fileName: 'os-memory.pdf',
        sizeBytes: pdfBytes.length,
        mime: 'application/pdf',
        sha256: pdfSha,
      },
    });
    expect(attCreate.statusCode).toBe(201);
    const { attachment: createdAtt } = createAttachmentResponseSchema.parse(attCreate.json());
    const [attRow] = await ctx.db.query<{ quarantine_key: string }>(
      'SELECT quarantine_key FROM attachments WHERE id=$1',
      [createdAtt.id],
    );
    memStorage.putRaw(attRow!.quarantine_key, pdfBytes);

    const completeRes = await app.inject({
      method: 'POST',
      url: ROUTES.attachmentComplete(createdAtt.id),
      headers: student.headers,
      payload: {},
    });
    expect(completeRes.statusCode).toBe(202);
    // Clear queued attachment.scan outbox row and invoke scan() with mocked 429 VT response
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='attachment.scan'");

    await scan(ctx, createdAtt.id, {
      maxRetries: 0,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { code: 'QuotaExceededError' } }), { status: 429 }),
    });

    // Attachment is NOT stuck in uploaded; it degraded cleanly to quarantined with rate_limited!
    const patchRes = await app.inject({
      method: 'PATCH',
      url: ROUTES.submission(draft.id),
      headers: student.headers,
      payload: {
        lockVersion: draft.lockVersion,
        payload: {
          ...draft.payload,
          files: [{ attachmentId: createdAtt.id, title: '内存管理讲义', role: '笔记' }],
        },
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = submissionResponseSchema.parse(patchRes.json());

    // Submit succeeds and auto-enqueues submission.ai_prereview!
    const submitRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissionSubmit(draft.id),
      headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: { lockVersion: patched.lockVersion, confirmPrivacy: true, confirmLicense: true },
    });
    expect(submitRes.statusCode).toBe(200);

    // Run AI Prereview with mocked Gemini OpenAI-compatible endpoint
    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiMockFetch: FetchLike = async (_url, init) => {
      geminiBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  riskLevel: 'low',
                  summary:
                    '讲义授权明确，描述中的“未发现群号或手机号”属于合规脱敏说明而非真实隐私泄露。建议维护者人工复核 PDF 正文后通过。',
                  findings: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='submission.ai_prereview'");
    await runAiPrereview(ctx, draft.id, 1, { fetchImpl: geminiMockFetch });

    expect(geminiBodies).toHaveLength(1);
    expect(geminiBodies[0]?.model).toBe('gemini-3.5-flash-lite');
    expect(geminiBodies[0]?.reasoning_effort).toBe('minimal');
    expect(geminiBodies[0]).not.toHaveProperty('thinking');

    // Reviewer loads admin detail -> sees rate_limited warning + completed AI prereview!
    const detail1Res = await app.inject({
      method: 'GET',
      url: ROUTES.adminSubmission(draft.id),
      headers: reviewer.headers,
    });
    expect(detail1Res.statusCode).toBe(200);
    const detail1 = adminSubmissionResponseSchema.parse(detail1Res.json());
    expect(detail1.submission.attachments[0]?.scan).toMatchObject({
      av: 'rate_limited',
      engine: 'virustotal',
    });
    expect(detail1.warnings.map((w) => w.code)).toContain('av_degraded');
    expect(detail1.aiPrereview).toMatchObject({
      enabled: true,
      status: 'completed',
      revisionNo: 1,
      model: 'gemini-3.5-flash-lite',
      report: {
        riskLevel: 'low',
        findings: [],
      },
    });

    // 3. Reviewer clicks "重试扫描" (POST /admin/attachments/:id/rescan)
    // Student & anonymous & PAT token are rejected first:
    expect(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.adminAttachmentRescan(createdAtt.id),
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.adminAttachmentRescan(createdAtt.id),
          headers: student.headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    const rescanTrigger = await app.inject({
      method: 'POST',
      url: ROUTES.adminAttachmentRescan(createdAtt.id),
      headers: reviewer.headers,
      payload: {},
    });
    expect(rescanTrigger.statusCode).toBe(202);
    const rescanParsed = adminAttachmentRescanResponseSchema.parse(rescanTrigger.json());
    expect(rescanParsed.attachment.status).toBe('uploaded');
    expect(rescanParsed.attachment.scan).toBeNull();

    // Worker runs scan, hitting VirusTotal SHA-256 instant report (0/72 clean)
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='attachment.scan'");
    await scan(ctx, createdAtt.id, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: {
              attributes: {
                last_analysis_stats: {
                  malicious: 0,
                  suspicious: 0,
                  harmless: 66,
                  undetected: 6,
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    const detail2 = adminSubmissionResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: ROUTES.adminSubmission(draft.id),
          headers: reviewer.headers,
        })
      ).json(),
    );
    expect(detail2.submission.attachments[0]?.scan).toMatchObject({
      av: 'clean',
      engine: 'virustotal',
      summary: '0/72 报毒',
      totalEngines: 72,
    });
    expect(detail2.warnings.map((w) => w.code)).not.toContain('av_degraded');

    // 4. Verify malicious file is quarantined-rejected and deleted from storage
    const badDraft = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.submissions,
          headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
          payload: {
            creditMode: 'public',
            payload: { type: 'course_material', courseKey: 'computer-os' },
          },
        })
      ).json(),
    );
    const malwareBytes = Buffer.from('%PDF-1.4\n% infected test pdf\n%%EOF\n');
    const badAtt = createAttachmentResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.attachments,
          headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
          payload: {
            submissionId: badDraft.id,
            fileName: 'infected.pdf',
            sizeBytes: malwareBytes.length,
            mime: 'application/pdf',
            sha256: sha256Hex(malwareBytes),
          },
        })
      ).json(),
    ).attachment;
    const [badRow] = await ctx.db.query<{ quarantine_key: string }>(
      'SELECT quarantine_key FROM attachments WHERE id=$1',
      [badAtt.id],
    );
    memStorage.putRaw(badRow!.quarantine_key, malwareBytes);
    await app.inject({
      method: 'POST',
      url: ROUTES.attachmentComplete(badAtt.id),
      headers: student.headers,
      payload: {},
    });
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='attachment.scan'");

    await scan(ctx, badAtt.id, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: {
              attributes: {
                last_analysis_stats: {
                  malicious: 5,
                  suspicious: 0,
                  harmless: 50,
                  undetected: 17,
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    const [rejectedRow] = await ctx.db.query<{ status: string; reject_code: string }>(
      'SELECT status, reject_code FROM attachments WHERE id=$1',
      [badAtt.id],
    );
    expect(rejectedRow).toEqual({ status: 'rejected', reject_code: 'malware' });
    for (const job of await claimJobs(ctx.db, ctx.env.workerId)) {
      await runJob(ctx, job);
    }
    expect(memStorage.objects.has(badRow!.quarantine_key)).toBe(false);
  });

  it('enforces auth, cooldown, concurrency dedupe, resubmit auto-rerun, and upstream failure resilience on AI prereview', async () => {
    // Create & submit a faq_guide
    const created = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.submissions,
          headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
          payload: {
            creditMode: 'public',
            payload: {
              type: 'faq_guide',
              kind: 'faq',
              target: '/start/faq',
              question: '图书馆研讨室预约需要提前多久申请',
              answer:
                '一般可提前 1 至 3 天通过图书馆公开预约系统登记使用时间，并遵守研讨室静音与卫生规范。',
              sourceType: 'experience',
              sources: [],
            },
          },
        })
      ).json(),
    );

    const submitted1 = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.submissionSubmit(created.id),
          headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
          payload: { lockVersion: created.lockVersion, confirmPrivacy: true, confirmLicense: true },
        })
      ).json(),
    );
    expect(submitted1.currentRevisionNo).toBe(1);

    // Auth guards on POST /admin/submissions/:id/ai-prereview:
    // 1) Anonymous -> 401
    expect(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionAiPrereview(created.id),
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
    // 2) Student -> 403 forbidden
    expect(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionAiPrereview(created.id),
          headers: student.headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    // 3) Personal Access Token -> 403 token_scope_forbidden
    const pat = 'scs_pat_' + randomToken();
    await ctx.db.query(
      `INSERT INTO personal_access_tokens(user_id,name,kind,token_hash,token_prefix,scopes)
       VALUES($1,'测试','manual',$2,$3,$4)`,
      [reviewer.id, sha256(pat), pat.slice(0, 12), ['contribute:read', 'contribute:write']],
    );
    const patAttempt = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionAiPrereview(created.id),
      headers: { ...reviewer.headers, authorization: `Bearer ${pat}` },
      payload: {},
    });
    expect(patAttempt.statusCode).toBe(403);
    expect(patAttempt.json().error.code).toBe('token_scope_forbidden');

    // 4) Concurrency dedupe: row is currently 'pending' from submit -> 409 request_in_progress
    const duplicateWhilePending = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionAiPrereview(created.id),
      headers: reviewer.headers,
      payload: {},
    });
    expect(duplicateWhilePending.statusCode).toBe(409);
    expect(duplicateWhilePending.json().error.code).toBe('request_in_progress');

    // 5) Simulate upstream Gemini 503 outage -> degrades gracefully without blocking review!
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='submission.ai_prereview'");
    await runAiPrereview(ctx, created.id, 1, {
      fetchImpl: async () => new Response('Service Unavailable', { status: 503 }),
    });

    const failedDetail = adminSubmissionResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: ROUTES.adminSubmission(created.id),
          headers: reviewer.headers,
        })
      ).json(),
    );
    expect(failedDetail.aiPrereview?.status).toBe('failed');
    expect(failedDetail.aiPrereview?.error).toContain('503');

    // 6) Immediate manual rerun within 15s hits cooldown -> 429 rate_limited
    const cooldownHit = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionAiPrereview(created.id),
      headers: reviewer.headers,
      payload: {},
    });
    expect(cooldownHit.statusCode).toBe(429);
    expect(cooldownHit.json().error.code).toBe('rate_limited');

    // Age updated_at past 15s cooldown -> manual rerun succeeds with 202!
    await ctx.db.query(
      "UPDATE submission_ai_prereviews SET updated_at = now() - interval '20 seconds' WHERE submission_id = $1",
      [created.id],
    );
    const manualRerun = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionAiPrereview(created.id),
      headers: reviewer.headers,
      payload: {},
    });
    expect(manualRerun.statusCode).toBe(202);
    expect(adminAiPrereviewTriggerResponseSchema.parse(manualRerun.json()).aiPrereview.status).toBe(
      'pending',
    );

    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='submission.ai_prereview'");
    await runAiPrereview(ctx, created.id, 1, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    riskLevel: 'medium',
                    summary: '建议补充图书馆预约系统官方说明来源。',
                    findings: [
                      {
                        severity: 'medium',
                        category: 'factual_accuracy',
                        location: 'payload.answer',
                        detail: '预约提前天数规则未附公开通知链接',
                        suggestion: '请补充图书馆官网通知作为核验依据',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    // 7) Reviewer requests changes -> student resubmits revision 2 -> auto-enqueues revision 2 AI prereview!
    await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(created.id),
      headers: reviewer.headers,
      payload: {},
    });
    const reqChanges = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionRequestChanges(created.id),
      headers: { ...reviewer.headers, 'idempotency-key': `idem-${randomUUID()}` },
      payload: {
        revisionNo: 1,
        noteToAuthor: '请补充图书馆官方网站预约规则说明链接。',
      },
    });
    expect(reqChanges.statusCode).toBe(200);
    reviewDecisionResponseSchema.parse(reqChanges.json());

    const afterChanges = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: ROUTES.submission(created.id),
          headers: student.headers,
        })
      ).json(),
    );
    const editedRev2 = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'PATCH',
          url: ROUTES.submission(created.id),
          headers: student.headers,
          payload: {
            lockVersion: afterChanges.lockVersion,
            payload: {
              ...afterChanges.payload,
              sources: [{ name: '图书馆研讨室预约规定', url: 'https://lib.cwnu.edu.cn/rules' }],
            },
          },
        })
      ).json(),
    );
    const submitted2 = submissionResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: ROUTES.submissionSubmit(created.id),
          headers: { ...student.headers, 'idempotency-key': `idem-${randomUUID()}` },
          payload: {
            lockVersion: editedRev2.lockVersion,
            confirmPrivacy: true,
            confirmLicense: true,
          },
        })
      ).json(),
    );
    expect(submitted2.currentRevisionNo).toBe(2);

    // Drain outbox_jobs for revision 2
    await ctx.db.query("DELETE FROM outbox_jobs WHERE topic='submission.ai_prereview'");
    await runAiPrereview(ctx, created.id, 2, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    riskLevel: 'low',
                    summary: '第 2 版已补齐图书馆公开规则链接，初筛未发现异常。',
                    findings: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    const rev2Detail = adminSubmissionResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: ROUTES.adminSubmission(created.id),
          headers: reviewer.headers,
        })
      ).json(),
    );
    expect(rev2Detail.aiPrereview).toMatchObject({
      enabled: true,
      status: 'completed',
      revisionNo: 2,
      report: {
        riskLevel: 'low',
        summary: '第 2 版已补齐图书馆公开规则链接，初筛未发现异常。',
      },
    });

    // Both revision 1 and revision 2 prereview rows remain safely persisted in PostgreSQL
    const storedRows = await ctx.db.query<{ revision_no: number; risk_level: string }>(
      'SELECT revision_no, risk_level FROM submission_ai_prereviews WHERE submission_id = $1 ORDER BY revision_no ASC',
      [created.id],
    );
    expect(storedRows).toEqual([
      { revision_no: 1, risk_level: 'medium' },
      { revision_no: 2, risk_level: 'low' },
    ]);
  });
});
