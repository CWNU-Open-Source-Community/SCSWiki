import type { z } from 'zod';
import {
  createTokenResponseSchema,
  deleteTokenResponseSchema,
  deviceAuthorizeResponseSchema,
  deviceDenyResponseSchema,
  deviceInspectResponseSchema,
  scopeSetSchema,
  tokensResponseSchema,
  userCodeSchema,
  type AccessToken,
  type ClientInfo,
} from '@scswiki/shared/contracts/tokens';
import { ROUTES } from '@scswiki/shared/routes';
import { useApi, type ApiClient } from './client';

export type ScopeSet = z.infer<typeof scopeSetSchema>;
export type DeviceInspectResult = z.infer<typeof deviceInspectResponseSchema>;
export type TokensListResult = z.infer<typeof tokensResponseSchema>;
export type CreateTokenResult = z.infer<typeof createTokenResponseSchema>;
export type TokenLifetimeChoice = 7 | 30 | 90 | 365 | null;
export type { AccessToken, ClientInfo };

export const DEVICE_CODE_STORAGE_KEY = 'scs:device-code';
export const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;

export const CLIENT_OS_LABELS: Record<ClientInfo['os'], string> = {
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  other: '其他系统',
};

export type ChannelBadge = {
  label: '[CLI]' | '[MCP]';
  hint: string;
};

export function channelBadge(
  submittedVia: 'web' | 'cli' | 'mcp' | null | undefined,
): ChannelBadge | null {
  if (submittedVia === 'cli') {
    return {
      label: '[CLI]',
      hint: '通过命令行工具提交或修改',
    };
  }
  if (submittedVia === 'mcp') {
    return {
      label: '[MCP]',
      hint: '经 AI 助手提交或修改，请重点核对事实与来源',
    };
  }
  return null;
}

export function formatClientSummary(client: ClientInfo): string {
  return `${client.name} ${client.version} · ${CLIENT_OS_LABELS[client.os]}`;
}

export function hasWriteScope(scopes: readonly string[] | null | undefined): boolean {
  return Boolean(scopes?.includes('contribute:write'));
}

export function normalizeUserCode(raw: string): string | null {
  const parsed = userCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function formatUserCode(rawOrNormalized: string): string {
  const normalized = normalizeUserCode(rawOrNormalized);
  if (normalized) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}`;
  }
  const cleaned = rawOrNormalized.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
  if (cleaned.length > 4) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
  }
  return cleaned;
}

function resolveSessionStorage(explicit?: Storage): Storage | null {
  if (explicit) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingDeviceCode(
  rawCode: string,
  nowMs = Date.now(),
  storage?: Storage,
): string | null {
  const normalized = normalizeUserCode(rawCode);
  if (!normalized) return null;
  const target = resolveSessionStorage(storage);
  if (target) {
    try {
      target.setItem(
        DEVICE_CODE_STORAGE_KEY,
        JSON.stringify({
          code: normalized,
          savedAt: nowMs,
        }),
      );
    } catch {
      // Ignore storage quota or private mode restrictions.
    }
  }
  return normalized;
}

export function clearPendingDeviceCode(storage?: Storage): void {
  const target = resolveSessionStorage(storage);
  if (!target) return;
  try {
    target.removeItem(DEVICE_CODE_STORAGE_KEY);
  } catch {
    // Ignore restricted storage errors.
  }
}

export function readPendingDeviceCode(nowMs = Date.now(), storage?: Storage): string | null {
  const target = resolveSessionStorage(storage);
  if (!target) return null;
  let raw: string | null = null;
  try {
    raw = target.getItem(DEVICE_CODE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as { code?: unknown; savedAt?: unknown };
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.code !== 'string' ||
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt)
    ) {
      clearPendingDeviceCode(target);
      return null;
    }
    const elapsed = nowMs - parsed.savedAt;
    if (elapsed > DEVICE_CODE_TTL_MS || elapsed < -60_000) {
      clearPendingDeviceCode(target);
      return null;
    }
    const normalized = normalizeUserCode(parsed.code);
    if (!normalized) {
      clearPendingDeviceCode(target);
      return null;
    }
    return normalized;
  } catch {
    clearPendingDeviceCode(target);
    return null;
  }
}

/**
 * Reads `?code=` from the current URL and immediately removes it via
 * `history.replaceState` so the user code does not remain in browser history or Referer.
 */
export function consumeUrlDeviceCode(win?: Window): { hadParam: boolean; rawCode: string } {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!targetWin) {
    return { hadParam: false, rawCode: '' };
  }
  const params = new URLSearchParams(targetWin.location.search);
  if (!params.has('code')) {
    return { hadParam: false, rawCode: '' };
  }
  const rawCode = params.get('code') ?? '';
  params.delete('code');
  const nextSearch = params.toString();
  const nextUrl = `${targetWin.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${targetWin.location.hash}`;
  targetWin.history.replaceState(targetWin.history.state, '', nextUrl);
  return { hadParam: true, rawCode };
}

export async function inspectDeviceCode(
  userCode: string,
  client: ApiClient = useApi(),
): Promise<DeviceInspectResult> {
  return client.request(ROUTES.authDeviceInspect, {
    method: 'POST',
    body: { userCode },
    schema: deviceInspectResponseSchema,
  });
}

export async function authorizeDeviceCode(
  input: { userCode: string; scopes: ScopeSet },
  client: ApiClient = useApi(),
): Promise<{ ok: true }> {
  return client.request(ROUTES.authDeviceAuthorize, {
    method: 'POST',
    body: input,
    schema: deviceAuthorizeResponseSchema,
  });
}

export async function denyDeviceCode(
  userCode: string,
  client: ApiClient = useApi(),
): Promise<{ ok: true }> {
  return client.request(ROUTES.authDeviceDeny, {
    method: 'POST',
    body: { userCode },
    schema: deviceDenyResponseSchema,
  });
}

export async function listMyTokens(
  query?: { limit?: number; cursor?: string },
  client: ApiClient = useApi(),
): Promise<TokensListResult> {
  return client.request(ROUTES.meTokens, {
    method: 'GET',
    query,
    schema: tokensResponseSchema,
  });
}

export async function createMyToken(
  input: {
    name: string;
    scopes: ScopeSet;
    expiresInDays: TokenLifetimeChoice;
  },
  client: ApiClient = useApi(),
): Promise<CreateTokenResult> {
  return client.request(ROUTES.meTokens, {
    method: 'POST',
    body: input,
    schema: createTokenResponseSchema,
  });
}

export async function revokeMyToken(
  id: string,
  client: ApiClient = useApi(),
): Promise<{ ok: true }> {
  return client.request(ROUTES.meToken(id), {
    method: 'DELETE',
    schema: deleteTokenResponseSchema,
  });
}
