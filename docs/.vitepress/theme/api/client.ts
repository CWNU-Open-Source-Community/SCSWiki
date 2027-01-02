import type { z } from 'zod';
import type { ErrorCode } from '@scswiki/shared/error-codes';
import { API_PREFIX } from '@scswiki/shared/routes';
import { apiAvailable, apiBase, apiEnabled, apiMock } from './base';

export type ApiErrorKind =
  | 'disabled'
  | 'offline'
  | 'timeout'
  | 'unauthenticated'
  | 'forbidden'
  | 'csrf'
  | 'validation'
  | 'conflict'
  | 'not_found'
  | 'rate_limited'
  | 'server'
  | 'bad_response';

export const ERROR_CODE_MESSAGES = {
  // 400
  attachments_required: '请先上传至少一个附件文件。',
  bind_code_invalid: '绑定码无效或已过期，请重新获取 6 位绑定码。',
  category_not_found: '所选资料分类不存在，请重新选择。',
  file_type_not_allowed: '不支持该文件格式，请上传允许的文档、压缩包或图片类型。',
  invalid_json: '请求数据格式有误，请刷新页面后重试。',
  invalid_semester: '学年学期格式不正确，请重新选择。',
  name_not_allowed: '名称包含不允许的词汇、链接或联系方式，请修改后再试。',
  no_change: '提交的内容与当前页面完全一致，尚未发生修改。',
  otp_invalid: '验证码错误、已过期或尝试次数过多，请重新获取验证码。',
  point_reason_not_allowed: '当前投稿类型不支持所选的贡献值评定档位。',
  points_out_of_range: '评定的贡献值超出该档位允许范围。',
  public_name_required: '请为所有公开附件填写合法的英文短横线文件名。',
  question_invalid: '问题格式不符合规范，请勿在末尾加标点且避免与已有问题重复。',
  removal_commit_invalid: '移除提交哈希无效或尚未合入主分支。',
  source_required: '该栏目内容需要至少附上一个可靠的公开来源链接。',
  statement_required: '请填写完整的授权或认领说明。',
  unsafe_markdown: 'Markdown 内容包含不安全或不支持的语法，请按提示修改后再试。',
  validation_failed: '填写的内容未通过校验，请检查标红字段。',
  weak_password: '密码强度不足（需至少 10 位且不能为常见弱口令）。',
  webhook_url_not_allowed: 'Webhook 地址不符合安全规范。',

  // 401
  bot_auth_failed: '机器人签名认证失败。',
  bot_replayed: '机器人请求已过期或重复发送。',
  invalid_credentials: '邮箱或密码错误，请核对后重试。',
  signature_invalid: '请求签名校验失败。',
  token_invalid: '访问令牌无效、已过期或已撤销，请重新登录命令行工具。',
  unauthenticated: '登录状态已过期，请重新登录。',

  // 403
  account_suspended: '当前账号已被暂停使用，如有疑问请联系维护组。',
  cannot_change_self: '不能修改当前登录账号自身的角色或状态。',
  csrf_failed: '安全校验令牌已失效，请刷新页面后重试。',
  forbidden: '当前账号没有执行此操作的权限。',
  group_blocked: '该群聊已被停用机器人服务。',
  ip_not_allowed: '当前网络地址不在允许访问范围内。',
  origin_not_allowed: '请求来源域名未获授权。',
  review_only_account: '当前全局超级管理员账号专用于审核治理，不参与投稿或贡献认领。',
  scope_missing: '缺少执行此操作所需的权限范围。',
  self_award_forbidden: '不能审核本人提交的申请，请使用专职全局超管账号操作。',
  self_review_forbidden: '不能认领或审核自己提交的工单。',
  step_up_required: '该敏感操作需要完成二次身份验证。',
  token_scope_forbidden: '访问令牌不能用于此操作，请在网页中完成。',

  // 404
  course_not_found: '未找到对应的课程目录。',
  not_found: '请求的资源不存在或已被移除。',
  page_not_found: '未找到对应的知识库页面。',
  user_code_invalid: '设备代码无效、已过期或已处理，请在终端重新运行 scswiki login。',
  user_not_found: '未找到该贡献者主页，或对方已设为不公开。',

  // 409
  already_claimed: '该历史提交作者已被其他账号认领通过。',
  already_decided: '该投稿已完成审核，无法重复操作。',
  already_reversed: '该笔贡献值记录已被冲正。',
  attachment_limit: '附件数量或总体积已达单次投稿上限。',
  attachments_not_ready: '部分附件仍在上传或安全扫描中，请稍候再提交。',
  base_conflict: '原页面刚刚发生了更新，存在内容冲突，请先合并或处理冲突。',
  base_mismatch: '页面源文版本已更新，请刷新页面获取最新内容后再试。',
  batch_open: '当前已有正在运行的 Git 同步批次，请稍后再试。',
  binding_limit: '绑定的 QQ 账号数量已达上限（最多 10 个），请先解绑旧记录。',
  cannot_reverse_reversal: '冲正记录不能再次冲正。',
  claim_lost: '审核认领已超时或已被释放，请重新认领该工单。',
  claim_pending: '已有待审核的认领申请，请耐心等待维护组处理。',
  draft_limit: '未提交的草稿数量已达上限，请先清理或提交现有草稿。',
  duplicate_file: '该课程下已存在相同内容的文件，无需重复上传。',
  email_mismatch: '当前登录账号的邮箱与待关联身份不一致。',
  external_already_bound: '该 QQ 账号已绑定至其他知识库账号。',
  github_not_linked: '请先绑定 GitHub 账号后再启用 GitHub 署名。',
  handle_change_too_soon: '个人标识每 30 天仅可修改一次。',
  handle_taken: '该个人标识已被占用，请更换一个。',
  idempotency_key_reused: '检测到重复请求参数不一致，请刷新后重试。',
  identity_in_use: '该登录方式已绑定至另一个账号。',
  invalid_state: '当前状态不允许执行此操作，请刷新后查看最新状态。',
  last_admin: '不能移除或停用最后一位管理员账号。',
  last_identity: '至少需要保留一种登录方式，无法解绑最后一个身份。',
  link_required: '该邮箱已有知识库账号，请先使用原方式登录后确认关联。',
  merge_review_conflict: '两个账号之间存在审核或积分评定关联，按规定无法合并。',
  merge_role_conflict: '维护者或管理员账号不支持作为被合并源账号。',
  no_email_identity: '当前账号尚未绑定验证邮箱，请使用已关联的第三方账号重新登录完成验证。',
  nothing_to_reverse: '没有可冲正的贡献值记录。',
  page_taken_down: '目标页面正在维护处理中，暂时无法发布更改。',
  password_requires_email: '已设置登录密码时，不能解绑最后一个验证邮箱。',
  pending_limit: '待审核的投稿数量已达上限（10 份），请等待现有投稿处理后再提交。',
  pending_submissions: '当前仍有待审核或处理中的投稿，请先撤回或等待审核完成后再注销账号。',
  qq_app_in_use: '该 QQ 机器人 AppID 已存在配置记录。',
  quote_not_found: '未能在页面源文中唯一定位所选原文，请重新选取或由审核员手动指定。',
  request_in_progress: '相同的操作正在处理中，请勿重复点击。',
  revision_conflict: '投稿已被作者更新至新版本，请刷新审阅最新内容。',
  rotation_in_progress: '旧密钥仍在宽限期内，暂无法再次轮换。',
  size_mismatch: '上传文件的实际大小与声明不一致，请重新上传。',
  taken_down: '该内容已被下架处理，无法继续同步。',
  target_exists: '目标页面地址或词条已存在，请更换地址标识，或改用“修订现有词条”。',
  token_limit: '有效令牌已达 10 个上限，请先撤销不再使用的令牌。',
  upload_missing: '云端暂未收到上传的文件数据，请重新上传。',
  version_conflict: '草稿已在其他标签页或设备上更新，请选择载入服务器版本或保留本机内容。',

  // 410
  ticket_expired: '身份关联凭证已过期（有效期 10 分钟），请重新发起登录或绑定。',
  upload_expired: '上传链接已过期，请点击重试重新上传。',

  // 413 / 415
  file_too_large: '文件体积超出允许上限，请压缩或分卷后再试。',
  payload_too_large: '提交的文本内容超出长度限制。',
  unsupported_media_type: '请求内容类型不受支持。',

  // 429
  rate_limited: '操作过于频繁，请稍后再试。',
  upload_quota_exceeded: '今日上传次数或总流量已达上限，请明天再试。',

  // 500 / 503
  internal_error: '服务器内部繁忙，请稍后再试。',
  database_unavailable: '数据服务暂时不可用，请稍后再试。',
  index_unavailable: '知识库检索索引正在准备中，请稍后再试。',
  not_configured: '该项服务尚未配置启用。',
  provider_not_configured: '该第三方登录方式暂未开启，请使用邮箱验证码登录。',
  storage_unavailable: '云端文件存储服务暂时不可用，请稍后再试。',

  // OAuth callback codes
  oauth_denied: '你已取消第三方账号授权。',
  oauth_state_invalid: '登录状态校验已过期，请重新发起登录。',
  oauth_exchange_failed: '第三方登录令牌交换失败，请重试或改用邮箱验证码登录。',
  oauth_provider_unreachable: '暂时无法连接第三方登录服务，校园网环境推荐使用邮箱免密登录。',
} as const satisfies Record<ErrorCode, string>;

const FALLBACK_MESSAGES: Record<ApiErrorKind, string> = {
  disabled: '投稿服务尚未开启。',
  offline: '网络不可用，请检查网络连接后重试。',
  timeout: '请求超时，请稍后再试。',
  unauthenticated: '登录状态已过期，请重新登录。',
  forbidden: '当前账号没有执行此操作的权限。',
  csrf: '安全校验令牌已失效，请刷新页面后重试。',
  validation: '提交的数据未通过校验，请检查填写内容。',
  conflict: '操作存在状态冲突，请刷新页面后再试。',
  not_found: '请求的资源不存在。',
  rate_limited: '操作过于频繁，请稍后再试。',
  server: '服务暂时不可用，请稍后再试。',
  bad_response: '服务器返回的数据格式异常，请稍后再试。',
};

export function formatErrorCode(
  code: string,
  options?: {
    kind?: ApiErrorKind;
    serverMessage?: string;
    requestId?: string;
  },
): string {
  const kind = options?.kind ?? 'server';
  const serverMsg = options?.serverMessage?.trim();
  let base: string;

  if (code === 'validation_failed' && serverMsg) {
    base = serverMsg;
  } else if (Object.hasOwn(ERROR_CODE_MESSAGES, code)) {
    base = ERROR_CODE_MESSAGES[code as ErrorCode];
  } else {
    base = FALLBACK_MESSAGES[kind];
  }

  if (options?.requestId && !base.includes(options.requestId)) {
    return `${base}（错误编号 ${options.requestId}）`;
  }
  return base;
}

export type ApiErrorInit = {
  kind: ApiErrorKind;
  status: number;
  code: string;
  message?: string;
  serverMessage?: string;
  details?: unknown;
  requestId?: string;
  retryAfterSeconds?: number;
};

export class ApiError extends Error {
  kind: ApiErrorKind;
  status: number;
  code: string;
  details?: unknown;
  requestId?: string;
  retryAfterSeconds?: number;

  constructor(init: ApiErrorInit) {
    const resolvedMessage = init.message
      ? init.requestId && !init.message.includes(init.requestId)
        ? `${init.message}（错误编号 ${init.requestId}）`
        : init.message
      : formatErrorCode(init.code, {
          kind: init.kind,
          serverMessage: init.serverMessage,
          requestId: init.requestId,
        });
    super(resolvedMessage);
    this.name = 'ApiError';
    this.kind = init.kind;
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

export type RequestOptions<T> = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  schema: z.ZodType<T>;
  signal?: AbortSignal;
  timeoutMs?: number;
  idempotencyKey?: string;
  /** When true, a 401 response does not silently demote client session state before user submit/save. */
  passiveAuth?: boolean;
};

export interface ApiClient {
  request<T>(path: string, options: RequestOptions<T>): Promise<T>;
}

export type ApiClientSessionAdapter = {
  getStatus: () => 'unknown' | 'loading' | 'anonymous' | 'authenticated' | 'unavailable';
  getCsrfToken: () => string | null;
  ensure: () => Promise<void>;
  refresh: () => Promise<void>;
  markAnonymous: () => void;
};

export type ApiClientDeps = {
  base?: string;
  enabled?: boolean;
  mock?: boolean;
  fetchImpl?: typeof fetch;
  session?: ApiClientSessionAdapter;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  getMockClient?: () => Promise<ApiClient>;
};

let boundSessionAdapter: ApiClientSessionAdapter | null = null;

export function bindApiSessionAdapter(adapter: ApiClientSessionAdapter): void {
  boundSessionAdapter = adapter;
}

const noopSessionAdapter: ApiClientSessionAdapter = {
  getStatus: () => 'anonymous',
  getCsrfToken: () => null,
  ensure: async () => {},
  refresh: async () => {},
  markAnonymous: () => {},
};

async function resolveSessionAdapter(
  explicit?: ApiClientSessionAdapter,
): Promise<ApiClientSessionAdapter> {
  if (explicit) return explicit;
  if (boundSessionAdapter) return boundSessionAdapter;
  try {
    const mod = await import('../app/composables/useSession');
    return mod.getApiSessionAdapter();
  } catch {
    return noopSessionAdapter;
  }
}

export function parseRetryAfter(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return undefined;
    return seconds <= 0 ? 0 : Math.ceil(seconds);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const deltaSeconds = Math.ceil((parsedDate - nowMs) / 1000);
    return Math.max(0, deltaSeconds);
  }

  return undefined;
}

type ParsedEnvelopeError = {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
};

function parseEnvelopeError(raw: unknown): ParsedEnvelopeError | null {
  if (!raw || typeof raw !== 'object') return null;
  const errObj = (raw as { error?: unknown }).error;
  if (!errObj || typeof errObj !== 'object') return null;
  const candidate = errObj as Record<string, unknown>;
  if (typeof candidate.code !== 'string' || candidate.code.length === 0) return null;
  return {
    code: candidate.code,
    message: typeof candidate.message === 'string' ? candidate.message : '',
    details: candidate.details,
    requestId: typeof candidate.requestId === 'string' ? candidate.requestId : undefined,
  };
}

function classifyHttpErrorKind(status: number, code: string): ApiErrorKind {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return code === 'csrf_failed' ? 'csrf' : 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409 || status === 410) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'validation';
  if (status >= 500) return 'server';
  return status >= 400 && status < 500 ? 'validation' : 'server';
}

function buildUrl(
  base: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): string {
  const full = `${base}${path}`;
  if (!query) return full;
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(query)) {
    if (val !== undefined) {
      params.append(key, String(val));
    }
  }
  const qs = params.toString();
  if (!qs) return full;
  return full.includes('?') ? `${full}&${qs}` : `${full}?${qs}`;
}

export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

export function isValidIdempotencyKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length >= IDEMPOTENCY_KEY_MIN_LENGTH &&
    key.length <= IDEMPOTENCY_KEY_MAX_LENGTH
  );
}

export function requiresIdempotencyHeader(method: string, path: string): boolean {
  if (method !== 'POST') return false;
  const cleanPath = path.split('?')[0] ?? path;
  return (
    cleanPath === `${API_PREFIX}/auth/merge` ||
    cleanPath === `${API_PREFIX}/submissions` ||
    cleanPath === `${API_PREFIX}/attachments` ||
    cleanPath === `${API_PREFIX}/admin/ledger/adjustments` ||
    /^\/api\/v1\/submissions\/[^/]+\/submit$/.test(cleanPath) ||
    /^\/api\/v1\/admin\/submissions\/[^/]+\/(?:approve|reject|request-changes|supersede|takedown)$/.test(
      cleanPath,
    ) ||
    /^\/api\/v1\/admin\/ledger\/[^/]+\/reversal$/.test(cleanPath)
  );
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function createApiClient(deps?: ApiClientDeps): ApiClient {
  const resolveBase = () => (deps?.base ?? apiBase).replace(/\/+$/g, '');
  const isMockEnabled = () => deps?.mock ?? apiMock;
  const isApiEnabled = () => {
    if (deps?.enabled !== undefined) return deps.enabled;
    if (deps?.base !== undefined) return resolveBase().length > 0;
    return apiEnabled;
  };
  const getFetch = (): typeof fetch => {
    if (deps?.fetchImpl) return deps.fetchImpl;
    if (typeof fetch !== 'function') {
      throw new ApiError({
        kind: 'offline',
        status: 0,
        code: 'offline',
        message: '当前运行环境不支持网络请求。',
      });
    }
    return fetch;
  };
  const now = deps?.now ?? (() => Date.now());
  const sleep = deps?.sleep ?? defaultSleep;

  async function request<T>(path: string, options: RequestOptions<T>): Promise<T> {
    const method = options.method ?? 'GET';
    const effectiveIdempotencyKey =
      options.idempotencyKey !== undefined
        ? options.idempotencyKey
        : requiresIdempotencyHeader(method, path)
          ? makeIdempotencyKey()
          : undefined;

    if (isMockEnabled()) {
      const mockOptions: RequestOptions<T> =
        effectiveIdempotencyKey !== undefined
          ? { ...options, idempotencyKey: effectiveIdempotencyKey }
          : options;
      if (deps?.getMockClient) {
        const mock = await deps.getMockClient();
        return mock.request(path, mockOptions);
      }
      if (
        typeof import.meta.env !== 'undefined' &&
        import.meta.env.DEV &&
        import.meta.env.VITE_SCS_API_MOCK === '1'
      ) {
        const { mockClient } = await import('../mock/server');
        return mockClient.request(path, mockOptions);
      }
    }

    if (!isApiEnabled() && !isMockEnabled() && !apiAvailable) {
      throw new ApiError({
        kind: 'disabled',
        status: 0,
        code: 'disabled',
        message: '投稿服务尚未开启。',
      });
    }

    const base = resolveBase();
    if (!isApiEnabled() || !base) {
      throw new ApiError({
        kind: 'disabled',
        status: 0,
        code: 'disabled',
        message: '投稿服务尚未开启。',
      });
    }

    const isMutation = method !== 'GET';
    const session = await resolveSessionAdapter(deps?.session);

    if (isMutation && !session.getCsrfToken() && session.getStatus() === 'unknown') {
      try {
        await session.ensure();
      } catch {
        // Proceed so anonymous auth endpoints or proper request error handling can run.
      }
    }

    const url = buildUrl(base, path, options.query);
    const timeoutMs = options.timeoutMs ?? 10_000;
    const fetchFn = getFetch();
    const isV1Route = path.startsWith(API_PREFIX);

    let csrfRetried = false;
    let getRetried = false;

    while (true) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      }

      const headers: Record<string, string> = {
        accept: 'application/json',
      };

      const hasExplicitBody = options.body !== undefined;
      const shouldSendEmptyJson =
        !hasExplicitBody && (method === 'POST' || method === 'PUT' || method === 'PATCH');
      let serializedBody: string | undefined;

      if (hasExplicitBody) {
        headers['content-type'] = 'application/json';
        serializedBody = JSON.stringify(options.body);
      } else if (shouldSendEmptyJson) {
        headers['content-type'] = 'application/json';
        serializedBody = '{}';
      }

      if (isMutation) {
        const csrfToken = session.getCsrfToken();
        if (csrfToken) {
          headers['x-csrf-token'] = csrfToken;
        }
      }

      if (effectiveIdempotencyKey !== undefined) {
        headers['idempotency-key'] = effectiveIdempotencyKey;
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      const onExternalAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onExternalAbort, { once: true });

      let response: Response;
      try {
        response = await fetchFn(url, {
          method,
          headers,
          body: serializedBody,
          credentials: isV1Route ? 'include' : 'same-origin',
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);

        if (timedOut) {
          throw new ApiError({
            kind: 'timeout',
            status: 0,
            code: 'timeout',
          });
        }

        if (options.signal?.aborted) {
          throw err;
        }

        if (method === 'GET' && !getRetried) {
          getRetried = true;
          await sleep(500);
          continue;
        }

        throw new ApiError({
          kind: 'offline',
          status: 0,
          code: 'offline',
        });
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
      }

      if (
        method === 'GET' &&
        !getRetried &&
        (response.status === 502 || response.status === 503 || response.status === 504)
      ) {
        getRetried = true;
        await sleep(500);
        continue;
      }

      let rawBody: unknown = null;
      const text = await response.text();
      let jsonValid = false;
      if (text.length > 0) {
        try {
          rawBody = JSON.parse(text);
          jsonValid = true;
        } catch {
          jsonValid = false;
        }
      }

      if (!response.ok) {
        const envelope = jsonValid ? parseEnvelopeError(rawBody) : null;
        const headerRequestId = response.headers.get('x-request-id') ?? undefined;
        const requestId = envelope?.requestId ?? headerRequestId;
        const code =
          envelope?.code ??
          (response.status === 401
            ? 'unauthenticated'
            : response.status === 403
              ? 'forbidden'
              : response.status === 404
                ? 'not_found'
                : response.status === 429
                  ? 'rate_limited'
                  : 'internal_error');

        if (isMutation && response.status === 403 && code === 'csrf_failed' && !csrfRetried) {
          csrfRetried = true;
          try {
            await session.refresh();
          } catch {
            // If refresh itself fails, fall through and throw the CSRF error.
            throw new ApiError({
              kind: 'csrf',
              status: 403,
              code: 'csrf_failed',
              details: envelope?.details,
              requestId,
            });
          }
          continue;
        }

        if (response.status === 401 && !options.passiveAuth) {
          session.markAnonymous();
        }

        const kind = classifyHttpErrorKind(response.status, code);
        const retryAfterSeconds =
          response.status === 429
            ? parseRetryAfter(response.headers.get('retry-after'), now())
            : undefined;

        throw new ApiError({
          kind,
          status: response.status,
          code,
          serverMessage: envelope?.message,
          details: envelope?.details,
          requestId,
          retryAfterSeconds,
        });
      }

      if (!jsonValid) {
        throw new ApiError({
          kind: 'bad_response',
          status: response.status,
          code: 'bad_response',
        });
      }

      const parsed = options.schema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ApiError({
          kind: 'bad_response',
          status: response.status,
          code: 'bad_response',
          details: parsed.error.issues,
        });
      }

      return parsed.data;
    }
  }

  return { request };
}

let singletonClient: ApiClient | null = null;

export function useApi(): ApiClient {
  if (!singletonClient) {
    singletonClient = createApiClient();
  }
  return singletonClient;
}
