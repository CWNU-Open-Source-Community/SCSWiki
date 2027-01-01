import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { createConnection } from 'node:net';
import { Readable } from 'node:stream';
import type { AvScanEngine, AvScanStatus } from '@scswiki/shared';
import type { Env } from '../env';
import type { FetchLike } from '../model-client';
import { ScanError } from './archive-check';

export const VT_DIRECT_UPLOAD_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB

const DEFAULT_POLL_INTERVALS_MS = [1_500, 3_000, 6_000, 10_000, 15_000, 15_000] as const;

export type AvScanOutcome = {
  av: AvScanStatus;
  engine: AvScanEngine;
  summary?: string;
  malicious?: number;
  suspicious?: number;
  harmless?: number;
  undetected?: number;
  totalEngines?: number;
  analysisId?: string;
  reportUrl?: string;
  error?: string;
  scannedAt?: string;
};

export type AvFileTarget = {
  sha256: string;
  sizeBytes: number;
  fileName: string;
};

export type AvScanRuntimeDeps = {
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  pollIntervalsMs?: readonly number[];
};

export class AvEngineDegradedError extends Error {
  constructor(
    readonly status: 'scan_timeout' | 'scan_error' | 'rate_limited',
    readonly engine: 'virustotal' | 'clamav',
    message: string,
    readonly meta?: { analysisId?: string; reportUrl?: string },
  ) {
    super(message);
    this.name = 'AvEngineDegradedError';
  }
}

type VtStats = {
  malicious: number;
  suspicious: number;
  harmless: number;
  undetected: number;
  totalEngines: number;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function vtGuiReportUrl(sha256: string): string {
  return `https://www.virustotal.com/gui/file/${sha256.toLowerCase()}`;
}

function toNonNegativeInt(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

export function extractVtStats(raw: unknown): VtStats | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const malicious = toNonNegativeInt(rec.malicious);
  const suspicious = toNonNegativeInt(rec.suspicious);
  const harmless = toNonNegativeInt(rec.harmless);
  const undetected = toNonNegativeInt(rec.undetected);
  const totalEngines = malicious + suspicious + harmless + undetected;
  return {
    malicious,
    suspicious,
    harmless,
    undetected,
    totalEngines,
  };
}

export function evaluateVtStats(
  stats: VtStats,
  sha256: string,
  analysisId?: string,
  scannedAt = new Date().toISOString(),
): AvScanOutcome {
  if (stats.malicious > 0) {
    throw new ScanError('malware');
  }

  const reportUrl = vtGuiReportUrl(sha256);
  if (stats.suspicious > 0) {
    return {
      av: 'suspicious',
      engine: 'virustotal',
      summary: `0/${stats.totalEngines} 报毒 · ${stats.suspicious} 项可疑`,
      malicious: 0,
      suspicious: stats.suspicious,
      harmless: stats.harmless,
      undetected: stats.undetected,
      totalEngines: stats.totalEngines,
      ...(analysisId ? { analysisId } : {}),
      reportUrl,
      scannedAt,
    };
  }

  return {
    av: 'clean',
    engine: 'virustotal',
    summary: `0/${stats.totalEngines} 报毒`,
    malicious: 0,
    suspicious: 0,
    harmless: stats.harmless,
    undetected: stats.undetected,
    totalEngines: stats.totalEngines,
    ...(analysisId ? { analysisId } : {}),
    reportUrl,
    scannedAt,
  };
}

function sanitizeMultipartFileName(fileName: string): string {
  const cleaned = fileName.replace(/[\r\n"\\]/g, '_').trim();
  return cleaned || 'attachment.bin';
}

function prepareStreamingMultipart(filePath: string, fileName: string, sizeBytes: number) {
  const boundary = `----scsVtBoundary${randomBytes(16).toString('hex')}`;
  const safeName = sanitizeMultipartFileName(fileName);
  const prefix = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const contentLength = prefix.length + sizeBytes + suffix.length;

  function createBody(): ReadableStream<Uint8Array> {
    async function* chunks(): AsyncGenerator<Buffer> {
      yield prefix;
      for await (const chunk of createReadStream(filePath) as AsyncIterable<Buffer>) {
        yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      }
      yield suffix;
    }
    return Readable.toWeb(Readable.from(chunks())) as unknown as ReadableStream<Uint8Array>;
  }

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    contentLength,
    createBody,
  };
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.ceil(secs * 1_000), 60_000);
  }
  return null;
}

function isTimeoutAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    /timeout|aborted/i.test(error.message)
  );
}

function isAllowedUploadUrl(uploadUrl: string, apiBase: string): boolean {
  try {
    const parsed = new URL(uploadUrl);
    if (parsed.protocol === 'https:') return true;
    const baseParsed = new URL(apiBase);
    return parsed.origin === baseParsed.origin;
  } catch {
    return false;
  }
}

export async function scanWithVirusTotal(
  filePath: string,
  target: AvFileTarget,
  options: {
    apiKey: string;
    apiBase?: string;
    timeoutMs: number;
  } & AvScanRuntimeDeps,
): Promise<AvScanOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const pollIntervals = options.pollIntervalsMs ?? DEFAULT_POLL_INTERVALS_MS;
  const apiBase = (options.apiBase ?? 'https://www.virustotal.com/api/v3').replace(/\/+$/, '');
  const deadlineAt = now() + Math.max(500, options.timeoutMs);
  const sha256 = target.sha256.toLowerCase();
  const reportUrl = vtGuiReportUrl(sha256);

  async function vtRequest(
    url: string,
    makeInit: () => RequestInit,
    meta?: { analysisId?: string },
  ): Promise<Response> {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const remainingMs = deadlineAt - now();
      if (remainingMs <= 0) {
        throw new AvEngineDegradedError(
          'scan_timeout',
          'virustotal',
          'VirusTotal 云端扫描请求超时，已降级放行至待审队列，可稍后点击重试扫描。',
          { ...meta, reportUrl },
        );
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), remainingMs);
      let response: Response;
      try {
        response = await fetchImpl(url, {
          ...makeInit(),
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        if (isTimeoutAbortError(err) || now() >= deadlineAt) {
          if (attempt < maxRetries && deadlineAt - now() > 400) {
            await sleep(Math.min(500 * 2 ** attempt, deadlineAt - now() - 100));
            continue;
          }
          throw new AvEngineDegradedError(
            'scan_timeout',
            'virustotal',
            'VirusTotal 云端连接或传输超时，已降级放行至待审队列，可稍后点击重试扫描。',
            { ...meta, reportUrl },
          );
        }
        if (attempt < maxRetries && deadlineAt - now() > 400) {
          await sleep(Math.min(600 * 2 ** attempt, deadlineAt - now() - 100));
          continue;
        }
        throw new AvEngineDegradedError(
          'scan_error',
          'virustotal',
          'VirusTotal 网络连接异常，已降级放行至待审队列，可稍后点击重试扫描。',
          { ...meta, reportUrl },
        );
      } finally {
        clearTimeout(timer);
      }

      if (response.status === 429) {
        const retryWait =
          parseRetryAfterMs(response.headers.get('retry-after')) ?? 1_500 * 2 ** attempt;
        if (attempt < maxRetries && now() + retryWait + 150 < deadlineAt) {
          await sleep(retryWait);
          continue;
        }
        throw new AvEngineDegradedError(
          'rate_limited',
          'virustotal',
          'VirusTotal 免费 API 触发频控限流（HTTP 429），已降级进入待审队列，稍后可点击重试扫描。',
          { ...meta, reportUrl },
        );
      }

      if (response.status >= 500) {
        const retryWait = 800 * 2 ** attempt;
        if (attempt < maxRetries && now() + retryWait + 150 < deadlineAt) {
          await sleep(retryWait);
          continue;
        }
        throw new AvEngineDegradedError(
          'scan_error',
          'virustotal',
          `VirusTotal 服务端暂时不可用（HTTP ${response.status}），已降级进入待审队列。`,
          { ...meta, reportUrl },
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new AvEngineDegradedError(
          'scan_error',
          'virustotal',
          `VirusTotal API 密钥鉴权失败或权限不足（HTTP ${response.status}）。`,
          { ...meta, reportUrl },
        );
      }

      return response;
    }

    throw new AvEngineDegradedError(
      'scan_error',
      'virustotal',
      'VirusTotal 请求重试次数耗尽，已降级进入待审队列。',
      { ...meta, reportUrl },
    );
  }

  const baseHeaders = {
    'x-apikey': options.apiKey,
    accept: 'application/json',
  };

  // Step 1: Hash instant lookup (zero upload cost when known by VirusTotal)
  const lookupRes = await vtRequest(`${apiBase}/files/${sha256}`, () => ({
    method: 'GET',
    headers: baseHeaders,
  }));

  if (lookupRes.ok) {
    const payload = (await lookupRes.json().catch(() => null)) as {
      data?: { attributes?: { last_analysis_stats?: unknown } };
    } | null;
    const stats = extractVtStats(payload?.data?.attributes?.last_analysis_stats);
    if (stats && stats.totalEngines > 0) {
      return evaluateVtStats(stats, sha256, undefined, new Date(now()).toISOString());
    }
  } else if (lookupRes.status !== 404) {
    throw new AvEngineDegradedError(
      'scan_error',
      'virustotal',
      `VirusTotal 哈希查询返回异常状态（HTTP ${lookupRes.status}）。`,
      { reportUrl },
    );
  }

  // Step 2: 404 (or unanalyzed record) -> upload file (<= 32 MiB direct, > 32 MiB via upload_url)
  let uploadUrl = `${apiBase}/files`;
  if (target.sizeBytes > VT_DIRECT_UPLOAD_MAX_BYTES) {
    const urlRes = await vtRequest(`${apiBase}/files/upload_url`, () => ({
      method: 'GET',
      headers: baseHeaders,
    }));
    if (!urlRes.ok) {
      throw new AvEngineDegradedError(
        'scan_error',
        'virustotal',
        `获取 VirusTotal 大文件上传地址失败（HTTP ${urlRes.status}）。`,
        { reportUrl },
      );
    }
    const urlPayload = (await urlRes.json().catch(() => null)) as { data?: unknown } | null;
    const candidate = typeof urlPayload?.data === 'string' ? urlPayload.data.trim() : '';
    if (!candidate || !isAllowedUploadUrl(candidate, apiBase)) {
      throw new AvEngineDegradedError(
        'scan_error',
        'virustotal',
        'VirusTotal 返回的大文件上传地址无效。',
        { reportUrl },
      );
    }
    uploadUrl = candidate;
  }

  const multipart = prepareStreamingMultipart(filePath, target.fileName, target.sizeBytes);
  const uploadRes = await vtRequest(
    uploadUrl,
    () =>
      ({
        method: 'POST',
        headers: {
          ...baseHeaders,
          'content-type': multipart.contentType,
          'content-length': String(multipart.contentLength),
        },
        body: multipart.createBody(),
        duplex: 'half',
      }) as RequestInit,
  );

  if (!uploadRes.ok) {
    throw new AvEngineDegradedError(
      'scan_error',
      'virustotal',
      `VirusTotal 文件上传查杀失败（HTTP ${uploadRes.status}）。`,
      { reportUrl },
    );
  }

  const uploadJson = (await uploadRes.json().catch(() => null)) as {
    data?: { id?: unknown };
  } | null;
  const analysisId =
    typeof uploadJson?.data?.id === 'string' && uploadJson.data.id.trim()
      ? uploadJson.data.id.trim()
      : '';
  if (!analysisId) {
    throw new AvEngineDegradedError(
      'scan_error',
      'virustotal',
      'VirusTotal 上传响应缺少分析任务 ID。',
      { reportUrl },
    );
  }

  // Step 3: Poll analysis status with bounded backoff until completed or timeout
  let pollIndex = 0;
  while (true) {
    const remainingBeforeWait = deadlineAt - now();
    if (remainingBeforeWait <= 0) {
      throw new AvEngineDegradedError(
        'scan_timeout',
        'virustotal',
        'VirusTotal 云端沙箱分析耗时超过等待上限，已先行放入待审队列；稍后点击重试扫描即可秒级命中分析报告。',
        { analysisId, reportUrl },
      );
    }

    const desiredDelay = pollIntervals[Math.min(pollIndex, pollIntervals.length - 1)] ?? 10_000;
    pollIndex += 1;
    if (desiredDelay > 0) {
      if (remainingBeforeWait <= desiredDelay) {
        await sleep(Math.max(0, remainingBeforeWait));
        throw new AvEngineDegradedError(
          'scan_timeout',
          'virustotal',
          'VirusTotal 云端沙箱分析耗时超过等待上限，已先行放入待审队列；稍后点击重试扫描即可秒级命中分析报告。',
          { analysisId, reportUrl },
        );
      }
      await sleep(desiredDelay);
    }

    const analysisRes = await vtRequest(
      `${apiBase}/analyses/${encodeURIComponent(analysisId)}`,
      () => ({
        method: 'GET',
        headers: baseHeaders,
      }),
      { analysisId },
    );

    if (!analysisRes.ok) {
      throw new AvEngineDegradedError(
        'scan_error',
        'virustotal',
        `查询 VirusTotal 分析进度失败（HTTP ${analysisRes.status}）。`,
        { analysisId, reportUrl },
      );
    }

    const analysisJson = (await analysisRes.json().catch(() => null)) as {
      data?: {
        attributes?: {
          status?: unknown;
          stats?: unknown;
          last_analysis_stats?: unknown;
        };
      };
    } | null;

    const status = analysisJson?.data?.attributes?.status;
    if (status === 'completed') {
      const rawStats =
        analysisJson?.data?.attributes?.stats ??
        analysisJson?.data?.attributes?.last_analysis_stats;
      const stats = extractVtStats(rawStats) ?? {
        malicious: 0,
        suspicious: 0,
        harmless: 0,
        undetected: 0,
        totalEngines: 0,
      };
      return evaluateVtStats(stats, sha256, analysisId, new Date(now()).toISOString());
    }
  }
}

async function singleClamAvAttempt(
  filePath: string,
  server: string,
  timeoutMs: number,
): Promise<string> {
  const idx = server.lastIndexOf(':');
  const host = idx > 0 ? server.slice(0, idx) : server;
  const port = idx > 0 ? Number(server.slice(idx + 1)) : 3310;
  const effectiveTimeoutMs = Math.max(200, timeoutMs);
  const socket = createConnection({ host, port });
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutGuard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      socket.destroy();
      reject(new Error('Antivirus timeout'));
    }, effectiveTimeoutMs);
  });

  const work = (async () => {
    await once(socket, 'connect');
    const result = new Promise<string>((resolve, reject) => {
      let value = '';
      socket.on('data', (data: Buffer) => {
        value += data.toString();
        if (value.length > 1024) reject(new Error('Invalid antivirus response'));
        else if (value.includes('\0')) resolve(value.split('\0')[0]!);
      });
      socket.once('error', reject);
      socket.once('close', () => reject(new Error('Antivirus disconnected')));
    });
    const streamTask = (async () => {
      socket.write('zINSTREAM\0');
      for await (const chunk of createReadStream(filePath) as AsyncIterable<Buffer>) {
        if (socket.destroyed) break;
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        if (!socket.write(chunk) && !socket.destroyed) {
          await once(socket, 'drain');
        }
      }
      if (!socket.destroyed) {
        socket.write(Buffer.alloc(4));
      }
    })();
    streamTask.catch(() => {});
    const [line] = await Promise.all([result, streamTask]);
    return line;
  })();

  try {
    return await Promise.race([work, timeoutGuard]);
  } catch (err) {
    if (timedOut || (err instanceof Error && /timeout/i.test(err.message))) {
      throw new AvEngineDegradedError(
        'scan_timeout',
        'clamav',
        'ClamAV 本地病毒引擎响应超时，已降级放入待审队列。',
      );
    }
    throw new AvEngineDegradedError(
      'scan_error',
      'clamav',
      'ClamAV 本地病毒引擎暂不可用，已降级放入待审队列。',
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    socket.destroy();
  }
}

export async function scanWithClamAv(
  filePath: string,
  server: string,
  options: { timeoutMs: number } & Pick<AvScanRuntimeDeps, 'now' | 'sleep' | 'maxRetries'>,
): Promise<AvScanOutcome> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const maxRetries = Math.max(0, options.maxRetries ?? 1);
  const deadlineAt = now() + Math.max(200, options.timeoutMs);
  let lastError: AvEngineDegradedError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingMs = deadlineAt - now();
    if (remainingMs <= 0) {
      throw (
        lastError ??
        new AvEngineDegradedError(
          'scan_timeout',
          'clamav',
          'ClamAV 本地病毒引擎响应超时，已降级放入待审队列。',
        )
      );
    }
    try {
      const line = await singleClamAvAttempt(filePath, server, remainingMs);
      if (line.endsWith(' FOUND')) throw new ScanError('malware');
      if (!line.endsWith(' OK')) {
        throw new AvEngineDegradedError(
          'scan_error',
          'clamav',
          'ClamAV 返回异常状态，已降级放入待审队列。',
        );
      }
      return {
        av: 'clean',
        engine: 'clamav',
        summary: 'ClamAV 0 报毒',
        malicious: 0,
        suspicious: 0,
        scannedAt: new Date(now()).toISOString(),
      };
    } catch (err) {
      if (err instanceof ScanError) throw err;
      lastError =
        err instanceof AvEngineDegradedError
          ? err
          : new AvEngineDegradedError(
              'scan_error',
              'clamav',
              'ClamAV 本地病毒引擎暂不可用，已降级放入待审队列。',
            );
      if (attempt < maxRetries && deadlineAt - now() > 300) {
        await sleep(Math.min(300, deadlineAt - now() - 100));
        continue;
      }
      throw lastError;
    }
  }

  throw (
    lastError ?? new AvEngineDegradedError('scan_error', 'clamav', 'ClamAV 本地病毒引擎暂不可用。')
  );
}

export async function runAntivirusScan(
  filePath: string,
  target: AvFileTarget,
  env: Pick<
    Env,
    | 'resolvedAvEngine'
    | 'virustotalApiKey'
    | 'virustotalApiBase'
    | 'clamavHost'
    | 'avScanTimeoutMs'
    | 'avFailOpen'
  >,
  deps: AvScanRuntimeDeps = {},
): Promise<AvScanOutcome> {
  const now = deps.now ?? Date.now;

  if (env.resolvedAvEngine === 'none') {
    return {
      av: 'not_configured',
      engine: 'none',
    };
  }

  try {
    if (env.resolvedAvEngine === 'virustotal') {
      if (!env.virustotalApiKey) {
        return { av: 'not_configured', engine: 'none' };
      }
      return await scanWithVirusTotal(filePath, target, {
        apiKey: env.virustotalApiKey,
        apiBase: env.virustotalApiBase,
        timeoutMs: env.avScanTimeoutMs,
        ...deps,
      });
    }

    if (!env.clamavHost) {
      return { av: 'not_configured', engine: 'none' };
    }
    return await scanWithClamAv(filePath, env.clamavHost, {
      timeoutMs: env.avScanTimeoutMs,
      now: deps.now,
      sleep: deps.sleep,
      maxRetries: deps.maxRetries,
    });
  } catch (err) {
    if (err instanceof ScanError) {
      throw err;
    }
    if (err instanceof AvEngineDegradedError && env.avFailOpen) {
      const summaryMap: Record<AvEngineDegradedError['status'], string> = {
        rate_limited: '配额限流降级',
        scan_timeout: '扫描超时降级',
        scan_error: '引擎异常降级',
      };
      return {
        av: err.status,
        engine: err.engine,
        summary: summaryMap[err.status],
        error: err.message,
        ...(err.meta?.analysisId ? { analysisId: err.meta.analysisId } : {}),
        ...(err.meta?.reportUrl ? { reportUrl: err.meta.reportUrl } : {}),
        scannedAt: new Date(now()).toISOString(),
      };
    }
    throw err;
  }
}
