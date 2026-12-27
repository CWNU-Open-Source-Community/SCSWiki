import { errorStatusByCode, assertQqSafe, toQqSafeText, type HttpErrorCode } from '@scswiki/shared';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { DatabaseUnavailable } from '../db/client';
import { sqlState } from '../db/tx';

const messages: Partial<Record<HttpErrorCode, string>> = {
  validation_failed: '请检查填写的内容。',
  invalid_json: '请求体不是有效的 JSON。',
  unsupported_media_type: '仅接受 JSON 请求。',
  not_found: '请求的接口或记录不存在。',
  payload_too_large: '请求内容过大。',
  unauthenticated: '请先登录。',
  invalid_credentials: '账号或密码有误。',
  token_invalid: '访问令牌无效、已过期或已撤销。',
  token_scope_forbidden: '访问令牌不能用于此操作。',
  user_code_invalid: '设备代码无效、已过期或已处理。',
  token_limit: '有效令牌数量已达上限。',
  step_up_required: '请重新验证身份。',
  csrf_failed: '验证已失效，请刷新页面重试。',
  origin_not_allowed: '当前来源未获允许。',
  forbidden: '没有执行此操作的权限。',
  review_only_account: '该全局超级管理员账号专用于审核治理，不参与内容投稿或贡献认领。',
  account_suspended: '账号已暂停使用。',
  otp_invalid: '验证码错误或已失效。',
  rate_limited: '请求太频繁，请稍后重试。',
  request_in_progress: '请求正在处理中。',
  idempotency_key_reused: '请求标识已用于其他操作。',
  unsafe_markdown: '内容包含不支持的语法。',
  version_conflict: '内容已更改，请刷新后重试。',
  invalid_state: '当前状态不允许此操作。',
  database_unavailable: '数据服务暂不可用，请稍后重试。',
  storage_unavailable: '文件服务暂不可用，请稍后重试。',
  not_configured: '服务尚未配置。',
  bot_auth_failed: '机器人身份验证失败。',
  bot_replayed: '请勿重复发送请求。',
  internal_error: '服务暂时出错，请稍后重试。',
};
export class ApiError extends Error {
  constructor(
    readonly code: HttpErrorCode,
    message?: string,
    readonly details?: unknown,
    readonly retryAfter?: number,
  ) {
    super(message ?? messages[code] ?? '操作未完成，请检查后重试。');
  }
}
export function fail(
  code: HttpErrorCode,
  message?: string,
  details?: unknown,
  retryAfter?: number,
): never {
  throw new ApiError(code, message, details, retryAfter);
}

export const isMachine = (url: string) => /^\/api\/v1\/(?:bot|webhooks)(?:\/|\?|$)/.test(url);
function toApiError(error: unknown) {
  if (error instanceof ApiError) return error;
  if (error instanceof DatabaseUnavailable)
    return new ApiError('database_unavailable', undefined, undefined, 10);
  if (error instanceof ZodError)
    return new ApiError('validation_failed', undefined, {
      issues: error.issues
        .slice(0, 50)
        .map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  switch (sqlState(error)) {
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return new ApiError('payload_too_large');
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return new ApiError('unsupported_media_type');
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return new ApiError('invalid_json');
    case 'FST_ERR_BAD_URL':
    case '22P02':
    case '22007':
    case '22008':
      return new ApiError('validation_failed');
    case '55P03':
      return new ApiError('request_in_progress');
  }
  return new ApiError('internal_error');
}
export function handleError(error: unknown, req: FastifyRequest, reply: FastifyReply) {
  const e = toApiError(error);
  const status = errorStatusByCode[e.code];
  if (e.retryAfter || status === 429 || e.code === 'database_unavailable')
    reply.header('retry-after', String(e.retryAfter ?? (status === 429 ? 60 : 10)));
  let details: unknown = e.details;
  let message = e.message;
  if (isMachine(req.url)) {
    try {
      message = toQqSafeText(message);
      details = {
        text: toQqSafeText(
          typeof e.details === 'object' &&
            e.details &&
            'text' in e.details &&
            typeof e.details.text === 'string'
            ? e.details.text
            : message,
        ),
      };
      return reply
        .type('application/json')
        .code(status)
        .send(assertQqSafe({ error: { code: e.code, message, details, requestId: req.id } }));
    } catch {
      message = '请求未完成，请稍后重试。';
      details = { text: message };
      return reply
        .type('application/json')
        .code(status)
        .send(assertQqSafe({ error: { code: e.code, message, details, requestId: req.id } }));
    }
  } else if (e.code === 'validation_failed' && !details)
    details = { issues: [{ path: '', message }] };
  return reply.code(status).send({ error: { code: e.code, message, details, requestId: req.id } });
}
