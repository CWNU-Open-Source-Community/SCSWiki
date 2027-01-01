import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeChatCompletionsEndpoint, readEnv, resolveActiveAvEngine } from '../../../src/env';
import { ScanError } from '../../../src/jobs/archive-check';
import {
  AvEngineDegradedError,
  evaluateVtStats,
  runAntivirusScan,
  VT_DIRECT_UPLOAD_MAX_BYTES,
} from '../../../src/jobs/virustotal';
import type { FetchLike } from '../../../src/model-client';
import { testEnv } from '../../fixtures/app';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

describe('Layer 2 VirusTotal API v3 & ClamAV antivirus engine', () => {
  let tempDir: string;
  let samplePath: string;
  let sampleBytes: Buffer;
  let sampleSha256: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'scs-vt-unit-'));
    sampleBytes = Buffer.from('%PDF-1.4\n% SCSWiki VirusTotal unit test payload\n%%EOF\n');
    sampleSha256 = sha256Hex(sampleBytes);
    samplePath = join(tempDir, 'lecture-notes.pdf');
    await writeFile(samplePath, sampleBytes);
  });

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('resolves engine priority (auto / virustotal / clamav / none) and AI prereview env defaults cleanly', () => {
    expect(resolveActiveAvEngine({ avEngine: 'auto' })).toBe('none');
    expect(
      resolveActiveAvEngine({
        avEngine: 'auto',
        clamavHost: '127.0.0.1:3310',
      }),
    ).toBe('clamav');
    expect(
      resolveActiveAvEngine({
        avEngine: 'auto',
        virustotalApiKey: 'vt-key',
        clamavHost: '127.0.0.1:3310',
      }),
    ).toBe('virustotal');
    expect(
      resolveActiveAvEngine({
        avEngine: 'clamav',
        virustotalApiKey: 'vt-key',
        clamavHost: '127.0.0.1:3310',
      }),
    ).toBe('clamav');
    expect(
      resolveActiveAvEngine({
        avEngine: 'none',
        virustotalApiKey: 'vt-key',
        clamavHost: '127.0.0.1:3310',
      }),
    ).toBe('none');

    expect(
      normalizeChatCompletionsEndpoint('https://generativelanguage.googleapis.com/v1beta/openai/'),
    ).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(
      normalizeChatCompletionsEndpoint(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      ),
    ).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');

    const geminiEnv = readEnv({
      SCS_AI_PREREVIEW_ENABLED: 'true',
      SCS_AI_PREREVIEW_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
      SCS_AI_PREREVIEW_MODEL: 'gemini-3.5-flash-lite',
      SCS_ASSISTANT_CHAT_API_KEY: 'inherited-gemini-key',
    });
    expect(geminiEnv.aiPrereviewEnabled).toBe(true);
    expect(geminiEnv.aiPrereviewEndpoint).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
    expect(geminiEnv.aiPrereviewModel).toBe('gemini-3.5-flash-lite');
    expect(geminiEnv.aiPrereviewApiKey).toBe('inherited-gemini-key');
    expect(geminiEnv.aiPrereviewReasoningEffort).toBe('minimal');
    expect(geminiEnv.aiPrereviewMaxImages).toBe(6);
  });

  it('completes instant SHA-256 hash hit without uploading for clean, suspicious, and malicious verdicts', async () => {
    const calls: string[] = [];
    const env = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-mock-key',
      SCS_AV_ENGINE: 'auto',
    });

    // 1. Clean (0/72)
    const cleanFetch: FetchLike = async (url, init) => {
      calls.push(`${init.method ?? 'GET'} ${url}`);
      expect((init.headers as Record<string, string>)['x-apikey']).toBe('vt-mock-key');
      return jsonResponse({
        data: {
          attributes: {
            last_analysis_stats: {
              malicious: 0,
              suspicious: 0,
              harmless: 65,
              undetected: 7,
              timeout: 0,
            },
          },
        },
      });
    };
    const cleanRes = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'lecture-notes.pdf' },
      env,
      { fetchImpl: cleanFetch },
    );
    expect(calls).toEqual([`GET https://www.virustotal.com/api/v3/files/${sampleSha256}`]);
    expect(cleanRes).toMatchObject({
      av: 'clean',
      engine: 'virustotal',
      summary: '0/72 报毒',
      malicious: 0,
      suspicious: 0,
      harmless: 65,
      undetected: 7,
      totalEngines: 72,
      reportUrl: `https://www.virustotal.com/gui/file/${sampleSha256}`,
    });

    // 2. Suspicious (0 malicious, 2 suspicious)
    const suspiciousRes = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'lecture-notes.pdf' },
      env,
      {
        fetchImpl: async () =>
          jsonResponse({
            data: {
              attributes: {
                last_analysis_stats: {
                  malicious: 0,
                  suspicious: 2,
                  harmless: 60,
                  undetected: 10,
                },
              },
            },
          }),
      },
    );
    expect(suspiciousRes).toMatchObject({
      av: 'suspicious',
      engine: 'virustotal',
      summary: '0/72 报毒 · 2 项可疑',
      malicious: 0,
      suspicious: 2,
      totalEngines: 72,
    });

    // 3. Malicious (> 0) -> throws ScanError('malware') even when avFailOpen is true
    await expect(
      runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'eicar.pdf' },
        env,
        {
          fetchImpl: async () =>
            jsonResponse({
              data: {
                attributes: {
                  last_analysis_stats: {
                    malicious: 3,
                    suspicious: 1,
                    harmless: 55,
                    undetected: 13,
                  },
                },
              },
            }),
        },
      ),
    ).rejects.toThrowError(new ScanError('malware'));
  });

  it('streams multipart upload to POST /files on 404 for <= 32 MiB and polls /analyses/{id} to completion', async () => {
    const requests: Array<{
      method: string;
      url: string;
      contentType?: string;
      bodyText?: string;
    }> = [];
    let pollCount = 0;
    const env = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-upload-key',
    });

    const fetchMock: FetchLike = async (url, init) => {
      const method = init.method ?? 'GET';
      const headers = init.headers as Record<string, string>;
      let bodyText: string | undefined;
      if (init.body) {
        bodyText = await new Response(init.body as BodyInit).text();
      }
      requests.push({ method, url, contentType: headers['content-type'], bodyText });

      if (method === 'GET' && url.endsWith(`/files/${sampleSha256}`)) {
        return jsonResponse({ error: { code: 'NotFoundError' } }, 404);
      }
      if (method === 'POST' && url.endsWith('/api/v3/files')) {
        return jsonResponse({ data: { type: 'analysis', id: 'vt-analysis-small-1' } });
      }
      if (method === 'GET' && url.endsWith('/analyses/vt-analysis-small-1')) {
        pollCount += 1;
        if (pollCount === 1) {
          return jsonResponse({ data: { attributes: { status: 'in-progress' } } });
        }
        return jsonResponse({
          data: {
            attributes: {
              status: 'completed',
              stats: {
                malicious: 0,
                suspicious: 0,
                harmless: 68,
                undetected: 4,
              },
            },
          },
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    };

    const res = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'os-review.pdf' },
      env,
      {
        fetchImpl: fetchMock,
        sleep: async () => {},
        pollIntervalsMs: [10, 20],
      },
    );

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET https://www.virustotal.com/api/v3/files/${sampleSha256}`,
      'POST https://www.virustotal.com/api/v3/files',
      'GET https://www.virustotal.com/api/v3/analyses/vt-analysis-small-1',
      'GET https://www.virustotal.com/api/v3/analyses/vt-analysis-small-1',
    ]);
    expect(requests[1]?.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(requests[1]?.bodyText).toContain('filename="os-review.pdf"');
    expect(requests[1]?.bodyText).toContain('SCSWiki VirusTotal unit test payload');
    expect(res).toMatchObject({
      av: 'clean',
      engine: 'virustotal',
      summary: '0/72 报毒',
      analysisId: 'vt-analysis-small-1',
    });
  });

  it('fetches GET /files/upload_url first when file size exceeds 32 MiB', async () => {
    const steps: string[] = [];
    const env = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-large-key',
    });

    const fetchMock: FetchLike = async (url, init) => {
      const method = init.method ?? 'GET';
      steps.push(`${method} ${url}`);

      if (method === 'GET' && url.endsWith(`/files/${sampleSha256}`)) {
        return jsonResponse({ error: { code: 'NotFoundError' } }, 404);
      }
      if (method === 'GET' && url.endsWith('/api/v3/files/upload_url')) {
        return jsonResponse({
          data: 'https://www.virustotal.com/api/v3/files/upload_direct/large-token-99',
        });
      }
      if (
        method === 'POST' &&
        url === 'https://www.virustotal.com/api/v3/files/upload_direct/large-token-99'
      ) {
        if (init.body) await new Response(init.body as BodyInit).arrayBuffer();
        return jsonResponse({ data: { type: 'analysis', id: 'vt-analysis-large-99' } });
      }
      if (method === 'GET' && url.endsWith('/analyses/vt-analysis-large-99')) {
        return jsonResponse({
          data: {
            attributes: {
              status: 'completed',
              stats: { malicious: 0, suspicious: 0, harmless: 61, undetected: 9 },
            },
          },
        });
      }
      return jsonResponse({}, 500);
    };

    const res = await runAntivirusScan(
      samplePath,
      {
        sha256: sampleSha256,
        sizeBytes: VT_DIRECT_UPLOAD_MAX_BYTES + 1024, // > 32 MiB
        fileName: 'big-archive.zip',
      },
      env,
      {
        fetchImpl: fetchMock,
        sleep: async () => {},
        pollIntervalsMs: [5],
      },
    );

    expect(steps).toEqual([
      `GET https://www.virustotal.com/api/v3/files/${sampleSha256}`,
      'GET https://www.virustotal.com/api/v3/files/upload_url',
      'POST https://www.virustotal.com/api/v3/files/upload_direct/large-token-99',
      'GET https://www.virustotal.com/api/v3/analyses/vt-analysis-large-99',
    ]);
    expect(res).toMatchObject({
      av: 'clean',
      engine: 'virustotal',
      summary: '0/70 报毒',
      analysisId: 'vt-analysis-large-99',
    });
  });

  it('gracefully degrades on HTTP 429 rate limit and polling timeout when fail-open, and throws when fail-closed', async () => {
    const failOpenEnv = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-free-tier',
      SCS_AV_SCAN_TIMEOUT_MS: '2000',
      SCS_AV_FAIL_OPEN: 'true',
    });

    // 1. Persistent HTTP 429 -> rate_limited outcome (no permanent stuck in uploaded)
    let attempts429 = 0;
    const rateLimited = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'notes.pdf' },
      failOpenEnv,
      {
        maxRetries: 1,
        sleep: async () => {},
        fetchImpl: async () => {
          attempts429 += 1;
          return jsonResponse({ error: { code: 'QuotaExceededError' } }, 429, {
            'retry-after': '1',
          });
        },
      },
    );
    expect(attempts429).toBe(2);
    expect(rateLimited).toMatchObject({
      av: 'rate_limited',
      engine: 'virustotal',
      summary: '配额限流降级',
    });
    expect(rateLimited.error).toContain('429');

    // 2. Polling timeout -> scan_timeout with analysisId preserved
    let clock = 1_000;
    const timedOut = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'notes.pdf' },
      failOpenEnv,
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        pollIntervalsMs: [800, 1500],
        fetchImpl: async (url, init) => {
          if (url.includes('/files/')) return jsonResponse({}, 404);
          if (init.method === 'POST') {
            if (init.body) await new Response(init.body as BodyInit).arrayBuffer();
            return jsonResponse({ data: { id: 'vt-queued-id' } });
          }
          return jsonResponse({ data: { attributes: { status: 'queued' } } });
        },
      },
    );
    expect(timedOut).toMatchObject({
      av: 'scan_timeout',
      engine: 'virustotal',
      analysisId: 'vt-queued-id',
    });

    // 3. Explicit fail-closed (SCS_AV_FAIL_OPEN=false) throws AvEngineDegradedError
    const failClosedEnv = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-free-tier',
      SCS_AV_FAIL_OPEN: 'false',
    });
    await expect(
      runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'notes.pdf' },
        failClosedEnv,
        {
          maxRetries: 0,
          fetchImpl: async () => jsonResponse({}, 429),
        },
      ),
    ).rejects.toBeInstanceOf(AvEngineDegradedError);
  });

  it('maintains full ClamAV compatibility (clean, malware FOUND, and configurable timeout degradation)', async () => {
    let serverMode: 'clean' | 'malware' | 'hang' = 'clean';
    const activeSockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));
      socket.on('error', () => {});
      if (serverMode === 'hang') {
        // Drain incoming bytes without ever writing a response
        socket.resume();
        return;
      }
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        // Wait for terminal 4 zero bytes of zINSTREAM
        if (buf.length >= 14 && buf.subarray(-4).equals(Buffer.alloc(4))) {
          if (serverMode === 'malware') {
            socket.end('stream: Eicar-Test-Signature FOUND\0');
          } else {
            socket.end('stream: OK\0');
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const clamEnv = testEnv({
        SCS_CLAMAV_HOST: `127.0.0.1:${port}`,
        SCS_AV_ENGINE: 'clamav',
        SCS_AV_SCAN_TIMEOUT_MS: '350',
        SCS_AV_FAIL_OPEN: 'true',
      });

      // 1. Clean
      serverMode = 'clean';
      const okRes = await runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'notes.pdf' },
        clamEnv,
      );
      expect(okRes).toMatchObject({
        av: 'clean',
        engine: 'clamav',
        summary: 'ClamAV 0 报毒',
      });

      // 2. Malware FOUND
      serverMode = 'malware';
      await expect(
        runAntivirusScan(
          samplePath,
          { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'eicar.pdf' },
          clamEnv,
        ),
      ).rejects.toThrowError(new ScanError('malware'));

      // 3. Hung daemon -> bounded timeout degradation (no hardcoded 30s freeze!)
      serverMode = 'hang';
      const t0 = performance.now();
      const timeoutRes = await runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'notes.pdf' },
        clamEnv,
        { maxRetries: 0 },
      );
      expect(performance.now() - t0).toBeLessThan(2_000);
      expect(timeoutRes).toMatchObject({
        av: 'scan_timeout',
        engine: 'clamav',
      });
    } finally {
      for (const sock of activeSockets) sock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps the scan deadline active while reading stalled or delayed response bodies', async () => {
    const encoder = new TextEncoder();
    let abortedByDeadline = false;
    let bodyTimer: ReturnType<typeof setTimeout> | undefined;

    const slowBodyFetch: FetchLike = async (_url, init) => {
      init.signal?.addEventListener(
        'abort',
        () => {
          abortedByDeadline = true;
        },
        { once: true },
      );

      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('{"data":{"attributes":'));
            bodyTimer = setTimeout(() => {
              try {
                controller.enqueue(
                  encoder.encode(
                    '{"last_analysis_stats":{"malicious":0,"suspicious":0,"harmless":60,"undetected":10}}}}',
                  ),
                );
                controller.close();
              } catch {
                // Stream already cancelled on deadline abort
              }
            }, 900);
          },
          cancel() {
            if (bodyTimer) clearTimeout(bodyTimer);
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    };

    try {
      const failOpenEnv = testEnv({
        SCS_VIRUSTOTAL_API_KEY: 'vt-slow-body-key',
        SCS_AV_SCAN_TIMEOUT_MS: '180',
        SCS_AV_FAIL_OPEN: 'true',
      });

      const t0 = performance.now();
      const outcome = await runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'slow-body.pdf' },
        failOpenEnv,
        { fetchImpl: slowBodyFetch },
      );
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(650);
      expect(abortedByDeadline).toBe(true);
      expect(outcome).toMatchObject({
        av: 'scan_timeout',
        engine: 'virustotal',
        summary: '扫描超时降级',
      });

      const failClosedEnv = testEnv({
        SCS_VIRUSTOTAL_API_KEY: 'vt-slow-body-key',
        SCS_AV_SCAN_TIMEOUT_MS: '150',
        SCS_AV_FAIL_OPEN: 'false',
      });
      await expect(
        runAntivirusScan(
          samplePath,
          { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'slow-body.pdf' },
          failClosedEnv,
          { fetchImpl: slowBodyFetch },
        ),
      ).rejects.toMatchObject({
        name: 'AvEngineDegradedError',
        status: 'scan_timeout',
      });
    } finally {
      if (bodyTimer) clearTimeout(bodyTimer);
    }
  });

  it('rejects completed analyses with missing or zero-verdict statistics instead of marking clean', async () => {
    expect(() =>
      evaluateVtStats(
        {
          malicious: 0,
          suspicious: 0,
          harmless: 0,
          undetected: 0,
          totalEngines: 0,
        },
        sampleSha256,
        'vt-empty-stats',
      ),
    ).toThrowError(AvEngineDegradedError);

    const unsupportedOnlyFetch: FetchLike = async (url, init) => {
      const method = init.method ?? 'GET';
      if (method === 'GET' && url.endsWith(`/files/${sampleSha256}`)) {
        return jsonResponse({ error: { code: 'NotFoundError' } }, 404);
      }
      if (method === 'POST' && url.endsWith('/api/v3/files')) {
        if (init.body) await new Response(init.body as BodyInit).arrayBuffer();
        return jsonResponse({ data: { type: 'analysis', id: 'vt-analysis-unsupported-1' } });
      }
      if (method === 'GET' && url.endsWith('/analyses/vt-analysis-unsupported-1')) {
        return jsonResponse({
          data: {
            attributes: {
              status: 'completed',
              stats: {
                'type-unsupported': 14,
                timeout: 3,
                failure: 2,
              },
            },
          },
        });
      }
      return jsonResponse({}, 500);
    };

    const failOpenEnv = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-unsupported-key',
      SCS_AV_FAIL_OPEN: 'true',
    });

    const degraded = await runAntivirusScan(
      samplePath,
      { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'unknown-bundle.zip' },
      failOpenEnv,
      {
        fetchImpl: unsupportedOnlyFetch,
        sleep: async () => {},
        pollIntervalsMs: [5],
      },
    );
    expect(degraded).toMatchObject({
      av: 'scan_error',
      engine: 'virustotal',
      summary: '引擎异常降级',
      analysisId: 'vt-analysis-unsupported-1',
      reportUrl: `https://www.virustotal.com/gui/file/${sampleSha256}`,
    });

    const failClosedEnv = testEnv({
      SCS_VIRUSTOTAL_API_KEY: 'vt-unsupported-key',
      SCS_AV_FAIL_OPEN: 'false',
    });
    await expect(
      runAntivirusScan(
        samplePath,
        { sha256: sampleSha256, sizeBytes: sampleBytes.length, fileName: 'unknown-bundle.zip' },
        failClosedEnv,
        {
          fetchImpl: unsupportedOnlyFetch,
          sleep: async () => {},
          pollIntervalsMs: [5],
        },
      ),
    ).rejects.toMatchObject({
      name: 'AvEngineDegradedError',
      status: 'scan_error',
    });
  });
});
