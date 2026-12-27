import { randomUUID } from 'node:crypto';
import {
  ROUTES,
  adminGitClaimDecisionRequestSchema,
  adminGitClaimDecisionResponseSchema,
  adminGitClaimsListResponseSchema,
  adminSubmissionResponseSchema,
  claimResponseSchema,
  createGitClaimResponseSchema,
  createTokenResponseSchema,
  deviceAuthorizeResponseSchema,
  deviceDenyResponseSchema,
  devicePollResponseSchema,
  deviceStartResponseSchema,
  errorEnvelopeSchema,
  leaderboardResponseSchema,
  ledgerEntryResponseSchema,
  queueResponseSchema,
  reviewDecisionResponseSchema,
  sessionResponseSchema,
  submissionResponseSchema,
  updateProfileResponseSchema,
  whoamiResponseSchema,
} from '@scswiki/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { validPayloads } from '../../../../packages/shared/test/payloads';
import { buildApp } from '../../../src/app';
import { closeContext, type Context } from '../../../src/context';
import { hmac } from '../../../src/lib/hmac';
import { testContext, testEnv, testUser } from '../../fixtures/app';

type User = Awaited<ReturnType<typeof testUser>>;
const scopes = ['contribute:read', 'contribute:write'];
const client = { name: 'scswiki', version: '0.1.0', os: 'linux' };
const consent = { confirmPrivacy: true, confirmLicense: true };
const statement = '这些提交使用的是我的旧邮箱，请核验。';
let ctx: Context;
let app: Awaited<ReturnType<typeof buildApp>>;
let admin: User;

beforeAll(async () => {
  ctx = await testContext({
    env: testEnv({
      SCS_LEGACY_CUTOFF_AT: '2026-12-26T00:00:00Z',
      SCS_REVIEW_ONLY_HANDLES: ' SCSWiki-Admin, second-chair, third-chair ',
    }),
  });
  admin = await testUser(ctx, 'admin');
  await ctx.db.query(
    "UPDATE users SET handle='scswiki-admin',is_profile_public=false,is_on_leaderboard=false WHERE id=$1",
    [admin.id],
  );
  app = await buildApp(ctx);
}, 30000);

afterAll(async () => {
  await app?.close();
  if (ctx) await closeContext(ctx);
});

async function success<T>(opts: InjectOptions, schema: z.ZodType<T>, status = 200) {
  const res = await app.inject(opts);
  expect(res.statusCode, String(opts.url) + ' ' + res.body).toBe(status);
  const data = schema.parse(res.json());
  expect(res.json()).toEqual(data);
  return data;
}

function post(url: string, payload: object, user: User): InjectOptions {
  return {
    method: 'POST',
    url,
    payload,
    headers: { ...user.headers, 'idempotency-key': randomUUID() },
  };
}

async function denied(opts: InjectOptions) {
  const res = await app.inject(opts);
  expect(res.statusCode, String(opts.url)).toBe(403);
  expect(errorEnvelopeSchema.parse(res.json()).error).toMatchObject({
    code: 'review_only_account',
    message: '该全局超级管理员账号专用于审核治理，不参与内容投稿或贡献认领。',
  });
}

describe('review-only accounts', () => {
  it('keeps the handle and both privacy flags locked while allowing private edits', async () => {
    const headers = admin.headers;
    const session = await success({ url: ROUTES.authSession, headers }, sessionResponseSchema);
    expect(session.user).toMatchObject({
      handle: 'scswiki-admin',
      role: 'admin',
      isReviewOnly: true,
    });
    const patch = (payload: object): InjectOptions => ({
      method: 'PATCH',
      url: ROUTES.meProfile,
      headers,
      payload,
    });
    for (const input of [
      { handle: 'another-name' },
      { isOnLeaderboard: true },
      { isProfilePublic: true },
    ])
      await denied(patch(input));
    const safe = {
      handle: 'scswiki-admin',
      isProfilePublic: false,
      isOnLeaderboard: false,
      bio: '审核',
    };
    const profile = await success(patch(safe), updateProfileResponseSchema);
    expect(profile.user).toMatchObject({ ...safe, isReviewOnly: true });
  });

  it.each([
    ['POST', ROUTES.submissions, { payload: validPayloads.faq }],
    ['PATCH', ROUTES.submission(randomUUID()), { lockVersion: 1, creditMode: 'anonymous' }],
    ['POST', ROUTES.submissionSubmit(randomUUID()), { lockVersion: 1, ...consent }],
    [
      'POST',
      ROUTES.attachments,
      {
        submissionId: randomUUID(),
        fileName: 'a.pdf',
        mime: 'application/pdf',
        sizeBytes: 42,
        sha256: 'a'.repeat(64),
      },
    ],
    ['POST', ROUTES.attachmentComplete(randomUUID()), {}],
    ['POST', ROUTES.authGitClaims, { gitAuthorId: randomUUID(), statement }],
    ['POST', ROUTES.authMerge, { confirm: true }],
    ['POST', ROUTES.meTokens, { name: '终端', scopes }],
    ['POST', ROUTES.accountTokens, { name: '终端', scopes }],
  ] as const)('blocks %s %s before any writes', async (method, url, payload) => {
    await denied({ ...post(url, payload, admin), method });
  });

  it('prevents device approval but still lets the reviewer deny the request', async () => {
    const { userCode, deviceCode } = await success(
      { method: 'POST', url: ROUTES.authDeviceStart, payload: { scopes, client } },
      deviceStartResponseSchema,
      201,
    );
    for (const path of [ROUTES.authDeviceAuthorize, ROUTES.authDeviceApprove])
      await denied(post(path, { userCode, scopes }, admin));
    await success(post(ROUTES.authDeviceDeny, { userCode }, admin), deviceDenyResponseSchema);
    const poll = await success(
      { method: 'POST', url: ROUTES.authDevicePoll, payload: { deviceCode } },
      devicePollResponseSchema,
    );
    expect(poll.status).toBe('denied');
    expect(
      await ctx.db.query('SELECT id FROM personal_access_tokens WHERE user_id=$1', [admin.id]),
    ).toEqual([]);
  });

  it('protects a newly designated account with old tokens, an uncollected grant and public flags', async () => {
    const user = await testUser(ctx, 'admin');
    const { token } = await success(
      post(ROUTES.accountTokens, { name: '终端', scopes }, user),
      createTokenResponseSchema,
      201,
    );
    const { userCode, deviceCode } = await success(
      { method: 'POST', url: ROUTES.authDeviceStart, payload: { scopes, client } },
      deviceStartResponseSchema,
      201,
    );
    await success(
      post(ROUTES.authDeviceApprove, { userCode, scopes }, user),
      deviceAuthorizeResponseSchema,
    );
    const headers = { authorization: 'Bearer ' + token };
    expect(
      (await success({ url: ROUTES.meWhoami, headers }, whoamiResponseSchema)).user.isReviewOnly,
    ).toBe(false);
    await ctx.db.query("UPDATE users SET handle='second-chair' WHERE id=$1", [user.id]);
    expect(
      (await success({ url: ROUTES.meWhoami, headers }, whoamiResponseSchema)).user.isReviewOnly,
    ).toBe(true);
    for (const via of ['cli', 'mcp']) {
      await denied({
        method: 'POST',
        url: ROUTES.submissions,
        headers: {
          ...headers,
          'idempotency-key': randomUUID(),
          'x-scswiki-client': via + '/0.1.0',
        },
        payload: { payload: validPayloads.faq },
      });
    }
    const poll = await success(
      { method: 'POST', url: ROUTES.authDevicePoll, payload: { deviceCode } },
      devicePollResponseSchema,
    );
    expect(poll.status).toBe('denied');
    await ctx.db.query(
      `INSERT INTO contribution_ledger(user_id,kind,delta_points,semester_key,reviewer_id,note)
       VALUES ($1,'adjustment',100,'2026-Fall',$2,'历史测试记录')`,
      [user.id, admin.id],
    );
    expect((await app.inject({ url: ROUTES.user('second-chair') })).statusCode).toBe(404);
    const board = await success(
      { url: ROUTES.leaderboard + '?scope=all' },
      leaderboardResponseSchema,
    );
    expect(board.items.some((entry) => entry.user.handle === 'second-chair')).toBe(false);
  });

  it('still lists, claims, opens and reviews another student’s submission', async () => {
    const student = await testUser(ctx);
    const draft = await success(
      post(ROUTES.submissions, { payload: validPayloads.faq }, student),
      submissionResponseSchema,
      201,
    );
    const { id, currentRevisionNo } = await success(
      post(
        ROUTES.submissionSubmit(draft.id),
        { lockVersion: draft.lockVersion, ...consent },
        student,
      ),
      submissionResponseSchema,
    );
    const headers = admin.headers;
    const queue = await success({ url: ROUTES.adminQueue, headers }, queueResponseSchema);
    expect(queue.items.find((item) => item.id === id)?.canClaim).toBe(true);
    await success(post(ROUTES.adminSubmissionClaim(id), {}, admin), claimResponseSchema);
    const detail = await success(
      { url: ROUTES.adminSubmission(id), headers },
      adminSubmissionResponseSchema,
    );
    expect(detail.claim?.isMine).toBe(true);
    const result = await success(
      post(
        ROUTES.adminSubmissionReject(id),
        { revisionNo: currentRevisionNo, noteToAuthor: '已有相同内容' },
        admin,
      ),
      reviewDecisionResponseSchema,
    );
    expect(result.submission.status).toBe('rejected');
  });
});

describe('Git claim review', () => {
  async function claim(
    user: User,
    authorName: string,
    commits: Record<string, number>,
    verifiedEmail = false,
  ) {
    const email = randomUUID() + '@example.test';
    if (verifiedEmail) {
      await ctx.db.query(
        `INSERT INTO user_identities(user_id,provider,provider_subject,email_normalized,email_verified_at)
          VALUES ($1,'email',$2,$2,now())`,
        [user.id, email],
      );
    }
    const [{ id }] = await ctx.db.query<{ id: string }>(
      `INSERT INTO git_authors(email_hmac,email_masked,author_name,commit_count,commits_by_semester,first_commit_at,last_commit_at)
       VALUES ($1,'ol***@example.test',$2,$3,$4,now(),now()) RETURNING id`,
      [
        hmac(ctx.env.piiHmacKey, email),
        authorName,
        Object.values(commits).reduce((a, b) => a + b, 0),
        JSON.stringify(commits),
      ],
    );
    return success(
      post(ROUTES.authGitClaims, { gitAuthorId: id, statement }, user),
      createGitClaimResponseSchema,
      201,
    );
  }

  const list = (status: string) =>
    success(
      { url: ROUTES.adminGitClaims, query: { status }, headers: admin.headers },
      adminGitClaimsListResponseSchema,
    );
  const decide = (id: string, decision: 'verified' | 'rejected', expectedPoints?: number) =>
    success(
      post(
        ROUTES.adminGitClaimDecision(id),
        adminGitClaimDecisionRequestSchema.parse({ decision, note: '审核记录', expectedPoints }),
        admin,
      ),
      adminGitClaimDecisionResponseSchema,
    );

  it('cannot verify an old claim after its owner becomes review-only but can reject it', async () => {
    const owner = await testUser(ctx, 'admin');
    const pending = await claim(owner, 'previous', { '2026-Spring': 3 });
    await ctx.db.query("UPDATE users SET handle='third-chair' WHERE id=$1", [owner.id]);
    await denied(post(ROUTES.adminGitClaimDecision(pending.id), { decision: 'verified' }, admin));
    expect((await decide(pending.id, 'rejected')).claim.status).toBe('rejected');
  });

  it('previews points after overlapping automatic awards and reports both decisions', async () => {
    const student = await testUser(ctx);
    const first = await claim(student, 'primary', { '2026-Fall': 14, '2026-Spring': 44 }, true);
    const second = await claim(student, 'alternate', { '2026-Fall': 1, '2026-Spring': 1 }, true);
    expect([first.awardedPoints, second.awardedPoints]).toEqual([100, 10]);
    const fall = await claim(student, 'Old', { '2026-Fall': 5 });
    const spring = await claim(student, 'old', { '2026-Spring': 2 });
    const pending = await list('pending');
    expect(pending.items.find((item) => item.id === fall.id)).toMatchObject({
      id: fall.id,
      authorName: 'Old',
      status: 'pending',
      evidence: 'admin_review',
      statement,
      emailMasked: 'ol***@example.test',
      commitCount: 5,
      commitsBySemester: { '2026-Fall': 5 },
      createdAt: fall.createdAt,
      decidedAt: null,
      decisionNote: null,
      user: { id: student.id, handle: 'u-' + student.id.slice(0, 8), displayName: '测试同学' },
      awardedPoints: 0,
      estimatedPoints: 25,
    });
    expect(pending.items.find((item) => item.id === spring.id)?.estimatedPoints).toBe(10);
    expect((await decide(fall.id, 'verified', 25)).awardedPoints).toBe(25);
    expect((await decide(spring.id, 'rejected')).awardedPoints).toBe(0);
    for (const [status, id, awardedPoints] of [
      ['verified', fall.id, 25],
      ['rejected', spring.id, 0],
    ] as const) {
      const decided = await list(status);
      expect(decided.items.every((item) => item.status === status)).toBe(true);
      expect(decided.items.find((item) => item.id === id)).toMatchObject({
        status,
        awardedPoints,
        estimatedPoints: 0,
        decisionNote: '审核记录',
        decidedAt: expect.any(String),
      });
    }
  });

  it('recalculates the remaining cap, rejects stale approvals, and excludes reversed awards', async () => {
    const student = await testUser(ctx);
    const existing = await claim(
      student,
      'history',
      {
        '2024-Fall': 10,
        '2025-Spring': 10,
        '2025-Fall': 10,
        '2026-Spring': 8,
      },
      true,
    );
    expect(existing.awardedPoints).toBe(190);
    const a = await claim(student, 'first', { '2026-Fall': 12 });
    const b = await claim(student, 'second', { '2026-Spring': 5 });
    const preview = async (id: string) =>
      (await list('pending')).items.find((item) => item.id === id)?.estimatedPoints;
    expect(await preview(a.id)).toBe(10);
    expect(await preview(b.id)).toBe(10);
    expect((await decide(a.id, 'verified', 10)).awardedPoints).toBe(10);
    const stale = await app.inject(
      post(ROUTES.adminGitClaimDecision(b.id), { decision: 'verified', expectedPoints: 10 }, admin),
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('version_conflict');
    expect(await preview(b.id)).toBe(0);
    expect((await decide(b.id, 'verified', 0)).awardedPoints).toBe(0);
    const [{ id }] = await ctx.db.query<{ id: string }>(
      "SELECT id FROM contribution_ledger WHERE git_claim_id=$1 AND semester_key='2026-Spring'",
      [existing.id],
    );
    await success(
      post(ROUTES.adminLedgerReversal(id), { note: '冲正历史积分' }, admin),
      ledgerEntryResponseSchema,
      201,
    );
    const c = await claim(student, 'third', { '2026-Fall': 12 });
    expect(await preview(c.id)).toBe(40);
    expect((await decide(c.id, 'verified', 40)).awardedPoints).toBe(40);
  });
});
