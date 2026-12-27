import { createPrivateKey, type KeyObject } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { sep } from 'node:path';
import { SignJWT } from 'jose';
import { z } from 'zod';
import type { Env } from '../env';

const REFRESH_SKEW_MS = 5 * 60 * 1000;

const installationTokenResponseSchema = z.object({
  token: z.string().min(1),
  expires_at: z.string().min(1),
});

export interface GitHubTokenProvider {
  getToken(): Promise<string>;
  invalidateToken(): void;
}

export interface GitHubAppOptions {
  appId: string;
  installationId: string;
  privateKey?: string;
  privateKeyPath?: string;
  repoRootDir?: string;
  apiBaseUrl?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

export async function readGitHubAppPrivateKey(
  privateKeyPath: string,
  repoRootDir = process.cwd(),
): Promise<string> {
  const info = await stat(privateKeyPath);
  if (!info.isFile()) {
    throw new Error('GitHub App private key path must point to a regular file');
  }
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
    throw new Error('GitHub App private key permissions are too open; expected mode 0600');
  }
  const [resolvedKey, resolvedRepo] = await Promise.all([
    realpath(privateKeyPath),
    realpath(repoRootDir).catch(() => null),
  ]);
  if (
    resolvedRepo &&
    (resolvedKey === resolvedRepo || resolvedKey.startsWith(resolvedRepo + sep))
  ) {
    throw new Error('GitHub App private key must be stored outside the repository');
  }
  return readFile(resolvedKey, 'utf8');
}

export async function signGitHubAppJwt(
  appId: string,
  privateKey: string | KeyObject,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (!appId.trim()) {
    throw new Error('GitHub App ID is required');
  }
  const keyObject = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(appId.trim())
    .setIssuedAt(nowSeconds - 60)
    .setExpirationTime(nowSeconds + 540)
    .sign(keyObject);
}

export function createGitHubAppTokenProvider(options: GitHubAppOptions): GitHubTokenProvider {
  const appId = options.appId.trim();
  const installationId = options.installationId.trim();
  if (!appId || !installationId) {
    throw new Error('GitHub App configuration requires appId and installationId');
  }
  if (!options.privateKey && !options.privateKeyPath) {
    throw new Error('GitHub App configuration requires privateKey or privateKeyPath');
  }

  const baseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;

  let cachedKey: KeyObject | null = null;
  let cachedToken: { token: string; refreshAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function loadKey(): Promise<KeyObject> {
    if (cachedKey) return cachedKey;
    const pem =
      options.privateKey ??
      (await readGitHubAppPrivateKey(options.privateKeyPath!, options.repoRootDir));
    cachedKey = createPrivateKey(pem);
    return cachedKey;
  }

  async function exchangeToken(): Promise<string> {
    const key = await loadKey();
    const nowMs = now();
    const jwt = await signGitHubAppJwt(appId, key, Math.floor(nowMs / 1000));
    const url = `${baseUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'scswiki-git-sync',
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error('Failed to reach GitHub App token endpoint');
    }

    if (!response.ok) {
      throw new Error(`GitHub App installation token exchange failed with HTTP ${response.status}`);
    }

    let parsed: z.infer<typeof installationTokenResponseSchema>;
    try {
      parsed = installationTokenResponseSchema.parse(await response.json());
    } catch {
      throw new Error('GitHub App installation token response had an invalid shape');
    }

    const expiresAtMs = Date.parse(parsed.expires_at);
    if (!Number.isFinite(expiresAtMs)) {
      throw new Error('GitHub App installation token response had an invalid expires_at timestamp');
    }

    cachedToken = {
      token: parsed.token,
      refreshAt: expiresAtMs - REFRESH_SKEW_MS,
    };
    return parsed.token;
  }

  return {
    async getToken(): Promise<string> {
      if (cachedToken && now() < cachedToken.refreshAt) {
        return cachedToken.token;
      }
      if (!inflight) {
        const pending = exchangeToken().finally(() => {
          if (inflight === pending) inflight = null;
        });
        inflight = pending;
      }
      return inflight;
    },
    invalidateToken(): void {
      cachedToken = null;
      inflight = null;
    },
  };
}

export function createGitHubAppFromEnv(
  env: Env,
  overrides: Partial<GitHubAppOptions> = {},
): GitHubTokenProvider {
  const appId = overrides.appId ?? env.githubAppId ?? '';
  const installationId = overrides.installationId ?? env.githubAppInstallationId ?? '';
  const privateKeyPath = overrides.privateKeyPath ?? env.githubAppPrivateKeyPath;
  return createGitHubAppTokenProvider({
    ...overrides,
    appId,
    installationId,
    privateKeyPath,
  });
}
