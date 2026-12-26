import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import * as shared from '../src/index';
import { uploadExtensionOf, uploadPolicy } from '../src/upload-policy';
import { commit, sha256, uuid } from './payloads';

const bot = { messageId: 'onebot:1:2', externalUserId: '10001' };
const approve = { revisionNo: 2, points: 35, pointReason: 'course_material' };
const client = { name: '群机器人', kind: 'onebot', outputMode: 'standard', scopes: ['bot:read'] };

const accepted: Array<[string, z.ZodTypeAny, unknown]> = [
  ['email login', shared.emailRequestSchema, { purpose: 'login', email: 'a@b.cn' }],
  ['step-up without email', shared.emailRequestSchema, { purpose: 'step_up' }],
  ['email code', shared.emailVerifyRequestSchema, { challengeId: uuid, code: '482913' }],
  ['password login', shared.passwordLoginRequestSchema, { email: 'a@b.cn', password: 'x' }],
  ['new password', shared.setPasswordRequestSchema, { newPassword: '十个字符以上的新密码' }],
  ['OAuth', shared.oauthStartRequestSchema, { intent: 'link', returnTo: '/account/?a=b' }],
  ['OAuth return', shared.oauthReturnQuerySchema, { status: 'error', code: 'oauth_denied' }],
  ['Git author search', shared.gitAuthorsQuerySchema, { q: '林' + 'l' }],
  ['Git claim', shared.createGitClaimRequestSchema, { gitAuthorId: uuid }],
  [
    'attachment',
    shared.createAttachmentRequestSchema,
    { submissionId: uuid, fileName: 'a.pdf', sizeBytes: 1, mime: 'application/pdf', sha256 },
  ],
  ['approve', shared.approveRequestSchema, approve],
  [
    'approve with resolution',
    shared.approveRequestSchema,
    {
      ...approve,
      resolvedBody: '正文',
      againstSha256: sha256,
      publicNames: { [uuid]: 'os-notes' },
    },
  ],
  ['reject', shared.reviewNoteRequestSchema, { revisionNo: 1, noteToAuthor: '请补充来源' }],
  ['comment', shared.reviewCommentRequestSchema, { revisionNo: 1, internalNote: '待核对' }],
  ['takedown', shared.takedownRequestSchema, { reason: '侵权投诉', reverseAward: true }],
  [
    'resolve body',
    shared.gitSyncResolveRequestSchema,
    { resolvedBody: '正文', againstSha256: sha256 },
  ],
  [
    'resolve quote',
    shared.gitSyncResolveRequestSchema,
    { resolvedQuote: '甲', resolvedReplacement: '' },
  ],
  [
    'adjustment',
    shared.ledgerAdjustmentRequestSchema,
    { userId: uuid, points: -200, note: '人工调整' },
  ],
  ['reversal', shared.ledgerReversalRequestSchema, { note: '重复计分' }],
  ['role', shared.updateUserRoleRequestSchema, { role: 'reviewer', reason: '加入审核组' }],
  ['status', shared.updateUserStatusRequestSchema, { status: 'suspended', reason: '恶意投稿' }],
  ['claim decision', shared.gitClaimDecisionRequestSchema, { decision: 'verified' }],
  ['bot client', shared.createBotClientRequestSchema, client],
  [
    'official bot client',
    shared.createBotClientRequestSchema,
    { ...client, kind: 'qq_official', outputMode: 'qq_official_safe', qqAppId: '102000000' },
  ],
  ['bot client patch', shared.updateBotClientRequestSchema, { status: 'disabled' }],
  ['bot group patch', shared.updateBotGroupRequestSchema, { askPerMinute: 0, askPerDay: 5000 }],
  ['profile', shared.updateProfileRequestSchema, { handle: 'lin-2026', bio: null }],
  ['read some', shared.readNotificationsRequestSchema, { ids: [uuid] }],
  ['read all', shared.readNotificationsRequestSchema, { all: true }],
  ['bot ask', shared.botAskRequestSchema, { ...bot, question: '什么是死锁' }],
  ['bot unbind', shared.botUnbindRequestSchema, bot],
];

const rejected: Array<[string, z.ZodTypeAny, unknown]> = [
  ['login without email', shared.emailRequestSchema, { purpose: 'login' }],
  ['a bad email', shared.emailRequestSchema, { purpose: 'login', email: 'a@' }],
  ['a five-digit code', shared.emailVerifyRequestSchema, { challengeId: uuid, code: '48291' }],
  ['a short password', shared.setPasswordRequestSchema, { newPassword: 'x'.repeat(9) }],
  ['a long password', shared.setPasswordRequestSchema, { newPassword: 'x'.repeat(129) }],
  ['an unknown return status', shared.oauthReturnQuerySchema, { status: 'maybe' }],
  ['a one-letter search', shared.gitAuthorsQuerySchema, { q: 'l' }],
  [
    'a short statement',
    shared.createGitClaimRequestSchema,
    { gitAuthorId: uuid, statement: '是我' },
  ],
  ['merge without confirmation', shared.mergeRequestSchema, { confirm: false }],
  [
    'an empty file',
    shared.createAttachmentRequestSchema,
    { submissionId: uuid, fileName: 'a.pdf', sizeBytes: 0, mime: 'application/pdf', sha256 },
  ],
  ['resolved body without hash', shared.approveRequestSchema, { ...approve, resolvedBody: '正文' }],
  ['resolved quote alone', shared.approveRequestSchema, { ...approve, resolvedQuote: '甲' }],
  [
    'a public name with a path',
    shared.approveRequestSchema,
    { ...approve, publicNames: { [uuid]: '../a' } },
  ],
  ['more than 100 points', shared.approveRequestSchema, { ...approve, points: 101 }],
  ['reject without a note', shared.reviewNoteRequestSchema, { revisionNo: 1 }],
  ['a short commit', shared.removalPublishedRequestSchema, { commit: commit.slice(0, 7) }],
  [
    'both kinds of resolution',
    shared.gitSyncResolveRequestSchema,
    { resolvedBody: '正文', againstSha256: sha256, resolvedQuote: '甲', resolvedReplacement: '乙' },
  ],
  [
    'a zero adjustment',
    shared.ledgerAdjustmentRequestSchema,
    { userId: uuid, points: 0, note: '人工调整' },
  ],
  [
    '201 points',
    shared.ledgerAdjustmentRequestSchema,
    { userId: uuid, points: 201, note: '人工调整' },
  ],
  [
    'merging by status',
    shared.updateUserStatusRequestSchema,
    { status: 'merged', reason: '合并账号' },
  ],
  [
    'an official bot in standard mode',
    shared.createBotClientRequestSchema,
    { ...client, kind: 'qq_official', qqAppId: '102000000' },
  ],
  ['a bot without scopes', shared.createBotClientRequestSchema, { ...client, scopes: [] }],
  ['a change of kind', shared.updateBotClientRequestSchema, { kind: 'custom' }],
  ['a grace period over a week', shared.rotateBotSecretRequestSchema, { graceSeconds: 604_801 }],
  ['another confirmation text', shared.deleteAccountRequestSchema, { confirm: '注销' }],
  ['51 notification ids', shared.readNotificationsRequestSchema, { ids: Array(51).fill(uuid) }],
  ['all: false', shared.readNotificationsRequestSchema, { all: false }],
  ['a handle with capitals', shared.updateProfileRequestSchema, { handle: 'Lin' }],
  ['a role in the profile', shared.updateProfileRequestSchema, { role: 'admin' }],
  ['a one-letter question', shared.botAskRequestSchema, { ...bot, question: '啊' }],
  ['a short message id', shared.botUnbindRequestSchema, { ...bot, messageId: '1234567' }],
  ['a bind code with 0', shared.botBindRequestSchema, { ...bot, code: '7KX2Q0' }],
  ['a bot call without a user', shared.botMaterialsQuerySchema, { q: '操作系统' }],
  ['six results', shared.botMaterialsQuerySchema, { ...bot, q: '操作系统', limit: '6' }],
  [
    'a forged event as plain_token',
    shared.qqOfficialValidationSchema,
    { op: 13, d: { plain_token: '{"op":0,"d":{}}', event_ts: '1798300800' } },
  ],
];

describe('request schemas', () => {
  it.each(accepted)('accept %s', (_name, schema, value) =>
    expect(schema.safeParse(value).error?.issues ?? []).toEqual([]),
  );
  it.each(rejected)('reject %s', (_name, schema, value) =>
    expect(schema.safeParse(value).success).toBe(false),
  );

  it('normalises emails and bind codes like the server compares them', () => {
    expect(shared.emailSchema.parse(' Lin.Test+a@ＥＸＡＭＰＬＥ.com ')).toBe(
      'lin.test+a@example.com',
    );
    expect(shared.botBindRequestSchema.parse({ ...bot, code: ' ７kx2qm ' }).code).toBe('7KX2QM');
    for (const char of shared.bindCodeAlphabet)
      expect(shared.bindCodeSchema.safeParse(char.repeat(6)).success).toBe(true);
    expect(new Set(shared.bindCodeAlphabet).size).toBe(31);
  });

  it('fills in the documented defaults', () => {
    expect(shared.queueQuerySchema.parse({})).toMatchObject({ limit: 20 });
    expect(shared.leaderboardQuerySchema.parse({ limit: '8' })).toEqual({
      scope: 'semester',
      limit: 8,
    });
    expect(shared.leaderboardQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(shared.rotateBotSecretRequestSchema.parse({})).toEqual({ graceSeconds: 86_400 });
    expect(
      shared.botEventsQuerySchema.parse({ externalUserId: '10001', q: '', limit: '3' }),
    ).toEqual({
      q: '',
      limit: 3,
      externalUserId: '10001',
      externalUserKind: 'qq_number',
      externalGroupId: null,
    });
  });

  it.each(['/', '/account/', '/start/faq?x=1#校历'])('returnTo accepts %s', (value) =>
    expect(shared.returnToSchema.safeParse(value).success).toBe(true),
  );
  it.each([
    '',
    'account',
    '//evil.example',
    '/\\evil.example',
    '/a\\b',
    'https://evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
  ])('returnTo rejects %j', (value) => {
    expect(shared.returnToSchema.safeParse(value).success).toBe(false);
  });
});

describe('upload policy (B3.4)', () => {
  const MiB = 1024 * 1024;
  it('has the documented limits', () => {
    const limits = Object.fromEntries(
      Object.entries(uploadPolicy.types).map(([extension, { maxBytes }]) => [
        extension,
        maxBytes / MiB,
      ]),
    );
    expect(limits).toEqual({
      ...{ pdf: 50, docx: 50, pptx: 50, xlsx: 50, zip: 100 },
      ...{ png: 10, jpg: 10, webp: 10, md: 2, txt: 2 },
    });
    expect(uploadPolicy.types.zip.maxBytes).toBe(104_857_600);
    expect(uploadPolicy).toMatchObject({
      maxFilesPerSubmission: 5,
      maxBytesPerSubmission: 150 * MiB,
      maxPresignsPerDay: 20,
      maxBytesPerDay: 300 * MiB,
    });
  });
  it('reads the last extension only', () => {
    expect(uploadExtensionOf('操作系统 笔记.PDF')).toBe('pdf');
    expect(uploadExtensionOf('a.pdf.zip')).toBe('zip');
    for (const name of ['a.pdf.exe', 'a.svg', 'a.html', '.pdf', 'pdf', 'a.', 'a.constructor'])
      expect(uploadExtensionOf(name), name).toBeNull();
  });
});
