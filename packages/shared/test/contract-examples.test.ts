import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as shared from '../src/index';
import examples from './fixtures/contract-examples.json';

// The fixture holds every JSON example of section 4, copied by a script. `line` is the line in the
// contract, `under` the endpoint, `kind` tells code blocks from examples inside a sentence or table.
type Example = (typeof examples)[number];
const by = (under: string, kind?: string) =>
  examples.filter((item) => item.under === under && (!kind || item.kind === kind));

const ok = shared.okResponseSchema;
const empty = shared.emptyRequestSchema;
// Schemas per endpoint in the order of the examples.
const expected: Record<string, z.ZodTypeAny[]> = {
  'B3.1 Rules for every endpoint': [shared.validationDetailsSchema],
  'GET /auth/session': [shared.sessionResponseSchema, shared.sessionResponseSchema],
  'GET /auth/providers': [shared.authProvidersResponseSchema],
  'POST /auth/email/request': [shared.emailRequestResponseSchema],
  'POST /auth/email/verify': [shared.emailVerifyResponseSchema],
  'PUT /auth/password': [shared.setPasswordResponseSchema],
  'DELETE /auth/password': [shared.deletePasswordResponseSchema],
  'POST /auth/oauth/:provider/start': [shared.oauthStartResponseSchema],
  'GET /auth/identities': [shared.identitiesResponseSchema],
  'DELETE /auth/identities/:id': [shared.deleteIdentityResponseSchema],
  'POST /auth/merge': [shared.mergeRequestSchema, shared.mergeResponseSchema],
  'POST /auth/logout': [shared.logoutResponseSchema],
  'GET /auth/sessions': [shared.sessionsResponseSchema],
  'DELETE /auth/sessions/:id and POST /auth/sessions/revoke-others': [
    shared.revokeSessionsResponseSchema,
  ],
  'GET /auth/git-claims': [shared.gitClaimsResponseSchema],
  'B3.3 Submissions': [shared.submissionResponseSchema],
  'POST /submissions/:id/withdraw': [empty],
  'POST /attachments': [shared.createAttachmentResponseSchema],
  'POST /attachments/:id/complete': [empty],
  'DELETE /attachments/:id': [shared.deleteAttachmentResponseSchema],
  'GET /admin/attachments/:id/download': [shared.attachmentDownloadResponseSchema],
  'GET /admin/queue': [shared.queueResponseSchema],
  'GET /admin/submissions/:id': [shared.adminSubmissionResponseSchema],
  'POST /admin/submissions/:id/claim': [empty],
  'POST /admin/submissions/:id/release': [empty, shared.releaseResponseSchema],
  'POST /admin/submissions/:id/removal-published': [shared.removalPublishedResponseSchema],
  'POST /admin/submissions/:id/takedown': [shared.takedownResponseSchema],
  Decisions: [
    shared.approveResponseSchema,
    shared.approveResponseSchema.shape.knowledge,
    shared.removalPublishedRequestSchema,
    shared.removalPublishedResponseSchema,
  ],
  'POST /admin/git-sync/:id/retry': [empty],
  'POST /admin/git-sync/run': [empty, shared.gitSyncRunResponseSchema],
  'POST /admin/jobs/:id/retry': [empty],
  'GET /leaderboard': [shared.leaderboardResponseSchema],
  'GET /users/:handle': [shared.publicProfileResponseSchema],
  'GET /me/contributions': [shared.contributionsResponseSchema],
  'DELETE /me': [shared.deleteAccountRequestSchema, shared.deleteAccountResponseSchema],
  'GET /pages/contributors': [shared.pageContributorsResponseSchema],
  'POST /me/notifications/read': [shared.readNotificationsResponseSchema],
  'POST /me/qq/bind-code': [empty, shared.createBindCodeResponseSchema],
  'DELETE /me/qq/bindings/:id': [shared.deleteQqBindingResponseSchema],
  'GET /bot/materials': Array(2).fill(shared.botMaterialsResponseSchema),
  'GET /bot/events': Array(2).fill(shared.botEventsResponseSchema),
  'GET /bot/page-lookup': Array(2).fill(shared.botPageLookupResponseSchema),
  'GET /bot/leaderboard': Array(2).fill(shared.botLeaderboardResponseSchema),
  'GET /bot/qq-binding': Array(2).fill(shared.botQqBindingResponseSchema),
  'POST /bot/qq-binding': Array(2).fill(shared.botBindResponseSchema),
  'POST /bot/qq-binding/unbind': Array(2).fill(shared.botUnbindResponseSchema),
  'POST /bot/ask': Array(2).fill(shared.botAskResponseSchema),
  'POST /bot/command': Array(2).fill(shared.botHelpResponseSchema),
  'B3.8 Bot request authentication': [shared.botCommandRequestSchema],
  'B3.9 QQ Official platform facts and adapter': [shared.qqOfficialAckSchema],
  'B3.10 Other webhooks': [ok, shared.botWebhookEventSchema],
};

// Examples inside a sentence abbreviate values. Only these stand-ins are filled in.
function fillPlaceholders(value: Record<string, unknown>) {
  const filled: Record<string, unknown> = { ...value };
  for (const key of ['authenticatedAt', 'expiresAt'])
    if (filled[key] === '…') filled[key] = '2026-12-26T08:00:00.000Z';
  if (filled.commit === '<40 hex>') filled.commit = 'a'.repeat(40);
  return filled;
}
// "`user` also carries `gitAttribution` and `badges`": said in the text, missing in the example.
function withDocumentedUserFields(item: Example) {
  const value = fillPlaceholders(item.value as Record<string, unknown>);
  if (item.under !== 'GET /auth/session' || !value.user) return value;
  return { ...value, user: { ...value.user, gitAttribution: 'alias', badges: [] } };
}

describe('JSON examples of section 4', () => {
  it('maps every example to a schema', () => {
    const count = Object.fromEntries(
      [...new Set(examples.map(({ under }) => under))].map((under) => [under, by(under).length]),
    );
    expect(count).toEqual(
      Object.fromEntries(Object.entries(expected).map(([under, list]) => [under, list.length])),
    );
  });

  const cases = Object.entries(expected).flatMap(([under, schemas]) =>
    schemas.map((schema, index) => ({ under, schema, item: by(under)[index]! })),
  );
  it.each(cases)('$under (line $item.line) parses without losing a field', ({ schema, item }) => {
    const value = withDocumentedUserFields(item);
    const result = schema.safeParse(value);
    expect(result.error?.issues ?? []).toEqual([]);
    // The bot command example leaves out a field that has a default.
    if (schema === shared.botCommandRequestSchema) expect(result.data).toMatchObject(value);
    else expect(result.data).toEqual(value);
  });

  it('misses only the two user fields in the session example', () => {
    const paths = shared.sessionResponseSchema
      .safeParse(by('GET /auth/session')[0]!.value)
      .error?.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(['user.gitAttribution', 'user.badges']);
  });

  it('requires every key of every response block', () => {
    for (const { under, schema, item } of cases.filter(({ item }) => item.kind !== 'inline')) {
      const value = withDocumentedUserFields(item);
      for (const key of Object.keys(value)) {
        const { [key]: _removed, ...rest } = value;
        expect(schema.safeParse(rest).success, `${under} without ${key}`).toBe(false);
      }
    }
  });
});

describe('bot envelopes', () => {
  const safe = examples.filter(({ kind }) => kind === 'safe');
  const standard = examples.filter(({ kind, under }) => kind === 'block' && / \/bot\//.test(under));

  it('has nine commands in both modes', () => {
    expect(safe).toHaveLength(9);
    expect(standard).toHaveLength(9);
  });
  it.each(safe)('$under passes assertQqSafe as a whole', ({ value }) =>
    expect(shared.assertQqSafe(value)).toBe(JSON.stringify(value)),
  );
  it('parses each one as an answer of POST /bot/command', () => {
    for (const { value } of [...safe, ...standard])
      expect(shared.botCommandResponseSchema.parse(value)).toEqual(value);
  });
  it('refuses a link key in a safe item instead of dropping it', () => {
    for (const { under, value } of safe) {
      const items = (value as { items: object[] }).items.map((item) => ({
        ...item,
        url: 'https://scswiki.com/',
      }));
      if (items.length === 0) continue;
      const result = shared.botCommandResponseSchema.safeParse({ ...value, items });
      expect(result.success, under).toBe(false);
    }
  });
});
