import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { BotEnvelope } from '../src/contracts/bot';
import * as shared from '../src/index';
import { API_PREFIX, ROUTES } from '../src/routes';
import surface from './fixtures/contract-surface.json';

const patternOf = (route: (typeof ROUTES)[keyof typeof ROUTES]) =>
  typeof route === 'string' ? route : route(':id');

describe('ROUTES', () => {
  const paths = Object.values(ROUTES).map(patternOf);

  it('contains exactly the paths of section 4', () => {
    expect(surface.endpoints).toHaveLength(109);
    const documented = surface.endpoints.map(
      (endpoint) => API_PREFIX + endpoint.split(' ')[1]!.replace(/:\w+/g, ':id'),
    );
    expect([...paths].sort()).toEqual([...new Set(documented)].sort());
  });

  it('has no duplicate', () => expect(new Set(paths).size).toBe(paths.length));

  it('encodes ids and keeps route parameters', () => {
    expect(ROUTES.submission('3f1c')).toBe('/api/v1/submissions/3f1c');
    expect(ROUTES.submission('../admin?x=1#y')).toBe('/api/v1/submissions/..%2Fadmin%3Fx%3D1%23y');
    expect(ROUTES.user('张 三')).toBe(`/api/v1/users/${encodeURIComponent('张 三')}`);
    expect(ROUTES.authOauthStart(':provider')).toBe('/api/v1/auth/oauth/:provider/start');
    expect(ROUTES.webhookQqOfficial(':botClientId')).toBe(
      '/api/v1/webhooks/qq-official/:botClientId',
    );
  });
});

describe('error codes', () => {
  it('contains exactly the codes of section 4 with their status', () => {
    expect(shared.errorStatusByCode).toEqual(
      Object.fromEntries(
        Object.entries(surface.errorCodes).map(([code, statuses]) => [code, statuses[0]]),
      ),
    );
    expect(Object.values(surface.errorCodes).every((statuses) => statuses.length === 1)).toBe(true);
    expect([...shared.oauthReturnCodes]).toEqual(surface.oauthReturnCodes);
    expect([...shared.errorCodes].sort()).toEqual(
      [...new Set([...Object.keys(surface.errorCodes), ...surface.oauthReturnCodes])].sort(),
    );
  });

  it('reads an error envelope with an unknown code', () => {
    const body = { error: { code: 'new_code', message: '出错了' } };
    expect(shared.errorEnvelopeSchema.parse(body)).toEqual(body);
    expect(shared.errorEnvelopeSchema.safeParse({ error: {} }).success).toBe(false);
  });
});

// Compile-time contract with the API client (F3.2): `schema: z.ZodType<T>` needs equal input and output.
const asResponse = <T>(schema: z.ZodType<T>) => schema;
const responses = {
  session: asResponse(shared.sessionResponseSchema),
  verify: asResponse(shared.emailVerifyResponseSchema),
  submission: asResponse<shared.SubmissionDetail>(shared.submissionResponseSchema),
  submissions: asResponse(shared.submissionsResponseSchema),
  attachment: asResponse(shared.createAttachmentResponseSchema),
  attachmentRescan: asResponse(shared.adminAttachmentRescanResponseSchema),
  review: asResponse<shared.AdminSubmissionDetail>(shared.adminSubmissionResponseSchema),
  aiPrereviewTrigger: asResponse(shared.adminAiPrereviewTriggerResponseSchema),
  approve: asResponse(shared.approveResponseSchema),
  supersede: asResponse(shared.supersedeSubmissionResponseSchema),
  audit: asResponse(shared.auditResponseSchema),
  system: asResponse(shared.systemResponseSchema),
  botClients: asResponse(shared.botClientsResponseSchema),
  botPushGroups: asResponse(shared.botPushGroupsResponseSchema),
  botPushGroup: asResponse(shared.botPushGroupResponseSchema),
  botBroadcast: asResponse(shared.botBroadcastResponseSchema),
  leaderboard: asResponse(shared.leaderboardResponseSchema),
  profile: asResponse(shared.publicProfileResponseSchema),
  notifications: asResponse(shared.notificationsResponseSchema),
  bot: asResponse(shared.botCommandResponseSchema),
  deviceStart: asResponse(shared.deviceStartResponseSchema),
  devicePoll: asResponse(shared.devicePollResponseSchema),
  deviceInspect: asResponse(shared.deviceInspectResponseSchema),
  tokens: asResponse(shared.tokensResponseSchema),
  createToken: asResponse(shared.createTokenResponseSchema),
  whoami: asResponse(shared.whoamiResponseSchema),
  courses: asResponse(shared.catalogCoursesResponseSchema),
  search: asResponse(shared.catalogSearchResponseSchema),
  pageSource: asResponse(shared.pageSourceResponseSchema),
};
type Materials = z.infer<typeof shared.botMaterialsResponseSchema>;
const asEnvelope = (value: Materials): BotEnvelope<Materials['items'][number]> => value;

describe('response schemas', () => {
  it('fit the API client and the envelope type', () => {
    expect(Object.values(responses).every((schema) => 'safeParse' in schema)).toBe(true);
    expect(asEnvelope).toBeTypeOf('function');
  });

  it('never let a secret of a bot client through', () => {
    const client = {
      id: 'c1',
      keyId: 'bk_7Q2M9KXA4TPD',
      name: '年级群机器人',
      kind: 'onebot',
      status: 'active',
      outputMode: 'standard',
      scopes: ['bot:read'],
      previousSecretExpiresAt: null,
      ipAllowlist: [],
      webhookUrl: null,
      qqAppId: null,
      lastUsedAt: null,
      createdAt: '2026-12-26T08:00:00.000Z',
      updatedAt: '2026-12-26T08:00:00.000Z',
    };
    expect(shared.botClientSchema.parse({ ...client, secretEnc: 'v1.x' })).toEqual(client);
  });
});
