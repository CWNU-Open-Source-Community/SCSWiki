import { computed, readonly, ref, type ComputedRef, type Ref } from 'vue';
import type { SessionResponse, SessionUser } from '@scswiki/shared/contracts/auth';
import { apiAvailable, withSiteBase } from '../../api/base';
import type { ApiClientSessionAdapter } from '../../api/client';

export type SessionStatus = 'unknown' | 'loading' | 'anonymous' | 'authenticated' | 'unavailable';

export const SESSION_HINT_KEY = 'scs:session-hint';
const DRAFT_KEY_PREFIX = 'scs:draft:v1:';
const RETURN_TO_PATTERN = /^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/;
const SAFE_PARSE_ORIGIN = 'https://scswiki.local';

const statusRef = ref<SessionStatus>('unknown');
const userRef = ref<SessionUser | null>(null);
const csrfTokenRef = ref<string | null>(null);
const isReviewerRef = computed<boolean>(() => {
  const role = userRef.value?.role;
  return role === 'reviewer' || role === 'admin';
});

export function isReviewOnlyUser(user: SessionUser | null | undefined): boolean {
  if (!user) return false;
  return user.isReviewOnly === true || user.handle.toLowerCase() === 'scswiki-admin';
}

const isReviewOnlyRef = computed<boolean>(() => isReviewOnlyUser(userRef.value));

const authModalOpenRef = ref(false);
const authModalReturnToRef = ref('/account/');

const stepUpOpenRef = ref(false);
let pendingStepUpResolvers: Array<(ok: boolean) => void> = [];

let inFlightEnsure: Promise<void> | null = null;
let inFlightRefresh: Promise<void> | null = null;

function writeSessionHint(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (enabled) {
      localStorage.setItem(SESSION_HINT_KEY, '1');
    } else {
      localStorage.removeItem(SESSION_HINT_KEY);
    }
  } catch {
    // Ignore storage access errors in private/restricted browsers.
  }
}

function purgeLocalDraftsOnLogout(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DRAFT_KEY_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore blocked storage errors.
  }
}

export function hasSessionHint(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Validates `returnTo` strictly as a same-origin path starting with a single `/`
 * with no control chars, whitespace, `//`, or `/\`. Falls back to `/account/`.
 */
export function sanitizeReturnTo(raw?: string | null): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) {
    return '/account/';
  }
  if (!RETURN_TO_PATTERN.test(raw)) {
    return '/account/';
  }
  try {
    const parsed = new URL(raw, SAFE_PARSE_ORIGIN);
    if (parsed.origin !== SAFE_PARSE_ORIGIN) {
      return '/account/';
    }
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) {
      return '/account/';
    }
    const candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (candidate.length > 500 || !RETURN_TO_PATTERN.test(candidate)) {
      return '/account/';
    }
    return candidate;
  } catch {
    return '/account/';
  }
}

export function setAuthenticatedSession(
  res: Extract<SessionResponse, { authenticated: true }> | { csrfToken: string; user: SessionUser },
): void {
  userRef.value = res.user;
  csrfTokenRef.value = res.csrfToken;
  statusRef.value = 'authenticated';
  writeSessionHint(true);
}

export function markAnonymous(): void {
  userRef.value = null;
  csrfTokenRef.value = null;
  statusRef.value = 'anonymous';
  writeSessionHint(false);
}

function currentBrowserReturnTo(): string {
  if (typeof window === 'undefined') {
    return '/account/';
  }
  const { pathname, search, hash } = window.location;
  if (pathname.endsWith('/account/login')) {
    const existing = new URLSearchParams(search).get('returnTo');
    return sanitizeReturnTo(existing);
  }
  return sanitizeReturnTo(`${pathname}${search}${hash}`);
}

export function loginHref(returnTo?: string): string {
  const target = returnTo !== undefined ? sanitizeReturnTo(returnTo) : currentBrowserReturnTo();
  return withSiteBase(`/account/login?returnTo=${encodeURIComponent(target)}`);
}

export function openAuthModal(returnTo?: string): void {
  authModalReturnToRef.value =
    returnTo !== undefined ? sanitizeReturnTo(returnTo) : currentBrowserReturnTo();
  authModalOpenRef.value = true;
}

export function closeAuthModal(): void {
  authModalOpenRef.value = false;
}

export function requestStepUp(): Promise<boolean> {
  if (typeof window === 'undefined') {
    return Promise.resolve(false);
  }
  stepUpOpenRef.value = true;
  return new Promise<boolean>((resolve) => {
    pendingStepUpResolvers.push(resolve);
  });
}

export function resolveStepUp(ok: boolean): void {
  stepUpOpenRef.value = false;
  const resolvers = pendingStepUpResolvers;
  pendingStepUpResolvers = [];
  for (const resolve of resolvers) {
    resolve(ok);
  }
}

export async function withStepUp<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (err && typeof err === 'object' && (err as { code?: unknown }).code === 'step_up_required') {
      const verified = await requestStepUp();
      if (verified) {
        return operation();
      }
    }
    throw err;
  }
}

const sessionAdapter: ApiClientSessionAdapter = {
  getStatus: () => statusRef.value,
  getCsrfToken: () => csrfTokenRef.value,
  ensure: () => ensureSession(),
  refresh: () => refreshSession(),
  markAnonymous: () => markAnonymous(),
};

export function getApiSessionAdapter(): ApiClientSessionAdapter {
  return sessionAdapter;
}

async function fetchSessionInternal(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  if (!apiAvailable) {
    userRef.value = null;
    csrfTokenRef.value = null;
    statusRef.value = 'unavailable';
    return;
  }

  if (statusRef.value === 'unknown') {
    statusRef.value = 'loading';
  }

  try {
    const [{ bindApiSessionAdapter, useApi }, { sessionResponseSchema }, { ROUTES }] =
      await Promise.all([
        import('../../api/client'),
        import('@scswiki/shared/contracts/auth'),
        import('@scswiki/shared/routes'),
      ]);
    bindApiSessionAdapter(sessionAdapter);

    const res = await useApi().request(ROUTES.authSession, {
      method: 'GET',
      schema: sessionResponseSchema,
    });

    if (res.authenticated) {
      setAuthenticatedSession(res);
    } else {
      markAnonymous();
    }
  } catch {
    userRef.value = null;
    csrfTokenRef.value = null;
    statusRef.value = 'unavailable';
  }
}

export async function ensureSession(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  if (!apiAvailable) {
    statusRef.value = 'unavailable';
    return;
  }
  if (
    statusRef.value === 'authenticated' ||
    statusRef.value === 'anonymous' ||
    statusRef.value === 'unavailable'
  ) {
    return;
  }
  if (inFlightRefresh) {
    return inFlightRefresh;
  }
  if (!inFlightEnsure) {
    inFlightEnsure = fetchSessionInternal().finally(() => {
      inFlightEnsure = null;
    });
  }
  return inFlightEnsure;
}

export async function refreshSession(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  if (!apiAvailable) {
    statusRef.value = 'unavailable';
    return;
  }
  if (!inFlightRefresh) {
    inFlightRefresh = fetchSessionInternal().finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

export async function logoutSession(): Promise<void> {
  if (typeof window !== 'undefined' && apiAvailable) {
    try {
      const [{ bindApiSessionAdapter, useApi }, { logoutResponseSchema }, { ROUTES }] =
        await Promise.all([
          import('../../api/client'),
          import('@scswiki/shared/contracts/auth'),
          import('@scswiki/shared/routes'),
        ]);
      bindApiSessionAdapter(sessionAdapter);
      await useApi().request(ROUTES.authLogout, {
        method: 'POST',
        body: {},
        schema: logoutResponseSchema,
      });
    } catch {
      // Always clear local session and drafts even if the server session already expired.
    }
  }
  markAnonymous();
  purgeLocalDraftsOnLogout();
}

export function resetSessionStateForTest(): void {
  statusRef.value = 'unknown';
  userRef.value = null;
  csrfTokenRef.value = null;
  authModalOpenRef.value = false;
  authModalReturnToRef.value = '/account/';
  resolveStepUp(false);
  inFlightEnsure = null;
  inFlightRefresh = null;
}

export type UseSessionReturn = {
  status: Readonly<Ref<SessionStatus>>;
  user: Readonly<Ref<SessionUser | null>>;
  csrfToken: Readonly<Ref<string | null>>;
  isReviewer: ComputedRef<boolean>;
  isReviewOnly: ComputedRef<boolean>;
  ensure(): Promise<void>;
  refresh(): Promise<void>;
  loginHref(returnTo?: string): string;
  logout(): Promise<void>;
  sanitizeReturnTo: typeof sanitizeReturnTo;
  hasSessionHint: typeof hasSessionHint;
  setAuthenticatedSession: typeof setAuthenticatedSession;
  markAnonymous: typeof markAnonymous;
  authModalOpen: Readonly<Ref<boolean>>;
  authModalReturnTo: Readonly<Ref<string>>;
  openAuthModal: typeof openAuthModal;
  closeAuthModal: typeof closeAuthModal;
  stepUpOpen: Readonly<Ref<boolean>>;
  requestStepUp: typeof requestStepUp;
  resolveStepUp: typeof resolveStepUp;
  withStepUp: typeof withStepUp;
};

export function useSession(): UseSessionReturn {
  return {
    status: readonly(statusRef),
    user: readonly(userRef) as Readonly<Ref<SessionUser | null>>,
    csrfToken: readonly(csrfTokenRef),
    isReviewer: isReviewerRef,
    isReviewOnly: isReviewOnlyRef,
    ensure: ensureSession,
    refresh: refreshSession,
    loginHref,
    logout: logoutSession,
    sanitizeReturnTo,
    hasSessionHint,
    setAuthenticatedSession,
    markAnonymous,
    authModalOpen: readonly(authModalOpenRef),
    authModalReturnTo: readonly(authModalReturnToRef),
    openAuthModal,
    closeAuthModal,
    stepUpOpen: readonly(stepUpOpenRef),
    requestStepUp,
    resolveStepUp,
    withStepUp,
  };
}
