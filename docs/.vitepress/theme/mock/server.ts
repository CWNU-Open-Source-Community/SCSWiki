import {
  payloadSchemaByType,
  pagePathOf,
  targetKeyOf,
  titleOf,
  type SubmissionPayload,
  type SubmissionType,
} from '@scswiki/shared/contracts/submissions';
import type { Attachment } from '@scswiki/shared/contracts/attachments';
import {
  adminGitClaimDecisionRequestSchema,
  adminGitClaimsQuerySchema,
  supersedeSubmissionRequestSchema,
  type AdminGitClaimItem,
  type AdminSubmissionDetail,
  type GitSyncJob,
  type QueueItem,
} from '@scswiki/shared/contracts/admin';
import type {
  SubmissionDetail,
  SubmissionListItem,
} from '@scswiki/shared/contracts/submission-endpoints';
import type { Identity, SessionResponse, SessionUser } from '@scswiki/shared/contracts/auth';
import {
  createTokenRequestSchema,
  deviceAuthorizeRequestSchema,
  deviceInspectRequestSchema,
  deviceTokenDays,
  maxActiveTokens,
  type AccessToken,
} from '@scswiki/shared/contracts/tokens';
import { allowedReasons, legacyAwards, pointTiers } from '@scswiki/shared/points';
import { ROUTES } from '@scswiki/shared/routes';
import {
  ApiError,
  isValidIdempotencyKey,
  type ApiClient,
  type RequestOptions,
} from '../api/client';
import {
  mockAdminIdentitiesList,
  mockAdminSession,
  mockAdminUser,
  mockAnonymousSession,
  mockAuthProviders,
  mockCreateGitClaimResponse,
  mockEmailRequestResponse,
  mockGitAuthorsResponse,
  mockGitClaimsResponse,
  mockIdentitiesList,
  mockMergeResponse,
  mockReviewerSession,
  mockReviewerUser,
  mockSessionsResponse,
  mockStudentSession,
  mockStudentUser,
} from './fixtures/auth';
import {
  mockAdminGitClaims,
  mockAdminSubmissionDetailsById,
  mockAttachmentDownloadResponse,
  mockGitSyncDetailResponse,
  mockGitSyncJobs,
  mockQueueItems,
} from './fixtures/admin';
import {
  mockAllTimeLeaderboardResponse,
  mockEmptyLeaderboardResponse,
  mockSemesterLeaderboardResponse,
} from './fixtures/leaderboard';
import {
  mockBindCodeResponse,
  mockContributionsResponse,
  mockNotificationsResponse,
  mockOwnProfileResponse,
  mockPageContributorsResponse,
  mockPublicProfilesByHandle,
  mockQqBindingsResponse,
} from './fixtures/profile';
import { mockSubmissionsDetailList } from './fixtures/submissions';
import {
  MOCK_DEVICE_CODE_INVALID,
  mockAccessTokensList,
  mockDeviceRequestsByCode,
  type MockDeviceInspectRecord,
} from './fixtures/tokens';

export const MOCK_MARKER = 'SCS_MOCK_SERVER';

export type MockRole = 'student' | 'reviewer' | 'admin' | 'anonymous';
export type MockScenario =
  | 'normal'
  | 'empty'
  | 'error'
  | 'offline'
  | '401'
  | '429'
  | 'slow'
  | 'tokens404';

const STEP_UP_WINDOW_MS = 10 * 60 * 1000;
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

function makePlaintextPatToken(): string {
  let suffix = '';
  for (let i = 0; i < 43; i += 1) {
    suffix += TOKEN_ALPHABET[Math.floor(Math.random() * TOKEN_ALPHABET.length)]!;
  }
  return `scs_pat_${suffix}`;
}

const MOCK_ROLE_KEY = 'scs:mock-role';
const MOCK_AUTH_SESSION_KEY = 'scs:mock-auth';
const MOCK_STEP_UP_KEY = 'scs:mock-stepup';
const DEFAULT_LATENCY_MS = 120;
const SLOW_LATENCY_MS = 1_800;

function cloneDeep<T>(input: T): T {
  return JSON.parse(JSON.stringify(input)) as T;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

let overrideScenario: MockScenario | null = null;

export function setMockScenarioForTest(scenario: MockScenario | null): void {
  overrideScenario = scenario;
}

function readActiveScenario(): MockScenario {
  if (overrideScenario) return overrideScenario;
  if (typeof window === 'undefined') return 'normal';
  const raw = new URLSearchParams(window.location.search).get('mock')?.trim() ?? '';
  if (
    raw === 'empty' ||
    raw === 'error' ||
    raw === 'offline' ||
    raw === '401' ||
    raw === '429' ||
    raw === 'slow' ||
    raw === 'tokens404'
  ) {
    return raw;
  }
  return 'normal';
}

type MockStore = {
  fallbackRole: MockRole;
  lastOtpPurpose: 'login' | 'link_email' | 'step_up';
  lastOtpEmail: string;
  steppedUpAt: number | null;
  usersByRole: Record<'student' | 'reviewer' | 'admin', SessionUser>;
  ownBio: string | null;
  isProfilePublic: boolean;
  isOnLeaderboard: boolean;
  identities: Identity[];
  sessions: typeof mockSessionsResponse.items;
  tokens: AccessToken[];
  pendingDeviceRequests: Map<string, MockDeviceInspectRecord>;
  gitClaims: typeof mockGitClaimsResponse.items;
  gitCandidates: typeof mockGitClaimsResponse.candidates;
  qqBindings: typeof mockQqBindingsResponse.items;
  notifications: typeof mockNotificationsResponse.items;
  submissions: Map<string, SubmissionDetail>;
  attachments: Map<string, Attachment>;
  adminDetails: Map<string, AdminSubmissionDetail>;
  queue: QueueItem[];
  gitSyncJobs: GitSyncJob[];
  adminGitClaims: AdminGitClaimItem[];
  idempotencyRecords: Map<string, { requestFingerprint: string; response: unknown }>;
};

function createInitialStore(): MockStore {
  const submissions = new Map<string, SubmissionDetail>();
  const attachments = new Map<string, Attachment>();
  for (const sub of cloneDeep(mockSubmissionsDetailList)) {
    submissions.set(sub.id, sub);
    for (const att of sub.attachments) {
      attachments.set(att.id, cloneDeep(att));
    }
  }

  const adminDetails = new Map<string, AdminSubmissionDetail>();
  for (const [id, detail] of Object.entries(cloneDeep(mockAdminSubmissionDetailsById))) {
    adminDetails.set(id, detail);
  }

  const pendingDeviceRequests = new Map<string, MockDeviceInspectRecord>();
  for (const [code, record] of Object.entries(cloneDeep(mockDeviceRequestsByCode))) {
    pendingDeviceRequests.set(code, record);
  }

  const nowMs = Date.now();
  const adminGitClaims = cloneDeep(mockAdminGitClaims).map((item, idx) => {
    if (item.status !== 'pending') return item;
    return {
      ...item,
      createdAt: new Date(nowMs - (idx === 0 ? 20_000 : 80_000)).toISOString(),
    };
  });

  return {
    fallbackRole: 'student',
    lastOtpPurpose: 'login',
    lastOtpEmail: 'linzhixing@stu.cwnu.edu.cn',
    steppedUpAt: null,
    usersByRole: {
      student: cloneDeep(mockStudentUser),
      reviewer: cloneDeep(mockReviewerUser),
      admin: cloneDeep(mockAdminUser),
    },
    ownBio: mockOwnProfileResponse.user.bio,
    isProfilePublic: mockOwnProfileResponse.user.isProfilePublic,
    isOnLeaderboard: mockOwnProfileResponse.user.isOnLeaderboard,
    identities: cloneDeep(mockIdentitiesList),
    sessions: cloneDeep(mockSessionsResponse.items),
    tokens: cloneDeep(mockAccessTokensList),
    pendingDeviceRequests,
    gitClaims: cloneDeep(mockGitClaimsResponse.items),
    gitCandidates: cloneDeep(mockGitClaimsResponse.candidates),
    qqBindings: cloneDeep(mockQqBindingsResponse.items),
    notifications: cloneDeep(mockNotificationsResponse.items),
    submissions,
    attachments,
    adminDetails,
    queue: cloneDeep(mockQueueItems),
    gitSyncJobs: cloneDeep(mockGitSyncJobs),
    adminGitClaims,
    idempotencyRecords: new Map(),
  };
}

let store: MockStore = createInitialStore();

export function resetMockServerState(): void {
  store = createInitialStore();
  overrideScenario = null;
}

function isValidRole(val: string | null): val is MockRole {
  return val === 'student' || val === 'reviewer' || val === 'admin' || val === 'anonymous';
}

function readCurrentRole(): MockRole {
  if (typeof window !== 'undefined') {
    try {
      const explicitRole = window.localStorage.getItem(MOCK_ROLE_KEY);
      if (isValidRole(explicitRole)) {
        return explicitRole;
      }
    } catch {
      // Ignore blocked localStorage.
    }
    try {
      const sessionRole = window.sessionStorage.getItem(MOCK_AUTH_SESSION_KEY);
      if (isValidRole(sessionRole)) {
        return sessionRole;
      }
    } catch {
      // Ignore blocked sessionStorage.
    }
  }
  return store.fallbackRole;
}

function persistAuthRole(role: MockRole): void {
  store.fallbackRole = role;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(MOCK_AUTH_SESSION_KEY, role);
  } catch {
    // Ignore blocked sessionStorage.
  }
  try {
    const existingLocal = window.localStorage.getItem(MOCK_ROLE_KEY);
    if (existingLocal !== null) {
      window.localStorage.setItem(MOCK_ROLE_KEY, role);
    }
  } catch {
    // Ignore blocked localStorage.
  }
}

function inferRoleFromEmail(email: string): 'student' | 'reviewer' | 'admin' {
  const lower = email.toLowerCase();
  if (lower.includes('admin') || lower.includes('chensiyuan')) return 'admin';
  if (
    lower.includes('reviewer') ||
    lower.includes('zhoumingyuan') ||
    lower.includes('maintainer')
  ) {
    return 'reviewer';
  }
  return 'student';
}

function currentSessionResponse(): SessionResponse {
  const role = readCurrentRole();
  if (role === 'anonymous') {
    return cloneDeep(mockAnonymousSession);
  }
  if (role === 'admin') {
    return {
      ...cloneDeep(mockAdminSession),
      user: cloneDeep(store.usersByRole.admin),
    };
  }
  if (role === 'reviewer') {
    return {
      ...cloneDeep(mockReviewerSession),
      user: cloneDeep(store.usersByRole.reviewer),
    };
  }
  return {
    ...cloneDeep(mockStudentSession),
    user: cloneDeep(store.usersByRole.student),
  };
}

function requireAuthenticatedUser(): SessionUser {
  const session = currentSessionResponse();
  if (!session.authenticated) {
    throw new ApiError({
      kind: 'unauthenticated',
      status: 401,
      code: 'unauthenticated',
    });
  }
  return session.user;
}

function requireReviewerUser(): SessionUser {
  const user = requireAuthenticatedUser();
  if (user.role !== 'reviewer' && user.role !== 'admin') {
    throw new ApiError({
      kind: 'forbidden',
      status: 403,
      code: 'forbidden',
    });
  }
  return user;
}

function requireAdminUser(): SessionUser {
  const user = requireAuthenticatedUser();
  if (user.role !== 'admin') {
    throw new ApiError({
      kind: 'forbidden',
      status: 403,
      code: 'forbidden',
    });
  }
  return user;
}

function isMockReviewOnly(
  user: Pick<SessionUser, 'handle'> & { isReviewOnly?: boolean | null },
): boolean {
  return user.isReviewOnly === true || user.handle.toLowerCase() === 'scswiki-admin';
}

function assertMockCanContribute(user: SessionUser): void {
  if (isMockReviewOnly(user)) {
    throw new ApiError({
      kind: 'forbidden',
      status: 403,
      code: 'review_only_account',
    });
  }
}

function computeMockEarnedLegacyPoints(userId: string): number {
  return store.adminGitClaims
    .filter((item) => item.status === 'verified' && item.user.id === userId)
    .reduce((sum, item) => sum + item.awardedPoints, 0);
}

function recordMockStepUp(nowMs = Date.now()): void {
  store.steppedUpAt = nowMs;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(MOCK_STEP_UP_KEY, String(nowMs));
  } catch {
    // Ignore blocked sessionStorage.
  }
}

function clearMockStepUp(): void {
  store.steppedUpAt = null;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(MOCK_STEP_UP_KEY);
  } catch {
    // Ignore blocked sessionStorage.
  }
}

function readMockStepUpAt(): number | null {
  if (store.steppedUpAt !== null) return store.steppedUpAt;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(MOCK_STEP_UP_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function requireStepUpSession(): SessionUser {
  const user = requireAuthenticatedUser();
  const lastStepUp = readMockStepUpAt();
  if (lastStepUp === null || Date.now() - lastStepUp > STEP_UP_WINDOW_MS) {
    throw new ApiError({
      kind: 'forbidden',
      status: 403,
      code: 'step_up_required',
    });
  }
  return user;
}

function toSubmissionListItem(detail: SubmissionDetail): SubmissionListItem {
  const { payload: _payload, ...rest } = detail;
  return cloneDeep(rest);
}

function deriveDraftMeta(payload: Record<string, unknown>): {
  title: string;
  targetKey: string | null;
  pagePath: string | null;
} {
  const rawType = payload.type as SubmissionType | undefined;
  if (rawType && Object.hasOwn(payloadSchemaByType, rawType)) {
    const parsed = payloadSchemaByType[rawType].safeParse(payload);
    if (parsed.success) {
      const validPayload = parsed.data as SubmissionPayload;
      return {
        title: titleOf(validPayload),
        targetKey: targetKeyOf(validPayload),
        pagePath: pagePathOf(validPayload),
      };
    }
  }

  const candidateTitle =
    (typeof payload.title === 'string' && payload.title.trim()) ||
    (typeof payload.summary === 'string' && payload.summary.trim()) ||
    (typeof payload.question === 'string' && payload.question.trim()) ||
    (typeof payload.comment === 'string' &&
      payload.comment.trim() &&
      `快速纠错：${payload.comment.trim().slice(0, 40)}`) ||
    '未命名草稿';

  const candidatePath =
    (typeof payload.pagePath === 'string' && payload.pagePath.trim()) ||
    (typeof payload.courseKey === 'string' &&
      payload.courseKey.trim() &&
      `/materials/${payload.courseKey.trim()}`) ||
    (typeof payload.slug === 'string' && payload.slug.trim() && `/events/${payload.slug.trim()}`) ||
    null;

  return {
    title: candidateTitle.slice(0, 80),
    targetKey:
      (typeof payload.courseKey === 'string' && payload.courseKey.trim()) ||
      (typeof payload.slug === 'string' && payload.slug.trim()) ||
      candidatePath,
    pagePath: candidatePath,
  };
}

function syncAdminDetailFromSubmission(sub: SubmissionDetail, author: SessionUser): void {
  const existing = store.adminDetails.get(sub.id);
  const parsedPayload = payloadSchemaByType[sub.type].safeParse(sub.payload);
  const reasons = parsedPayload.success
    ? allowedReasons(parsedPayload.data as SubmissionPayload)
    : [sub.type];

  const points = reasons.map((reason) => ({
    reason,
    min: pointTiers[reason].min,
    max: pointTiers[reason].max,
    default: pointTiers[reason].default,
    mergedIntoLedgerId: null,
  }));

  const adminAttachments = sub.attachments.map((att) => ({
    ...cloneDeep(att),
    scan: {
      detectedMime: att.fileName.toLowerCase().endsWith('.zip')
        ? 'application/zip'
        : 'application/pdf',
      sha256Verified: true,
      av: 'clean' as const,
      entries: att.fileName.toLowerCase().endsWith('.zip') ? 8 : null,
      inflatedBytes: att.fileName.toLowerCase().endsWith('.zip') ? att.sizeBytes * 2 : null,
      engine: 'virustotal' as const,
      summary: '0/72 报毒',
      malicious: 0,
      suspicious: 0,
      harmless: 66,
      undetected: 6,
      totalEngines: 72,
    },
  }));

  const publicNames: Record<string, string> = { ...(existing?.publicNames ?? {}) };
  adminAttachments.forEach((att, index) => {
    if (!publicNames[att.id]) {
      const courseKey =
        typeof sub.payload.courseKey === 'string' ? sub.payload.courseKey : 'material';
      publicNames[att.id] = `${courseKey}-material-${index + 1}`;
    }
  });

  const diff: AdminSubmissionDetail['diff'] = existing?.diff
    ? existing.diff
    : sub.type === 'page_revision'
      ? {
          kind: 'markdown',
          before: '## 原始章节内容\n\n此处为页面修订前的线上基准段落。',
          after:
            typeof sub.payload.proposedBody === 'string'
              ? sub.payload.proposedBody
              : '## 修订后章节内容',
          current: '## 原始章节内容\n\n此处为页面修订前的线上基准段落。',
          currentSha256:
            typeof sub.payload.baseSha256 === 'string' &&
            /^[0-9a-f]{64}$/.test(sub.payload.baseSha256)
              ? sub.payload.baseSha256
              : '8f3c21a4b9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a',
        }
      : sub.type === 'quick_fix'
        ? {
            kind: 'quote',
            before: typeof sub.payload.quote === 'string' ? sub.payload.quote : '原文片段',
            after:
              typeof sub.payload.replacement === 'string' ? sub.payload.replacement : '修正后片段',
            matchCount: 1,
          }
        : { kind: 'none' };

  store.adminDetails.set(sub.id, {
    submission: {
      ...cloneDeep(sub),
      attachments: adminAttachments,
    },
    author: existing?.author ?? {
      handle: author.handle,
      displayName: author.displayName,
      totalPoints: author.totalPoints,
      approvedCount: 7,
    },
    warnings: existing?.warnings ?? [],
    resolution: existing?.resolution ?? null,
    claim: existing?.claim ?? null,
    diff,
    previousRevision: existing?.previousRevision ?? null,
    points,
    publicNames,
    history: existing?.history ?? [],
    aiPrereview: existing?.aiPrereview ?? {
      enabled: true,
      status: 'completed',
      revisionNo: Math.max(1, sub.currentRevisionNo || 1),
      model: 'gemini-3.5-flash-lite',
      generatedAt: nowIso(),
      updatedAt: nowIso(),
      error: null,
      report: {
        riskLevel: 'low',
        summary:
          '静态预检与语义初筛未见隐私泄露或死链风险，建议维护者结合提交来源与正文细节完成最终人工核对。',
        findings: [],
      },
      staticChecks: null,
    },
  });
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isLoginBypassEndpoint(path: string): boolean {
  return (
    path === ROUTES.authSession ||
    path === ROUTES.authProviders ||
    path === ROUTES.authEmailRequest ||
    path === ROUTES.authEmailVerify ||
    path === ROUTES.authPasswordLogin ||
    path === ROUTES.authLinkDecline ||
    /^\/api\/v1\/auth\/oauth\/[^/]+\/start$/.test(path)
  );
}

function isProtectedReadEndpoint(path: string): boolean {
  return (
    path.startsWith('/api/v1/me') ||
    path.startsWith('/api/v1/submissions') ||
    path.startsWith('/api/v1/attachments') ||
    path.startsWith('/api/v1/admin') ||
    path === ROUTES.authIdentities ||
    path === ROUTES.authSessions ||
    path === ROUTES.authGitClaims ||
    path === ROUTES.authGitAuthors
  );
}

async function markClientSessionAnonymous(): Promise<void> {
  try {
    const mod = await import('../app/composables/useSession');
    mod.markAnonymous();
  } catch {
    // Ignore if session module has not been loaded.
  }
}

const MOCK_IDEMPOTENT_POST_PATTERNS: ReadonlyArray<{
  routePattern: string;
  matches: (cleanPath: string) => boolean;
}> = [
  {
    routePattern: ROUTES.authMerge,
    matches: (p) => p === ROUTES.authMerge,
  },
  {
    routePattern: ROUTES.submissions,
    matches: (p) => p === ROUTES.submissions,
  },
  {
    routePattern: ROUTES.submissionSubmit(':id'),
    matches: (p) => /^\/api\/v1\/submissions\/[^/]+\/submit$/.test(p),
  },
  {
    routePattern: ROUTES.attachments,
    matches: (p) => p === ROUTES.attachments,
  },
  {
    routePattern: ROUTES.adminLedgerAdjustments,
    matches: (p) => p === ROUTES.adminLedgerAdjustments,
  },
  {
    routePattern: ROUTES.adminLedgerReversal(':id'),
    matches: (p) => /^\/api\/v1\/admin\/ledger\/[^/]+\/reversal$/.test(p),
  },
  {
    routePattern: ROUTES.adminSubmissionApprove(':id'),
    matches: (p) => /^\/api\/v1\/admin\/submissions\/[^/]+\/approve$/.test(p),
  },
  {
    routePattern: ROUTES.adminSubmissionReject(':id'),
    matches: (p) => /^\/api\/v1\/admin\/submissions\/[^/]+\/reject$/.test(p),
  },
  {
    routePattern: ROUTES.adminSubmissionRequestChanges(':id'),
    matches: (p) => /^\/api\/v1\/admin\/submissions\/[^/]+\/request-changes$/.test(p),
  },
  {
    routePattern: ROUTES.adminSubmissionSupersede(':id'),
    matches: (p) => /^\/api\/v1\/admin\/submissions\/[^/]+\/supersede$/.test(p),
  },
  {
    routePattern: ROUTES.adminSubmissionTakedown(':id'),
    matches: (p) => /^\/api\/v1\/admin\/submissions\/[^/]+\/takedown$/.test(p),
  },
];

function matchMockIdempotentRoute(method: string, path: string): string | null {
  if (method !== 'POST') return null;
  const cleanPath = path.split('?')[0] ?? path;
  for (const entry of MOCK_IDEMPOTENT_POST_PATTERNS) {
    if (entry.matches(cleanPath)) return entry.routePattern;
  }
  return null;
}

export function mockRequiresIdempotencyKey(method: string, path: string): boolean {
  return matchMockIdempotentRoute(method, path) !== null;
}

function assertValidMockIdempotencyKey(key: string | undefined): string {
  if (!isValidIdempotencyKey(key)) {
    throw new ApiError({
      kind: 'validation',
      status: 400,
      code: 'validation_failed',
      serverMessage: '请提供有效的幂等键。',
      requestId: makeUuid(),
    });
  }
  return key;
}

function withMockIdempotency<T>(
  actorUserId: string,
  method: string,
  path: string,
  query: Record<string, string | number | undefined>,
  body: Record<string, unknown>,
  idempotencyKey: string | undefined,
  fn: () => T,
): T {
  const validKey = assertValidMockIdempotencyKey(idempotencyKey);
  const routePattern = matchMockIdempotentRoute(method, path) ?? path;
  const cacheKey = `user:${actorUserId}:${method} ${routePattern}:${validKey}`;
  const requestFingerprint = JSON.stringify({ path, query, body });
  const existing = store.idempotencyRecords.get(cacheKey);
  if (existing) {
    if (existing.requestFingerprint !== requestFingerprint) {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'idempotency_key_reused',
      });
    }
    return cloneDeep(existing.response as T);
  }
  const result = fn();
  store.idempotencyRecords.set(cacheKey, {
    requestFingerprint,
    response: cloneDeep(result),
  });
  return result;
}

async function dispatchMockRequest(
  method: string,
  path: string,
  query: Record<string, string | number | undefined>,
  body: Record<string, unknown>,
  scenario: MockScenario,
  idempotencyKey?: string,
): Promise<unknown> {
  const isEmpty = scenario === 'empty';

  // ----- Auth -----
  if (method === 'GET' && path === ROUTES.authSession) {
    return currentSessionResponse();
  }

  if (method === 'GET' && path === ROUTES.authProviders) {
    return cloneDeep(mockAuthProviders);
  }

  if (method === 'POST' && path === ROUTES.authEmailRequest) {
    const purpose =
      body.purpose === 'link_email' || body.purpose === 'step_up' ? body.purpose : 'login';
    if (purpose === 'step_up') {
      requireAuthenticatedUser();
      const hasEmail = store.identities.some((item) => item.provider === 'email');
      if (!hasEmail) {
        throw new ApiError({
          kind: 'conflict',
          status: 409,
          code: 'no_email_identity',
        });
      }
    }
    store.lastOtpPurpose = purpose;
    if (typeof body.email === 'string' && body.email.trim()) {
      store.lastOtpEmail = body.email.trim();
    }
    return cloneDeep(mockEmailRequestResponse);
  }

  if (method === 'POST' && path === ROUTES.authEmailVerify) {
    const code = typeof body.code === 'string' ? body.code : '';
    if (!/^\d{6}$/.test(code) || code === '000000') {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'otp_invalid',
      });
    }

    if (store.lastOtpPurpose === 'step_up') {
      requireAuthenticatedUser();
      recordMockStepUp();
      return { authenticatedAt: nowIso() };
    }

    if (store.lastOtpPurpose === 'link_email') {
      requireAuthenticatedUser();
      const newIdentity: Identity = {
        id: makeUuid(),
        provider: 'email',
        label: store.lastOtpEmail,
        linkedAt: nowIso(),
        lastUsedAt: nowIso(),
        canUnlink: true,
      };
      store.identities.push(newIdentity);
      return { identity: newIdentity };
    }

    if (store.lastOtpEmail.toLowerCase().includes('link-required')) {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'link_required',
        details: { providers: ['github'] },
      });
    }

    const nextRole = inferRoleFromEmail(store.lastOtpEmail);
    persistAuthRole(nextRole);
    recordMockStepUp();
    const activeSession = currentSessionResponse();
    if (!activeSession.authenticated) {
      throw new ApiError({ kind: 'unauthenticated', status: 401, code: 'unauthenticated' });
    }
    return {
      ...activeSession,
      isNewUser: false,
      linkedProvider: 'github',
    };
  }

  if (method === 'POST' && path === ROUTES.authPasswordLogin) {
    const email = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || password === 'wrong-password') {
      throw new ApiError({
        kind: 'unauthenticated',
        status: 401,
        code: 'invalid_credentials',
      });
    }
    const nextRole = inferRoleFromEmail(email);
    persistAuthRole(nextRole);
    recordMockStepUp();
    return currentSessionResponse();
  }

  if (method === 'PUT' && path === ROUTES.authPassword) {
    const user = requireStepUpSession();
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (newPassword.length < 10) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'weak_password',
      });
    }
    user.hasPassword = true;
    const stamp = nowIso();
    store.tokens = store.tokens.map((tok) =>
      tok.status === 'active' ? { ...tok, status: 'revoked', revokedAt: stamp } : tok,
    );
    return { hasPassword: true, revokedSessions: Math.max(0, store.sessions.length - 1) };
  }

  if (method === 'DELETE' && path === ROUTES.authPassword) {
    const user = requireAuthenticatedUser();
    user.hasPassword = false;
    return { hasPassword: false };
  }

  const oauthStartMatch = /^\/api\/v1\/auth\/oauth\/(github|google)\/start$/.exec(path);
  if (method === 'POST' && oauthStartMatch) {
    const returnTo = typeof body.returnTo === 'string' ? body.returnTo : '/account/';
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://scswiki.com';
    const intent = body.intent === 'link' ? 'link' : 'login';
    if (intent === 'login') {
      if (readCurrentRole() === 'anonymous') {
        persistAuthRole('student');
      }
      recordMockStepUp();
    }
    return {
      authorizeUrl: `${origin}/account/return?status=ok&linked=1&returnTo=${encodeURIComponent(returnTo)}`,
    };
  }

  if (method === 'POST' && path === ROUTES.authLinkConfirm) {
    requireAuthenticatedUser();
    const linked: Identity = {
      id: makeUuid(),
      provider: 'github',
      label: 'linzhixing-cwnu',
      linkedAt: nowIso(),
      lastUsedAt: nowIso(),
      canUnlink: true,
    };
    store.identities.push(linked);
    return { identity: linked };
  }

  if (method === 'POST' && path === ROUTES.authLinkDecline) {
    persistAuthRole('student');
    return currentSessionResponse();
  }

  if (method === 'GET' && path === ROUTES.authIdentities) {
    const user = requireAuthenticatedUser();
    const list = isMockReviewOnly(user) ? mockAdminIdentitiesList : store.identities;
    return {
      items: isEmpty ? [] : cloneDeep(list),
      nextCursor: null,
    };
  }

  const deleteIdentityMatch = /^\/api\/v1\/auth\/identities\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && deleteIdentityMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(deleteIdentityMatch[1]!);
    if (store.identities.length <= 1) {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'last_identity',
      });
    }
    store.identities = store.identities.filter((item) => item.id !== id);
    return { ok: true };
  }

  if (method === 'POST' && path === ROUTES.authMerge) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    return withMockIdempotency(user.id, method, path, query, body, idempotencyKey, () => {
      user.totalPoints += 40;
      return {
        ...cloneDeep(mockMergeResponse),
        survivorUserId: user.id,
        totalPoints: user.totalPoints,
      };
    });
  }

  if (method === 'POST' && path === ROUTES.authLogout) {
    persistAuthRole('anonymous');
    clearMockStepUp();
    return { ok: true };
  }

  // ----- Device authorization & personal access tokens (§4.6) -----
  if (method === 'POST' && path === ROUTES.authDeviceInspect) {
    requireAuthenticatedUser();
    const parsed = deviceInspectRequestSchema.safeParse(body);
    if (!parsed.success || parsed.data.userCode === MOCK_DEVICE_CODE_INVALID) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    const found = store.pendingDeviceRequests.get(parsed.data.userCode);
    if (!found) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    const now = Date.now();
    return {
      ...cloneDeep(found),
      createdAt: new Date(now - 30_000).toISOString(),
      expiresAt: new Date(now + 9.5 * 60_000).toISOString(),
    };
  }

  if (
    method === 'POST' &&
    (path === ROUTES.authDeviceAuthorize || path === ROUTES.authDeviceApprove)
  ) {
    const user = requireStepUpSession();
    assertMockCanContribute(user);
    const parsed = deviceAuthorizeRequestSchema.safeParse(body);
    if (!parsed.success || parsed.data.userCode === MOCK_DEVICE_CODE_INVALID) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    const found = store.pendingDeviceRequests.get(parsed.data.userCode);
    if (!found) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    const requestedSet = found.requestedScopes as readonly string[];
    const invalidScope = parsed.data.scopes.some((s) => !requestedSet.includes(s));
    if (invalidScope) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'validation_failed',
      });
    }
    const activeCount = store.tokens.filter((t) => t.status === 'active').length;
    if (activeCount >= maxActiveTokens) {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'token_limit',
      });
    }
    store.pendingDeviceRequests.delete(parsed.data.userCode);
    const osLabelMap = {
      macos: 'macOS',
      windows: 'Windows',
      linux: 'Linux',
      other: '其他系统',
    } as const;
    const generated = makePlaintextPatToken();
    const stamp = nowIso();
    const expiresAt = new Date(Date.now() + deviceTokenDays * 86_400_000).toISOString();
    store.tokens.unshift({
      id: makeUuid(),
      name: `${found.client.name} · ${osLabelMap[found.client.os]}`,
      kind: 'device',
      tokenPrefix: generated.slice(0, 12),
      scopes: parsed.data.scopes,
      clientInfo: cloneDeep(found.client),
      status: 'active',
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      createdAt: stamp,
    });
    return { ok: true };
  }

  if (method === 'POST' && path === ROUTES.authDeviceDeny) {
    requireAuthenticatedUser();
    const parsed = deviceInspectRequestSchema.safeParse(body);
    if (!parsed.success || parsed.data.userCode === MOCK_DEVICE_CODE_INVALID) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    const found = store.pendingDeviceRequests.get(parsed.data.userCode);
    if (!found) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_code_invalid',
      });
    }
    store.pendingDeviceRequests.delete(parsed.data.userCode);
    return { ok: true };
  }

  if (method === 'GET' && (path === ROUTES.meTokens || path === ROUTES.accountTokens)) {
    const user = requireAuthenticatedUser();
    if (scenario === 'tokens404') {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'not_found',
      });
    }
    if (isEmpty || isMockReviewOnly(user)) {
      return {
        items: [],
        nextCursor: null,
        activeCount: 0,
        activeLimit: maxActiveTokens,
      };
    }
    const items = cloneDeep(store.tokens);
    const activeCount = items.filter((t) => t.status === 'active').length;
    return {
      items,
      nextCursor: null,
      activeCount,
      activeLimit: maxActiveTokens,
    };
  }

  if (method === 'POST' && (path === ROUTES.meTokens || path === ROUTES.accountTokens)) {
    const user = requireStepUpSession();
    assertMockCanContribute(user);
    const parsed = createTokenRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'validation_failed',
        serverMessage: parsed.error.issues[0]?.message ?? '令牌参数未通过校验。',
      });
    }
    const activeCount = store.tokens.filter((t) => t.status === 'active').length;
    if (activeCount >= maxActiveTokens) {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'token_limit',
      });
    }
    const token = makePlaintextPatToken();
    const stamp = nowIso();
    const expiresAt =
      parsed.data.expiresInDays === null
        ? null
        : new Date(Date.now() + parsed.data.expiresInDays * 86_400_000).toISOString();
    const accessToken: AccessToken = {
      id: makeUuid(),
      name: parsed.data.name,
      kind: 'manual',
      tokenPrefix: token.slice(0, 12),
      scopes: parsed.data.scopes,
      clientInfo: null,
      status: 'active',
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      createdAt: stamp,
    };
    store.tokens.unshift(accessToken);
    return {
      token,
      accessToken: cloneDeep(accessToken),
    };
  }

  const deleteTokenMatch = /^\/api\/v1\/me\/tokens\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && deleteTokenMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(deleteTokenMatch[1]!);
    const target = store.tokens.find((t) => t.id === id && t.status !== 'revoked');
    if (!target) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'not_found',
      });
    }
    target.status = 'revoked';
    target.revokedAt = nowIso();
    return { ok: true };
  }

  if (method === 'GET' && path === ROUTES.authSessions) {
    requireAuthenticatedUser();
    return {
      items: isEmpty ? [] : cloneDeep(store.sessions),
      nextCursor: null,
    };
  }

  if (method === 'POST' && path === ROUTES.authSessionsRevokeOthers) {
    requireAuthenticatedUser();
    const before = store.sessions.length;
    store.sessions = store.sessions.filter((s) => s.current);
    return { revoked: Math.max(0, before - store.sessions.length) };
  }

  const deleteSessionMatch = /^\/api\/v1\/auth\/sessions\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && deleteSessionMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(deleteSessionMatch[1]!);
    const before = store.sessions.length;
    store.sessions = store.sessions.filter((s) => s.id !== id);
    return { revoked: before - store.sessions.length };
  }

  if (method === 'GET' && path === ROUTES.authGitClaims) {
    const user = requireAuthenticatedUser();
    if (isMockReviewOnly(user)) {
      return {
        items: [],
        nextCursor: null,
        candidates: [],
      };
    }
    return {
      items: isEmpty ? [] : cloneDeep(store.gitClaims),
      nextCursor: null,
      candidates: isEmpty ? [] : cloneDeep(store.gitCandidates),
    };
  }

  if (method === 'GET' && path === ROUTES.authGitAuthors) {
    requireAuthenticatedUser();
    const q = String(query.q ?? '')
      .trim()
      .toLowerCase();
    const filtered = mockGitAuthorsResponse.items.filter(
      (item) =>
        !q ||
        item.authorName.toLowerCase().includes(q) ||
        item.emailMasked.toLowerCase().includes(q),
    );
    return {
      items: isEmpty ? [] : cloneDeep(filtered),
      nextCursor: null,
    };
  }

  if (method === 'POST' && path === ROUTES.authGitClaims) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    const created = {
      ...cloneDeep(mockCreateGitClaimResponse),
      id: makeUuid(),
      createdAt: nowIso(),
    };
    const { awardedPoints: _pts, ...claimRecord } = created;
    store.gitClaims.unshift(claimRecord);
    return created;
  }

  // ----- Profile, notifications & QQ binding -----
  if (method === 'PATCH' && path === ROUTES.meProfile) {
    const user = requireAuthenticatedUser();
    const reviewOnly = isMockReviewOnly(user);
    if (reviewOnly) {
      if (
        (typeof body.handle === 'string' &&
          body.handle.trim().toLowerCase() !== user.handle.toLowerCase()) ||
        body.isProfilePublic === true ||
        body.isOnLeaderboard === true
      ) {
        assertMockCanContribute(user);
      }
    }
    if (typeof body.displayName === 'string' && body.displayName.trim()) {
      user.displayName = body.displayName.trim();
    }
    if (!reviewOnly && typeof body.handle === 'string' && body.handle.trim()) {
      user.handle = body.handle.trim();
    }
    if (body.bio === null || typeof body.bio === 'string') {
      store.ownBio = body.bio === null ? null : body.bio.trim();
    }
    if (!reviewOnly && typeof body.isProfilePublic === 'boolean') {
      store.isProfilePublic = body.isProfilePublic;
    }
    if (!reviewOnly && typeof body.isOnLeaderboard === 'boolean') {
      store.isOnLeaderboard = body.isOnLeaderboard;
    }
    if (body.gitAttribution === 'alias' || body.gitAttribution === 'github') {
      user.gitAttribution = body.gitAttribution;
    }
    if (typeof body.qqGroupNotifyEnabled === 'boolean') {
      user.qqGroupNotifyEnabled = body.qqGroupNotifyEnabled;
    }
    return {
      user: {
        ...cloneDeep(user),
        bio: store.ownBio,
        isProfilePublic: reviewOnly ? false : store.isProfilePublic,
        isOnLeaderboard: reviewOnly ? false : store.isOnLeaderboard,
      },
    };
  }

  if (method === 'DELETE' && path === ROUTES.me) {
    requireAuthenticatedUser();
    persistAuthRole('anonymous');
    return { ok: true };
  }

  if (method === 'GET' && path === ROUTES.meContributions) {
    const user = requireAuthenticatedUser();
    if (isEmpty) {
      return {
        items: [],
        nextCursor: null,
        totalPoints: 0,
        bySemester: [],
      };
    }
    return {
      ...cloneDeep(mockContributionsResponse),
      totalPoints: user.totalPoints,
    };
  }

  if (method === 'GET' && path === ROUTES.meNotifications) {
    requireAuthenticatedUser();
    if (isEmpty) {
      return { items: [], nextCursor: null, unreadCount: 0 };
    }
    const onlyUnread = query.unread === 'true';
    const items = onlyUnread
      ? store.notifications.filter((n) => n.readAt === null)
      : store.notifications;
    const unreadCount = store.notifications.filter((n) => n.readAt === null).length;
    return {
      items: cloneDeep(items),
      nextCursor: null,
      unreadCount,
    };
  }

  if (method === 'POST' && path === ROUTES.meNotificationsRead) {
    requireAuthenticatedUser();
    const stamp = nowIso();
    let updated = 0;
    if (body.all === true) {
      for (const item of store.notifications) {
        if (!item.readAt) {
          item.readAt = stamp;
          updated += 1;
        }
      }
    } else if (Array.isArray(body.ids)) {
      const idSet = new Set(body.ids.map(String));
      for (const item of store.notifications) {
        if (idSet.has(item.id) && !item.readAt) {
          item.readAt = stamp;
          updated += 1;
        }
      }
    }
    return { updated };
  }

  if (method === 'POST' && path === ROUTES.meQqBindCode) {
    requireAuthenticatedUser();
    return {
      ...cloneDeep(mockBindCodeResponse),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    };
  }

  if (method === 'GET' && path === ROUTES.meQqBindings) {
    requireAuthenticatedUser();
    return {
      items: isEmpty ? [] : cloneDeep(store.qqBindings),
      nextCursor: null,
    };
  }

  const deleteQqBindingMatch = /^\/api\/v1\/me\/qq\/bindings\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && deleteQqBindingMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(deleteQqBindingMatch[1]!);
    store.qqBindings = store.qqBindings.filter((b) => b.id !== id);
    return { ok: true };
  }

  // ----- Public leaderboard, profiles & page contributors -----
  if (method === 'GET' && path === ROUTES.leaderboard) {
    const scope = query.scope === 'all' ? 'all' : 'semester';
    const semester =
      typeof query.semester === 'string' && query.semester ? query.semester : '2026-Fall';
    if (isEmpty || (scope === 'semester' && semester === '2025-Spring')) {
      return {
        ...cloneDeep(mockEmptyLeaderboardResponse),
        scope,
        semester: scope === 'all' ? null : semester,
      };
    }
    if (scope === 'all') {
      return cloneDeep(mockAllTimeLeaderboardResponse);
    }
    return {
      ...cloneDeep(mockSemesterLeaderboardResponse),
      semester,
    };
  }

  const userProfileMatch = /^\/api\/v1\/users\/([^/]+)$/.exec(path);
  if (method === 'GET' && userProfileMatch) {
    const handle = decodeURIComponent(userProfileMatch[1]!);
    const profile = mockPublicProfilesByHandle[handle];
    if (!profile) {
      throw new ApiError({
        kind: 'not_found',
        status: 404,
        code: 'user_not_found',
      });
    }
    return cloneDeep(profile);
  }

  if (method === 'GET' && path === ROUTES.pageContributors) {
    const requestedPath = typeof query.path === 'string' ? query.path : '/start/faq';
    return {
      path: requestedPath,
      items: isEmpty ? [] : cloneDeep(mockPageContributorsResponse.items),
    };
  }

  // ----- Submissions -----
  if (method === 'GET' && path === ROUTES.submissions) {
    requireAuthenticatedUser();
    if (isEmpty) {
      return { items: [], nextCursor: null };
    }
    let list = [...store.submissions.values()];
    if (typeof query.status === 'string' && query.status) {
      list = list.filter((item) => item.status === query.status);
    }
    if (typeof query.type === 'string' && query.type) {
      list = list.filter((item) => item.type === query.type);
    }
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return {
      items: list.map(toSubmissionListItem),
      nextCursor: null,
    };
  }

  if (method === 'POST' && path === ROUTES.submissions) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    return withMockIdempotency(user.id, method, path, query, body, idempotencyKey, () => {
      const rawPayload =
        body.payload && typeof body.payload === 'object'
          ? (body.payload as Record<string, unknown>)
          : { type: 'quick_fix' };
      const subType = (rawPayload.type as SubmissionType) ?? 'quick_fix';
      const creditMode = body.creditMode === 'anonymous' ? 'anonymous' : 'public';
      const stamp = nowIso();
      const meta = deriveDraftMeta(rawPayload);

      const created: SubmissionDetail = {
        id: makeUuid(),
        type: subType,
        status: 'draft',
        title: meta.title,
        creditMode,
        targetKey: meta.targetKey,
        pagePath: meta.pagePath,
        payload: cloneDeep(rawPayload) as SubmissionDetail['payload'],
        currentRevisionNo: 0,
        lockVersion: 1,
        attachments: [],
        awardedPoints: null,
        gitSyncStatus: 'not_required',
        baseState: null,
        latestReview: null,
        submittedAt: null,
        decidedAt: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      store.submissions.set(created.id, created);
      syncAdminDetailFromSubmission(created, user);
      return cloneDeep(created);
    });
  }

  const subDetailMatch = /^\/api\/v1\/submissions\/([^/]+)$/.exec(path);
  if (method === 'GET' && subDetailMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(subDetailMatch[1]!);
    const sub = store.submissions.get(id);
    if (!sub) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    return cloneDeep(sub);
  }

  if (method === 'PATCH' && subDetailMatch) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    const id = decodeURIComponent(subDetailMatch[1]!);
    const sub = store.submissions.get(id);
    if (!sub) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    if (sub.status !== 'draft' && sub.status !== 'changes_requested') {
      throw new ApiError({ kind: 'conflict', status: 409, code: 'invalid_state' });
    }
    if (typeof body.lockVersion === 'number' && body.lockVersion !== sub.lockVersion) {
      throw new ApiError({ kind: 'conflict', status: 409, code: 'version_conflict' });
    }
    if (body.creditMode === 'public' || body.creditMode === 'anonymous') {
      sub.creditMode = body.creditMode;
    }
    if (body.payload && typeof body.payload === 'object') {
      const nextPayload = cloneDeep(body.payload as Record<string, unknown>);
      sub.payload = nextPayload as SubmissionDetail['payload'];
      const meta = deriveDraftMeta(nextPayload);
      sub.title = meta.title;
      sub.targetKey = meta.targetKey;
      sub.pagePath = meta.pagePath;
    }
    sub.lockVersion += 1;
    sub.updatedAt = nowIso();
    syncAdminDetailFromSubmission(sub, user);
    return cloneDeep(sub);
  }

  const subSubmitMatch = /^\/api\/v1\/submissions\/([^/]+)\/submit$/.exec(path);
  if (method === 'POST' && subSubmitMatch) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    const id = decodeURIComponent(subSubmitMatch[1]!);
    return withMockIdempotency(user.id, method, path, query, body, idempotencyKey, () => {
      const sub = store.submissions.get(id);
      if (!sub) {
        throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
      }
      if (typeof body.lockVersion === 'number' && body.lockVersion !== sub.lockVersion) {
        throw new ApiError({ kind: 'conflict', status: 409, code: 'version_conflict' });
      }

      const schema = payloadSchemaByType[sub.type];
      const parsed = schema.safeParse(sub.payload);
      if (!parsed.success) {
        throw new ApiError({
          kind: 'validation',
          status: 400,
          code: 'validation_failed',
          serverMessage: parsed.error.issues[0]?.message ?? '表单字段未通过校验。',
          details: {
            issues: parsed.error.issues.map((issue) => ({
              path: `payload.${issue.path.map(String).join('.')}`,
              message: issue.message,
            })),
          },
        });
      }

      const validPayload = parsed.data as SubmissionPayload;
      const stamp = nowIso();
      sub.title = titleOf(validPayload);
      sub.targetKey = targetKeyOf(validPayload);
      sub.pagePath = pagePathOf(validPayload);
      sub.status = 'submitted';
      sub.currentRevisionNo += 1;
      sub.lockVersion += 1;
      sub.submittedAt = stamp;
      sub.updatedAt = stamp;
      sub.baseState =
        sub.type === 'page_revision' || sub.type === 'quick_fix'
          ? (sub.baseState ?? 'current')
          : null;

      syncAdminDetailFromSubmission(sub, user);

      const existingQueueIdx = store.queue.findIndex((q) => q.id === sub.id);
      const queueEntry: QueueItem = {
        id: sub.id,
        type: sub.type,
        title: sub.title,
        status: 'submitted',
        author: { handle: user.handle, displayName: user.displayName },
        submittedAt: stamp,
        claim: null,
        canClaim: true,
        attachmentCount: sub.attachments.length,
      };
      if (existingQueueIdx >= 0) {
        store.queue[existingQueueIdx] = queueEntry;
      } else {
        store.queue.unshift(queueEntry);
      }

      return cloneDeep(sub);
    });
  }

  const subWithdrawMatch = /^\/api\/v1\/submissions\/([^/]+)\/withdraw$/.exec(path);
  if (method === 'POST' && subWithdrawMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(subWithdrawMatch[1]!);
    const sub = store.submissions.get(id);
    if (!sub) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    sub.status = 'withdrawn';
    sub.lockVersion += 1;
    sub.updatedAt = nowIso();
    store.queue = store.queue.filter((q) => q.id !== id);
    return cloneDeep(sub);
  }

  // ----- Attachments -----
  if (method === 'POST' && path === ROUTES.attachments) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    return withMockIdempotency(user.id, method, path, query, body, idempotencyKey, () => {
      const submissionId = typeof body.submissionId === 'string' ? body.submissionId : '';
      const sub = store.submissions.get(submissionId);
      if (!sub) {
        throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
      }

      const fileName = typeof body.fileName === 'string' ? body.fileName : 'upload.pdf';
      const sizeBytes = typeof body.sizeBytes === 'number' ? body.sizeBytes : 1024;
      const mime = typeof body.mime === 'string' ? body.mime : 'application/pdf';
      const id = makeUuid();

      const attachment: Attachment = {
        id,
        status: 'pending_upload',
        fileName,
        sizeBytes,
        rejectCode: null,
        url: null,
      };
      store.attachments.set(id, attachment);
      sub.attachments.push(attachment);
      syncAdminDetailFromSubmission(sub, user);

      return {
        attachment: cloneDeep(attachment),
        upload: {
          method: 'PUT',
          url: `https://files.scswiki.com/quarantine/2026/10/${id}/${encodeURIComponent(fileName)}`,
          headers: { 'content-type': mime },
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        },
      };
    });
  }

  const attCompleteMatch = /^\/api\/v1\/attachments\/([^/]+)\/complete$/.exec(path);
  if (method === 'POST' && attCompleteMatch) {
    const user = requireAuthenticatedUser();
    assertMockCanContribute(user);
    const id = decodeURIComponent(attCompleteMatch[1]!);
    const att = store.attachments.get(id);
    if (!att) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    att.status = 'scanning';
    return { attachment: cloneDeep(att) };
  }

  const attItemMatch = /^\/api\/v1\/attachments\/([^/]+)$/.exec(path);
  if (method === 'GET' && attItemMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(attItemMatch[1]!);
    const att = store.attachments.get(id);
    if (!att) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    if (att.status === 'scanning' || att.status === 'uploaded') {
      if (/malware|reject/i.test(att.fileName)) {
        att.status = 'rejected';
        att.rejectCode = 'type_mismatch';
      } else {
        att.status = 'quarantined';
        att.rejectCode = null;
      }
    }
    return { attachment: cloneDeep(att) };
  }

  if (method === 'DELETE' && attItemMatch) {
    requireAuthenticatedUser();
    const id = decodeURIComponent(attItemMatch[1]!);
    const att = store.attachments.get(id);
    if (att) {
      att.status = 'deleted';
    }
    for (const sub of store.submissions.values()) {
      sub.attachments = sub.attachments.filter((a) => a.id !== id);
    }
    return { ok: true };
  }

  // ----- Admin Review & Git Sync -----
  if (method === 'GET' && (path === ROUTES.adminQueue || path === ROUTES.adminSubmissions)) {
    const reviewer = requireReviewerUser();
    if (isEmpty) {
      return {
        items: [],
        nextCursor: null,
        counts: {
          available: 0,
          mine: 0,
          pendingTotal: 0,
          changesRequested: 0,
          resolved: 0,
        },
      };
    }

    const toQueueItemFromDetail = (detail: AdminSubmissionDetail): QueueItem => {
      const s = detail.submission;
      const qEntry = store.queue.find((q) => q.id === s.id);
      const isPending = s.status === 'submitted' || s.status === 'in_review';
      const claim = isPending ? (qEntry?.claim ?? detail.claim ?? null) : null;
      const isSelf = detail.author.handle === reviewer.handle;
      return {
        id: s.id,
        type: s.type,
        title: s.title,
        status: s.status,
        author: {
          handle: detail.author.handle,
          displayName: detail.author.displayName,
        },
        submittedAt: s.submittedAt ?? s.createdAt,
        ...(s.submittedVia ? { submittedVia: s.submittedVia } : {}),
        currentRevisionNo: s.currentRevisionNo,
        awardedPoints: s.awardedPoints,
        decidedAt: s.decidedAt,
        updatedAt: s.updatedAt,
        claim,
        canClaim: isPending && !isSelf && claim === null,
        attachmentCount: s.attachments.length,
      };
    };

    const allItemsMap = new Map<string, QueueItem>();
    for (const qItem of store.queue) {
      const det = store.adminDetails.get(qItem.id);
      allItemsMap.set(qItem.id, det ? toQueueItemFromDetail(det) : cloneDeep(qItem));
    }
    for (const [id, det] of store.adminDetails.entries()) {
      if (!allItemsMap.has(id) && det.submission.currentRevisionNo >= 1) {
        allItemsMap.set(id, toQueueItemFromDetail(det));
      }
    }
    const allItems = [...allItemsMap.values()];

    const pendingItems = allItems.filter(
      (item) => item.status === 'submitted' || item.status === 'in_review',
    );
    const counts = {
      available: pendingItems.filter((item) => item.status === 'submitted' && item.claim === null)
        .length,
      mine: pendingItems.filter((item) => item.claim?.isMine === true).length,
      pendingTotal: pendingItems.length,
      changesRequested: allItems.filter((item) => item.status === 'changes_requested').length,
      resolved: allItems.filter(
        (item) =>
          item.status === 'approved' || item.status === 'rejected' || item.status === 'withdrawn',
      ).length,
    };

    const statusFilter = typeof query.status === 'string' && query.status ? query.status : '';
    const state = typeof query.state === 'string' ? query.state : 'available';

    let list: QueueItem[];
    if (statusFilter) {
      if (statusFilter === 'draft') {
        list = [];
      } else {
        list = allItems.filter((item) => item.status === statusFilter);
      }
    } else if (state === 'changes_requested') {
      list = allItems
        .filter((item) => item.status === 'changes_requested')
        .sort((a, b) => (b.updatedAt ?? b.submittedAt).localeCompare(a.updatedAt ?? a.submittedAt));
    } else if (state === 'resolved') {
      list = allItems
        .filter(
          (item) =>
            item.status === 'approved' || item.status === 'rejected' || item.status === 'withdrawn',
        )
        .sort((a, b) =>
          (b.decidedAt ?? b.updatedAt ?? b.submittedAt).localeCompare(
            a.decidedAt ?? a.updatedAt ?? a.submittedAt,
          ),
        );
    } else if (state === 'available') {
      list = pendingItems.filter((item) => item.status === 'submitted' && item.claim === null);
    } else if (state === 'mine') {
      list = pendingItems.filter((item) => item.claim?.isMine === true);
    } else {
      list = pendingItems;
    }

    if (typeof query.type === 'string' && query.type) {
      list = list.filter((item) => item.type === query.type);
    }

    const rawLimit = Number(query.limit);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 50 ? rawLimit : 20;
    const rawCursor = typeof query.cursor === 'string' ? query.cursor : '';
    let startIndex = 0;
    if (rawCursor) {
      const idxById = list.findIndex((item) => item.id === rawCursor);
      if (idxById >= 0) {
        startIndex = idxById + 1;
      }
    }
    const pageItems = list.slice(startIndex, startIndex + limit);
    const nextCursor =
      startIndex + limit < list.length && pageItems.length > 0
        ? pageItems[pageItems.length - 1]!.id
        : null;

    return {
      items: cloneDeep(pageItems),
      nextCursor,
      counts,
    };
  }

  const adminSubMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)$/.exec(path);
  if (method === 'GET' && adminSubMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminSubMatch[1]!);
    let detail = store.adminDetails.get(id);
    if (!detail) {
      const sub = store.submissions.get(id);
      if (sub) {
        syncAdminDetailFromSubmission(sub, reviewer);
        detail = store.adminDetails.get(id);
      }
    }
    if (!detail) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    const authorOpenChangesRequested = [...store.adminDetails.values()]
      .filter(
        (other) =>
          other.submission.id !== id &&
          other.author.handle === detail.author.handle &&
          other.submission.status === 'changes_requested',
      )
      .map((other) => ({
        id: other.submission.id,
        type: other.submission.type,
        title: other.submission.title,
        currentRevisionNo: other.submission.currentRevisionNo,
        updatedAt: other.submission.updatedAt,
      }));
    return {
      ...cloneDeep(detail),
      authorOpenChangesRequested,
    };
  }

  const adminClaimMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/claim$/.exec(path);
  if (method === 'POST' && adminClaimMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminClaimMatch[1]!);
    const detail = store.adminDetails.get(id);
    if (!detail) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    const claim = {
      reviewer: reviewer.displayName,
      expiresAt: new Date(Date.now() + 40 * 60 * 1000).toISOString(),
      isMine: true,
    };
    detail.claim = claim;
    detail.submission.status = 'in_review';
    const sub = store.submissions.get(id);
    if (sub) sub.status = 'in_review';
    const qItem = store.queue.find((q) => q.id === id);
    if (qItem) {
      qItem.status = 'in_review';
      qItem.claim = claim;
      qItem.canClaim = false;
    }
    return { claim: cloneDeep(claim) };
  }

  const adminReleaseMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/release$/.exec(path);
  if (method === 'POST' && adminReleaseMatch) {
    requireReviewerUser();
    const id = decodeURIComponent(adminReleaseMatch[1]!);
    const detail = store.adminDetails.get(id);
    if (!detail) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    detail.claim = null;
    detail.submission.status = 'submitted';
    const sub = store.submissions.get(id);
    if (sub) sub.status = 'submitted';
    const qItem = store.queue.find((q) => q.id === id);
    if (qItem) {
      qItem.status = 'submitted';
      qItem.claim = null;
      qItem.canClaim = true;
    }
    return { ok: true };
  }

  const adminApproveMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/approve$/.exec(path);
  if (method === 'POST' && adminApproveMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminApproveMatch[1]!);
    return withMockIdempotency(reviewer.id, method, path, query, body, idempotencyKey, () => {
      const detail = store.adminDetails.get(id);
      if (!detail) {
        throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
      }
      const points = typeof body.points === 'number' ? body.points : 30;
      const noteToAuthor = typeof body.noteToAuthor === 'string' ? body.noteToAuthor : null;
      const gitSync = body.gitSync !== false;
      const gitSyncStatus = gitSync ? ('pending' as const) : ('not_required' as const);
      const stamp = nowIso();

      const approveInternalNote =
        typeof body.internalNote === 'string' && body.internalNote.trim().length > 0
          ? body.internalNote.trim()
          : undefined;
      detail.submission.status = 'approved';
      detail.submission.awardedPoints = points;
      detail.submission.gitSyncStatus = gitSyncStatus;
      detail.submission.decidedAt = stamp;
      detail.claim = null;
      detail.history.push({
        action: 'approve',
        revisionNo: detail.submission.currentRevisionNo || 1,
        reviewer: reviewer.displayName,
        noteToAuthor,
        ...(approveInternalNote ? { internalNote: approveInternalNote } : {}),
        createdAt: stamp,
      });

      const sub = store.submissions.get(id);
      if (sub) {
        sub.status = 'approved';
        sub.awardedPoints = points;
        sub.gitSyncStatus = gitSyncStatus;
        sub.decidedAt = stamp;
        sub.latestReview = { action: 'approve', noteToAuthor, createdAt: stamp };
      }
      store.queue = store.queue.filter((q) => q.id !== id);

      if (gitSync) {
        store.gitSyncJobs.unshift({
          id: makeUuid(),
          submissionId: id,
          title: detail.submission.title,
          status: 'pending',
          batchId: null,
          branch: null,
          prNumber: null,
          prUrl: null,
          attempts: 0,
          nextAttemptAt: stamp,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: stamp,
        });
      }

      return {
        submission: {
          id,
          status: 'approved',
          awardedPoints: points,
          gitSyncStatus,
        },
        ledgerEntryId: makeUuid(),
        mergedIntoLedgerId: null,
        semester: '2026-Fall',
        knowledge: {
          patchId: gitSync ? makeUuid() : null,
          live: gitSync,
        },
      };
    });
  }

  const adminDecisionMatch =
    /^\/api\/v1\/admin\/submissions\/([^/]+)\/(reject|request-changes)$/.exec(path);
  if (method === 'POST' && adminDecisionMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminDecisionMatch[1]!);
    const decision = adminDecisionMatch[2]!;
    return withMockIdempotency(reviewer.id, method, path, query, body, idempotencyKey, () => {
      const detail = store.adminDetails.get(id);
      if (!detail) {
        throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
      }
      const nextStatus =
        decision === 'reject' ? ('rejected' as const) : ('changes_requested' as const);
      const action = decision === 'reject' ? ('reject' as const) : ('request_changes' as const);
      const noteToAuthor =
        typeof body.noteToAuthor === 'string'
          ? body.noteToAuthor
          : '请根据审核意见补充修改后重新提交。';
      const stamp = nowIso();

      const decisionInternalNote =
        typeof body.internalNote === 'string' && body.internalNote.trim().length > 0
          ? body.internalNote.trim()
          : undefined;
      detail.submission.status = nextStatus;
      detail.submission.awardedPoints = null;
      detail.submission.gitSyncStatus = 'not_required';
      detail.claim = null;
      detail.history.push({
        action,
        revisionNo: detail.submission.currentRevisionNo || 1,
        reviewer: reviewer.displayName,
        noteToAuthor,
        ...(decisionInternalNote ? { internalNote: decisionInternalNote } : {}),
        createdAt: stamp,
      });

      const sub = store.submissions.get(id);
      if (sub) {
        sub.status = nextStatus;
        sub.latestReview = { action, noteToAuthor, createdAt: stamp };
        sub.updatedAt = stamp;
        if (nextStatus === 'rejected') {
          sub.decidedAt = stamp;
        }
      }
      store.notifications.unshift({
        id: makeUuid(),
        kind: decision === 'reject' ? 'submission.rejected' : 'submission.changes_requested',
        payload: {
          submissionId: id,
          type: detail.submission.type,
          title: detail.submission.title,
          noteToAuthor,
        },
        readAt: null,
        createdAt: stamp,
      });
      store.queue = store.queue.filter((q) => q.id !== id);

      return {
        submission: {
          id,
          status: nextStatus,
          awardedPoints: null,
          gitSyncStatus: 'not_required',
        },
      };
    });
  }

  const adminSupersedeMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/supersede$/.exec(path);
  if (method === 'POST' && adminSupersedeMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminSupersedeMatch[1]!);
    return withMockIdempotency(reviewer.id, method, path, query, body, idempotencyKey, () => {
      const detail = store.adminDetails.get(id);
      if (!detail) {
        throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
      }
      if (detail.author.handle === reviewer.handle) {
        throw new ApiError({
          kind: 'forbidden',
          status: 403,
          code: 'self_review_forbidden',
        });
      }
      if (detail.submission.status !== 'changes_requested') {
        throw new ApiError({
          kind: 'conflict',
          status: 409,
          code: 'invalid_state',
        });
      }
      const parsedBody = supersedeSubmissionRequestSchema.safeParse(body);
      if (!parsedBody.success) {
        throw new ApiError({
          kind: 'validation',
          status: 400,
          code: 'validation_failed',
          serverMessage: parsedBody.error.issues[0]?.message ?? '审核参数未通过校验。',
        });
      }
      const input = parsedBody.data;
      if (input.supersededBySubmissionId) {
        if (input.supersededBySubmissionId === id) {
          throw new ApiError({
            kind: 'validation',
            status: 400,
            code: 'validation_failed',
            serverMessage: '替代工单不能是当前工单本身。',
          });
        }
        const replacement =
          store.adminDetails.get(input.supersededBySubmissionId) ??
          store.submissions.get(input.supersededBySubmissionId);
        if (!replacement) {
          throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
        }
      }

      const stamp = nowIso();
      const cleanReplacementSuffix = input.supersededBySubmissionId
        ? `#SUB-${input.supersededBySubmissionId
            .replace(/[^a-zA-Z0-9]/g, '')
            .toUpperCase()
            .slice(-6)}`
        : null;
      const prefixNote = cleanReplacementSuffix
        ? `已标记由新工单 ${cleanReplacementSuffix}（${input.supersededBySubmissionId}）替代并关闭。`
        : '已标记由新提交工单替代并关闭。';
      const combinedInternalNote = input.internalNote
        ? `${prefixNote} ${input.internalNote}`
        : prefixNote;
      const defaultAuthorNote = cleanReplacementSuffix
        ? `该退回待修改工单已由你的新工单 ${cleanReplacementSuffix} 替代并归档关闭（无需再次在原单重交，不扣减贡献值）。`
        : '该退回待修改工单已标记由新提交工单替代并归档关闭（无需再次在原单重交，不扣减贡献值）。';
      const customAuthorNote = input.noteToAuthor?.trim() || '';
      const authorVisibleNote = customAuthorNote
        ? `${defaultAuthorNote}\n${customAuthorNote}`.slice(0, 1000)
        : defaultAuthorNote;

      detail.submission.status = 'withdrawn';
      detail.submission.awardedPoints = null;
      detail.submission.gitSyncStatus = 'not_required';
      detail.submission.lockVersion += 1;
      detail.submission.updatedAt = stamp;
      detail.submission.latestReview = {
        action: 'comment',
        noteToAuthor: authorVisibleNote,
        createdAt: stamp,
      };
      detail.claim = null;
      detail.history.push({
        action: 'comment',
        revisionNo: detail.submission.currentRevisionNo || 1,
        reviewer: reviewer.displayName,
        noteToAuthor: authorVisibleNote,
        internalNote: combinedInternalNote,
        createdAt: stamp,
      });

      const sub = store.submissions.get(id);
      if (sub) {
        sub.status = 'withdrawn';
        sub.awardedPoints = null;
        sub.gitSyncStatus = 'not_required';
        sub.lockVersion += 1;
        sub.updatedAt = stamp;
        sub.latestReview = {
          action: 'comment',
          noteToAuthor: authorVisibleNote,
          createdAt: stamp,
        };
      }
      store.notifications.unshift({
        id: makeUuid(),
        kind: 'submission.changes_requested',
        payload: {
          submissionId: id,
          type: detail.submission.type,
          revisionNo: detail.submission.currentRevisionNo || 1,
          title: detail.submission.title,
          resolution: 'superseded',
          supersededBySubmissionId: input.supersededBySubmissionId ?? null,
          replacementTicketCode: cleanReplacementSuffix,
          noteToAuthor: authorVisibleNote,
        },
        readAt: null,
        createdAt: stamp,
      });
      store.queue = store.queue.filter((q) => q.id !== id);

      return {
        submission: {
          id,
          status: 'withdrawn',
          awardedPoints: null,
          gitSyncStatus: 'not_required',
        },
      };
    });
  }

  const adminCommentMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/comments$/.exec(path);
  if (method === 'POST' && adminCommentMatch) {
    const reviewer = requireReviewerUser();
    const id = decodeURIComponent(adminCommentMatch[1]!);
    const detail = store.adminDetails.get(id);
    if (!detail) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    const internalNote = typeof body.internalNote === 'string' ? body.internalNote : '';
    const stamp = nowIso();
    const entry = {
      action: 'comment' as const,
      revisionNo: detail.submission.currentRevisionNo || 1,
      reviewer: reviewer.displayName,
      noteToAuthor: null,
      ...(internalNote ? { internalNote } : {}),
      createdAt: stamp,
    };
    detail.history.push(entry);
    return {
      review: {
        ...entry,
        internalNote,
      },
    };
  }

  const adminDownloadMatch = /^\/api\/v1\/admin\/attachments\/([^/]+)\/download$/.exec(path);
  if (method === 'GET' && adminDownloadMatch) {
    requireReviewerUser();
    return {
      ...cloneDeep(mockAttachmentDownloadResponse),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
  }

  const adminRescanMatch = /^\/api\/v1\/admin\/attachments\/([^/]+)\/rescan$/.exec(path);
  if (method === 'POST' && adminRescanMatch) {
    requireReviewerUser();
    const attId = decodeURIComponent(adminRescanMatch[1]!);
    for (const detail of store.adminDetails.values()) {
      const target = detail.submission.attachments.find((a) => a.id === attId);
      if (target) {
        target.status = 'quarantined';
        target.scan = {
          detectedMime: target.scan?.detectedMime ?? 'application/pdf',
          sha256Verified: true,
          av: 'clean',
          entries: target.scan?.entries ?? null,
          inflatedBytes: target.scan?.inflatedBytes ?? null,
          engine: 'virustotal',
          summary: '0/72 报毒',
          malicious: 0,
          suspicious: 0,
          harmless: 66,
          undetected: 6,
          totalEngines: 72,
          scannedAt: nowIso(),
        };
        return { attachment: cloneDeep(target) };
      }
    }
    throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
  }

  const adminAiPrereviewMatch = /^\/api\/v1\/admin\/submissions\/([^/]+)\/ai-prereview$/.exec(path);
  if (method === 'POST' && adminAiPrereviewMatch) {
    requireReviewerUser();
    const id = decodeURIComponent(adminAiPrereviewMatch[1]!);
    const detail = store.adminDetails.get(id);
    if (!detail) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    const stamp = nowIso();
    const nextState = {
      enabled: true,
      status: 'completed' as const,
      revisionNo: Math.max(1, detail.submission.currentRevisionNo || 1),
      model: 'gemini-3.5-flash-lite',
      generatedAt: stamp,
      updatedAt: stamp,
      error: null,
      report: detail.aiPrereview?.report ?? {
        riskLevel: 'low' as const,
        summary: '已重新执行 AI 辅助预审，未检出高危隐私或合规异常。',
        findings: [],
      },
      staticChecks: detail.aiPrereview?.staticChecks ?? null,
    };
    detail.aiPrereview = nextState;
    return { aiPrereview: cloneDeep(nextState) };
  }

  if (method === 'GET' && path === ROUTES.adminGitSync) {
    requireReviewerUser();
    const mockGitSyncConfig = {
      enabled: true,
      autoMerge: true,
      minIntervalSeconds: 60,
    };
    if (isEmpty) {
      return { items: [], nextCursor: null, gitSync: mockGitSyncConfig };
    }
    let list = [...store.gitSyncJobs];
    if (typeof query.status === 'string' && query.status) {
      list = list.filter((j) => j.status === query.status);
    }
    return {
      items: cloneDeep(list),
      nextCursor: null,
      gitSync: mockGitSyncConfig,
    };
  }

  if (method === 'GET' && path === ROUTES.adminSystem) {
    requireAdminUser();
    return {
      redis: 'ok' as const,
      storage: 'ok' as const,
      worker: { lastHeartbeatAt: nowIso() },
      overlay: { activePatches: 1, pendingEmbeddings: 0 },
      index: { gitCommit: '06f6664', chunks: 240 },
      outbox: { due: 0, dead: 0 },
      gitSync: {
        enabled: true,
        autoMerge: true,
        minIntervalSeconds: 60,
      },
    };
  }

  if (method === 'POST' && path === ROUTES.adminGitSyncRun) {
    requireReviewerUser();
    return { ok: true };
  }

  const gitSyncItemMatch = /^\/api\/v1\/admin\/git-sync\/([^/]+)$/.exec(path);
  if (method === 'GET' && gitSyncItemMatch) {
    requireReviewerUser();
    const id = decodeURIComponent(gitSyncItemMatch[1]!);
    const job = store.gitSyncJobs.find((j) => j.id === id);
    if (!job) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    return {
      job: cloneDeep(job),
      conflict:
        job.lastErrorCode === 'base_conflict'
          ? cloneDeep(mockGitSyncDetailResponse.conflict)
          : null,
    };
  }

  const gitSyncActionMatch = /^\/api\/v1\/admin\/git-sync\/([^/]+)\/(retry|resolve)$/.exec(path);
  if (method === 'POST' && gitSyncActionMatch) {
    requireReviewerUser();
    const id = decodeURIComponent(gitSyncActionMatch[1]!);
    const job = store.gitSyncJobs.find((j) => j.id === id);
    if (!job) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    job.status = 'pending';
    job.lastErrorCode = null;
    job.lastErrorMessage = null;
    job.updatedAt = nowIso();
    return { job: cloneDeep(job) };
  }

  // ----- Admin Historical Git Identity Claims -----
  if (method === 'GET' && path === ROUTES.adminGitClaims) {
    requireAdminUser();
    if (isEmpty) {
      return { items: [], nextCursor: null };
    }
    const parsedQuery = adminGitClaimsQuerySchema.safeParse(query);
    if (!parsedQuery.success) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'validation_failed',
      });
    }
    const { status, limit } = parsedQuery.data;
    const computed = store.adminGitClaims.map((item) => {
      if (item.status !== 'pending') {
        return {
          ...cloneDeep(item),
          estimatedPoints: 0,
        };
      }
      const earned = computeMockEarnedLegacyPoints(item.user.id);
      const est = legacyAwards(item.commitsBySemester, earned).reduce(
        (sum, entry) => sum + entry.points,
        0,
      );
      return {
        ...cloneDeep(item),
        estimatedPoints: est,
      };
    });
    const filtered = status ? computed.filter((item) => item.status === status) : computed;
    filtered.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return {
      items: filtered.slice(0, limit),
      nextCursor: null,
    };
  }

  const adminGitClaimDecisionMatch = /^\/api\/v1\/admin\/git-claims\/([^/]+)\/decision$/.exec(path);
  if (method === 'POST' && adminGitClaimDecisionMatch) {
    const admin = requireAdminUser();
    const id = decodeURIComponent(adminGitClaimDecisionMatch[1]!);
    const parsedBody = adminGitClaimDecisionRequestSchema.safeParse(body);
    if (!parsedBody.success) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'validation_failed',
        serverMessage: parsedBody.error.issues[0]?.message ?? '审核参数未通过校验。',
      });
    }
    const target = store.adminGitClaims.find((item) => item.id === id);
    if (!target) {
      throw new ApiError({ kind: 'not_found', status: 404, code: 'not_found' });
    }
    if (target.user.id === admin.id || target.user.handle === admin.handle) {
      throw new ApiError({
        kind: 'forbidden',
        status: 403,
        code: 'self_award_forbidden',
      });
    }
    if (target.status !== 'pending') {
      throw new ApiError({
        kind: 'conflict',
        status: 409,
        code: 'invalid_state',
      });
    }

    const input = parsedBody.data;
    const stamp = nowIso();

    if (input.decision === 'verified') {
      if (isMockReviewOnly(target.user)) {
        throw new ApiError({
          kind: 'forbidden',
          status: 403,
          code: 'review_only_account',
        });
      }
      const duplicateClaimed = store.adminGitClaims.some(
        (other) =>
          other.id !== target.id &&
          other.status === 'verified' &&
          other.authorName === target.authorName &&
          other.emailMasked === target.emailMasked,
      );
      if (duplicateClaimed) {
        throw new ApiError({
          kind: 'conflict',
          status: 409,
          code: 'already_claimed',
        });
      }
      const earned = computeMockEarnedLegacyPoints(target.user.id);
      const awarded = legacyAwards(target.commitsBySemester, earned).reduce(
        (sum, entry) => sum + entry.points,
        0,
      );
      if (input.expectedPoints !== undefined && input.expectedPoints !== awarded) {
        throw new ApiError({
          kind: 'conflict',
          status: 409,
          code: 'version_conflict',
          serverMessage: '预计补发的贡献值已变化，请刷新认领列表后重新审核。',
        });
      }
      target.status = 'verified';
      target.awardedPoints = awarded;
      target.estimatedPoints = 0;
      target.decidedAt = stamp;
      target.decisionNote = input.note ?? null;
    } else {
      target.status = 'rejected';
      target.awardedPoints = 0;
      target.estimatedPoints = 0;
      target.decidedAt = stamp;
      target.decisionNote = input.note ?? null;
    }

    return {
      claim: {
        id: target.id,
        authorName: target.authorName,
        emailMasked: target.emailMasked,
        evidence: target.evidence,
        status: target.status,
        commitCount: target.commitCount,
        createdAt: target.createdAt,
      },
      awardedPoints: target.awardedPoints,
    };
  }

  if (mockRequiresIdempotencyKey(method, path)) {
    requireStepUpSession();
    requireAdminUser();
    assertValidMockIdempotencyKey(idempotencyKey);
  }

  throw new ApiError({
    kind: 'not_found',
    status: 404,
    code: 'not_found',
  });
}

export const mockClient: ApiClient = {
  async request<T>(path: string, options: RequestOptions<T>): Promise<T> {
    const scenario = readActiveScenario();
    const latency = scenario === 'slow' ? SLOW_LATENCY_MS : DEFAULT_LATENCY_MS;
    await sleepWithAbort(latency, options.signal);

    if (scenario === 'offline') {
      throw new ApiError({
        kind: 'offline',
        status: 0,
        code: 'offline',
      });
    }

    if (scenario === 'error') {
      throw new ApiError({
        kind: 'server',
        status: 500,
        code: 'internal_error',
        requestId: 'mock-req-500',
      });
    }

    const method = options.method ?? 'GET';
    const isMutation = method !== 'GET';

    if (
      scenario === '401' &&
      !isLoginBypassEndpoint(path) &&
      (isMutation || isProtectedReadEndpoint(path))
    ) {
      if (!options.passiveAuth) {
        persistAuthRole('anonymous');
        await markClientSessionAnonymous();
      }
      throw new ApiError({
        kind: 'unauthenticated',
        status: 401,
        code: 'unauthenticated',
      });
    }

    if (
      scenario === '429' &&
      path !== ROUTES.authSession &&
      path !== ROUTES.authProviders &&
      (isMutation || isProtectedReadEndpoint(path))
    ) {
      throw new ApiError({
        kind: 'rate_limited',
        status: 429,
        code: 'rate_limited',
        retryAfterSeconds: 5,
      });
    }

    const query = options.query ?? {};
    const body =
      options.body && typeof options.body === 'object'
        ? (options.body as Record<string, unknown>)
        : {};

    const rawResult = await dispatchMockRequest(
      method,
      path,
      query,
      body,
      scenario,
      options.idempotencyKey,
    );
    if (typeof window !== 'undefined') {
      const win = window as Window & {
        __scsMockRequests?: Array<{
          method: string;
          path: string;
          status: number;
          idempotencyKey?: string;
        }>;
      };
      win.__scsMockRequests ??= [];
      win.__scsMockRequests.push({
        method,
        path,
        status: 200,
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
      });
    }
    // Strict self-check against @scswiki/shared contract schema on every mock response!
    return options.schema.parse(rawResult);
  },
};
