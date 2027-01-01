import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  ROUTES,
  approveResponseSchema,
  claimResponseSchema,
  deleteIdentityResponseSchema,
  emailLoginResponseSchema,
  emailRequestResponseSchema,
  errorEnvelopeSchema,
  mergeResponseSchema,
  oauthReturnQuerySchema,
  oauthStartResponseSchema,
  submissionResponseSchema,
} from '@scswiki/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databaseUrl = process.env.SCS_TEST_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error(
    'SCS_TEST_DATABASE_URL is required for Gate G6 PostgreSQL concurrency tests (must fail instead of skipping).',
  );
}

const sentMails: Array<{ to: string; subject: string; text: string }> = [];

type OauthMockHandler = (
  url: string,
  init: { method?: string; body?: unknown; headers?: unknown; proxy?: string },
) => Promise<unknown>;

let currentOauthHandler: OauthMockHandler | null = null;

vi.mock('../../src/lib/mailer', () => ({
  sendMail: vi.fn(async (_env: unknown, mail: { to: string; subject: string; text: string }) => {
    sentMails.push(mail);
  }),
  afterResponse: vi.fn(
    (_reply: unknown, _env: unknown, mail: { to: string; subject: string; text: string }) => {
      sentMails.push(mail);
    },
  ),
}));

vi.mock('../../src/integrations/oauth-http', async () => {
  const actual = await vi.importActual<typeof import('../../src/integrations/oauth-http')>(
    '../../src/integrations/oauth-http',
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

import { buildApp } from '../../src/app';
import { createContext, type Context } from '../../src/context';
import { createDatabase, migrate, type Database } from '../../src/db/client';
import { PREAUTH, SESSION, TICKET } from '../../src/http/session';
import { runMaintainerReviewAlert } from '../../src/jobs/qq-notify';
import { claimJobs } from '../../src/jobs/runner';
import { sha256 } from '../../src/lib/hmac';
import { testEnv, testUser } from '../fixtures/app';

const execFileAsync = promisify(execFile);

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, timeout: 10000 });
  return stdout.trim();
}

const raceFaqDoc = `---
title: 新生常见问题
description: 并发测试专用的新生常见疑问页面。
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

## 1. 报到与注册事项

- 条目一：原始文本锚点 QuoteRace1A 待修正。
- 条目二：原始文本锚点 QuoteRace1B 待修正。
- 条目三：原始文本锚点 QuoteRace2InReview 待修正。
- 条目四：原始文本锚点 QuoteRace2Sub0 待修正。
- 条目五：原始文本锚点 QuoteRace2Sub1 待修正。
- 条目六：原始文本锚点 QuoteRace2Sub2 待修正。
- 条目七：原始文本锚点 QuoteRace2Sub3 待修正。
- 条目八：原始文本锚点 QuoteRace2Sub4 待修正。
- 条目九：原始文本锚点 QuoteRace3StudentMerge 待修正。
- 条目十：原始文本锚点 QuoteRace3SelfSub 待修正。
- 条目十一：原始文本锚点 QuoteRace3SelfClaimed 待修正。
- 条目十二：原始文本锚点 QuoteRace4Claim 待修正。
- 条目十三：原始文本锚点 QuoteRace9Notify 待修正。
`;

describe('Gate G6 — Real PostgreSQL 17 Concurrency & Locking Races', () => {
  let tempDir: string;
  let repoDir: string;
  let indexPath: string;
  let baseCommit: string;
  let baseSha256: string;
  let db: Database;
  let ctx: Context;
  let app: Awaited<ReturnType<typeof buildApp>>;

  function idem(prefix = 'g6') {
    return `${prefix}-${randomUUID()}`;
  }

  async function createSubmittedQuickFix(
    author: Awaited<ReturnType<typeof testUser>>,
    quoteToken: string,
  ): Promise<string> {
    const createRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissions,
      headers: { ...author.headers, 'idempotency-key': idem('create') },
      payload: {
        creditMode: 'public',
        payload: {
          type: 'quick_fix',
          pagePath: '/start/faq',
          issue: 'typo',
          baseCommit,
          baseSha256,
          quote: quoteToken,
          replacement: `${quoteToken}_已核准更新`,
          comment: `并发测试修订锚点 ${quoteToken}`,
        },
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const created = submissionResponseSchema.parse(createRes.json());

    const submitRes = await app.inject({
      method: 'POST',
      url: ROUTES.submissionSubmit(created.id),
      headers: { ...author.headers, 'idempotency-key': idem('submit') },
      payload: {
        lockVersion: created.lockVersion,
        confirmPrivacy: true,
        confirmLicense: true,
      },
    });
    expect(submitRes.statusCode, submitRes.body).toBe(200);
    return created.id;
  }

  async function claimAsReviewer(
    submissionId: string,
    reviewer: Awaited<ReturnType<typeof testUser>>,
  ) {
    const res = await app.inject({
      method: 'POST',
      url: ROUTES.adminSubmissionClaim(submissionId),
      headers: reviewer.headers,
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    claimResponseSchema.parse(res.json());
  }

  async function issueMergeTicketForTest(sourceUserId: string, targetUserId: string) {
    const providerSubject = `gh-${randomUUID()}`;
    await db.query(
      `INSERT INTO user_identities(user_id, provider, provider_subject, display_name)
       VALUES ($1, 'github', $2, 'merge-race-octo')`,
      [sourceUserId, providerSubject],
    );
    const preauthRaw = randomBytes(32).toString('base64url');
    const ticketRaw = randomBytes(32).toString('base64url');
    await db.query(
      `INSERT INTO identity_tickets(
         kind, ticket_hash, binding_hash, provider, provider_subject,
         email_verified, display_name, source_user_id, target_user_id, expires_at
       ) VALUES (
         'merge', $1, $2, 'github', $3,
         false, 'merge-race-octo', $4, $5, now() + interval '10 minutes'
       )`,
      [sha256(ticketRaw), sha256(preauthRaw), providerSubject, sourceUserId, targetUserId],
    );
    return { preauthRaw, ticketRaw };
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-pg-g6-'));
    repoDir = join(tempDir, 'content-repo');
    indexPath = join(tempDir, 'scswiki-rag-index.json');

    for (const dir of [
      join(repoDir, 'docs/start'),
      join(repoDir, 'docs/.vitepress/data'),
      join(repoDir, 'packages/shared/src/data'),
    ]) {
      await mkdir(dir, { recursive: true });
    }

    await writeFile(join(repoDir, 'docs/start/faq.md'), raceFaqDoc);
    baseSha256 = sha256Hex(raceFaqDoc);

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

    await git(repoDir, ['init', '-b', 'main']);
    await git(repoDir, ['config', 'user.name', 'SCSWiki PG G6']);
    await git(repoDir, ['config', 'user.email', 'g6@scswiki.local']);
    await git(repoDir, ['add', '.']);
    await git(repoDir, ['commit', '-m', 'chore: g6 baseline']);
    baseCommit = await git(repoDir, ['rev-parse', 'HEAD']);

    await writeFile(
      indexPath,
      JSON.stringify({
        version: 1,
        createdAt: new Date().toISOString(),
        gitCommit: baseCommit,
        embeddingDimensions: 4,
        embeddingModel: 'test-embed',
        chunkCount: 0,
        chunks: [],
      }),
    );

    db = createDatabase(databaseUrl);
    await migrate(db);

    const env = testEnv({
      SCS_DATABASE_URL: databaseUrl,
      SCS_CONTENT_REPO_DIR: repoDir,
      SCS_ASSISTANT_INDEX_PATH: indexPath,
      SCS_ASSISTANT_EMBEDDING_MODEL: 'test-embed',
      SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
      SCS_SMTP_URL: 'smtp://127.0.0.1:2525',
      SCS_MAIL_FROM: 'SCSWiki <noreply@scswiki.com>',
      SCS_GITHUB_OAUTH_CLIENT_ID: 'g6-gh-client',
      SCS_GITHUB_OAUTH_CLIENT_SECRET: 'g6-gh-secret',
    });

    ctx = await createContext({
      env,
      db,
      assistantOptions: {
        indexPath,
        embeddingModel: 'test-embed',
        embeddingDimensions: 4,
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
  }, 45000);

  beforeEach(() => {
    sentMails.length = 0;
    currentOauthHandler = null;
  });

  afterAll(async () => {
    await app?.close();
    await db?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('Race 1a: 20 parallel POST /admin/submissions/:id/approve with distinct idempotency keys write exactly 1 award row', async () => {
    const author = await testUser(ctx, 'student');
    const reviewer = await testUser(ctx, 'reviewer');
    const subId = await createSubmittedQuickFix(author, 'QuoteRace1A');
    await claimAsReviewer(subId, reviewer);

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionApprove(subId),
          headers: { ...reviewer.headers, 'idempotency-key': idem(`r1a-${i}`) },
          payload: {
            revisionNo: 1,
            points: 5,
            pointReason: 'quick_fix',
          },
        }),
      ),
    );

    const okResponses = responses.filter((r) => r.statusCode === 200);
    const conflictResponses = responses.filter((r) => r.statusCode === 409);

    expect(okResponses).toHaveLength(1);
    expect(conflictResponses).toHaveLength(19);
    approveResponseSchema.parse(okResponses[0].json());
    for (const conflict of conflictResponses) {
      const code = errorEnvelopeSchema.parse(conflict.json()).error.code;
      expect(['already_decided', 'claim_lost']).toContain(code);
    }

    const [{ awards }] = await db.query<{ awards: number }>(
      "SELECT count(*)::int AS awards FROM contribution_ledger WHERE submission_id = $1 AND kind = 'award'",
      [subId],
    );
    expect(awards).toBe(1);
  });

  it('Race 1b: 20 parallel POST /admin/submissions/:id/approve with the SAME idempotency key replay cleanly and write 1 award row', async () => {
    const author = await testUser(ctx, 'student');
    const reviewer = await testUser(ctx, 'reviewer');
    const subId = await createSubmittedQuickFix(author, 'QuoteRace1B');
    await claimAsReviewer(subId, reviewer);

    const sharedKey = idem('r1b-shared');
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionApprove(subId),
          headers: { ...reviewer.headers, 'idempotency-key': sharedKey },
          payload: {
            revisionNo: 1,
            points: 5,
            pointReason: 'quick_fix',
          },
        }),
      ),
    );

    // Zero 5xx errors; every 200 shares the single ledgerEntryId, and any lock-waiter gets 409 request_in_progress
    for (const res of responses) {
      expect([200, 409]).toContain(res.statusCode);
      if (res.statusCode === 409) {
        expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe('request_in_progress');
      }
    }
    const okParsed = responses
      .filter((r) => r.statusCode === 200)
      .map((r) => approveResponseSchema.parse(r.json()));
    expect(okParsed.length).toBeGreaterThanOrEqual(1);
    const uniqueLedgerIds = new Set(okParsed.map((p) => p.ledgerEntryId));
    expect(uniqueLedgerIds.size).toBe(1);

    const [{ awards }] = await db.query<{ awards: number }>(
      "SELECT count(*)::int AS awards FROM contribution_ledger WHERE submission_id = $1 AND kind = 'award'",
      [subId],
    );
    expect(awards).toBe(1);
  });

  it('Race 2: parallel approve vs author withdraw serializes cleanly without inconsistent state or orphan awards', async () => {
    // 2a: Direct race when already claimed (in_review): approve vs withdraw
    const authorA = await testUser(ctx, 'student');
    const reviewerA = await testUser(ctx, 'reviewer');
    const subInReview = await createSubmittedQuickFix(authorA, 'QuoteRace2InReview');
    await claimAsReviewer(subInReview, reviewerA);

    const [approveRes, withdrawRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(subInReview),
        headers: { ...reviewerA.headers, 'idempotency-key': idem('r2-inrev-app') },
        payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
      }),
      app.inject({
        method: 'POST',
        url: ROUTES.submissionWithdraw(subInReview),
        headers: authorA.headers,
        payload: {},
      }),
    ]);
    expect(approveRes.statusCode, approveRes.body).toBe(200);
    expect(withdrawRes.statusCode, withdrawRes.body).toBe(409);
    expect(errorEnvelopeSchema.parse(withdrawRes.json()).error.code).toBe('invalid_state');

    const [{ awardsInRev }] = await db.query<{ awardsInRev: number }>(
      'SELECT count(*)::int AS "awardsInRev" FROM contribution_ledger WHERE submission_id = $1 AND kind = \'award\'',
      [subInReview],
    );
    expect(awardsInRev).toBe(1);

    // 2b: True 50/50 race from 'submitted': reviewer (claim -> approve) vs author (withdraw) across 5 submissions
    for (let trial = 0; trial < 5; trial++) {
      const trialAuthor = await testUser(ctx, 'student');
      const trialReviewer = await testUser(ctx, 'reviewer');
      const subId = await createSubmittedQuickFix(trialAuthor, `QuoteRace2Sub${trial}`);

      const [reviewerOutcome, authorWithdraw] = await Promise.all([
        (async () => {
          const claim = await app.inject({
            method: 'POST',
            url: ROUTES.adminSubmissionClaim(subId),
            headers: trialReviewer.headers,
            payload: {},
          });
          if (claim.statusCode !== 200) return claim;
          return app.inject({
            method: 'POST',
            url: ROUTES.adminSubmissionApprove(subId),
            headers: { ...trialReviewer.headers, 'idempotency-key': idem(`r2-trial-${trial}`) },
            payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
          });
        })(),
        app.inject({
          method: 'POST',
          url: ROUTES.submissionWithdraw(subId),
          headers: trialAuthor.headers,
          payload: {},
        }),
      ]);

      const [finalSub] = await db.query<{ status: string }>(
        'SELECT status FROM submissions WHERE id = $1',
        [subId],
      );
      const [{ awardCount }] = await db.query<{ awardCount: number }>(
        'SELECT count(*)::int AS "awardCount" FROM contribution_ledger WHERE submission_id = $1 AND kind = \'award\'',
        [subId],
      );

      if (finalSub.status === 'approved') {
        expect(reviewerOutcome.statusCode).toBe(200);
        expect(authorWithdraw.statusCode).toBe(409);
        expect(awardCount).toBe(1);
      } else {
        expect(finalSub.status).toBe('withdrawn');
        expect(authorWithdraw.statusCode).toBe(200);
        expect(reviewerOutcome.statusCode).toBe(409);
        expect(awardCount).toBe(0);
      }
    }
  });

  it('Race 3: parallel approve vs account merge rolls up points cleanly and blocks self-award when author merges with reviewer', async () => {
    // 3a: Author merges into another Student survivor concurrently with Reviewer approving Author's submission
    const author = await testUser(ctx, 'student');
    const survivor = await testUser(ctx, 'student');
    const reviewer = await testUser(ctx, 'reviewer');

    const subId = await createSubmittedQuickFix(author, 'QuoteRace3StudentMerge');
    await claimAsReviewer(subId, reviewer);
    const ticketA = await issueMergeTicketForTest(author.id, survivor.id);

    const [approveRes, mergeRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(subId),
        headers: { ...reviewer.headers, 'idempotency-key': idem('r3a-approve') },
        payload: { revisionNo: 1, points: 8, pointReason: 'quick_fix' },
      }),
      app.inject({
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...survivor.headers,
          cookie: `${survivor.headers.cookie}; ${PREAUTH}=${ticketA.preauthRaw}; ${TICKET}=${ticketA.ticketRaw}`,
          'idempotency-key': idem('r3a-merge'),
        },
        payload: { confirm: true },
      }),
    ]);

    expect(approveRes.statusCode, approveRes.body).toBe(200);
    expect(mergeRes.statusCode, mergeRes.body).toBe(200);
    approveResponseSchema.parse(approveRes.json());
    mergeResponseSchema.parse(mergeRes.json());

    const [{ awards3a }] = await db.query<{ awards3a: number }>(
      'SELECT count(*)::int AS "awards3a" FROM contribution_ledger WHERE submission_id = $1 AND kind = \'award\'',
      [subId],
    );
    expect(awards3a).toBe(1);

    const [{ survivorPoints }] = await db.query<{ survivorPoints: number }>(
      'SELECT coalesce(sum(points), 0)::int AS "survivorPoints" FROM contribution_entries_effective WHERE user_id = $1',
      [survivor.id],
    );
    expect(survivorPoints).toBe(8);

    // 3b: Author merging into Reviewer concurrently with Reviewer claiming/approving Author's submission -> 0 self-awards!
    const selfAuthor1 = await testUser(ctx, 'student');
    const selfReviewer1 = await testUser(ctx, 'reviewer');
    const subSelf1 = await createSubmittedQuickFix(selfAuthor1, 'QuoteRace3SelfSub');
    const ticketSelf1 = await issueMergeTicketForTest(selfAuthor1.id, selfReviewer1.id);

    const [claimApproveOut, mergeSelfOut1] = await Promise.all([
      (async () => {
        const c = await app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionClaim(subSelf1),
          headers: selfReviewer1.headers,
          payload: {},
        });
        if (c.statusCode !== 200) return c;
        return app.inject({
          method: 'POST',
          url: ROUTES.adminSubmissionApprove(subSelf1),
          headers: { ...selfReviewer1.headers, 'idempotency-key': idem('r3b-app1') },
          payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
        });
      })(),
      app.inject({
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...selfReviewer1.headers,
          cookie: `${selfReviewer1.headers.cookie}; ${PREAUTH}=${ticketSelf1.preauthRaw}; ${TICKET}=${ticketSelf1.ticketRaw}`,
          'idempotency-key': idem('r3b-merge1'),
        },
        payload: { confirm: true },
      }),
    ]);

    // Either merge won first (so claim/approve got 403 self_review_forbidden) OR claim won first (so merge got 409 merge_review_conflict)
    expect(
      (mergeSelfOut1.statusCode === 200 && claimApproveOut.statusCode === 403) ||
        (mergeSelfOut1.statusCode === 409 &&
          errorEnvelopeSchema.parse(mergeSelfOut1.json()).error.code === 'merge_review_conflict'),
    ).toBe(true);

    // Also test when already in_review (claimed by reviewer) and reviewer races approve vs merge
    const selfAuthor2 = await testUser(ctx, 'student');
    const selfReviewer2 = await testUser(ctx, 'reviewer');
    const subSelf2 = await createSubmittedQuickFix(selfAuthor2, 'QuoteRace3SelfClaimed');
    await claimAsReviewer(subSelf2, selfReviewer2);
    const ticketSelf2 = await issueMergeTicketForTest(selfAuthor2.id, selfReviewer2.id);

    const [appOut2, mergeOut2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: ROUTES.adminSubmissionApprove(subSelf2),
        headers: { ...selfReviewer2.headers, 'idempotency-key': idem('r3b-app2') },
        payload: { revisionNo: 1, points: 5, pointReason: 'quick_fix' },
      }),
      app.inject({
        method: 'POST',
        url: ROUTES.authMerge,
        headers: {
          ...selfReviewer2.headers,
          cookie: `${selfReviewer2.headers.cookie}; ${PREAUTH}=${ticketSelf2.preauthRaw}; ${TICKET}=${ticketSelf2.ticketRaw}`,
          'idempotency-key': idem('r3b-merge2'),
        },
        payload: { confirm: true },
      }),
    ]);
    expect(appOut2.statusCode).toBe(200);
    expect(mergeOut2.statusCode).toBe(409);
    expect(errorEnvelopeSchema.parse(mergeOut2.json()).error.code).toBe('merge_review_conflict');

    // Global invariant: ZERO self-awards exist anywhere in contribution_ledger!
    const [{ selfAwards }] = await db.query<{ selfAwards: number }>(
      `SELECT count(*)::int AS "selfAwards"
       FROM contribution_ledger
       WHERE reviewer_id IS NOT NULL
         AND scs_effective_user(user_id) = scs_effective_user(reviewer_id)`,
    );
    expect(selfAwards).toBe(0);
  });

  it('Race 4: 2 reviewers racing POST /admin/submissions/:id/claim -> 1 gets 200, 1 gets 409 already_claimed', async () => {
    const author = await testUser(ctx, 'student');
    const reviewer1 = await testUser(ctx, 'reviewer');
    const reviewer2 = await testUser(ctx, 'reviewer');
    const subId = await createSubmittedQuickFix(author, 'QuoteRace4Claim');

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(subId),
        headers: reviewer1.headers,
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: ROUTES.adminSubmissionClaim(subId),
        headers: reviewer2.headers,
        payload: {},
      }),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winnerRes = res1.statusCode === 200 ? res1 : res2;
    const loserRes = res1.statusCode === 409 ? res1 : res2;
    claimResponseSchema.parse(winnerRes.json());
    expect(errorEnvelopeSchema.parse(loserRes.json()).error.code).toBe('already_claimed');
  });

  it('Race 5: 50 parallel wrong OTP guesses on POST /auth/email/verify cap attempts at 5, lock challenge & create 0 sessions', async () => {
    const email = `race5-otp-${randomUUID().slice(0, 8)}@stu.cwnu.edu.cn`;
    const reqRes = await app.inject({
      method: 'POST',
      url: ROUTES.authEmailRequest,
      headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': '198.51.199.1' },
      payload: { purpose: 'login', email },
    });
    expect(reqRes.statusCode).toBe(202);
    const { challengeId } = emailRequestResponseSchema.parse(reqRes.json());
    const preauthVal = reqRes.cookies.find((c) => c.name === PREAUTH)!.value;
    const realCode = sentMails.find((m) => m.to === email)!.text.match(/验证码是 (\d{6})/)![1];

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) => {
        const candidate = String(((i + 1) * 137) % 1_000_000).padStart(6, '0');
        const wrongCode =
          candidate === realCode ? (realCode === '999999' ? '000000' : '999999') : candidate;
        return app.inject({
          method: 'POST',
          url: ROUTES.authEmailVerify,
          headers: {
            origin: ctx.env.siteOrigin,
            cookie: `${PREAUTH}=${preauthVal}`,
            'x-forwarded-for': `198.51.200.${i + 1}`,
          },
          payload: { challengeId, code: wrongCode },
        });
      }),
    );

    for (const res of responses) {
      expect(res.statusCode).toBe(400);
      expect(errorEnvelopeSchema.parse(res.json()).error.code).toBe('otp_invalid');
    }

    const [otpRow] = await db.query<{ attempts: number; status: string }>(
      'SELECT attempts::int, status FROM email_otps WHERE id = $1',
      [challengeId],
    );
    expect(otpRow).toEqual({ attempts: 5, status: 'locked' });

    const [{ sessionCount }] = await db.query<{ sessionCount: number }>(
      `SELECT count(*)::int AS "sessionCount"
       FROM sessions s
       JOIN user_identities i ON i.user_id = s.user_id
       WHERE i.email_normalized = $1`,
      [email],
    );
    expect(sessionCount).toBe(0);

    // Even the real code now fails because the challenge is locked
    const afterLockRes = await app.inject({
      method: 'POST',
      url: ROUTES.authEmailVerify,
      headers: {
        origin: ctx.env.siteOrigin,
        cookie: `${PREAUTH}=${preauthVal}`,
        'x-forwarded-for': '198.51.200.99',
      },
      payload: { challengeId, code: realCode },
    });
    expect(afterLockRes.statusCode).toBe(400);
  });

  it('Race 6: 2 parallel DELETE /auth/identities/:id on last 2 identities -> 1 succeeds (200), 1 fails (409 last_identity), 1 remains', async () => {
    const user = await testUser(ctx, 'student');
    const [emailIdRow] = await db.query<{ id: string }>(
      `INSERT INTO user_identities(user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', $2, $2, now()) RETURNING id`,
      [user.id, `race6-${randomUUID().slice(0, 8)}@stu.cwnu.edu.cn`],
    );
    const [ghIdRow] = await db.query<{ id: string }>(
      `INSERT INTO user_identities(user_id, provider, provider_subject, display_name)
       VALUES ($1, 'github', $2, 'race6-octo') RETURNING id`,
      [user.id, `gh6-${randomUUID().slice(0, 8)}`],
    );

    const [del1, del2] = await Promise.all([
      app.inject({
        method: 'DELETE',
        url: ROUTES.authIdentity(emailIdRow.id),
        headers: user.headers,
      }),
      app.inject({
        method: 'DELETE',
        url: ROUTES.authIdentity(ghIdRow.id),
        headers: user.headers,
      }),
    ]);

    const statuses = [del1.statusCode, del2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const okRes = del1.statusCode === 200 ? del1 : del2;
    const errRes = del1.statusCode === 409 ? del1 : del2;
    deleteIdentityResponseSchema.parse(okRes.json());
    expect(errorEnvelopeSchema.parse(errRes.json()).error.code).toBe('last_identity');

    const [{ remaining }] = await db.query<{ remaining: number }>(
      'SELECT count(*)::int AS remaining FROM user_identities WHERE user_id = $1',
      [user.id],
    );
    expect(remaining).toBe(1);
  });

  it('Race 7: 2 parallel first logins with the same verified email create 1 users row via pg_advisory_xact_lock, never 2', async () => {
    const sharedEmail = `race7-first-${randomUUID().slice(0, 8)}@gmail.com`;

    // Prepare Browser 1: pending Email OTP challenge for sharedEmail
    const otpReq = await app.inject({
      method: 'POST',
      url: ROUTES.authEmailRequest,
      headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': '198.51.210.1' },
      payload: { purpose: 'login', email: sharedEmail },
    });
    expect(otpReq.statusCode).toBe(202);
    const { challengeId } = emailRequestResponseSchema.parse(otpReq.json());
    const otpPreauth = otpReq.cookies.find((c) => c.name === PREAUTH)!.value;
    const otpCode = sentMails.find((m) => m.to === sharedEmail)!.text.match(/验证码是 (\d{6})/)![1];

    // Prepare Browser 2: OAuth GitHub login state whose primary verified email is ALSO sharedEmail
    const oauthStart = await app.inject({
      method: 'POST',
      url: ROUTES.authOauthStart('github'),
      headers: { origin: ctx.env.siteOrigin, 'x-forwarded-for': '198.51.210.2' },
      payload: { intent: 'login', returnTo: '/account/' },
    });
    expect(oauthStart.statusCode).toBe(200);
    const { authorizeUrl } = oauthStartResponseSchema.parse(oauthStart.json());
    const state = new URL(authorizeUrl).searchParams.get('state')!;
    const oauthPreauth = oauthStart.cookies.find((c) => c.name === PREAUTH)!.value;

    const ghId = Math.floor(Math.random() * 900_000_000) + 10_000_000;
    currentOauthHandler = async (url) => {
      if (url === 'https://github.com/login/oauth/access_token') {
        return { access_token: 'gho_race7_token' };
      }
      if (url === 'https://api.github.com/user') {
        return { id: ghId, login: 'race7-octo' };
      }
      if (url.startsWith('https://api.github.com/user/emails')) {
        return [{ email: sharedEmail, primary: true, verified: true }];
      }
      throw new Error(`Unexpected OAuth URL: ${url}`);
    };

    // Fire BOTH first logins concurrently against real PostgreSQL!
    const [otpVerifyRes, oauthCbRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: ROUTES.authEmailVerify,
        headers: {
          origin: ctx.env.siteOrigin,
          cookie: `${PREAUTH}=${otpPreauth}`,
          'x-forwarded-for': '198.51.210.1',
        },
        payload: { challengeId, code: otpCode },
      }),
      app.inject({
        method: 'GET',
        url: `${ROUTES.authOauthCallback('github')}?state=${encodeURIComponent(state)}&code=gh_race7`,
        headers: {
          cookie: `${PREAUTH}=${oauthPreauth}`,
          'x-forwarded-for': '198.51.210.2',
        },
      }),
    ]);

    expect(otpVerifyRes.statusCode, otpVerifyRes.body).toBe(200);
    const otpSession = emailLoginResponseSchema.parse(otpVerifyRes.json());
    expect(oauthCbRes.statusCode).toBe(302);
    const returnQuery = oauthReturnQuerySchema.parse(
      Object.fromEntries(new URL(oauthCbRes.headers.location as string).searchParams.entries()),
    );
    expect(returnQuery.status).toBe('ok');
    expect(oauthCbRes.cookies.find((c) => c.name === SESSION)?.value).toBeTruthy();

    // Exactly ONE users row owns both the 'email' and 'github' identities!
    const [counts] = await db.query<{ users_count: number; identities_count: number }>(
      `SELECT count(DISTINCT user_id)::int AS users_count,
              count(*)::int AS identities_count
       FROM user_identities
       WHERE email_normalized = $1`,
      [sharedEmail],
    );
    expect(counts).toEqual({ users_count: 1, identities_count: 2 });
    expect(otpSession.user.id).toBeTruthy();
  });

  it('Race 8: 2 parallel workers calling claimJobs(db, w1) and claimJobs(db, w2) over 8 pending outbox_jobs claim disjoint job IDs via FOR UPDATE SKIP LOCKED', async () => {
    await db.query('DELETE FROM outbox_jobs');

    const insertedIds: string[] = [];
    for (let i = 0; i < 8; i++) {
      const id = randomUUID();
      insertedIds.push(id);
      await db.query(
        `INSERT INTO outbox_jobs(id, topic, dedupe_key, payload, status, next_attempt_at)
         VALUES ($1, 'knowledge.embed', $2, $3::jsonb, 'pending', now())`,
        [id, `race8:embed:${i}:${id}`, JSON.stringify({ patchId: randomUUID() })],
      );
    }

    const [w1Claimed, w2Claimed] = await Promise.all([claimJobs(db, 'w1'), claimJobs(db, 'w2')]);

    const w1Ids = w1Claimed.map((j) => j.id);
    const w2Ids = w2Claimed.map((j) => j.id);
    const overlap = w1Ids.filter((id) => w2Ids.includes(id));

    expect(overlap).toEqual([]);
    expect(w1Ids.length).toBeLessThanOrEqual(5);
    expect(w2Ids.length).toBeLessThanOrEqual(5);
    expect(w1Ids.length + w2Ids.length).toBe(8);
    expect(new Set([...w1Ids, ...w2Ids]).size).toBe(8);
    expect(w1Claimed.every((j) => j.locked_by === 'w1')).toBe(true);
    expect(w2Claimed.every((j) => j.locked_by === 'w2')).toBe(true);
  });

  it('Race 9: 4 concurrent runMaintainerReviewAlert invocations for the same (submission_id, revision_no) deliver to OneBot review group exactly once via bot_submission_deliveries atomic claim', async () => {
    const author = await testUser(ctx, 'student');
    const subId = await createSubmittedQuickFix(author, 'QuoteRace9Notify');

    const onebotGroupCalls: string[] = [];
    const origFetch = globalThis.fetch;
    const raceCtx: Context = {
      ...ctx,
      env: {
        ...ctx.env,
        onebotHttpUrl: 'http://127.0.0.1:3000',
        botReviewGroupIds: ['889900112'],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:3000/')) {
        await new Promise((r) => setTimeout(r, 25));
        onebotGroupCalls.push(String(init?.body ?? ''));
        return Response.json({ status: 'ok', retcode: 0, data: { message_id: 1 } });
      }
      return origFetch(input, init);
    });

    let outcomes: PromiseSettledResult<void>[];
    try {
      outcomes = await Promise.allSettled([
        runMaintainerReviewAlert(raceCtx, subId, 1),
        runMaintainerReviewAlert(raceCtx, subId, 1),
        runMaintainerReviewAlert(raceCtx, subId, 1),
        runMaintainerReviewAlert(raceCtx, subId, 1),
      ]);
      // Once the winner settles the row as 'sent', a subsequent invocation sees 'already_settled' and succeeds with 0 extra sends
      await runMaintainerReviewAlert(raceCtx, subId, 1);
    } finally {
      vi.restoreAllMocks();
    }

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(3);
    expect(onebotGroupCalls).toHaveLength(1);
    const [delivery] = await db.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM bot_submission_deliveries WHERE dedupe_key = $1',
      [`review:${subId}:1`],
    );
    expect(delivery).toEqual({ status: 'sent', attempts: 1 });
  });
});
