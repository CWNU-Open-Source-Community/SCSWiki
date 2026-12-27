import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MATERIAL_CDN_ORIGIN } from '@scswiki/shared';
import { resolveClientIp } from '../../../src/assistant/client-ip';
import { readEnv } from '../../../src/env';
import { seal, open } from '../../../src/lib/crypto-box';
import { createRedis } from '../../../src/lib/redis';
import { publicAddress, assertPublicUrl } from '../../../src/lib/ssrf-guard';
import { createStorage } from '../../../src/lib/storage';
import {
  buildAllowedAnswerLinks,
  isAllowedAnswerHref,
  toOverlayRuntimeChunks,
  toRuntimeChunks,
  type IndexedChunk,
} from '../../../src/rag';

describe('boundary configuration', () => {
  it('defaults to the dedicated review account and accepts an explicit replacement or empty list', () => {
    expect(readEnv({}).reviewOnlyHandles).toEqual(new Set(['scswiki-admin']));
    expect(
      readEnv({ SCS_REVIEW_ONLY_HANDLES: '  Chair, , deputy ,CHAIR, ' }).reviewOnlyHandles,
    ).toEqual(new Set(['chair', 'deputy']));
    expect(readEnv({ SCS_REVIEW_ONLY_HANDLES: '' }).reviewOnlyHandles.size).toBe(0);
  });
  it('normalizes whitespace before applying defaults', () => {
    const names = [
      'DATABASE_URL',
      'SECRET_KEYS',
      'API_ORIGIN',
      'SITE_ORIGIN',
      'TRUSTED_PROXIES',
      'GIT_SYNC_AUTO_MERGE',
      'GIT_SYNC_MAX_BATCH',
      'GIT_SYNC_MIN_INTERVAL_SECONDS',
      'ASSISTANT_EMBEDDING_DIMENSIONS',
      'STORAGE_FORCE_PATH_STYLE',
      'STORAGE_REGION',
      'BOT_ASK_DAILY_CAP',
      'WORKER_ID',
    ];
    expect(readEnv(Object.fromEntries(names.map((name) => ['SCS_' + name, ' \t '])))).toEqual(
      readEnv({}),
    );
    expect(readEnv({ OAUTH_HTTP_PROXY: '  ' })).toMatchObject({
      configured: false,
      oauthHttpProxy: undefined,
    });
  });
  it.each([
    ['127.0.0.1', '6.6.6.6, 203.0.113.9', '203.0.113.9'],
    ['::1', '192.0.2.2', '192.0.2.2'],
    ['::ffff:127.0.0.1', '192.0.2.2', '192.0.2.2'],
    ['203.0.113.9', '6.6.6.6', '203.0.113.9'],
    ['127.0.0.1', '6.6.6.6, invalid', '127.0.0.1'],
  ])('resolves the first untrusted hop from %s via %s', (remote, hops, expected) => {
    expect(resolveClientIp(remote, hops)).toBe(expected);
    expect(
      resolveClientIp('127.0.0.1', ['192.0.2.1', '10.2.3.4'], ['127.0.0.1', '10.0.0.0/8']),
    ).toBe('192.0.2.1');
  });
  it('binds sealed values to table, row and column and decrypts old keys during rotation', () => {
    const old = 'one:' + randomBytes(32).toString('base64');
    const env = readEnv({ SCS_SECRET_KEYS: old });
    const rotated = readEnv({
      SCS_SECRET_KEYS: 'two:' + randomBytes(32).toString('base64') + ',' + old,
    });
    const aad = 'bot_clients:id:secret_enc';
    const value = randomBytes(16).toString('hex');
    const encrypted = seal(env, value, aad);
    expect(open(rotated, encrypted, aad) === value).toBe(true);
    expect(seal(rotated, value, aad).startsWith('v1.two.')).toBe(true);
    expect(() => open(rotated, encrypted, aad + 'x')).toThrow();
    expect(() => open(rotated, encrypted.slice(0, -2), aad)).toThrow();
  });
  it('retains nonce and window limits without Redis', async () => {
    const redis = createRedis();
    expect(await Promise.all([redis.claim('nonce', 600), redis.claim('nonce', 600)])).toEqual([
      true,
      false,
    ]);
    expect((await redis.count('subject', 60)).count).toBe(1);
    expect((await redis.count('subject', 60)).count).toBe(2);
    redis.close();
  });
  it('blocks local and reserved webhook addresses including mapped IPv6', async () => {
    for (const ip of [
      '::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
      '10.0.0.9',
      '169.254.169.254',
      '100.64.0.2',
      'fd00::1',
      'fe80::1',
      '224.0.0.1',
      '::',
      '2002:7f00:1::',
    ]) {
      expect(publicAddress(ip)).toBe(false);
    }
    expect(publicAddress('2606:4700:4700::1111')).toBe(true);
    for (const url of [
      'http://localhost',
      'https://127.1/',
      'https://[::1]',
      'https://127.0.0.1:8443',
      'https://user@example.invalid/',
    ])
      await expect(assertPublicUrl(url)).rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
  });
});

it('signs the upload length and MIME, and separates quarantine from the pinned CDN', async () => {
  const env = readEnv({
    SCS_STORAGE_ENDPOINT: 'https://store.example.invalid',
    SCS_STORAGE_REGION: 'auto',
    SCS_STORAGE_PUBLIC_BUCKET: 'public-bucket',
    SCS_STORAGE_QUARANTINE_BUCKET: 'private-bucket',
    SCS_STORAGE_PUBLIC_BASE_URL: MATERIAL_CDN_ORIGIN,
    SCS_STORAGE_ACCESS_KEY_ID: randomBytes(10).toString('hex'),
    SCS_STORAGE_SECRET_ACCESS_KEY: randomBytes(32).toString('hex'),
  });
  const storage = createStorage(env);
  try {
    const signed = new URL(await storage.presignPut('quarantine/test.pdf', 123, 'application/pdf'));
    expect(signed.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(
      expect.arrayContaining(['content-length', 'content-type']),
    );
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('900');
    const download = new URL(await storage.presignGet('quarantine/test.pdf', 'test.pdf'));
    expect(download.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="test.pdf"',
    );
    expect(download.searchParams.get('X-Amz-Expires')).toBe('300');
    await expect(
      storage.presignPut('public/test.pdf', 123, 'application/pdf'),
    ).rejects.toMatchObject({ code: 'storage_unavailable' });
    const offsite = createStorage({ ...env, storagePublicBaseUrl: 'https://other.invalid' });
    await expect(
      offsite.presignPut('quarantine/test.pdf', 123, 'application/pdf'),
    ).rejects.toMatchObject({ code: 'storage_unavailable' });
  } finally {
    storage.close?.();
  }
});
it('allows only retrieved CDN material links from Markdown and preserves lexical overlay chunks', () => {
  const file = MATERIAL_CDN_ORIGIN + '/public/materials/os/123456789abc-notes.pdf';
  const other = 'https://other.invalid/file.pdf';
  const chunk: IndexedChunk = {
    id: 'a',
    category: 'study',
    description: '操作系统',
    content_type: 'experience',
    embedding: [],
    file: 'docs/study/os.md',
    headingPath: ['操作系统'],
    sources: [],
    status: 'active',
    text: '[下载](' + file + ') [其他](' + other + ')',
    title: '操作系统',
    url: '/study/os',
  };
  const links = buildAllowedAnswerLinks([chunk]);
  expect(isAllowedAnswerHref(file, links)).toBe(true);
  expect(isAllowedAnswerHref(other, links)).toBe(false);
  expect(isAllowedAnswerHref(file + 'x', links)).toBe(false);
  expect(toRuntimeChunks([chunk])).toHaveLength(0);
  expect(toOverlayRuntimeChunks([chunk])[0]).toMatchObject({ norm: 0, lexical: expect.anything() });
});
