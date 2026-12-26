import { z } from 'zod';
import type { GitHubTokenProvider } from './github-app';

const MAX_ERROR_LENGTH = 500;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class GitSyncPathError extends Error {
  readonly code = 'forbidden_path' as const;
  constructor(readonly path: string) {
    super(`Disallowed Git sync target path: ${path.slice(0, 120)}`);
    this.name = 'GitSyncPathError';
  }
}

export type GitHubErrorCode =
  | 'network_error'
  | 'rate_limited'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'not_mergeable'
  | 'conflict'
  | 'unprocessable'
  | 'server_error'
  | 'http_error';

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: GitHubErrorCode,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
}

/**
 * F5.2 strict path guard:
 * Allows ONLY:
 * - docs/**\/*.md (excluding hidden directories like .vitepress/ and static assets under public/)
 * - docs/.vitepress/data/community-*.json
 * - packages/shared/src/data/quick-codes.json
 */
export function isAllowedSyncPath(path: string): boolean {
  if (
    !path ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.startsWith('/') ||
    path.endsWith('/') ||
    path.includes('//') ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)
  ) {
    return false;
  }
  if (path === 'packages/shared/src/data/quick-codes.json') return true;
  if (/^docs\/\.vitepress\/data\/community-[a-z0-9-]+\.json$/.test(path)) return true;
  if (/^docs\/(?!\.vitepress\/|public\/)(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$/.test(path)) return true;
  return false;
}

export function assertAllowedSyncPath(path: string): void {
  if (!isAllowedSyncPath(path)) {
    throw new GitSyncPathError(path);
  }
}

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '[REDACTED]')
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|v1\.[0-9a-f]{32,})\b/gi,
      '[REDACTED]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\b(?:Bearer|token|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '[REDACTED]')
    .replace(/(?:access_token|client_secret|token|password|secret)=[^&\s"']+/gi, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  const points = [...out];
  return points.length > MAX_ERROR_LENGTH
    ? `${points.slice(0, MAX_ERROR_LENGTH - 1).join('')}…`
    : out;
}

export function parseRetryAfterMs(
  headers: Headers,
  nowMs = Date.now(),
): {
  retryAfterMs: number | null;
  hasRateLimitSignal: boolean;
  explicitlyNotRateLimited: boolean;
} {
  const retryAfter = headers.get('retry-after')?.trim();
  if (retryAfter) {
    if (/^\d+$/.test(retryAfter)) {
      return {
        retryAfterMs: Math.max(0, Number(retryAfter) * 1000),
        hasRateLimitSignal: true,
        explicitlyNotRateLimited: false,
      };
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      return {
        retryAfterMs: Math.max(0, parsedDate - nowMs),
        hasRateLimitSignal: true,
        explicitlyNotRateLimited: false,
      };
    }
  }

  const remaining = headers.get('x-ratelimit-remaining')?.trim();
  const reset = headers.get('x-ratelimit-reset')?.trim();
  if (
    remaining !== undefined &&
    remaining !== null &&
    /^\d+$/.test(remaining) &&
    Number(remaining) > 0
  ) {
    return { retryAfterMs: null, hasRateLimitSignal: false, explicitlyNotRateLimited: true };
  }
  if (reset && /^\d+$/.test(reset)) {
    return {
      retryAfterMs: Math.max(0, Number(reset) * 1000 - nowMs),
      hasRateLimitSignal: true,
      explicitlyNotRateLimited: false,
    };
  }
  if (remaining === '0') {
    return { retryAfterMs: 60_000, hasRateLimitSignal: true, explicitlyNotRateLimited: false };
  }
  return { retryAfterMs: null, hasRateLimitSignal: false, explicitlyNotRateLimited: false };
}

export type GitHubRef = { ref: string; sha: string };

export type GitHubCommitSummary = {
  sha: string;
  treeSha: string;
  message: string;
  parents: string[];
};

export type GitHubTreeEntryInput = {
  path: string;
  sha: string;
  mode?: '100644';
  type?: 'blob';
};

export type GitHubPull = {
  number: number;
  htmlUrl: string;
  state: 'open' | 'closed';
  merged: boolean;
  mergeable: boolean | null;
  mergeCommitSha: string | null;
  headRef: string;
  headSha: string;
  baseRef: string;
  baseSha: string;
  title: string;
  body: string | null;
};

export type GitHubCheckRun = {
  id: number;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion:
    | 'success'
    | 'failure'
    | 'neutral'
    | 'cancelled'
    | 'skipped'
    | 'timed_out'
    | 'action_required'
    | 'stale'
    | 'startup_failure'
    | null;
  htmlUrl: string | null;
};

export interface GitHubClient {
  getRef(ref: string): Promise<GitHubRef | null>;
  createRef(ref: string, sha: string): Promise<GitHubRef>;
  updateRef(ref: string, sha: string, force?: boolean): Promise<GitHubRef>;
  deleteRef(ref: string): Promise<void>;
  getCommit(sha: string): Promise<GitHubCommitSummary>;
  listCommits(options?: {
    sha?: string;
    since?: string;
    perPage?: number;
    page?: number;
  }): Promise<GitHubCommitSummary[]>;
  createBlob(content: string, encoding?: 'utf-8' | 'base64'): Promise<{ sha: string }>;
  createTree(baseTree: string, entries: readonly GitHubTreeEntryInput[]): Promise<{ sha: string }>;
  createCommit(input: {
    message: string;
    tree: string;
    parents: readonly string[];
  }): Promise<GitHubCommitSummary>;
  listPulls(options?: {
    state?: 'open' | 'closed' | 'all';
    head?: string;
    base?: string;
    perPage?: number;
  }): Promise<GitHubPull[]>;
  getPull(prNumber: number): Promise<GitHubPull>;
  createPull(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<GitHubPull>;
  closePull(prNumber: number): Promise<GitHubPull>;
  mergePull(
    prNumber: number,
    headSha: string,
    mergeMethod?: 'merge',
  ): Promise<{ sha: string; merged: boolean }>;
  getCheckRuns(ref: string): Promise<GitHubCheckRun[]>;
}

export interface GitHubClientOptions {
  repository: string;
  tokenProvider: GitHubTokenProvider;
  fetch?: typeof globalThis.fetch;
  apiBaseUrl?: string;
  timeoutMs?: number;
  now?: () => number;
}

const refResponseSchema = z.object({
  ref: z.string(),
  object: z.object({ sha: z.string() }),
});

const shaOnlySchema = z.object({ sha: z.string() });

const gitCommitResponseSchema = z.object({
  sha: z.string(),
  message: z.string().optional(),
  tree: z.object({ sha: z.string() }).optional(),
  commit: z
    .object({
      message: z.string(),
      tree: z.object({ sha: z.string() }).optional(),
    })
    .optional(),
  parents: z.array(z.object({ sha: z.string() })).optional(),
});

const pullResponseSchema = z.object({
  number: z.number().int(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  mergeable: z.boolean().nullable().optional(),
  merge_commit_sha: z.string().nullable().optional(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string(), sha: z.string() }),
  title: z.string(),
  body: z.string().nullable().optional(),
});

const mergeResponseSchema = z.object({
  sha: z.string(),
  merged: z.boolean(),
});

const checkRunsResponseSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.enum(['queued', 'in_progress', 'completed']),
      conclusion: z
        .enum([
          'success',
          'failure',
          'neutral',
          'cancelled',
          'skipped',
          'timed_out',
          'action_required',
          'stale',
          'startup_failure',
        ])
        .nullable()
        .optional(),
      html_url: z.string().nullable().optional(),
    }),
  ),
});

function normalizeRefPath(ref: string): string {
  return ref.replace(/^\/+/, '').replace(/^refs\//, '');
}

function encodeRefPath(ref: string): string {
  return normalizeRefPath(ref).split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

function toPull(raw: z.infer<typeof pullResponseSchema>): GitHubPull {
  return {
    number: raw.number,
    htmlUrl: raw.html_url,
    state: raw.state,
    merged: Boolean(raw.merged ?? raw.merged_at),
    mergeable: raw.mergeable ?? null,
    mergeCommitSha: raw.merge_commit_sha ?? null,
    headRef: raw.head.ref,
    headSha: raw.head.sha,
    baseRef: raw.base.ref,
    baseSha: raw.base.sha,
    title: raw.title,
    body: raw.body ?? null,
  };
}

function toCommitSummary(raw: z.infer<typeof gitCommitResponseSchema>): GitHubCommitSummary {
  return {
    sha: raw.sha,
    treeSha: raw.tree?.sha ?? raw.commit?.tree?.sha ?? '',
    message: raw.message ?? raw.commit?.message ?? '',
    parents: (raw.parents ?? []).map((p) => p.sha),
  };
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const repository = options.repository.trim();
  if (!REPO_PATTERN.test(repository)) {
    throw new Error('Invalid GitHub repository format; expected owner/repo');
  }
  const [owner, repo] = repository.split('/');
  const baseUrl = `${(options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '')}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const now = options.now ?? Date.now;

  async function requestRaw(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    subpath: string,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    const usedTokens: string[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let token: string;
      try {
        token = await options.tokenProvider.getToken();
      } catch (error) {
        const message = redactSecrets(
          error instanceof Error ? error.message : 'Failed to obtain GitHub token',
          usedTokens,
        );
        throw new GitHubApiError(message, 0, 'network_error', true);
      }
      usedTokens.push(token);

      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${subpath}`, {
          method,
          redirect: 'error',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'scswiki-git-sync',
            ...(body ? { 'content-type': 'application/json; charset=utf-8' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const message = redactSecrets(
          error instanceof Error ? error.message : 'GitHub network request failed',
          usedTokens,
        );
        throw new GitHubApiError(message, 0, 'network_error', true);
      }

      if (response.status === 401 && attempt === 0) {
        options.tokenProvider.invalidateToken();
        continue;
      }

      if (response.ok) {
        return response;
      }

      const rawText = await response.text().catch(() => '');
      let detail = rawText;
      try {
        const parsedJson = JSON.parse(rawText) as { message?: unknown };
        if (typeof parsedJson?.message === 'string') {
          detail = parsedJson.message;
        }
      } catch {
        // Keep raw text snippet
      }

      const message = redactSecrets(
        `GitHub ${method} ${subpath} failed (${response.status}): ${detail || response.statusText}`,
        usedTokens,
      );
      const rateInfo = parseRetryAfterMs(response.headers, now());
      const status = response.status;

      if (status === 401) {
        throw new GitHubApiError(message, 401, 'unauthorized', true, rateInfo.retryAfterMs);
      }
      if (status === 429) {
        throw new GitHubApiError(message, 429, 'rate_limited', true, rateInfo.retryAfterMs);
      }
      if (status === 403) {
        const rateLimitText = /rate limit|secondary rate|abuse detection/i.test(rawText);
        if ((rateInfo.hasRateLimitSignal || rateLimitText) && !rateInfo.explicitlyNotRateLimited) {
          throw new GitHubApiError(message, 403, 'rate_limited', true, rateInfo.retryAfterMs);
        }
        if (rateLimitText) {
          throw new GitHubApiError(message, 403, 'rate_limited', true, rateInfo.retryAfterMs);
        }
        throw new GitHubApiError(message, 403, 'forbidden', false);
      }
      if (status === 404) {
        throw new GitHubApiError(message, 404, 'not_found', false);
      }
      if (status === 405) {
        throw new GitHubApiError(message, 405, 'not_mergeable', false);
      }
      if (status === 409) {
        throw new GitHubApiError(message, 409, 'conflict', false);
      }
      if (status === 422) {
        throw new GitHubApiError(message, 422, 'unprocessable', false);
      }
      if (status >= 500) {
        throw new GitHubApiError(message, status, 'server_error', true, rateInfo.retryAfterMs);
      }
      throw new GitHubApiError(message, status, 'http_error', false);
    }
    throw new GitHubApiError('GitHub authentication retry exhausted', 401, 'unauthorized', true);
  }

  async function requestJson<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    subpath: string,
    schema: z.ZodType<T>,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const response = await requestRaw(method, subpath, body);
    const json: unknown = await response.json();
    return schema.parse(json);
  }

  return {
    async getRef(ref: string): Promise<GitHubRef | null> {
      try {
        const data = await requestJson('GET', `/git/ref/${encodeRefPath(ref)}`, refResponseSchema);
        return { ref: data.ref, sha: data.object.sha };
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) return null;
        throw error;
      }
    },

    async createRef(ref: string, sha: string): Promise<GitHubRef> {
      const fullRef = `refs/${normalizeRefPath(ref)}`;
      const data = await requestJson('POST', '/git/refs', refResponseSchema, { ref: fullRef, sha });
      return { ref: data.ref, sha: data.object.sha };
    },

    async updateRef(ref: string, sha: string, force = false): Promise<GitHubRef> {
      const data = await requestJson(
        'PATCH',
        `/git/refs/${encodeRefPath(ref)}`,
        refResponseSchema,
        { sha, force },
      );
      return { ref: data.ref, sha: data.object.sha };
    },

    async deleteRef(ref: string): Promise<void> {
      try {
        await requestRaw('DELETE', `/git/refs/${encodeRefPath(ref)}`);
      } catch (error) {
        if (
          error instanceof GitHubApiError &&
          (error.status === 404 ||
            (error.status === 422 && /reference does not exist/i.test(error.message)))
        ) {
          return;
        }
        throw error;
      }
    },

    async getCommit(sha: string): Promise<GitHubCommitSummary> {
      const data = await requestJson(
        'GET',
        `/git/commits/${encodeURIComponent(sha)}`,
        gitCommitResponseSchema,
      );
      return toCommitSummary(data);
    },

    async listCommits(
      listOptions: { sha?: string; since?: string; perPage?: number; page?: number } = {},
    ): Promise<GitHubCommitSummary[]> {
      const params = new URLSearchParams();
      if (listOptions.sha) params.set('sha', listOptions.sha);
      if (listOptions.since) params.set('since', listOptions.since);
      params.set('per_page', String(listOptions.perPage ?? 50));
      if (listOptions.page) params.set('page', String(listOptions.page));
      const query = params.toString();
      const rows = await requestJson(
        'GET',
        `/commits${query ? `?${query}` : ''}`,
        z.array(gitCommitResponseSchema),
      );
      return rows.map(toCommitSummary);
    },

    async createBlob(
      content: string,
      encoding: 'utf-8' | 'base64' = 'utf-8',
    ): Promise<{ sha: string }> {
      return requestJson('POST', '/git/blobs', shaOnlySchema, { content, encoding });
    },

    async createTree(
      baseTree: string,
      entries: readonly GitHubTreeEntryInput[],
    ): Promise<{ sha: string }> {
      if (entries.length === 0) {
        throw new Error('Git tree requires at least one entry');
      }
      const tree = entries.map((entry) => {
        assertAllowedSyncPath(entry.path);
        const mode = entry.mode ?? '100644';
        const type = entry.type ?? 'blob';
        if (mode !== '100644' || type !== 'blob') {
          throw new GitSyncPathError(entry.path);
        }
        return { path: entry.path, mode, type, sha: entry.sha };
      });
      return requestJson('POST', '/git/trees', shaOnlySchema, {
        base_tree: baseTree,
        tree,
      });
    },

    async createCommit(input: {
      message: string;
      tree: string;
      parents: readonly string[];
    }): Promise<GitHubCommitSummary> {
      // F5.3: Explicitly omit custom author and committer so GitHub signs bot commits.
      const data = await requestJson('POST', '/git/commits', gitCommitResponseSchema, {
        message: input.message,
        tree: input.tree,
        parents: [...input.parents],
      });
      return toCommitSummary(data);
    },

    async listPulls(
      pullOptions: {
        state?: 'open' | 'closed' | 'all';
        head?: string;
        base?: string;
        perPage?: number;
      } = {},
    ): Promise<GitHubPull[]> {
      const params = new URLSearchParams();
      params.set('state', pullOptions.state ?? 'open');
      if (pullOptions.head) {
        const headFilter = pullOptions.head.includes(':')
          ? pullOptions.head
          : `${owner}:${pullOptions.head}`;
        params.set('head', headFilter);
      }
      if (pullOptions.base) params.set('base', pullOptions.base);
      params.set('per_page', String(pullOptions.perPage ?? 30));
      const rows = await requestJson(
        'GET',
        `/pulls?${params.toString()}`,
        z.array(pullResponseSchema),
      );
      const branchOnly = pullOptions.head?.includes(':')
        ? pullOptions.head.split(':').slice(1).join(':')
        : pullOptions.head;
      return rows
        .map(toPull)
        .filter(
          (pr) =>
            (!branchOnly || pr.headRef === branchOnly) &&
            (!pullOptions.base || pr.baseRef === pullOptions.base),
        );
    },

    async getPull(prNumber: number): Promise<GitHubPull> {
      const data = await requestJson(
        'GET',
        `/pulls/${encodeURIComponent(String(prNumber))}`,
        pullResponseSchema,
      );
      return toPull(data);
    },

    async createPull(input: {
      title: string;
      head: string;
      base: string;
      body: string;
    }): Promise<GitHubPull> {
      const data = await requestJson('POST', '/pulls', pullResponseSchema, {
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
      });
      return toPull(data);
    },

    async closePull(prNumber: number): Promise<GitHubPull> {
      const data = await requestJson(
        'PATCH',
        `/pulls/${encodeURIComponent(String(prNumber))}`,
        pullResponseSchema,
        { state: 'closed' },
      );
      return toPull(data);
    },

    async mergePull(
      prNumber: number,
      headSha: string,
      mergeMethod: 'merge' = 'merge',
    ): Promise<{ sha: string; merged: boolean }> {
      return requestJson(
        'PUT',
        `/pulls/${encodeURIComponent(String(prNumber))}/merge`,
        mergeResponseSchema,
        {
          sha: headSha,
          merge_method: mergeMethod,
        },
      );
    },

    async getCheckRuns(ref: string): Promise<GitHubCheckRun[]> {
      const data = await requestJson(
        'GET',
        `/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`,
        checkRunsResponseSchema,
      );
      return data.check_runs.map((run) => ({
        id: run.id,
        name: run.name,
        status: run.status,
        conclusion: run.conclusion ?? null,
        htmlUrl: run.html_url ?? null,
      }));
    },
  };
}
