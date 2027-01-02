import { execFile } from 'node:child_process';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MATERIAL_CDN_ORIGIN, type SubmissionPayload } from '@scswiki/shared';
import { jwtVerify } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ipAllowed, signature } from '../../../src/bot/auth';
import { clampText, DeadlineError, withDeadline } from '../../../src/bot/deadline';
import { reconcileRestore } from '../../../src/cli/reconcile';
import { splitPage } from '../../../src/content/front-matter';
import { assertMarkdown } from '../../../src/content/markdown-worker';
import { overlayReader } from '../../../src/content/page-source';
import { checkRendered } from '../../../src/content/render-check';
import { siteRenderer } from '../../../src/content/site-renderer';
import {
  createGitHubAppTokenProvider,
  readGitHubAppPrivateKey,
  signGitHubAppJwt,
} from '../../../src/git-sync/github-app';
import {
  assertAllowedSyncPath,
  createGitHubClient,
  GitHubApiError,
  GitSyncPathError,
  isAllowedSyncPath,
  redactSecrets,
  type GitHubCheckRun,
  type GitHubClient,
  type GitHubCommitSummary,
  type GitHubPull,
} from '../../../src/git-sync/github-client';
import { computeBatchBranch, computeBatchKey, planNextBatch } from '../../../src/git-sync/planner';
import { reconcileOpenBatch } from '../../../src/git-sync/reconcile';
import { mutate, type ApprovedSubmission, type RepoReader } from '../../../src/git-sync/render';
import { PrePushValidationError, validateSubmissionMutation } from '../../../src/git-sync/validate';
import { oauthFetch, ProviderUnreachable } from '../../../src/integrations/oauth-http';
import { validation, verifyEvent } from '../../../src/integrations/qq-official';
import { sha256 } from '../../../src/lib/hmac';
import { system } from '../../../src/modules/admin/service';
import { startWorker } from '../../../src/worker';
import { testContext, testEnv } from '../../fixtures/app';

const rsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pkcs1Pem = rsaKeys.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const pkcs8Pem = rsaKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function qqPublicKeyFromSecret(secret: string) {
  const seed = Buffer.from(secret.repeat(Math.ceil(32 / Buffer.byteLength(secret)))).subarray(
    0,
    32,
  );
  const priv = createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
  return { priv, pub: createPublicKey(priv) };
}

function createMemoryRepo(initial: Record<string, string>): RepoReader {
  const files = new Map(Object.entries(initial));
  return {
    async read(path: string) {
      return files.get(path) ?? null;
    },
    async list(prefix: string) {
      return [...files.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

class FakeGitHub implements GitHubClient {
  refs = new Map<string, string>();
  commits = new Map<string, GitHubCommitSummary>();
  blobs = new Map<string, string>();
  trees = new Map<string, Array<{ path: string; sha: string }>>();
  pulls = new Map<number, GitHubPull>();
  checks = new Map<string, GitHubCheckRun[]>();
  nextPrNumber = 10;
  counter = 1;
  closedPulls: number[] = [];
  deletedRefs: string[] = [];
  mergedPulls: Array<{ prNumber: number; headSha: string; method: string }> = [];
  mergeError: GitHubApiError | null = null;
  onBeforeMerge?: () => Promise<void> | void;

  constructor(mainSha = 'a'.repeat(40), mainTree = 'b'.repeat(40)) {
    this.refs.set('heads/main', mainSha);
    this.commits.set(mainSha, {
      sha: mainSha,
      treeSha: mainTree,
      message: 'chore: initial main',
      parents: [],
    });
  }

  private makeSha(tag: string): string {
    const hex = Buffer.from(`${tag}-${this.counter++}`).toString('hex');
    return hex.padEnd(40, '0').slice(0, 40);
  }

  private normRef(ref: string): string {
    return ref.replace(/^\/+/, '').replace(/^refs\//, '');
  }

  async getRef(ref: string) {
    const key = this.normRef(ref);
    const sha = this.refs.get(key);
    return sha ? { ref: `refs/${key}`, sha } : null;
  }

  async createRef(ref: string, sha: string) {
    const key = this.normRef(ref);
    if (this.refs.has(key)) {
      throw new GitHubApiError('Reference already exists', 422, 'unprocessable', false);
    }
    this.refs.set(key, sha);
    return { ref: `refs/${key}`, sha };
  }

  async updateRef(ref: string, sha: string) {
    const key = this.normRef(ref);
    this.refs.set(key, sha);
    return { ref: `refs/${key}`, sha };
  }

  async deleteRef(ref: string) {
    const key = this.normRef(ref);
    this.deletedRefs.push(key);
    this.refs.delete(key);
  }

  async getCommit(sha: string) {
    const c = this.commits.get(sha);
    if (!c) throw new GitHubApiError('Commit not found', 404, 'not_found', false);
    return c;
  }

  async listCommits(options: { sha?: string } = {}) {
    const startSha =
      options.sha && this.commits.has(options.sha)
        ? options.sha
        : (this.refs.get(`heads/${options.sha ?? 'main'}`) ?? this.refs.get('heads/main')!);
    const out: GitHubCommitSummary[] = [];
    let cursor: string | undefined = startSha;
    while (cursor && out.length < 50) {
      const c = this.commits.get(cursor);
      if (!c) break;
      out.push(c);
      cursor = c.parents[0];
    }
    return out;
  }

  async createBlob(content: string) {
    const sha = this.makeSha('blob');
    this.blobs.set(sha, content);
    return { sha };
  }

  async createTree(_baseTree: string, entries: readonly { path: string; sha: string }[]) {
    for (const entry of entries) assertAllowedSyncPath(entry.path);
    const sha = this.makeSha('tree');
    this.trees.set(sha, [...entries]);
    return { sha };
  }

  async createCommit(input: { message: string; tree: string; parents: readonly string[] }) {
    const sha = this.makeSha('commit');
    const summary: GitHubCommitSummary = {
      sha,
      treeSha: input.tree,
      message: input.message,
      parents: [...input.parents],
    };
    this.commits.set(sha, summary);
    return summary;
  }

  async listPulls(
    options: { state?: 'open' | 'closed' | 'all'; head?: string; base?: string } = {},
  ) {
    const headBranch = options.head?.includes(':') ? options.head.split(':')[1] : options.head;
    return [...this.pulls.values()].filter((pr) => {
      if (options.state && options.state !== 'all' && pr.state !== options.state) return false;
      if (headBranch && pr.headRef !== headBranch) return false;
      if (options.base && pr.baseRef !== options.base) return false;
      return true;
    });
  }

  async getPull(prNumber: number) {
    const pr = this.pulls.get(prNumber);
    if (!pr) throw new GitHubApiError('PR not found', 404, 'not_found', false);
    return pr;
  }

  async createPull(input: { title: string; head: string; base: string; body: string }) {
    const num = this.nextPrNumber++;
    const headSha = this.refs.get(`heads/${input.head}`) ?? this.makeSha('head');
    const baseSha = this.refs.get(`heads/${input.base}`) ?? this.makeSha('base');
    const pr: GitHubPull = {
      number: num,
      htmlUrl: `https://github.com/org/repo/pull/${num}`,
      state: 'open',
      merged: false,
      mergeable: true,
      mergeCommitSha: null,
      headRef: input.head,
      headSha,
      baseRef: input.base,
      baseSha,
      title: input.title,
      body: input.body,
    };
    this.pulls.set(num, pr);
    return pr;
  }

  async closePull(prNumber: number) {
    const pr = await this.getPull(prNumber);
    this.closedPulls.push(prNumber);
    const updated = { ...pr, state: 'closed' as const };
    this.pulls.set(prNumber, updated);
    return updated;
  }

  async mergePull(prNumber: number, headSha: string, mergeMethod: 'merge' = 'merge') {
    await this.onBeforeMerge?.();
    if (this.mergeError) throw this.mergeError;
    const pr = await this.getPull(prNumber);
    if (pr.headSha !== headSha) {
      throw new GitHubApiError('Head branch was modified', 409, 'conflict', false);
    }
    const mergeSha = this.makeSha('merge');
    const mainSha = this.refs.get('heads/main')!;
    this.commits.set(mergeSha, {
      sha: mergeSha,
      treeSha: 'c'.repeat(40),
      message: `Merge pull request #${prNumber}`,
      parents: [headSha, mainSha],
    });
    this.refs.set('heads/main', mergeSha);
    this.pulls.set(prNumber, {
      ...pr,
      state: 'closed',
      merged: true,
      mergeCommitSha: mergeSha,
    });
    this.mergedPulls.push({ prNumber, headSha, method: mergeMethod });
    return { sha: mergeSha, merged: true };
  }

  async getCheckRuns(ref: string) {
    return this.checks.get(ref) ?? [];
  }
}

describe('B3.8 & B3.9 bot authentication, QQ Official Ed25519, deadlines and OAuth proxy', () => {
  it('reproduces the exact B3.8 HMAC-SHA256 test vector', () => {
    const secret = 'test-secret-do-not-use';
    const body =
      '{"text":"/资料 操作系统","messageId":"msg-0001","externalUserId":"10001","externalGroupId":"20002"}';
    expect(sha256(body)).toBe('91021b7a77bccdb98bfd85b37b60728594c6bfa69f8fbe15f0bfe4d8528bb55e');
    expect(
      signature(secret, 'POST', '/api/v1/bot/command', '1798300800', 'Zk3vQ1x9Lr7TnB2c', body),
    ).toBe('v1=b35ccbca50658e387abb65cc4b0d076ede30c7fd947235fe5ab1954040bbbedc');
    expect(
      signature(secret, 'GET', '/api/v1/bot/materials?q=os', '1798300800', 'Zk3vQ1x9Lr7TnB2c', ''),
    ).not.toBe(
      signature(secret, 'GET', '/api/v1/bot/materials?q=db', '1798300800', 'Zk3vQ1x9Lr7TnB2c', ''),
    );
    expect(ipAllowed('203.0.113.42', ['203.0.113.0/24'])).toBe(true);
    expect(ipAllowed('198.51.100.5', ['203.0.113.0/24'])).toBe(false);
  });

  it('validates QQ Official op: 13 challenges, rejects forged event payloads, and verifies op: 0 events', () => {
    const secret = 'qq-bot-secret-123';
    const { priv, pub } = qqPublicKeyFromSecret(secret);
    const result = validation(secret, {
      op: 13,
      d: { plain_token: 'AbCdEf12345678', event_ts: '1798300800' },
    });
    expect(result.plain_token).toBe('AbCdEf12345678');
    expect(result.signature).toMatch(/^[0-9a-f]{128}$/);
    expect(
      cryptoVerify(
        null,
        Buffer.from('1798300800AbCdEf12345678'),
        pub,
        Buffer.from(result.signature, 'hex'),
      ),
    ).toBe(true);

    // Forged event payloads in plain_token or event_ts must be rejected
    for (const badBody of [
      { op: 13, d: { plain_token: '{"op":0,"t":"C2C_MESSAGE_CREATE"}', event_ts: '1798300800' } },
      { op: 13, d: { plain_token: 'token with spaces', event_ts: '1798300800' } },
      { op: 13, d: { plain_token: 'short7', event_ts: '1798300800' } },
      { op: 13, d: { plain_token: 'A'.repeat(65), event_ts: '1798300800' } },
      { op: 13, d: { plain_token: 'ValidToken1234', event_ts: '179830080' } },
      { op: 13, d: { plain_token: 'ValidToken1234', event_ts: '179830080a' } },
    ]) {
      expect(() => validation(secret, badBody)).toThrow();
    }

    // op: 0 verifyEvent accept, reject, and stale timestamp
    const nowSec = String(Math.floor(Date.now() / 1000));
    const rawPayload = Buffer.from('{"op":0,"t":"GROUP_AT_MESSAGE_CREATE","d":{"id":"m1"}}');
    const validSig = cryptoSign(
      null,
      Buffer.concat([Buffer.from(nowSec), rawPayload]),
      priv,
    ).toString('hex');

    expect(verifyEvent(secret, nowSec, rawPayload, validSig)).toBe(true);
    expect(verifyEvent(secret, nowSec, Buffer.from('{"op":0,"t":"TAMPERED"}'), validSig)).toBe(
      false,
    );
    expect(verifyEvent('wrong-secret', nowSec, rawPayload, validSig)).toBe(false);

    const staleTs = String(Math.floor(Date.now() / 1000) - 305);
    const staleSig = cryptoSign(
      null,
      Buffer.concat([Buffer.from(staleTs), rawPayload]),
      priv,
    ).toString('hex');
    expect(verifyEvent(secret, staleTs, rawPayload, staleSig)).toBe(false);
  });

  it('bounds hung promises with withDeadline without unhandledRejection and clamps at 180 codepoints', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const start = Date.now();
      let signalAborted = false;
      await expect(
        withDeadline(200, (signal) => {
          signal.addEventListener('abort', () => {
            signalAborted = true;
          });
          return new Promise<string>((_, reject) => {
            const t = setTimeout(() => reject(new Error('late failure after deadline')), 260);
            t.unref();
          });
        }),
      ).rejects.toBeInstanceOf(DeadlineError);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(170);
      expect(elapsed).toBeLessThan(500);
      expect(signalAborted).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }

    expect(clampText('简短回答。', 180)).toEqual({ text: '简短回答。', truncated: false });

    const sentencePrefix = `${'甲'.repeat(130)}。${'乙'.repeat(70)}`;
    const clampedSentence = clampText(sentencePrefix, 180);
    expect(clampedSentence.truncated).toBe(true);
    expect(clampedSentence.text).toBe(`${'甲'.repeat(130)}。…`);
    expect([...clampedSentence.text].length).toBeLessThanOrEqual(180);

    const emojiLong = '🎉'.repeat(200);
    const clampedEmoji = clampText(emojiLong, 180);
    expect(clampedEmoji.truncated).toBe(true);
    expect([...clampedEmoji.text].length).toBe(180);
    expect(clampedEmoji.text.endsWith('…')).toBe(true);
  });

  it('enforces oauthFetch host allowlist and throws ProviderUnreachable when proxy fails without direct fallback', async () => {
    for (const disallowed of [
      'https://evil.example.com/oauth/token',
      'http://github.com/login/oauth/access_token',
      'https://api.github.com:8443/user',
      'https://user:pass@github.com/login/oauth/access_token',
      'https://github.com.attacker.invalid/login',
    ]) {
      await expect(oauthFetch(disallowed)).rejects.toThrow('Invalid OAuth host');
    }

    // Closed loopback port 1 ensures proxy fails immediately and never falls back to direct internet
    for (const allowed of [
      'https://github.com/login/oauth/access_token',
      'https://api.github.com/user',
      'https://oauth2.googleapis.com/token',
      'https://www.googleapis.com/oauth2/v3/certs',
    ]) {
      await expect(oauthFetch(allowed, { proxy: 'http://127.0.0.1:1' })).rejects.toBeInstanceOf(
        ProviderUnreachable,
      );
    }
  });
});

describe('render-check authority slash/backslash bypass rejection', () => {
  let md: Awaited<ReturnType<typeof siteRenderer>>;
  beforeAll(async () => {
    md = await siteRenderer();
  });

  it.each(['![x](/\\host.png)', '![x](/%5chost.png)', '[x](/\\host)', '[x](/%5chost)'])(
    'rejects authority-prefix vector %s in render-check and assertMarkdown',
    async (vector) => {
      expect(checkRendered(md, vector)).not.toEqual([]);
      await expect(assertMarkdown(vector)).rejects.toMatchObject({ code: 'unsafe_markdown' });
    },
  );
});

describe('github-app RS256 JWT, key permission checks, and installation token caching', () => {
  it('signs RS256 JWTs from PKCS#1 and PKCS#8 keys with iss, iat=now-60, exp=now+540', async () => {
    const fixedNow = 1_798_300_800;
    for (const pem of [pkcs1Pem, pkcs8Pem]) {
      const token = await signGitHubAppJwt('98765', pem, fixedNow);
      const { payload, protectedHeader } = await jwtVerify(token, rsaKeys.publicKey, {
        currentDate: new Date(fixedNow * 1000),
      });
      expect(protectedHeader.alg).toBe('RS256');
      expect(payload.iss).toBe('98765');
      expect(payload.iat).toBe(fixedNow - 60);
      expect(payload.exp).toBe(fixedNow + 540);
    }
  });

  it('rejects world-readable private key files and caches installation tokens until 5 min before expiry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scs-gh-key-'));
    try {
      const keyPath = join(dir, 'app.pem');
      await writeFile(keyPath, pkcs1Pem, { mode: 0o644 });
      if (process.platform !== 'win32') {
        await chmod(keyPath, 0o644);
        await expect(readGitHubAppPrivateKey(keyPath)).rejects.toThrow(/permissions/i);
      }
      await chmod(keyPath, 0o600);
      expect(await readGitHubAppPrivateKey(keyPath)).toBe(pkcs1Pem);

      let currentNow = Date.parse('2026-12-26T10:00:00.000Z');
      let calls = 0;
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        expect(String(url)).toBe('https://api.github.com/app/installations/4242/access_tokens');
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        expect(auth.startsWith('Bearer ')).toBe(true);
        const expires = new Date(currentNow + 60 * 60_000).toISOString();
        return new Response(
          JSON.stringify({ token: `ghs_secret_install_token_${calls}`, expires_at: expires }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      });

      const provider = createGitHubAppTokenProvider({
        appId: '101',
        installationId: '4242',
        privateKeyPath: keyPath,
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        now: () => currentNow,
      });

      expect(await provider.getToken()).toBe('ghs_secret_install_token_1');
      // 54 minutes later: still > 5 min before 60m expiry -> cached!
      currentNow += 54 * 60_000;
      expect(await provider.getToken()).toBe('ghs_secret_install_token_1');
      expect(calls).toBe(1);

      // 56 minutes after issue (< 5 min before expiry) -> refreshes!
      currentNow += 2 * 60_000;
      expect(await provider.getToken()).toBe('ghs_secret_install_token_2');
      expect(calls).toBe(2);

      // Explicit invalidateToken() forces refresh on next call
      provider.invalidateToken();
      expect(await provider.getToken()).toBe('ghs_secret_install_token_3');
      expect(calls).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('github-client F5.2 path guard, author/committer omission, secret redaction and retry policy', () => {
  it('enforces the F5.2 allowed write paths strictly', async () => {
    for (const okPath of [
      'docs/events/new-contest.md',
      'docs/start/faq.md',
      'docs/study/deep/guide-1.md',
      'docs/.vitepress/data/community-materials.json',
      'docs/.vitepress/data/community-pages.json',
      'packages/shared/src/data/quick-codes.json',
    ]) {
      expect(isAllowedSyncPath(okPath), okPath).toBe(true);
    }

    for (const badPath of [
      '.github/workflows/ci.yml',
      'package.json',
      'docs/.vitepress/config.ts',
      'docs/.vitepress/materials.ts',
      'docs/.vitepress/evil.md',
      'docs/public/materials/c/evil.md',
      'docs/../package.json',
      '/docs/start/faq.md',
      'docs/start/faq.md/',
      'docs\\start\\faq.md',
      'assistant-api/src/worker.ts',
      'packages/shared/src/index.ts',
    ]) {
      expect(isAllowedSyncPath(badPath), badPath).toBe(false);
    }

    const fetchNever = vi.fn();
    const client = createGitHubClient({
      repository: 'org/repo',
      tokenProvider: { getToken: async () => 'ghs_secret123456', invalidateToken: () => {} },
      fetch: fetchNever as unknown as typeof globalThis.fetch,
    });

    await expect(
      client.createTree('a'.repeat(40), [
        { path: '.github/workflows/ci.yml', sha: 'b'.repeat(40) },
      ]),
    ).rejects.toBeInstanceOf(GitSyncPathError);
    expect(fetchNever).not.toHaveBeenCalled();
  });

  it('omits custom author/committer, redacts tokens, refreshes once on 401, and classifies errors', async () => {
    let tokenSeq = 0;
    let invalidated = 0;
    const provider = {
      async getToken() {
        tokenSeq += 1;
        return `ghs_SuperSecretTokenValue_${tokenSeq}`;
      },
      invalidateToken() {
        invalidated += 1;
      },
    };

    const requests: Array<{ url: string; body?: string }> = [];
    let mode: 'commit' | '401-recover' | '429-rate' | '409-conflict' = 'commit';
    let subCall = 0;

    const client = createGitHubClient({
      repository: 'org/repo',
      tokenProvider: provider,
      now: () => 1_700_000_000_000,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? init.body : undefined;
        requests.push({ url: String(url), body });
        subCall += 1;

        if (mode === 'commit') {
          return new Response(
            JSON.stringify({
              sha: '1'.repeat(40),
              tree: { sha: '2'.repeat(40) },
              message: 'ok',
              parents: [{ sha: '3'.repeat(40) }],
            }),
            { status: 201 },
          );
        }
        if (mode === '401-recover') {
          if (subCall === 1) {
            return new Response(
              JSON.stringify({ message: 'Bad credentials ghs_SuperSecretTokenValue_1' }),
              { status: 401 },
            );
          }
          return new Response(
            JSON.stringify({ ref: 'refs/heads/main', object: { sha: 'a'.repeat(40) } }),
            { status: 200 },
          );
        }
        if (mode === '429-rate') {
          return new Response(
            JSON.stringify({
              message: `Rate limit for Bearer ghs_SuperSecretTokenValue_${tokenSeq} ${'x'.repeat(700)}`,
            }),
            { status: 429, headers: { 'retry-after': '45' } },
          );
        }
        return new Response(JSON.stringify({ message: 'Merge conflict' }), { status: 409 });
      }) as typeof globalThis.fetch,
    });

    await client.createCommit({
      message: 'content(quick_fix): test',
      tree: '2'.repeat(40),
      parents: ['3'.repeat(40)],
    });
    const parsedCommitBody = JSON.parse(requests[0].body!) as Record<string, unknown>;
    expect(Object.keys(parsedCommitBody).sort()).toEqual(['message', 'parents', 'tree']);
    expect(parsedCommitBody).not.toHaveProperty('author');
    expect(parsedCommitBody).not.toHaveProperty('committer');

    mode = '401-recover';
    subCall = 0;
    const ref = await client.getRef('heads/main');
    expect(ref?.sha).toBe('a'.repeat(40));
    expect(invalidated).toBe(1);

    mode = '429-rate';
    let caught: GitHubApiError | undefined;
    try {
      await client.getPull(1);
    } catch (error) {
      caught = error as GitHubApiError;
    }
    expect(caught).toBeInstanceOf(GitHubApiError);
    expect(caught?.retryable).toBe(true);
    expect(caught?.retryAfterMs).toBe(45_000);
    expect(caught?.message).not.toContain('ghs_SuperSecretTokenValue');
    expect([...(caught?.message ?? '')].length).toBeLessThanOrEqual(500);

    mode = '409-conflict';
    await expect(client.mergePull(1, 'a'.repeat(40))).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      retryable: false,
    });

    expect(redactSecrets('token ghp_abc123XYZ and Bearer secret.jwt.val')).not.toContain('ghp_');
  });
});

describe('validate.ts pre-push validation rules', () => {
  const baseFaq = [
    '---',
    'title: 同学问答',
    'description: 同学共建常见问答。',
    'category: faq',
    'audience:',
    '  - 本科生',
    'content_type: experience',
    'status: active',
    'maintainers:',
    '  - SCSWiki 维护组',
    'sources: []',
    '---',
    '',
    '<ContentMeta />',
    '',
    '# 同学问答',
    '',
    '欢迎补充常见问题。',
    '',
  ].join('\n');

  it('passes valid mutations and throws structured PrePushValidationError on each broken rule', async () => {
    const repo = createMemoryRepo({
      'docs/faq/community.md': baseFaq,
      'docs/.vitepress/data/community-materials.json': '{"version":1,"entries":[]}',
      'docs/.vitepress/data/community-pages.json': '{"version":1,"pages":[]}',
      'packages/shared/src/data/quick-codes.json': '[]',
    });

    const validSub: ApprovedSubmission = {
      id: randomUUID(),
      approvedAt: new Date('2026-12-26T08:00:00Z'),
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '如何选修专业选修课',
        answer: '可以在教务系统查看培养方案并参考[新建指南](/study/elective-plan)。',
        sourceType: 'experience',
        sources: [],
      },
    };
    const faqMut = await mutate(validSub, repo);

    // Without /study/elective-plan in overlay or disk, internal link check rejects it!
    await expect(
      validateSubmissionMutation({ submission: validSub, mutation: faqMut, beforeRepo: repo }),
    ).rejects.toMatchObject({ code: 'validation_failed', rule: 'internal_link' });

    // When /study/elective-plan is present in the batch overlay, internal link resolves cleanly!
    const withOverlay = overlayReader(
      repo,
      new Map([
        ['docs/study/elective-plan.md', baseFaq],
        ...faqMut.map((f) => [f.path, f.content] as const),
      ]),
    );
    await expect(
      validateSubmissionMutation({
        submission: validSub,
        mutation: faqMut,
        beforeRepo: repo,
        afterRepo: withOverlay,
      }),
    ).resolves.toBeUndefined();

    // Reserved slug
    const reservedSub: ApprovedSubmission = {
      id: randomUUID(),
      payload: {
        type: 'faq_guide',
        kind: 'guide',
        section: 'study',
        slug: 'contribute',
        title: '测试保留地址指南',
        description: '测试保留地址是否被拦截的摘要说明。',
        audience: ['本科生'],
        body: '这是一段足够长的正文内容。'.repeat(20),
        sourceType: 'experience',
        sources: [],
      },
    };
    await expect(
      validateSubmissionMutation({
        submission: reservedSub,
        mutation: [{ path: 'docs/study/contribute.md', content: baseFaq }],
        beforeRepo: repo,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed', rule: 'reserved_slug' });

    // Invalid front matter
    await expect(
      validateSubmissionMutation({
        submission: {
          id: randomUUID(),
          payload: {
            type: 'faq_guide',
            kind: 'faq',
            target: '/faq/community',
            question: '测试问题标题',
            answer: '安全的测试回答正文内容。',
            sourceType: 'experience',
            sources: [],
          },
        },
        mutation: [{ path: 'docs/faq/community.md', content: '---\ntitle: ""\n---\n\n# 标题\n' }],
        beforeRepo: repo,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed', rule: 'front_matter' });

    // Duplicate event title & invalid eventSchema
    const existingEvent = [
      '---',
      'title: 校内程序设计大赛',
      'description: 校内程序设计竞赛介绍。',
      'category: competitions',
      'audience: [本科生]',
      'content_type: experience',
      'status: needs-review',
      'maintainers: [SCSWiki 维护组]',
      'sources: []',
      '---',
      '',
      '# 校内程序设计大赛',
      '',
    ].join('\n');
    const repoWithEvent = createMemoryRepo({ 'docs/events/existing.md': existingEvent });
    const eventSub: ApprovedSubmission = {
      id: randomUUID(),
      approvedAt: new Date('2026-12-26T08:00:00Z'),
      payload: {
        type: 'event_entry',
        title: '新生算法挑战赛',
        slug: 'freshman-algo',
        organizer: '计算机学院',
        description: '面向全院新生的算法与程序设计入门挑战赛。',
        event: {
          kind: '学科竞赛',
          scope: 'series',
          aliases: ['新生赛'],
          topic: '程序设计',
          eyebrow: '学科竞赛',
          tags: ['算法'],
          beginner: true,
          schedule: '每年秋季学期',
          overview: {
            format: '个人现场赛',
            focus: '基础算法',
            preparation: 'C/C++ 基础',
            deliverable: '现场解题',
          },
          artworkSymbol: 'code',
        },
        body: '## 赛事简介\n\n这是一个面向新生的算法竞赛活动，帮助大家熟悉在线评测与常见题型，提升代码实践能力与问题分析水平。',
        references: ['学院竞赛通知'],
        sourceUrls: ['https://example.edu.cn/notice'],
      },
    };
    const eventMut = await mutate(
      eventSub,
      createMemoryRepo({ 'packages/shared/src/data/quick-codes.json': '[]' }),
    );
    await expect(
      validateSubmissionMutation({
        submission: eventSub,
        mutation: eventMut,
        beforeRepo: createMemoryRepo({ 'packages/shared/src/data/quick-codes.json': '[]' }),
      }),
    ).resolves.toBeUndefined();

    // Tamper title to collide with existing event
    const dupEventDoc = eventMut[0].content.replace(
      'title: 新生算法挑战赛',
      'title: 校内程序设计大赛',
    );
    await expect(
      validateSubmissionMutation({
        submission: eventSub,
        mutation: [{ path: 'docs/events/freshman-algo.md', content: dupEventDoc }],
        beforeRepo: repoWithEvent,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed', rule: 'duplicate_event_title' });

    // Invalid community-materials.json external file hash mismatch
    const badMaterialsJson = JSON.stringify({
      version: 1,
      entries: [
        {
          submissionId: randomUUID(),
          courseKey: 'computer-os',
          category: '知识点笔记',
          resource: {
            title: '操作系统笔记',
            description: '期末复习资料',
            status: '已授权公开',
            reviewedAt: '2026-12-26',
            permissionNote: '本人授权公开',
            files: [
              {
                title: '笔记 PDF',
                href: `${MATERIAL_CDN_ORIGIN}/public/materials/computer-os/wrongprefix12-os-notes.pdf`,
                format: 'PDF',
                size: 1024,
                sha256: 'a'.repeat(64),
              },
            ],
          },
        },
      ],
    });
    await expect(
      validateSubmissionMutation({
        submission: {
          id: randomUUID(),
          payload: {
            type: 'course_material',
            courseKey: 'computer-os',
            category: '知识点笔记',
            title: '操作系统笔记',
            description: '期末复习资料说明文本',
            files: [{ attachmentId: randomUUID(), title: '笔记 PDF' }],
            rights: { basis: 'author', statement: '本人整理授权公开' },
          },
        },
        mutation: [
          { path: 'docs/.vitepress/data/community-materials.json', content: badMaterialsJson },
        ],
        beforeRepo: repo,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed', rule: 'material_file' });

    // markdownlint check failure (duplicate sibling headings MD024)
    const md024Doc = `${baseFaq}\n## 重复小节\n\n内容一。\n\n## 重复小节\n\n内容二。\n`;
    await expect(
      validateSubmissionMutation({
        submission: {
          id: randomUUID(),
          payload: {
            type: 'faq_guide',
            kind: 'faq',
            target: '/faq/community',
            question: '重复小节',
            answer: '内容一。',
            sourceType: 'experience',
            sources: [],
          },
        },
        mutation: [{ path: 'docs/faq/community.md', content: md024Doc }],
        beforeRepo: repo,
      }),
    ).rejects.toBeInstanceOf(PrePushValidationError);
  });
});

describe('planner.ts, reconcile.ts, worker.ts, and cli/reconcile.ts end-to-end flows', () => {
  const faqBase = [
    '---',
    'title: 同学问答',
    'description: 同学共建常见问答。',
    'category: faq',
    'audience:',
    '  - 本科生',
    'content_type: experience',
    'status: active',
    'maintainers:',
    '  - SCSWiki 维护组',
    'sources: []',
    '---',
    '',
    '<ContentMeta />',
    '',
    '# 同学问答',
    '',
    '欢迎提问与解答。',
    '',
  ].join('\n');

  async function seedApprovedSubmission(
    ctx: Awaited<ReturnType<typeof testContext>>,
    input: {
      authorId: string;
      reviewerId: string;
      title: string;
      pagePath: string;
      payload: SubmissionPayload;
      creditTrailer?: string;
      pageSource?: string;
    },
  ) {
    const subId = randomUUID();
    const jobId = randomUUID();
    const patchId = randomUUID();
    await ctx.db.query(
      `INSERT INTO submissions(
         id, author_user_id, type, status, title, payload, target_key, page_path,
         credit_mode, current_revision_no, decided_by_user_id, decided_at, awarded_points, git_sync_status
       ) VALUES ($1, $2, $3, 'approved', $4, $5::jsonb, $6, $7, 'public', 1, $8, now() - interval '20 minutes', 15, 'pending')`,
      [
        subId,
        input.authorId,
        input.payload.type,
        input.title,
        JSON.stringify(input.payload),
        input.pagePath,
        input.pagePath,
        input.reviewerId,
      ],
    );
    await ctx.db.query(
      `INSERT INTO git_sync_jobs(id, submission_id, status, credit_trailer, created_at)
       VALUES ($1, $2, 'pending', $3, now() - interval '20 minutes')`,
      [
        jobId,
        subId,
        input.creditTrailer ?? 'Co-authored-by: 林同学 <u-lin@users.noreply.scswiki.com>',
      ],
    );
    if (input.payload.type !== 'course_material') {
      await ctx.db.query(
        `INSERT INTO knowledge_patches(id, submission_id, op, target_url, page_source, status)
         VALUES ($1, $2, 'replace_page', $3, $4, 'active')
         ON CONFLICT DO NOTHING`,
        [patchId, subId, input.pagePath, input.pageSource ?? faqBase],
      );
    }
    return { subId, jobId, patchId };
  }

  async function seedUsers(ctx: Awaited<ReturnType<typeof testContext>>) {
    const authorId = randomUUID();
    const reviewerId = randomUUID();
    await ctx.db.query(
      "INSERT INTO users(id, handle, display_name, role) VALUES ($1, 'u-author01', '林同学', 'student'), ($2, 'u-review01', '周审核', 'admin')",
      [authorId, reviewerId],
    );
    return { authorId, reviewerId };
  }

  it('batches submissions deterministically, writes trailers & neutralised PR body, auto-merges on green check, and enqueues knowledge.reindex', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    const s1 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '图书馆预约 @admin #42',
      pagePath: '/faq/community',
      creditTrailer: 'Co-authored-by: 林同学 <12345+lin@users.noreply.github.com>',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '图书馆怎么预约座位',
        answer: '可以通过学校企业微信工作台进入图书馆座位预约系统。',
        sourceType: 'experience',
        sources: [],
      },
      pageSource: '', // skip active conflict on second seed below
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [s1.subId]);

    const s2 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '校园网登录说明 #99',
      pagePath: '/faq/community',
      creditTrailer: 'SCS-Contributor: anonymous',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '宿舍校园网如何认证',
        answer: '连接校园网后打开认证页面输入学号密码即可完成登录。',
        sourceType: 'experience',
        sources: [],
      },
    });

    const planRes = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    expect(planRes.status).toBe('pr_open');
    if (planRes.status !== 'pr_open') throw new Error('expected pr_open');

    const expectedBranch = computeBatchBranch([s1.subId, s2.subId]);
    expect(planRes.branch).toBe(expectedBranch);
    expect(expectedBranch).toBe(`content-sync/${computeBatchKey([s2.subId, s1.subId])}`);

    const pr = await fakeGh.getPull(planRes.prNumber);
    expect(pr.title).toBe('content: 发布 2 条社区投稿');
    expect(pr.body).not.toContain('@admin');
    expect(pr.body).not.toContain('#42');
    expect(pr.body).not.toContain('#99');
    expect(pr.body).toContain(s1.subId);
    expect(pr.body).toContain(s2.subId);

    const branchCommits = await fakeGh.listCommits({ sha: planRes.headSha });
    expect(branchCommits[1].message).toContain(`SCS-Submission: ${s1.subId}`);
    expect(branchCommits[1].message).toContain(
      'Co-authored-by: 林同学 <12345+lin@users.noreply.github.com>',
    );
    expect(branchCommits[0].message).toContain(`SCS-Submission: ${s2.subId}`);
    expect(branchCommits[0].message).toContain('SCS-Contributor: anonymous');

    // Before check runs complete -> waiting_checks
    const waitRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(waitRes.status).toBe('waiting_checks');

    // Mark check run green -> auto-merge!
    fakeGh.checks.set(planRes.headSha, [
      {
        id: 1,
        name: 'check',
        status: 'completed',
        conclusion: 'success',
        htmlUrl: 'https://github.com/org/repo/runs/1',
      },
    ]);
    const recRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(recRes.status).toBe('merged');
    expect(fakeGh.mergedPulls).toHaveLength(1);
    expect(fakeGh.mergedPulls[0].method).toBe('merge');

    const jobs = await ctx.db.query<{ status: string; merge_commit_sha: string }>(
      'SELECT status, merge_commit_sha FROM git_sync_jobs ORDER BY created_at ASC',
    );
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.status === 'synced' && j.merge_commit_sha.length === 40)).toBe(true);

    const [patch] = await ctx.db.query<{ synced_commit: string }>(
      'SELECT synced_commit FROM knowledge_patches WHERE submission_id = $1',
      [s2.subId],
    );
    expect(patch.synced_commit).toBe(jobs[1].merge_commit_sha);

    const reindexJobs = await ctx.db.query(
      "SELECT id FROM outbox_jobs WHERE topic = 'knowledge.reindex'",
    );
    expect(reindexJobs).toHaveLength(1);
  });

  it('isolates multi-submission batches on CI failure and marks single-job CI failure terminal', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    const s1 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '第一条问答',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '第一条测试问题是什么',
        answer: '第一条测试问题的详细回答说明。',
        sourceType: 'experience',
        sources: [],
      },
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [s1.subId]);
    const s2 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '第二条问答',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '第二条测试问题是什么',
        answer: '第二条测试问题的详细回答说明。',
        sourceType: 'experience',
        sources: [],
      },
    });

    const batchPlan = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (batchPlan.status !== 'pr_open') throw new Error('expected pr_open');

    // Fail CI on 2-job batch -> closes PR, deletes branch, marks isolated = true and pending
    fakeGh.checks.set(batchPlan.headSha, [
      {
        id: 2,
        name: 'check',
        status: 'completed',
        conclusion: 'failure',
        htmlUrl: 'https://github.com/org/repo/runs/999',
      },
    ]);
    const isoRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(isoRes.status).toBe('isolated_retry');
    expect(fakeGh.closedPulls).toContain(batchPlan.prNumber);

    const isolatedJobs = await ctx.db.query<{ status: string; isolated: boolean }>(
      'SELECT status, isolated FROM git_sync_jobs',
    );
    expect(isolatedJobs).toEqual([
      { status: 'pending', isolated: true },
      { status: 'pending', isolated: true },
    ]);

    // Next planNextBatch must pick ONLY 1 job because isolated = true!
    const singlePlan = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    expect(singlePlan.status).toBe('pr_open');
    if (singlePlan.status !== 'pr_open') throw new Error('expected single pr_open');
    expect(singlePlan.submissionIds).toHaveLength(1);

    // Fail CI on 1-job batch -> failed_terminal with ci_failed and check URL!
    fakeGh.checks.set(singlePlan.headSha, [
      {
        id: 3,
        name: 'check',
        status: 'completed',
        conclusion: 'failure',
        htmlUrl: 'https://github.com/org/repo/runs/1000',
      },
    ]);
    const failRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(failRes.status).toBe('ci_failed');

    const [terminalJob] = await ctx.db.query<{
      status: string;
      last_error_code: string;
      last_error_message: string;
    }>(
      'SELECT status, last_error_code, last_error_message FROM git_sync_jobs WHERE submission_id = $1',
      [singlePlan.submissionIds[0]],
    );
    expect(terminalJob.status).toBe('failed_terminal');
    expect(terminalJob.last_error_code).toBe('ci_failed');
    expect(terminalJob.last_error_message).toContain('https://github.com/org/repo/runs/1000');
  });

  it('handles takedown before merge and takedown after merge race (hiding page + admin alert)', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    const s1 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '即将被下架的投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '即将被下架的问题条目',
        answer: '需要下架的回答正文内容。',
        sourceType: 'experience',
        sources: [],
      },
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [s1.subId]);
    const s2 = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '同批次正常投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '同批次保留的问题条目',
        answer: '正常保留的回答正文内容。',
        sourceType: 'experience',
        sources: [],
      },
    });

    // 1. Takedown BEFORE merge: abandons batch, resets sibling s2 to pending with isolated unchanged (false)
    const plan1 = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (plan1.status !== 'pr_open') throw new Error('expected pr_open');

    await ctx.db.query(
      "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'taken_down' WHERE id = $1",
      [s1.jobId],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'failed_terminal' WHERE id = $1", [
      s1.subId,
    ]);

    const beforeMergeRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(beforeMergeRes.status).toBe('abandoned_takedown');
    expect(fakeGh.closedPulls).toContain(plan1.prNumber);

    const [takenDownAfterCancel] = await ctx.db.query<{
      status: string;
      batch_id: string | null;
      commit_sha: string | null;
    }>('SELECT status, batch_id, commit_sha FROM git_sync_jobs WHERE id = $1', [s1.jobId]);
    expect(takenDownAfterCancel.status).toBe('failed_terminal');
    expect(takenDownAfterCancel.batch_id).toBe(plan1.batchId);
    expect(takenDownAfterCancel.commit_sha).not.toBeNull();

    const [siblingAfterCancel] = await ctx.db.query<{ status: string; isolated: boolean }>(
      'SELECT status, isolated FROM git_sync_jobs WHERE id = $1',
      [s2.jobId],
    );
    expect(siblingAfterCancel).toEqual({ status: 'pending', isolated: false });

    // 2. Takedown AFTER merge race: takedown slips in during mergePull HTTP call!
    const plan2 = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (plan2.status !== 'pr_open') throw new Error('expected second pr_open');

    fakeGh.checks.set(plan2.headSha, [
      { id: 10, name: 'check', status: 'completed', conclusion: 'success', htmlUrl: null },
    ]);
    fakeGh.onBeforeMerge = async () => {
      // Simulate admin takedown committing right as GitHub merges the PR!
      await ctx.db.query(
        "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'taken_down' WHERE id = $1",
        [s2.jobId],
      );
      await ctx.db.query(
        "UPDATE knowledge_patches SET status = 'revoked', retired_at = now() WHERE submission_id = $1",
        [s2.subId],
      );
    };

    const raceRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(raceRes.status).toBe('merged');

    const [racedJob] = await ctx.db.query<{
      status: string;
      last_error_code: string | null;
      merge_commit_sha: string | null;
    }>('SELECT status, last_error_code, merge_commit_sha FROM git_sync_jobs WHERE id = $1', [
      s2.jobId,
    ]);
    expect(racedJob.status).toBe('synced');
    expect(racedJob.last_error_code).toBeNull();
    expect(racedJob.merge_commit_sha).toHaveLength(40);

    const [hiddenPatch] = await ctx.db.query<{
      status: string;
      page_source: string;
      synced_commit: string | null;
      chunks: number;
    }>(
      `SELECT p.status, p.page_source, p.synced_commit,
              (SELECT count(*)::int FROM knowledge_patch_chunks c WHERE c.patch_id = p.id) AS chunks
       FROM knowledge_patches p
       WHERE p.submission_id = $1`,
      [s2.subId],
    );
    expect(hiddenPatch).toEqual({
      status: 'active',
      page_source: '',
      synced_commit: null,
      chunks: 0,
    });

    const alerts = await ctx.db.query(
      "SELECT id FROM audit_logs WHERE action = 'git_sync.merged_after_takedown' AND entity_id = $1",
      [s2.subId],
    );
    expect(alerts).toHaveLength(1);
  });

  it('supports clean 3-way merge (mergedFromBase) in planner when base changed without conflict', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();

    const originalDoc = `${faqBase}\n## 第一节\n\n原始第一段。\n\n## 第二节\n\n原始第二段。\n`;
    const mainUpdatedDoc = `${faqBase}\n## 第一节\n\n主干已更新第一段。\n\n## 第二节\n\n原始第二段。\n`;
    const proposedBody = `${splitPage(originalDoc).body.replace('原始第二段。', '投稿更新第二段。')}`;
    const baseCommit = '9'.repeat(40);

    await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '更新第二节说明',
      pagePath: '/faq/community',
      payload: {
        type: 'page_revision',
        pagePath: '/faq/community',
        baseCommit,
        baseSha256: sha256(originalDoc),
        proposedBody,
        summary: '补充并更新第二节内容',
        reason: '原说明已更新细节',
        sourceUrls: [],
      },
    });

    const res = await planNextBatch(ctx, {
      github: fakeGh,
      repoReader: createMemoryRepo({ 'docs/faq/community.md': mainUpdatedDoc }),
      readAtCommit: async (commit, path) =>
        commit === baseCommit && path === 'docs/faq/community.md' ? originalDoc : null,
    });
    expect(res.status).toBe('pr_open');
    if (res.status !== 'pr_open') throw new Error('expected pr_open');
    expect(res.mergedFromBaseIds).toHaveLength(1);
  });

  it('enforces min-interval + manual git_sync.run trigger, skips hidden pages, marks main trailers synced, and handles PR close/conflict/missing-checks/405', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '600' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    // 1. Fresh job younger than 600s waits until manual git_sync.run audit row is written
    const sFresh = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '等待间隔的投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '间隔期内是否会等待发布',
        answer: '在最小间隔未到且未满十条时会等待下一次触发。',
        sourceType: 'experience',
        sources: [],
      },
    });
    await ctx.db.query('UPDATE git_sync_jobs SET created_at = now() WHERE id = $1', [sFresh.jobId]);

    expect((await planNextBatch(ctx, { github: fakeGh, repoReader: repo })).status).toBe(
      'waiting_interval',
    );

    // Hide the page with active page_source = '' -> skipped by planner
    await ctx.db.query("UPDATE knowledge_patches SET page_source = '' WHERE submission_id = $1", [
      sFresh.subId,
    ]);
    await ctx.db.query(
      "INSERT INTO audit_logs(actor_type, actor_user_id, action, entity_type, entity_id) VALUES ('user', $1, 'git_sync.run', 'git_sync', 'manual')",
      [reviewerId],
    );
    expect((await planNextBatch(ctx, { github: fakeGh, repoReader: repo })).status).toBe('idle');

    // Unhide page -> manual trigger starts batch immediately!
    await ctx.db.query('UPDATE knowledge_patches SET page_source = $2 WHERE submission_id = $1', [
      sFresh.subId,
      faqBase,
    ]);

    // First verify F5.7 step 1: if SCS-Submission trailer is already on main, marks synced immediately!
    const mainHead = (await fakeGh.getRef('heads/main'))!.sha;
    fakeGh.commits.set(mainHead, {
      sha: mainHead,
      treeSha: 'b'.repeat(40),
      message: `content(faq_guide): already merged\n\nSCS-Submission: ${sFresh.subId}`,
      parents: [],
    });
    const alreadyRes = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    expect(alreadyRes).toEqual({
      status: 'already_synced',
      syncedSubmissionIds: [sFresh.subId],
    });

    // 2. Test base_conflict -> failed_terminal in planner, and missing checks >10m / 405 / pr_closed in reconcile
    const sConflict = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '冲突修订投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'quick_fix',
        pagePath: '/faq/community',
        issue: 'typo',
        baseCommit: '1'.repeat(40),
        baseSha256: sha256(faqBase),
        quote: '不存在的原文片段',
        replacement: '替换后的片段',
        comment: '测试找不到原文转为冲突状态',
      },
      pageSource: faqBase,
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [sConflict.subId]);

    const sValid = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '正常问答投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '如何处理合并受阻与超时检查',
        answer: '系统会记录管理员告警并在条件恢复后继续同步。',
        sourceType: 'experience',
        sources: [],
      },
      pageSource: faqBase,
    });

    const mixedPlan = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    expect(mixedPlan.status).toBe('pr_open');
    if (mixedPlan.status !== 'pr_open') throw new Error('expected pr_open');
    expect(mixedPlan.submissionIds).toEqual([sValid.subId]);

    const [conflictRow] = await ctx.db.query<{ status: string; last_error_code: string }>(
      'SELECT status, last_error_code FROM git_sync_jobs WHERE id = $1',
      [sConflict.jobId],
    );
    expect(conflictRow).toEqual({ status: 'failed_terminal', last_error_code: 'base_conflict' });

    // >10 min without check runs -> alert, do not merge
    const futureNow = Date.now() + 11 * 60_000;
    const missingAlert = await reconcileOpenBatch(ctx, {
      github: fakeGh,
      now: () => futureNow,
    });
    expect(missingAlert.status).toBe('checks_missing_alert');
    const missingLogs = await ctx.db.query(
      "SELECT id FROM audit_logs WHERE action = 'git_sync.checks_missing'",
    );
    expect(missingLogs).toHaveLength(1);

    // 405 on mergePull -> git_sync.merge_blocked alert
    fakeGh.checks.set(mixedPlan.headSha, [
      { id: 77, name: 'check', status: 'completed', conclusion: 'success', htmlUrl: null },
    ]);
    fakeGh.mergeError = new GitHubApiError('Protected branch', 405, 'not_mergeable', false);
    const blockedRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(blockedRes.status).toBe('merge_blocked');
    fakeGh.mergeError = null;

    // Human closes PR without merging -> failed_terminal (pr_closed)
    await fakeGh.closePull(mixedPlan.prNumber);
    const closedRes = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(closedRes.status).toBe('pr_closed');
    const [closedJob] = await ctx.db.query<{ status: string; last_error_code: string }>(
      'SELECT status, last_error_code FROM git_sync_jobs WHERE id = $1',
      [sValid.jobId],
    );
    expect(closedJob).toEqual({ status: 'failed_terminal', last_error_code: 'pr_closed' });
  });

  it('runs worker.ts heartbeat on startup and releases outbox & git-sync leases on graceful stop', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_WORKER_ID: 'worker-unit-1', SCS_GIT_SYNC_ENABLED: 'false' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const seeded = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '测试租约释放',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '如何测试后台进程释放锁',
        answer: '停止后台进程时会清空当前实例持有的所有任务租约。',
        sourceType: 'experience',
        sources: [],
      },
    });

    const worker = await startWorker({
      env: ctx.env,
      db: ctx.db,
      redis: ctx.redis,
      storage: ctx.storage,
      assistant: ctx.assistant,
      overlay: ctx.overlay,
      pollIntervalMs: 60_000,
      heartbeatIntervalMs: 60_000,
      reconcileIntervalMs: 60_000,
    });

    const sys = await system(ctx);
    expect(sys.worker.lastHeartbeatAt).not.toBeNull();

    // Acquire leases owned by worker-unit-1 on both outbox_jobs and git_sync_jobs
    const outboxId = randomUUID();
    await ctx.db.query(
      `INSERT INTO outbox_jobs(id, topic, dedupe_key, payload, status, locked_by, locked_until, next_attempt_at)
       VALUES ($1, 'knowledge.reindex', 'test-lease', '{}'::jsonb, 'processing', 'worker-unit-1', now() + interval '5 minutes', now() + interval '5 minutes')`,
      [outboxId],
    );
    await ctx.db.query(
      `UPDATE git_sync_jobs SET locked_by = 'worker-unit-1', locked_until = now() + interval '5 minutes' WHERE id = $1`,
      [seeded.jobId],
    );

    await worker.stop();

    const [outboxAfter] = await ctx.db.query<{ locked_by: string | null }>(
      'SELECT locked_by FROM outbox_jobs WHERE id = $1',
      [outboxId],
    );
    const [gitAfter] = await ctx.db.query<{ locked_by: string | null }>(
      'SELECT locked_by FROM git_sync_jobs WHERE id = $1',
      [seeded.jobId],
    );
    expect(outboxAfter.locked_by).toBeNull();
    expect(gitAfter.locked_by).toBeNull();
  });

  it('reconciles storage & GitHub state in cli/reconcile.ts (--dry-run vs --apply) without ever deleting public/ keys', async () => {
    const ctx = await testContext();
    const { authorId, reviewerId } = await seedUsers(ctx);

    const promotingId = randomUUID();
    const missingPubId = randomUUID();
    const legacyPubId = randomUUID();
    const scanJson = JSON.stringify({
      detectedMime: 'application/pdf',
      entries: null,
      inflatedBytes: null,
      av: 'not_configured',
      sha256Verified: true,
    });

    await ctx.db.query(
      `INSERT INTO attachments(
         id, source, uploader_user_id, status, original_name, extension, declared_mime, detected_mime,
         size_bytes, sha256, sha256_verified_at, course_key, quarantine_key, public_key, scan_result
       ) VALUES (
         $1, 'submission', $2, 'promoting', 'notes.pdf', 'pdf', 'application/pdf', 'application/pdf',
         4096, $3, now(), 'computer-os', 'quarantine/2026/12/a.pdf', 'public/materials/computer-os/aaaaaaaaaaaa-notes.pdf', $4::jsonb
       )`,
      [promotingId, authorId, 'a'.repeat(64), scanJson],
    );
    await ctx.db.query(
      `INSERT INTO attachments(
         id, source, uploader_user_id, status, original_name, extension, declared_mime, detected_mime,
         size_bytes, sha256, sha256_verified_at, course_key, quarantine_key, public_key, scan_result, published_at
       ) VALUES (
         $1, 'submission', $2, 'public', 'lost.pdf', 'pdf', 'application/pdf', 'application/pdf',
         2048, $3, now(), 'computer-os', 'quarantine/2026/12/b.pdf', 'public/materials/computer-os/bbbbbbbbbbbb-lost.pdf', $4::jsonb, now()
       )`,
      [missingPubId, authorId, 'b'.repeat(64), scanJson],
    );
    await ctx.db.query(
      `INSERT INTO attachments(
         id, source, status, original_name, extension, declared_mime, detected_mime,
         size_bytes, sha256, sha256_verified_at, course_key, public_key, scan_result, published_at
       ) VALUES (
         $1, 'legacy_import', 'public', 'legacy.zip', 'zip', 'application/zip', 'application/zip',
         8192, $2, now(), 'web-frontend', 'public/materials/web-frontend/cccccccccccc-legacy.zip', $3::jsonb, now()
       )`,
      [legacyPubId, 'c'.repeat(64), scanJson],
    );

    const subMerged = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '已在主干的投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '已在主干的问题是什么',
        answer: '已在主干发布的问答正文。',
        sourceType: 'experience',
        sources: [],
      },
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [subMerged.subId]);
    const subPrOpen = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '已有打开 PR 的投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '已有打开拉取请求的问题',
        answer: '正在等待检查合并的问答正文。',
        sourceType: 'experience',
        sources: [],
      },
    });

    const mainSha = 'd'.repeat(40);
    const fakeGh = new FakeGitHub(mainSha);
    fakeGh.commits.set(mainSha, {
      sha: mainSha,
      treeSha: 'e'.repeat(40),
      message: `content(faq_guide): merged\n\nSCS-Submission: ${subMerged.subId}`,
      parents: [],
    });

    const openBranch = computeBatchBranch([subPrOpen.subId]);
    const prCommit = await fakeGh.createCommit({
      message: `content(faq_guide): open\n\nSCS-Submission: ${subPrOpen.subId}`,
      tree: 'e'.repeat(40),
      parents: [mainSha],
    });
    await fakeGh.createRef(`refs/heads/${openBranch}`, prCommit.sha);
    const livePr = await fakeGh.createPull({
      title: 'content: 发布 1 条社区投稿',
      head: openBranch,
      base: 'main',
      body: `- \`${subPrOpen.subId}\``,
    });

    const deleteSpy = vi.fn();
    const fakeStorage = {
      async head(key: string) {
        if (key === 'public/materials/computer-os/aaaaaaaaaaaa-notes.pdf') {
          return { size: 4096, etag: '"e1"' };
        }
        if (key === 'public/materials/web-frontend/cccccccccccc-legacy.zip') {
          return { size: 8192, etag: '"e2"' };
        }
        return null;
      },
      delete: deleteSpy,
    };
    const publicBucketListing = [
      'public/materials/computer-os/aaaaaaaaaaaa-notes.pdf',
      'public/materials/web-frontend/cccccccccccc-legacy.zip',
      'public/materials/c/ffffffffffff-untracked.pdf',
    ];

    // 1. --dry-run (default): mutates nothing, writes zero audit_logs
    const dry = await reconcileRestore(['--dry-run'], {
      env: ctx.env,
      db: ctx.db,
      storage: fakeStorage,
      github: fakeGh,
      publicKeys: publicBucketListing,
      log: () => {},
    });
    expect(dry.mode).toBe('dry_run');
    expect(dry.mutatedRows).toBe(0);
    expect(dry.attachments.promotedToPublic).toEqual([
      { id: promotingId, publicKey: 'public/materials/computer-os/aaaaaaaaaaaa-notes.pdf' },
    ]);
    expect(dry.attachments.missingPublic).toEqual([
      {
        id: missingPubId,
        publicKey: 'public/materials/computer-os/bbbbbbbbbbbb-lost.pdf',
        reason: 'missing_object',
      },
    ]);
    // legacy_import public key is NOT reported as orphan; untracked key IS reported, NEVER deleted
    expect(dry.attachments.orphanPublicKeys).toEqual([
      'public/materials/c/ffffffffffff-untracked.pdf',
    ]);
    expect(dry.gitSync.syncedFromMain).toHaveLength(1);
    expect(dry.gitSync.reattachedOpenPrs).toHaveLength(1);
    expect(deleteSpy).not.toHaveBeenCalled();

    const dryAudits = await ctx.db.query(
      "SELECT id FROM audit_logs WHERE action = 'system.reconcile'",
    );
    expect(dryAudits).toHaveLength(0);

    // 2. --apply --operator ops: promotes attachment, updates jobs/batches, audits as cli
    const applied = await reconcileRestore(['--apply', '--operator', 'ops-admin'], {
      env: ctx.env,
      db: ctx.db,
      storage: fakeStorage,
      github: fakeGh,
      publicKeys: publicBucketListing,
      log: () => {},
    });
    expect(applied.mode).toBe('apply');
    expect(applied.mutatedRows).toBeGreaterThan(0);
    expect(deleteSpy).not.toHaveBeenCalled();

    const [promotedRow] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM attachments WHERE id = $1',
      [promotingId],
    );
    expect(promotedRow.status).toBe('public');

    const [mergedJob] = await ctx.db.query<{ status: string; merge_commit_sha: string }>(
      'SELECT status, merge_commit_sha FROM git_sync_jobs WHERE id = $1',
      [subMerged.jobId],
    );
    expect(mergedJob).toEqual({ status: 'synced', merge_commit_sha: mainSha });

    const [reattachedJob] = await ctx.db.query<{ status: string; pr_number: number }>(
      'SELECT j.status, b.pr_number FROM git_sync_jobs j JOIN git_sync_batches b ON b.id = j.batch_id WHERE j.id = $1',
      [subPrOpen.jobId],
    );
    expect(reattachedJob).toEqual({ status: 'pr_open', pr_number: livePr.number });

    const [cliAudit] = await ctx.db.query<{ actor_type: string; actor_label: string }>(
      "SELECT actor_type, actor_label FROM audit_logs WHERE action = 'system.reconcile'",
    );
    expect(cliAudit).toEqual({ actor_type: 'cli', actor_label: 'ops-admin' });
  });

  it('is fail-closed when batch_id is detached or job enters base_conflict, and finalizes detached post-merge takedown', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    // Part A: Page rebuild sets one job in an open batch to failed_terminal + base_conflict (and detaches batch_id)
    const sConflict = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '重建后冲突任务',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '重建冲突任务的问题是什么',
        answer: '重建冲突任务的回答正文内容。',
        sourceType: 'experience',
        sources: [],
      },
    });
    await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [sConflict.subId]);
    const sSibling = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '同批正常任务',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '同批正常保留任务的问题',
        answer: '同批正常保留任务的回答正文。',
        sourceType: 'experience',
        sources: [],
      },
    });

    const planA = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (planA.status !== 'pr_open') throw new Error('expected pr_open');
    fakeGh.checks.set(planA.headSha, [
      { id: 101, name: 'check', status: 'completed', conclusion: 'success', htmlUrl: null },
    ]);

    // Simulate page rebuild marking sConflict failed_terminal + base_conflict with batch_id = null while batch is open
    await ctx.db.query(
      `UPDATE git_sync_jobs
       SET status = 'failed_terminal', last_error_code = 'base_conflict', batch_id = NULL, commit_sha = NULL
       WHERE id = $1`,
      [sConflict.jobId],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'failed_terminal' WHERE id = $1", [
      sConflict.subId,
    ]);

    const resA = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(resA.status).toBe('abandoned_takedown');
    expect(fakeGh.mergedPulls).toHaveLength(0);
    expect(fakeGh.closedPulls).toContain(planA.prNumber);
    expect(fakeGh.deletedRefs).toContain(`heads/${planA.branch}`);

    const [batchA] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM git_sync_batches WHERE id = $1',
      [planA.batchId],
    );
    expect(batchA.status).toBe('abandoned');
    const [siblingAfterA] = await ctx.db.query<{
      status: string;
      batch_id: string | null;
      isolated: boolean;
    }>('SELECT status, batch_id, isolated FROM git_sync_jobs WHERE id = $1', [sSibling.jobId]);
    expect(siblingAfterA).toEqual({ status: 'pending', batch_id: null, isolated: false });

    // Part B: Pre-merge fail-closed check when abandonOpenBatch detaches all batch_ids ([] returned by WHERE batch_id = $1)
    const planB = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (planB.status !== 'pr_open') throw new Error('expected second pr_open');
    let getCheckRunsHookRan = false;
    const origGetCheckRuns = fakeGh.getCheckRuns.bind(fakeGh);
    fakeGh.getCheckRuns = async (ref: string) => {
      if (!getCheckRunsHookRan) {
        getCheckRunsHookRan = true;
        // Simulate prepareTakedown + abandonOpenBatch detaching batch_id = NULL and flipping batch to abandoned mid-reconcile!
        await ctx.db.query("UPDATE git_sync_batches SET status = 'abandoned' WHERE id = $1", [
          planB.batchId,
        ]);
        await ctx.db.query(
          "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'taken_down', batch_id = NULL WHERE id = $1",
          [sSibling.jobId],
        );
      }
      return [
        { id: 102, name: 'check', status: 'completed', conclusion: 'success', htmlUrl: null },
      ];
    };

    const resB = await reconcileOpenBatch(ctx, { github: fakeGh });
    fakeGh.getCheckRuns = origGetCheckRuns;
    expect(resB.status).toBe('abandoned_takedown');
    expect(fakeGh.mergedPulls).toHaveLength(0);
    expect(fakeGh.closedPulls).toContain(planB.prNumber);

    // Part C: Post-merge takedown when prepareTakedown detached batch_id = NULL AND marked batch 'abandoned' right as merge succeeded
    const sRaced = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '合并后解绑竞态投稿',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '合并后解绑竞态能否正确隐藏页面',
        answer: '即使批次已解绑也能找回投稿并隐藏对应页面。',
        sourceType: 'experience',
        sources: [],
      },
    });
    const planC = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (planC.status !== 'pr_open') throw new Error('expected third pr_open');
    fakeGh.checks.set(planC.headSha, [
      { id: 103, name: 'check', status: 'completed', conclusion: 'success', htmlUrl: null },
    ]);
    fakeGh.onBeforeMerge = async () => {
      await ctx.db.query("UPDATE git_sync_batches SET status = 'abandoned' WHERE id = $1", [
        planC.batchId,
      ]);
      await ctx.db.query(
        "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'taken_down', batch_id = NULL WHERE id = $1",
        [sRaced.jobId],
      );
      await ctx.db.query(
        "UPDATE knowledge_patches SET status = 'revoked', retired_at = now() WHERE submission_id = $1",
        [sRaced.subId],
      );
    };
    const resC = await reconcileOpenBatch(ctx, { github: fakeGh });
    fakeGh.onBeforeMerge = undefined;
    expect(resC.status).toBe('merged');

    const [batchC] = await ctx.db.query<{ status: string; merge_commit_sha: string | null }>(
      'SELECT status, merge_commit_sha FROM git_sync_batches WHERE id = $1',
      [planC.batchId],
    );
    expect(batchC.status).toBe('merged');
    expect(batchC.merge_commit_sha).toHaveLength(40);

    const [jobC] = await ctx.db.query<{ status: string; last_error_code: string | null }>(
      'SELECT status, last_error_code FROM git_sync_jobs WHERE id = $1',
      [sRaced.jobId],
    );
    expect(jobC).toEqual({ status: 'synced', last_error_code: null });

    const [patchC] = await ctx.db.query<{ status: string; page_source: string }>(
      'SELECT status, page_source FROM knowledge_patches WHERE submission_id = $1',
      [sRaced.subId],
    );
    expect(patchC).toEqual({ status: 'active', page_source: '' });
  });

  it('reruns timed_out / cancelled CI check at most once, marking 2nd timeout failed_terminal (F5.6)', async () => {
    const ctx = await testContext({
      env: testEnv({ SCS_GIT_SYNC_ENABLED: 'true', SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0' }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const fakeGh = new FakeGitHub();
    const repo = createMemoryRepo({ 'docs/faq/community.md': faqBase });

    const sub = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '超时重试一次测试',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '连续两次检查超时会如何处理',
        answer: '第一次超时会重建分支重试一次，第二次超时直接标记终止失败。',
        sourceType: 'experience',
        sources: [],
      },
    });

    // 1st PR -> timed_out -> failed_retryable (ci_timeout)
    const pr1 = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (pr1.status !== 'pr_open') throw new Error('expected 1st pr_open');
    fakeGh.checks.set(pr1.headSha, [
      {
        id: 201,
        name: 'check',
        status: 'completed',
        conclusion: 'timed_out',
        htmlUrl: 'https://github.com/org/repo/runs/201',
      },
    ]);
    const rec1 = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(rec1.status).toBe('ci_timeout_rebuild');

    const [afterFirst] = await ctx.db.query<{
      status: string;
      last_error_code: string;
      attempts: number;
    }>('SELECT status, last_error_code, attempts FROM git_sync_jobs WHERE id = $1', [sub.jobId]);
    expect(afterFirst).toEqual({
      status: 'failed_retryable',
      last_error_code: 'ci_timeout',
      attempts: 1,
    });

    // 2nd PR -> planner transitions to pr_open while preserving ci_timeout marker
    const pr2 = await planNextBatch(ctx, { github: fakeGh, repoReader: repo });
    if (pr2.status !== 'pr_open') throw new Error('expected 2nd pr_open');

    // 2nd timeout -> MUST transition to failed_terminal (ci_failed), NOT retry up to 8x!
    fakeGh.checks.set(pr2.headSha, [
      {
        id: 202,
        name: 'check',
        status: 'completed',
        conclusion: 'timed_out',
        htmlUrl: 'https://github.com/org/repo/runs/202',
      },
    ]);
    const rec2 = await reconcileOpenBatch(ctx, { github: fakeGh });
    expect(rec2.status).toBe('ci_failed');

    const [afterSecond] = await ctx.db.query<{
      status: string;
      last_error_code: string;
      last_error_message: string;
      attempts: number;
    }>(
      'SELECT status, last_error_code, last_error_message, attempts FROM git_sync_jobs WHERE id = $1',
      [sub.jobId],
    );
    expect(afterSecond.status).toBe('failed_terminal');
    expect(afterSecond.last_error_code).toBe('ci_failed');
    expect(afterSecond.attempts).toBe(2);
    expect(afterSecond.last_error_message).toContain('https://github.com/org/repo/runs/202');
  });

  it('records matching commit.sha (not mainRef.sha) on main trailer hits, guards stale git_sync.run, and syncs standalone content clone', async () => {
    const execAsync = promisify(execFile);
    const tempRoot = await mkdtemp(join(tmpdir(), 'scs-git-clone-test-'));
    try {
      const originDir = join(tempRoot, 'origin.git');
      const writerDir = join(tempRoot, 'writer');
      const cloneDir = join(tempRoot, 'content-clone');
      const quickCodesPath = 'packages/shared/src/data/quick-codes.json';
      const pagesJsonPath = 'docs/.vitepress/data/community-pages.json';

      await execAsync('git', ['init', '--bare', '--initial-branch=main', originDir]);
      await execAsync('git', ['clone', originDir, writerDir]);
      await execAsync('git', ['-C', writerDir, 'config', 'user.name', 'Test Maintainer']);
      await execAsync('git', ['-C', writerDir, 'config', 'user.email', 'test@example.com']);

      await mkdir(join(writerDir, 'docs/faq'), { recursive: true });
      await mkdir(join(writerDir, 'docs/.vitepress/data'), { recursive: true });
      await mkdir(join(writerDir, 'packages/shared/src/data'), { recursive: true });
      await writeFile(join(writerDir, 'docs/faq/community.md'), faqBase);
      await writeFile(join(writerDir, pagesJsonPath), '{"version":1,"pages":[]}\n');
      await writeFile(join(writerDir, quickCodesPath), '[]\n');
      await writeFile(
        join(writerDir, '.markdownlint-cli2.yaml'),
        await readFile('.markdownlint-cli2.yaml', 'utf8'),
      );
      await execAsync('git', ['-C', writerDir, 'add', '.']);
      await execAsync('git', ['-C', writerDir, 'commit', '-m', 'chore: init']);
      await execAsync('git', ['-C', writerDir, 'push', 'origin', 'main']);

      // Clone standalone SCS_CONTENT_REPO_DIR at initial commit
      await execAsync('git', ['clone', '--branch', 'main', originDir, cloneDir]);

      // Advance origin/main in writerDir with a maintainer edit (so cloneDir HEAD !== mainRef.sha!)
      const updatedFaqOnOrigin = `${faqBase}\n## 维护组新增问答\n\n这是主干上最新同步的内容。\n`;
      await writeFile(join(writerDir, 'docs/faq/community.md'), updatedFaqOnOrigin);
      await execAsync('git', ['-C', writerDir, 'add', '.']);
      await execAsync('git', ['-C', writerDir, 'commit', '-m', 'docs: maintainer update']);
      await execAsync('git', ['-C', writerDir, 'push', 'origin', 'main']);
      const newMainSha = (
        await execAsync('git', ['-C', writerDir, 'rev-parse', 'HEAD'])
      ).stdout.trim();

      const ctx = await testContext({
        env: testEnv({
          SCS_CONTENT_REPO_DIR: cloneDir,
          SCS_GIT_SYNC_ENABLED: 'true',
          SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '600',
        }),
      });
      const { authorId, reviewerId } = await seedUsers(ctx);

      // 1. Write an old empty-queue git_sync.run BEFORE the new job's created_at -> must NOT fire!
      await ctx.db.query(
        `INSERT INTO audit_logs(occurred_at, actor_type, actor_user_id, action, entity_type, entity_id)
         VALUES (now() - interval '30 minutes', 'user', $1, 'git_sync.run', 'git_sync', 'manual')`,
        [reviewerId],
      );
      const sNew = await seedApprovedSubmission(ctx, {
        authorId,
        reviewerId,
        title: '验证克隆同步的问答',
        pagePath: '/faq/community',
        payload: {
          type: 'faq_guide',
          kind: 'faq',
          target: '/faq/community',
          question: '独立内容克隆会自动拉取最新主干吗',
          answer: '当本地克隆头指针落后于远端主干时会自动拉取并重置到最新主干。',
          sourceType: 'experience',
          sources: [],
        },
      });
      await ctx.db.query('UPDATE git_sync_jobs SET created_at = now() WHERE id = $1', [sNew.jobId]);

      const fakeGh = new FakeGitHub(newMainSha);
      expect((await planNextBatch(ctx, { github: fakeGh })).status).toBe('waiting_interval');

      // Now trigger manual git_sync.run AFTER job creation -> fires and syncs cloneDir to newMainSha!
      await ctx.db.query(
        `INSERT INTO audit_logs(occurred_at, actor_type, actor_user_id, action, entity_type, entity_id)
         VALUES (now() + interval '1 second', 'user', $1, 'git_sync.run', 'git_sync', 'manual')`,
        [reviewerId],
      );
      const planRes = await planNextBatch(ctx, { github: fakeGh });
      expect(planRes.status).toBe('pr_open');

      const cloneHeadAfter = (
        await execAsync('git', ['-C', cloneDir, 'rev-parse', 'HEAD'])
      ).stdout.trim();
      expect(cloneHeadAfter).toBe(newMainSha);
      const pushedBlob = [...fakeGh.blobs.values()][0] ?? '';
      expect(pushedBlob).toContain('维护组新增问答');
      expect(pushedBlob).toContain('独立内容克隆会自动拉取最新主干吗？');

      // 2. Verify commit.sha (not mainRef.sha) is recorded when SCS-Submission trailer is in an ancestor commit on main!
      await ctx.db.query("UPDATE git_sync_batches SET status = 'abandoned' WHERE status = 'open'");
      const sAncestor = await seedApprovedSubmission(ctx, {
        authorId,
        reviewerId,
        title: '祖先提交已合并投稿',
        pagePath: '/faq/community',
        payload: {
          type: 'faq_guide',
          kind: 'faq',
          target: '/faq/community',
          question: '祖先提交的哈希是否精准记录',
          answer: '记录实际包含投稿尾注的提交哈希而非主干最新头指针。',
          sourceType: 'experience',
          sources: [],
        },
      });
      await ctx.db.query('DELETE FROM knowledge_patches WHERE submission_id = $1', [sNew.subId]);
      const sAncestorCli = await seedApprovedSubmission(ctx, {
        authorId,
        reviewerId,
        title: '命令行恢复祖先提交投稿',
        pagePath: '/faq/community',
        payload: {
          type: 'faq_guide',
          kind: 'faq',
          target: '/faq/community',
          question: '命令行对账是否同样记录精准提交哈希',
          answer: '命令行恢复对账同样记录匹配尾注的具体提交哈希。',
          sourceType: 'experience',
          sources: [],
        },
      });

      const ancestorSha1 = '1111111111111111111111111111111111111111';
      const ancestorSha2 = '2222222222222222222222222222222222222222';
      const newerRemovalHead = '3333333333333333333333333333333333333333';
      const ghAncestry = new FakeGitHub(newerRemovalHead);
      ghAncestry.commits.set(ancestorSha1, {
        sha: ancestorSha1,
        treeSha: 'b'.repeat(40),
        message: `content(faq_guide): first\n\nSCS-Submission: ${sAncestor.subId}`,
        parents: [],
      });
      ghAncestry.commits.set(ancestorSha2, {
        sha: ancestorSha2,
        treeSha: 'b'.repeat(40),
        message: `content(faq_guide): second\n\nSCS-Submission: ${sAncestorCli.subId}`,
        parents: [ancestorSha1],
      });
      ghAncestry.commits.set(newerRemovalHead, {
        sha: newerRemovalHead,
        treeSha: 'b'.repeat(40),
        message: 'chore: subsequent commit on main',
        parents: [ancestorSha2],
      });

      // Test cli/reconcile.ts records ancestorSha2 (not newerRemovalHead) AND abandons stale open batches even with 0 open PRs
      const [staleOpen] = await ctx.db.query<{ id: string }>(
        "INSERT INTO git_sync_batches(branch, status) VALUES ('content-sync/stale0000000', 'open') RETURNING id",
      );
      // Put sAncestor on hold temporarily so only sAncestorCli is checked by CLI first, or check both!
      await ctx.db.query(
        "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'ci_failed' WHERE id = $1",
        [sAncestor.jobId],
      );

      // Also test S3 ListObjectsV2Command pagination in cli/reconcile.ts when publicKeys is not injected
      const s3Env = testEnv({
        SCS_STORAGE_ENDPOINT: 'https://s3.example.invalid',
        SCS_STORAGE_ACCESS_KEY_ID: 'AKIATEST123456',
        SCS_STORAGE_SECRET_ACCESS_KEY: 'secret-access-key-test-value',
        SCS_STORAGE_PUBLIC_BUCKET: 'scs-public',
        SCS_STORAGE_QUARANTINE_BUCKET: 'scs-quarantine',
        SCS_STORAGE_PUBLIC_BASE_URL: MATERIAL_CDN_ORIGIN,
      });
      let listPages = 0;
      const cliReport = await reconcileRestore(['--apply', '--operator', 'ops-verify'], {
        env: s3Env,
        db: ctx.db,
        storage: { head: async () => null },
        github: ghAncestry,
        s3Send: async (cmd) => {
          listPages += 1;
          if (!cmd.input.ContinuationToken) {
            return {
              $metadata: {},
              IsTruncated: true,
              NextContinuationToken: 'page-2',
              Contents: [{ Key: 'public/materials/c/111111111111-orphan-one.pdf' }],
            };
          }
          return {
            $metadata: {},
            IsTruncated: false,
            Contents: [{ Key: 'public/materials/os/222222222222-orphan-two.pdf' }],
          };
        },
        log: () => {},
      });

      expect(listPages).toBe(2);
      expect(cliReport.attachments.orphanPublicKeys).toEqual([
        'public/materials/c/111111111111-orphan-one.pdf',
        'public/materials/os/222222222222-orphan-two.pdf',
      ]);
      expect(cliReport.gitSync.abandonedOpenBatches).toEqual([
        { batchId: staleOpen.id, branch: 'content-sync/stale0000000' },
      ]);

      const [staleAfter] = await ctx.db.query<{ status: string }>(
        'SELECT status FROM git_sync_batches WHERE id = $1',
        [staleOpen.id],
      );
      expect(staleAfter.status).toBe('abandoned');

      const [cliSynced] = await ctx.db.query<{ merge_commit_sha: string }>(
        'SELECT merge_commit_sha FROM git_sync_jobs WHERE id = $1',
        [sAncestorCli.jobId],
      );
      expect(cliSynced.merge_commit_sha).toBe(ancestorSha2);

      // Now park sNew and re-enable sAncestor as pending to test planner.ts records ancestorSha1 (not newerRemovalHead)
      await ctx.db.query(
        "UPDATE git_sync_jobs SET status = 'failed_terminal', last_error_code = 'pr_closed' WHERE id = $1",
        [sNew.jobId],
      );
      await ctx.db.query(
        "UPDATE git_sync_jobs SET status = 'pending', last_error_code = NULL, created_at = now() - interval '20 minutes' WHERE id = $1",
        [sAncestor.jobId],
      );
      const planAnc = await planNextBatch(ctx, {
        github: ghAncestry,
        repoReader: createMemoryRepo({ 'docs/faq/community.md': faqBase }),
      });
      expect(planAnc).toEqual({
        status: 'already_synced',
        syncedSubmissionIds: [sAncestor.subId],
      });
      const [plannerSynced] = await ctx.db.query<{ merge_commit_sha: string }>(
        'SELECT merge_commit_sha FROM git_sync_jobs WHERE id = $1',
        [sAncestor.jobId],
      );
      expect(plannerSynced.merge_commit_sha).toBe(ancestorSha1);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('never strands git_sync_jobs in syncing when GitHub client config is missing and recovers orphaned syncing jobs after lease expiry', async () => {
    const ctx = await testContext({
      env: testEnv({
        SCS_GIT_SYNC_ENABLED: 'true',
        SCS_GIT_SYNC_MIN_INTERVAL_SECONDS: '0',
        SCS_GITHUB_REPOSITORY: '',
      }),
    });
    const { authorId, reviewerId } = await seedUsers(ctx);
    const seeded = await seedApprovedSubmission(ctx, {
      authorId,
      reviewerId,
      title: '缺少 GitHub 凭据时不卡死 syncing 测试',
      pagePath: '/faq/community',
      payload: {
        type: 'faq_guide',
        kind: 'faq',
        target: '/faq/community',
        question: '缺少凭据时同步任务如何回退',
        answer: '自动进入 failed_retryable 并记录错误信息，绝不永久卡在 syncing。',
        sourceType: 'experience',
        sources: [],
      },
    });

    // 1. No deps.github passed and SCS_GITHUB_REPOSITORY unset -> getContextGitHubClient throws inside try/catch!
    const planRes = await planNextBatch(ctx);
    expect(planRes).toEqual({
      status: 'retry_scheduled',
      errorCode: 'sync_error',
    });
    const [afterMissing] = await ctx.db.query<{
      status: string;
      last_error_code: string | null;
      locked_by: string | null;
    }>('SELECT status, last_error_code, locked_by FROM git_sync_jobs WHERE id = $1', [
      seeded.jobId,
    ]);
    expect(afterMissing).toEqual({
      status: 'failed_retryable',
      last_error_code: 'sync_error',
      locked_by: null,
    });

    // 2. Simulate a crashed worker leaving an orphaned syncing row (`batch_id IS NULL, locked_until < now()`)
    await ctx.db.query(
      `UPDATE git_sync_jobs
       SET status = 'syncing',
           batch_id = NULL,
           locked_by = 'crashed-worker',
           locked_until = now() - interval '1 minute',
           last_error_code = NULL
       WHERE id = $1`,
      [seeded.jobId],
    );
    await ctx.db.query("UPDATE submissions SET git_sync_status = 'syncing' WHERE id = $1", [
      seeded.subId,
    ]);

    const fakeGh = new FakeGitHub();
    await planNextBatch(ctx, {
      github: fakeGh,
      repoReader: createMemoryRepo({ 'docs/faq/community.md': faqBase }),
    });
    const [recovered] = await ctx.db.query<{ status: string; last_error_code: string | null }>(
      'SELECT status, last_error_code FROM git_sync_jobs WHERE id = $1',
      [seeded.jobId],
    );
    expect(recovered).toEqual({
      status: 'failed_retryable',
      last_error_code: 'lease_expired',
    });
  });
});
