import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ROUTES,
  catalogSearchResponseSchema,
  errorEnvelopeSchema,
  pagePathSchema,
  pageSourceResponseSchema,
} from '@scswiki/shared';
import type { z } from 'zod';
import { accessToken, apiOrigin, CliError } from './config';

export { CliError } from './config';
export { redact } from './output';

declare const __VERSION__: string;

type Options = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, unknown>;
  signal?: AbortSignal;
};

function exitFor(status: number, code: string) {
  if (status === 401 || code === 'account_suspended' || code === 'token_invalid') return 3;
  if (status === 403) return 8;
  if ([400, 413, 415].includes(status)) return 4;
  if ([404, 409, 410].includes(status)) return 5;
  if (status === 429) return 7;
  return 1;
}

function retryAfter(header: string | null) {
  if (!header) return;
  if (/^\d+$/.test(header)) return Number(header);
  const when = Date.parse(header);
  if (Number.isFinite(when)) return Math.max(0, Math.ceil((when - Date.now()) / 1000));
}

// Only these three mutations have server-side idempotency storage. In particular, a
// lost device/poll response must never trigger a second attempt to collect the token.
function acceptsKey(path: string) {
  return (
    path === ROUTES.submissions ||
    path === ROUTES.attachments ||
    (path.startsWith(ROUTES.submissions + '/') && path.endsWith('/submit'))
  );
}

function needsBearer(path: string) {
  return (
    path === ROUTES.meWhoami ||
    path === ROUTES.authTokenRevoke ||
    [ROUTES.submissions, ROUTES.attachments].some(
      (root) => path === root || path.startsWith(root + '/'),
    )
  );
}

export class Api {
  readonly version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0';
  readonly origin: string;

  constructor(
    readonly client: 'cli' | 'mcp',
    apiUrl?: string,
    readonly signal: AbortSignal = new AbortController().signal,
    private readonly token?: string,
  ) {
    this.origin = apiOrigin(apiUrl);
  }

  withSignal(signal: AbortSignal) {
    return new Api(this.client, this.origin, AbortSignal.any([this.signal, signal]), this.token);
  }

  async page(page: string) {
    let path = page;
    if (page.startsWith('#')) {
      const { items } = await this.request(ROUTES.catalogSearch, catalogSearchResponseSchema, {
        query: { q: page },
      });
      const found = items.find(
        (item) => item.code.replace(/^#/, '').toUpperCase() === page.slice(1).toUpperCase(),
      );
      if (!found) throw new CliError('page_not_found', '未找到此快捷编号。', 5);
      path = found.path;
    }
    if (!pagePathSchema.safeParse(path).success)
      throw new CliError('invalid_path', '请提供站内路径或快捷编号。', 2);
    return this.request(ROUTES.pageSource, pageSourceResponseSchema, { query: { path } });
  }

  async request<T>(path: string, schema: z.ZodType<T>, options: Options = {}): Promise<T> {
    const { method = 'GET', query, body } = options;
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || url.pathname !== path)
      throw new CliError('invalid_url', '无效的 API 路径。', 2);
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const headers: Record<string, string> = {
      'X-Scswiki-Client': this.client + '/' + this.version,
      'User-Agent': 'scswiki/' + this.version,
    };
    if (needsBearer(path))
      headers.Authorization = 'Bearer ' + (this.token ?? (await accessToken(this.origin)));
    const data = body === undefined ? undefined : JSON.stringify(body);
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (method === 'POST' && acceptsKey(path)) headers['Idempotency-Key'] = randomUUID();
    const canRetry = method === 'GET' || Boolean(headers['Idempotency-Key']);
    const signal = options.signal ? AbortSignal.any([this.signal, options.signal]) : this.signal;
    let retries = 0;
    let rateRetried = false;
    for (;;) {
      signal.throwIfAborted();
      const deadline = AbortSignal.timeout(30_000);
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, {
          headers,
          method,
          body: data,
          redirect: 'error',
          signal: AbortSignal.any([signal, deadline]),
        });
        text = await response.text();
      } catch {
        signal.throwIfAborted();
        if (canRetry && retries < 2) {
          await sleep(200 * ++retries, undefined, { signal });
          continue;
        }
        throw new CliError(
          'network_error',
          deadline.aborted ? '请求超时。' : '无法连接服务器，请检查网络和 API 地址。',
          6,
        );
      }
      if (canRetry && [502, 503, 504].includes(response.status) && retries < 2) {
        await sleep(200 * ++retries, undefined, { signal });
        continue;
      }
      const delay = retryAfter(response.headers.get('retry-after'));
      if (response.status === 429 && !rateRetried && delay !== undefined && delay <= 30) {
        rateRetried = true;
        await sleep(delay * 1000, undefined, { signal });
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        /* Non-JSON success or gateway error. */
      }
      if (response.ok) {
        const result = schema.safeParse(value);
        if (!result.success) throw new CliError('invalid_response', '无法读取服务器响应。', 1);
        return result.data;
      }
      const parsed = errorEnvelopeSchema.safeParse(value);
      const error = parsed.success ? parsed.data.error : undefined;
      const code = error?.code ?? 'http_' + response.status;
      let message = error?.message ?? `服务器返回 HTTP ${response.status}。`;
      if (response.status === 429)
        message += delay === undefined ? '请稍后重试。' : `请等待 ${delay} 秒后重试。`;
      throw new CliError(
        code,
        message,
        exitFor(response.status, code),
        error?.details,
        error?.requestId,
      );
    }
  }
}
