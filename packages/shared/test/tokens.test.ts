import { describe, expect, it } from 'vitest';
import * as shared from '../src/index';

const token = 'scs_pat_' + 'aB3-_'.repeat(8) + 'xyz';
const client = { name: 'scswiki', version: '0.1.0', os: 'macos' };
const read = ['contribute:read'];
const write = ['contribute:read', 'contribute:write'];

describe('access tokens', () => {
  it('have one plaintext form', () => {
    expect(shared.plaintextTokenSchema.safeParse(token).success).toBe(true);
    for (const value of [token + 'x', token.slice(0, -1), token.replace('pat', 'PAT'), ' ' + token])
      expect(shared.plaintextTokenSchema.safeParse(value).success, value).toBe(false);
  });

  it('have two scope sets in a fixed order', () => {
    for (const scopes of [read, write]) expect(shared.scopeSetSchema.parse(scopes)).toEqual(scopes);
    for (const scopes of [[], ['contribute:write'], [...write].reverse(), [...read, ...read]])
      expect(shared.scopeSetSchema.safeParse(scopes).success, scopes.join()).toBe(false);
  });

  it('expire after 90 days unless another listed lifetime is chosen', () => {
    const body = { name: ' 我的电脑 ', scopes: read };
    expect(shared.createTokenRequestSchema.parse(body)).toEqual({
      name: '我的电脑',
      scopes: read,
      expiresInDays: 90,
    });
    for (const expiresInDays of [...shared.tokenLifetimes, null])
      expect(shared.createTokenRequestSchema.parse({ ...body, expiresInDays })).toMatchObject({
        expiresInDays,
      });
    for (const patch of [
      { expiresInDays: 31 },
      { name: ' ' },
      { name: 'x'.repeat(61) },
      { name: '<b>' },
      { name: 'a\u202eb' },
      { kind: 'device' },
    ])
      expect(shared.createTokenRequestSchema.safeParse({ ...body, ...patch }).success).toBe(false);
  });
});

describe('device sign-in', () => {
  it.each(['abcd-efgh', 'ABCD EFGH', 'ABCDEFGH', 'ＡＢＣＤ－ＥＦＧＨ'])(
    'reads the code %s',
    (userCode) =>
      expect(shared.deviceInspectRequestSchema.parse({ userCode })).toEqual({
        userCode: 'ABCDEFGH',
      }),
  );
  it.each(['ABCD-EFG', 'ABCD-EFGHJ', 'ABCD-EFG0', 'ABCD-EFGI', ''])(
    'refuses the code %j',
    (value) => expect(shared.userCodeSchema.safeParse(value).success).toBe(false),
  );

  it('takes only a plain self-description of the client', () => {
    expect(shared.deviceStartRequestSchema.parse({ client, scopes: write })).toEqual({
      client,
      scopes: write,
    });
    for (const patch of [{ name: '官方工具' }, { version: '1' }, { os: 'ios' }, { host: 'x' }])
      expect(shared.clientInfoSchema.safeParse({ ...client, ...patch }).success).toBe(false);
  });

  it('returns a token only when approved', () => {
    const approved = { status: 'approved', token, tokenId: 't1', scopes: read, expiresAt: null };
    expect(shared.devicePollResponseSchema.parse(approved)).toEqual(approved);
    expect(
      shared.devicePollResponseSchema.parse({ status: 'pending', intervalSeconds: 5, token }),
    ).toEqual({ status: 'pending', intervalSeconds: 5 });
  });
});

describe('catalog and page source', () => {
  it('fills in the search defaults', () => {
    expect(shared.catalogSearchQuerySchema.parse({ q: ' #M-OS ' })).toEqual({
      q: '#M-OS',
      kind: 'all',
      limit: 8,
    });
    for (const query of [{ q: ' ' }, { q: 'x', limit: '21' }, { q: 'x', kind: 'user' }])
      expect(shared.catalogSearchQuerySchema.safeParse(query).success).toBe(false);
  });
  it('accepts only page paths', () => {
    expect(shared.pageSourceQuerySchema.safeParse({ path: '/start/faq' }).success).toBe(true);
    for (const path of ['/../AGENTS', '/start/faq.md', '--output=x', 'start/faq'])
      expect(shared.pageSourceQuerySchema.safeParse({ path }).success, path).toBe(false);
  });
});

it('reads a submission from an API that does not know its channel yet', () => {
  const { submittedVia } = shared.queueItemSchema.shape;
  expect(submittedVia.parse(undefined)).toBeUndefined();
  expect(shared.submissionSchema.shape.submittedVia.parse('mcp')).toBe('mcp');
  expect(submittedVia.safeParse('api').success).toBe(false);
  expect(shared.submissionChannels).toEqual(['web', 'cli', 'mcp']); // order is precedence
});
