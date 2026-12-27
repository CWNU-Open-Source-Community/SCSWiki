import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {
  ROUTES,
  TOKEN_PATTERN,
  attachmentResponseSchema,
  bindCodeAlphabet,
  catalogCoursesResponseSchema,
  catalogSearchQuerySchema,
  catalogSearchResponseSchema,
  courseMaterialPayloadSchema,
  createAttachmentRequestSchema,
  createAttachmentResponseSchema,
  createSubmissionSchema,
  deleteAttachmentResponseSchema,
  devicePollRequestSchema,
  devicePollResponseSchema,
  deviceStartRequestSchema,
  deviceStartResponseSchema,
  emptyRequestSchema,
  errorEnvelopeSchema,
  errorStatusByCode,
  pagePathOf,
  pageSourceQuerySchema,
  pageSourceResponseSchema,
  payloadSchemaByType,
  plaintextTokenSchema,
  revokeOwnTokenResponseSchema,
  submissionResponseSchema,
  submissionsQuerySchema,
  submissionsResponseSchema,
  submitSubmissionSchema,
  targetKeyOf,
  titleOf,
  updateSubmissionSchema,
  uploadExtensionOf,
  uploadPolicy,
  whoamiResponseSchema,
  type Attachment,
  type AttachmentRejectCode,
  type ClientInfo,
  type ErrorEnvelope,
  type HttpErrorCode,
  type SubmissionDetail,
  type SubmissionPayload,
  type SubmissionType,
  type TokenScope,
} from '@scswiki/shared';
import { z } from 'zod';

type SubmissionChannel = 'web' | 'cli' | 'mcp';
type ScopeTuple = ['contribute:read'] | ['contribute:read', 'contribute:write'];

const CHANNEL_RANK: Record<SubmissionChannel, number> = {
  web: 0,
  cli: 1,
  mcp: 2,
};

function promoteChannel(current: SubmissionChannel, next: SubmissionChannel): SubmissionChannel {
  return CHANNEL_RANK[next] > CHANNEL_RANK[current] ? next : current;
}

const TOKEN_ROUTES: ReadonlyArray<{
  method: string;
  pattern: RegExp;
  key: string;
  scope: TokenScope | 'any';
  publicRead?: boolean;
}> = [
  {
    method: 'GET',
    pattern: /^\/api\/v1\/me\/whoami$/,
    key: 'GET /api/v1/me/whoami',
    scope: 'contribute:read',
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/catalog\/courses$/,
    key: 'GET /api/v1/catalog/courses',
    scope: 'contribute:read',
    publicRead: true,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/catalog\/search$/,
    key: 'GET /api/v1/catalog/search',
    scope: 'contribute:read',
    publicRead: true,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/pages\/source$/,
    key: 'GET /api/v1/pages/source',
    scope: 'contribute:read',
    publicRead: true,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/submissions$/,
    key: 'GET /api/v1/submissions',
    scope: 'contribute:read',
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/submissions\/[^/]+$/,
    key: 'GET /api/v1/submissions/:id',
    scope: 'contribute:read',
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/attachments\/[^/]+$/,
    key: 'GET /api/v1/attachments/:id',
    scope: 'contribute:read',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/submissions$/,
    key: 'POST /api/v1/submissions',
    scope: 'contribute:write',
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/v1\/submissions\/[^/]+$/,
    key: 'PATCH /api/v1/submissions/:id',
    scope: 'contribute:write',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/submissions\/[^/]+\/submit$/,
    key: 'POST /api/v1/submissions/:id/submit',
    scope: 'contribute:write',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/submissions\/[^/]+\/withdraw$/,
    key: 'POST /api/v1/submissions/:id/withdraw',
    scope: 'contribute:write',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attachments$/,
    key: 'POST /api/v1/attachments',
    scope: 'contribute:write',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attachments\/[^/]+\/complete$/,
    key: 'POST /api/v1/attachments/:id/complete',
    scope: 'contribute:write',
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/v1\/attachments\/[^/]+$/,
    key: 'DELETE /api/v1/attachments/:id',
    scope: 'contribute:write',
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/auth\/token\/revoke$/,
    key: 'POST /api/v1/auth/token/revoke',
    scope: 'any',
  },
];

const emptyQuerySchema = z.object({}).strict();

export type RecordedRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingHttpHeaders;
  body: unknown;
  idempotencyKey?: string;
  via?: 'cli' | 'mcp';
  tokenId?: string;
  timestamp: number;
};

export type RecordedStoragePut = {
  attachmentId: string;
  fileName: string;
  sizeBytes: number;
  receivedBytes: number;
  sha256: string;
  headers: IncomingHttpHeaders;
};

export type UploadBehavior =
  | { kind: 'normal' }
  | { kind: 'expire_put' }
  | { kind: 'expire_complete' }
  | { kind: 'missing_complete' }
  | { kind: 'storage_error'; status: number }
  | {
      kind: 'pause';
      onFirstChunk?: (info: { attachmentId: string; fileName: string }) => Promise<void> | void;
      notifyStarted: (info: { attachmentId: string; fileName: string }) => void;
      waitRelease: Promise<void>;
    };

export type ScanOutcome =
  | { status: 'quarantined'; polls?: number }
  | { status: 'rejected'; rejectCode: AttachmentRejectCode; polls?: number }
  | { status: 'expired'; polls?: number };

export type FaultEffect =
  | {
      kind: 'http';
      status: number;
      code?: string;
      message?: string;
      details?: unknown;
      headers?: Record<string, string>;
    }
  | {
      kind: 'raw';
      status: number;
      body: string;
      contentType?: string;
      headers?: Record<string, string>;
    }
  | { kind: 'drop_socket' }
  | {
      kind: 'hang';
      onStart?: () => void;
      onAbort?: () => void;
    };

type FaultRule = {
  method?: string;
  path?: string | RegExp;
  effect: FaultEffect;
};

export type FakeUser = {
  id: string;
  handle: string;
  displayName: string;
  totalPoints: number;
  semester: string;
  semesterPoints: number;
  suspended: boolean;
};

export type FakeTokenRecord = {
  id: string;
  userId: string;
  token: string;
  tokenPrefix: string;
  name: string;
  kind: 'device' | 'manual';
  scopes: ScopeTuple;
  clientInfo: ClientInfo | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  createdAt: string;
};

export type FakeDeviceFlow = {
  id: string;
  deviceCode: string;
  userCode: string;
  requestedScopes: ScopeTuple;
  grantedScopes: ScopeTuple | null;
  clientInfo: ClientInfo;
  status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired';
  userId: string | null;
  intervalSeconds: number;
  lastPolledAt: number | null;
  expiresAt: number;
  queuedPolls: Array<z.infer<typeof devicePollResponseSchema>>;
};

export type FakePage = {
  path: string;
  title: string;
  status: string | null;
  contentType: string | null;
  sources: Array<{ name: string; url: string | null }>;
  baseCommit: string;
  baseSha256: string;
  body: string;
  pendingUpdate: boolean;
  takenDown?: boolean;
};

type StoredSubmission = {
  userId: string;
  courseKey?: string;
  detail: SubmissionDetail;
};

type StoredAttachment = {
  userId: string;
  submissionId: string;
  mime: string;
  sha256: string;
  signature: string;
  uploadExpiresAt: number;
  uploadedBytes?: number;
  uploadedSha256?: string;
  scanRemainingPolls: number;
  scanTargetStatus: 'quarantined' | 'rejected' | 'expired';
  scanTargetRejectCode: AttachmentRejectCode | null;
  record: Attachment;
};

export type FakeApiOptions = {
  deviceIntervalSeconds?: number;
  deviceExpiresInSeconds?: number;
  enforceEarlyPollSlowDown?: boolean;
  degradedSearch?: boolean;
};

function randomBase64Url43(): string {
  return randomBytes(32).toString('base64url');
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function generatePat(): string {
  return plaintextTokenSchema.parse('scs_pat_' + randomBase64Url43());
}

function generateUserCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += bindCodeAlphabet[randomInt(bindCodeAlphabet.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeUserCode(code: string): string {
  return code.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

function makeCommit(seed: string): string {
  return sha256Hex('commit:' + seed).slice(0, 40);
}

function makeFullPageHash(path: string, title: string, body: string): string {
  return sha256Hex(`---\ntitle: ${title}\npath: ${path}\n---\n${body}`);
}

function clientVia(header: string | string[] | undefined): 'cli' | 'mcp' {
  const value = Array.isArray(header) ? header[0] : header;
  return value?.startsWith('mcp/') ? 'mcp' : 'cli';
}

function draftTitle(payload: Record<string, unknown>): string {
  const type = payload.type as SubmissionType | undefined;
  if (type && type in payloadSchemaByType) {
    const parsed = payloadSchemaByType[type].safeParse(payload);
    if (parsed.success) return titleOf(parsed.data);
  }
  if (typeof payload.title === 'string' && payload.title.trim()) return payload.title.trim();
  if (typeof payload.summary === 'string' && payload.summary.trim()) return payload.summary.trim();
  if (typeof payload.question === 'string' && payload.question.trim())
    return payload.question.trim();
  if (typeof payload.courseKey === 'string' && payload.courseKey.trim()) {
    return `课程资料草稿（${payload.courseKey.trim()}）`;
  }
  return '未命名草稿';
}

export async function startFakeApi(options: FakeApiOptions = {}) {
  const apiFaults: string[] = [];
  const storageFaults: string[] = [];
  const requests: RecordedRequest[] = [];
  const storagePuts: RecordedStoragePut[] = [];
  const faultQueue: FaultRule[] = [];
  const uploadBehaviors: UploadBehavior[] = [];
  const scanOutcomes: ScanOutcome[] = [];

  let deviceIntervalSeconds = options.deviceIntervalSeconds ?? 0;
  let deviceExpiresInSeconds = options.deviceExpiresInSeconds ?? 600;
  let enforceEarlyPollSlowDown = options.enforceEarlyPollSlowDown ?? false;
  let degradedSearch = options.degradedSearch ?? false;

  const users = new Map<string, FakeUser>();
  const tokens = new Map<string, FakeTokenRecord>();
  const deviceFlowsByCode = new Map<string, FakeDeviceFlow>();
  const deviceFlowsByUserCode = new Map<string, FakeDeviceFlow>();
  const submissions = new Map<string, StoredSubmission>();
  const attachments = new Map<string, StoredAttachment>();
  const idempotencyStore = new Map<string, { bodyRaw: string; status: number; payload: unknown }>();

  const defaultUser: FakeUser = {
    id: '11111111-1111-4111-8111-111111111111',
    handle: 'student-one',
    displayName: '张同学',
    totalPoints: 120,
    semester: '2026-Fall',
    semesterPoints: 45,
    suspended: false,
  };
  users.set(defaultUser.id, defaultUser);

  const courses: z.infer<typeof catalogCoursesResponseSchema>['items'] = [
    {
      courseKey: 'computer-os',
      title: '计算机操作系统',
      path: '/materials/computer-os',
      categories: [
        { title: '知识点笔记', resources: ['操作系统总复习提纲'] },
        { title: '实验参考', resources: ['进程同步实验指南'] },
      ],
    },
    {
      courseKey: 'data-structures',
      title: '数据结构与算法',
      path: '/materials/data-structures',
      categories: [{ title: '知识点笔记', resources: ['树与图讲义'] }],
    },
  ];

  const catalogItems: z.infer<typeof catalogSearchResponseSchema>['items'] = [
    {
      kind: 'page',
      title: '新生常见问题',
      path: '/start/faq',
      url: 'https://scswiki.com/start/faq',
      code: '#S-FAQ',
      editable: true,
      summary: '新生报到、宿舍网络与选课常见问题。',
    },
    {
      kind: 'page',
      title: '同学问答',
      path: '/faq/community',
      url: 'https://scswiki.com/faq/community',
      code: '#F-COM',
      editable: true,
      summary: '同学们共建的学习与校园经验问答。',
    },
    {
      kind: 'page',
      title: '学习路线总览',
      path: '/study/roadmap',
      url: 'https://scswiki.com/study/roadmap',
      code: '#ST-RD',
      editable: true,
      summary: '计算机学院核心课程学习顺序建议。',
    },
    {
      kind: 'material',
      title: '计算机操作系统',
      path: '/materials/computer-os',
      url: 'https://scswiki.com/materials/computer-os',
      code: '#M-OS',
      editable: false,
      courseKey: 'computer-os',
      course: '计算机操作系统',
      format: 'PDF',
      sizeLabel: '2.4 MB',
    },
    {
      kind: 'event',
      title: '程序设计校赛',
      path: '/events/campus-cpc',
      url: 'https://scswiki.com/events/campus-cpc',
      code: '#E-CPC',
      editable: false,
      eventKind: '学科竞赛',
      topic: '程序设计',
      schedule: '每年春季学期',
      needsReview: false,
      officialUrl: 'https://scswiki.com/events/campus-cpc',
    },
  ];

  const pages = new Map<string, FakePage>();
  function setPage(
    path: string,
    init: Partial<Omit<FakePage, 'path'>> & { body?: string; title?: string } = {},
  ): FakePage {
    const existing = pages.get(path);
    const title = init.title ?? existing?.title ?? '示例页面';
    const body =
      init.body ??
      existing?.body ??
      '# 新生常见问题\n\n报到时间为 9 月 1 日，请携带录取通知书前往学院报到点。\n';
    const baseCommit = init.baseCommit ?? makeCommit(path + ':' + body + ':' + randomUUID());
    const baseSha256 = init.baseSha256 ?? makeFullPageHash(path, title, body);
    const page: FakePage = {
      path,
      title,
      status: init.status !== undefined ? init.status : (existing?.status ?? 'active'),
      contentType:
        init.contentType !== undefined ? init.contentType : (existing?.contentType ?? 'verified'),
      sources: init.sources ??
        existing?.sources ?? [{ name: '学院报到通知', url: 'https://scswiki.com/notices/2026' }],
      baseCommit,
      baseSha256,
      body,
      pendingUpdate: init.pendingUpdate ?? existing?.pendingUpdate ?? false,
      takenDown: init.takenDown ?? existing?.takenDown ?? false,
    };
    pages.set(path, page);
    return page;
  }

  setPage('/start/faq', {
    title: '新生常见问题',
    body: '# 新生常见问题\n\n## 报到时间\n\n报到时间为 9 月 1 日，请携带录取通知书前往学院报到点。\n',
  });
  setPage('/faq/community', {
    title: '同学问答',
    contentType: 'experience',
    sources: [],
    body: '# 同学问答\n\n这里收录同学们共建的学习经验与校园问答。\n',
  });
  setPage('/study/roadmap', {
    title: '学习路线总览',
    contentType: 'experience',
    sources: [],
    body: [
      '# 学习路线总览',
      '',
      '第一阶段：掌握 C 语言与程序设计基础。',
      '第二阶段：深入学习数据结构与算法分析。',
      '第三阶段：学习计算机组成原理与操作系统。',
      '第四阶段：学习计算机网络与数据库系统。',
      '第五阶段：结合开源项目完成综合实践。',
      '',
    ].join('\n'),
  });

  function sendJson<T>(res: ServerResponse, status: number, schema: z.ZodType<T>, value: unknown) {
    const validated = schema.parse(value);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(validated));
  }

  function sendError(
    res: ServerResponse,
    code: HttpErrorCode | string,
    message: string,
    options: {
      status?: number;
      details?: unknown;
      requestId?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const status =
      options.status ??
      (code in errorStatusByCode ? errorStatusByCode[code as HttpErrorCode] : 400);
    const envelope: ErrorEnvelope = errorEnvelopeSchema.parse({
      error: {
        code,
        message,
        ...(options.details !== undefined ? { details: options.details } : {}),
        requestId: options.requestId ?? 'req_' + randomUUID().slice(0, 8),
      },
    });
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...options.headers,
    });
    res.end(JSON.stringify(envelope));
  }

  function sendZodValidationError(res: ServerResponse, error: z.ZodError) {
    sendError(res, 'validation_failed', '请求参数未通过契约校验。', {
      status: 400,
      details: {
        issues: error.issues.map((item) => ({
          path: item.path.join('.'),
          message: item.message,
        })),
      },
    });
  }

  function linkedAttachmentsOf(submissionId: string, includeExpired = true): StoredAttachment[] {
    const list: StoredAttachment[] = [];
    for (const att of attachments.values()) {
      if (att.submissionId !== submissionId) continue;
      if (att.record.status === 'deleted') continue;
      if (!includeExpired && att.record.status === 'expired') continue;
      list.push(att);
    }
    return list;
  }

  function hydrateSubmission(stored: StoredSubmission): SubmissionDetail {
    const currentAttachments = linkedAttachmentsOf(stored.detail.id, true).map((a) => ({
      ...a.record,
    }));
    const updated: SubmissionDetail = {
      ...stored.detail,
      attachments: currentAttachments,
    };
    stored.detail = updated;
    return submissionResponseSchema.parse(updated);
  }

  // Storage HTTP PUT server
  let storagePort = 0;
  const storageServer = createServer((req, res) => {
    void handleStorage(req, res).catch((err) => {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === 'ECONNRESET' || msg === 'aborted' || req.destroyed) {
        res.destroy();
        return;
      }
      storageFaults.push('storage_unhandled:' + msg);
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    });
  });

  async function handleStorage(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${storagePort}`);
    const reject = (fault: string, status = 400) => {
      storageFaults.push(fault);
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(fault);
    };

    if (req.headers.authorization !== undefined) {
      return reject('storage_put_received_authorization', 403);
    }
    if (req.headers.cookie !== undefined) {
      return reject('storage_put_received_cookie', 400);
    }
    if (req.headers['transfer-encoding'] !== undefined) {
      return reject('storage_put_chunked_encoding', 400);
    }
    if (req.method !== 'PUT' || !url.pathname.startsWith('/scs-quarantine/')) {
      return reject('storage_unexpected_method_or_path', 404);
    }

    const attachmentId = decodeURIComponent(url.pathname.slice('/scs-quarantine/'.length));
    const stored = attachments.get(attachmentId);
    if (!stored || url.searchParams.get('X-Amz-Signature') !== stored.signature) {
      return reject('storage_invalid_signature', 403);
    }

    const contentLength = req.headers['content-length'];
    if (contentLength !== String(stored.record.sizeBytes)) {
      return reject(
        `storage_content_length_mismatch:expected=${stored.record.sizeBytes},got=${String(contentLength)}`,
        400,
      );
    }
    if (req.headers['content-type'] !== stored.mime) {
      return reject(
        `storage_content_type_mismatch:expected=${stored.mime},got=${String(req.headers['content-type'])}`,
        400,
      );
    }

    const behavior = uploadBehaviors.shift() ?? { kind: 'normal' };
    if (behavior.kind === 'expire_put') {
      req.resume();
      stored.record.status = 'expired';
      res.writeHead(410).end();
      return;
    }
    if (behavior.kind === 'storage_error') {
      req.resume();
      res.writeHead(behavior.status).end();
      return;
    }

    const hash = createHash('sha256');
    let receivedBytes = 0;
    let firstChunk = true;

    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      receivedBytes += buf.length;
      hash.update(buf);
      if (firstChunk && behavior.kind === 'pause') {
        firstChunk = false;
        const info = { attachmentId: stored.record.id, fileName: stored.record.fileName };
        await behavior.onFirstChunk?.(info);
        behavior.notifyStarted(info);
        await behavior.waitRelease;
      }
    }

    if (behavior.kind === 'pause' && firstChunk) {
      const info = { attachmentId: stored.record.id, fileName: stored.record.fileName };
      await behavior.onFirstChunk?.(info);
      behavior.notifyStarted(info);
      await behavior.waitRelease;
    }

    if (receivedBytes !== stored.record.sizeBytes) {
      return reject(
        `storage_body_size_mismatch:expected=${stored.record.sizeBytes},got=${receivedBytes}`,
        400,
      );
    }

    const digest = hash.digest('hex');
    storagePuts.push({
      attachmentId: stored.record.id,
      fileName: stored.record.fileName,
      sizeBytes: stored.record.sizeBytes,
      receivedBytes,
      sha256: digest,
      headers: { ...req.headers },
    });

    if (behavior.kind === 'expire_complete') {
      stored.uploadExpiresAt = Date.now() - 1000;
      stored.uploadedBytes = receivedBytes;
      stored.uploadedSha256 = digest;
    } else if (behavior.kind === 'missing_complete') {
      stored.uploadedBytes = undefined;
      stored.uploadedSha256 = undefined;
    } else {
      stored.uploadedBytes = receivedBytes;
      stored.uploadedSha256 = digest;
    }

    res.writeHead(200, { ETag: `"${randomUUID()}"` });
    res.end();
  }

  storageServer.listen(0, '127.0.0.1');
  await once(storageServer, 'listening');
  const storageAddr = storageServer.address();
  if (!storageAddr || typeof storageAddr === 'string') {
    throw new Error('Fake storage server failed to bind');
  }
  storagePort = storageAddr.port;

  // API HTTP server
  let apiPort = 0;
  const apiServer = createServer((req, res) => {
    void handleApi(req, res).catch((err) => {
      apiFaults.push('api_unhandled:' + (err instanceof Error ? err.message : String(err)));
      if (!res.headersSent) {
        sendError(res, 'internal_error', '假服务端内部异常。', { status: 500 });
      } else {
        res.destroy();
      }
    });
  });

  async function readJsonBody(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<{ ok: true; value: unknown; raw: string } | { ok: false }> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return { ok: true, value: undefined, raw: '' };
    try {
      return { ok: true, value: JSON.parse(raw), raw };
    } catch {
      sendError(res, 'invalid_json', '请求体不是合法的 JSON。', { status: 400 });
      return { ok: false };
    }
  }

  function matchFault(method: string, path: string): FaultEffect | undefined {
    const index = faultQueue.findIndex((rule) => {
      if (rule.method && rule.method.toUpperCase() !== method) return false;
      if (!rule.path) return true;
      return typeof rule.path === 'string' ? rule.path === path : rule.path.test(path);
    });
    if (index < 0) return undefined;
    return faultQueue.splice(index, 1)[0].effect;
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse) {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${apiPort}`);
    const pathname = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());

    const bodyRead = await readJsonBody(req, res);
    if (!bodyRead.ok) return;

    const via = clientVia(req.headers['x-scswiki-client']);
    const idempotencyKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined;

    const recordEntry: RecordedRequest = {
      method,
      path: pathname,
      query,
      headers: { ...req.headers },
      body: bodyRead.value,
      idempotencyKey,
      via,
      timestamp: Date.now(),
    };
    requests.push(recordEntry);

    // Contract security check: /auth/device/start and /auth/device/poll MUST NEVER receive Authorization.
    if (
      (pathname === ROUTES.authDeviceStart || pathname === ROUTES.authDevicePoll) &&
      req.headers.authorization !== undefined
    ) {
      apiFaults.push(`device_endpoint_received_authorization:${pathname}`);
      sendError(res, 'token_scope_forbidden', '访问令牌不能用于此操作。', { status: 403 });
      return;
    }

    // Apply injected faults before route handlers (so retries & network failures exercise client logic).
    const injected = matchFault(method, pathname);
    if (injected) {
      if (injected.kind === 'drop_socket') {
        req.socket.destroy();
        return;
      }
      if (injected.kind === 'hang') {
        res.once('close', () => {
          if (!res.writableEnded) injected.onAbort?.();
        });
        injected.onStart?.();
        return;
      }
      if (injected.kind === 'raw') {
        res.writeHead(injected.status, {
          'Content-Type': injected.contentType ?? 'text/html; charset=utf-8',
          ...injected.headers,
        });
        res.end(injected.body);
        return;
      }
      sendError(
        res,
        injected.code ?? `http_${injected.status}`,
        injected.message ?? `注入错误 HTTP ${injected.status}`,
        {
          status: injected.status,
          details: injected.details,
          headers: injected.headers,
        },
      );
      return;
    }

    // Unauthenticated device flow routes
    if (method === 'POST' && pathname === ROUTES.authDeviceStart) {
      const parsed = deviceStartRequestSchema.safeParse(bodyRead.value);
      if (!parsed.success) return sendZodValidationError(res, parsed.error);
      const deviceCode = randomBase64Url43();
      let userCode = generateUserCode();
      while (deviceFlowsByUserCode.has(normalizeUserCode(userCode))) {
        userCode = generateUserCode();
      }
      const flow: FakeDeviceFlow = {
        id: randomUUID(),
        deviceCode,
        userCode,
        requestedScopes: parsed.data.scopes,
        grantedScopes: null,
        clientInfo: parsed.data.client,
        status: 'pending',
        userId: null,
        intervalSeconds: deviceIntervalSeconds,
        lastPolledAt: null,
        expiresAt: Date.now() + Math.max(1, deviceExpiresInSeconds) * 1000,
        queuedPolls: [],
      };
      deviceFlowsByCode.set(deviceCode, flow);
      deviceFlowsByUserCode.set(normalizeUserCode(userCode), flow);
      const verificationUri = `http://127.0.0.1:${apiPort}/account/device`;
      sendJson(res, 201, deviceStartResponseSchema, {
        deviceCode,
        userCode,
        verificationUri,
        verificationUriComplete: `${verificationUri}?code=${userCode}`,
        expiresInSeconds: deviceExpiresInSeconds,
        intervalSeconds: flow.intervalSeconds,
      });
      return;
    }

    if (method === 'POST' && pathname === ROUTES.authDevicePoll) {
      const parsed = devicePollRequestSchema.safeParse(bodyRead.value);
      if (!parsed.success) return sendZodValidationError(res, parsed.error);
      const flow = deviceFlowsByCode.get(parsed.data.deviceCode);
      if (
        !flow ||
        flow.status === 'consumed' ||
        flow.status === 'expired' ||
        Date.now() >= flow.expiresAt
      ) {
        sendJson(res, 200, devicePollResponseSchema, { status: 'expired' });
        return;
      }
      if (flow.queuedPolls.length > 0) {
        const nextPoll = flow.queuedPolls.shift()!;
        if (nextPoll.status === 'slow_down' || nextPoll.status === 'pending') {
          flow.intervalSeconds = nextPoll.intervalSeconds;
        }
        flow.lastPolledAt = Date.now();
        sendJson(res, 200, devicePollResponseSchema, nextPoll);
        return;
      }
      const now = Date.now();
      const early =
        enforceEarlyPollSlowDown &&
        flow.lastPolledAt !== null &&
        now - flow.lastPolledAt < Math.max(0, (flow.intervalSeconds - 1) * 1000);
      flow.lastPolledAt = now;
      if (flow.status === 'denied') {
        sendJson(res, 200, devicePollResponseSchema, { status: 'denied' });
        return;
      }
      if (flow.status === 'pending') {
        if (early) {
          flow.intervalSeconds = Math.min(60, flow.intervalSeconds + 1);
          sendJson(res, 200, devicePollResponseSchema, {
            status: 'slow_down',
            intervalSeconds: flow.intervalSeconds,
          });
        } else {
          sendJson(res, 200, devicePollResponseSchema, {
            status: 'pending',
            intervalSeconds: flow.intervalSeconds,
          });
        }
        return;
      }
      // status === 'approved': issue plaintext token ONCE and mark consumed
      const owner = users.get(flow.userId ?? defaultUser.id) ?? defaultUser;
      if (owner.suspended) {
        flow.status = 'denied';
        flow.grantedScopes = null;
        sendJson(res, 200, devicePollResponseSchema, { status: 'denied' });
        return;
      }
      const scopes = flow.grantedScopes ?? flow.requestedScopes;
      const osLabel = (
        { macos: 'macOS', windows: 'Windows', linux: 'Linux', other: '其他系统' } as const
      )[flow.clientInfo.os];
      const issued = createTokenRecord({
        userId: owner.id,
        kind: 'device',
        name: `${flow.clientInfo.name} · ${osLabel}`,
        scopes,
        clientInfo: flow.clientInfo,
        expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
      });
      flow.status = 'consumed';
      sendJson(res, 200, devicePollResponseSchema, {
        status: 'approved',
        token: issued.token,
        tokenId: issued.id,
        scopes: issued.scopes,
        expiresAt: issued.expiresAt,
      });
      return;
    }

    // Token Gate (§2.2)
    const matchedRoute = TOKEN_ROUTES.find(
      (entry) => entry.method === method && entry.pattern.test(pathname),
    );
    let authedToken: FakeTokenRecord | undefined;
    let authedUser: FakeUser | undefined;

    if (req.headers.authorization !== undefined) {
      if (!matchedRoute) {
        sendError(res, 'token_scope_forbidden', '访问令牌不能用于此操作。', { status: 403 });
        return;
      }
      const rawToken = /^bearer +(\S+)$/i.exec(req.headers.authorization)?.[1];
      if (!rawToken || !TOKEN_PATTERN.test(rawToken)) {
        sendError(res, 'token_invalid', '访问令牌无效、已过期或已撤销。', { status: 401 });
        return;
      }
      const record = tokens.get(rawToken);
      if (
        !record ||
        record.revokedAt !== null ||
        (record.expiresAt !== null && Date.parse(record.expiresAt) <= Date.now())
      ) {
        sendError(res, 'token_invalid', '访问令牌无效、已过期或已撤销。', { status: 401 });
        return;
      }
      const owner = users.get(record.userId);
      if (!owner) {
        sendError(res, 'token_invalid', '访问令牌无效、已过期或已撤销。', { status: 401 });
        return;
      }
      if (owner.suspended) {
        sendError(res, 'account_suspended', '账号已被停用。', { status: 403 });
        return;
      }
      if (
        matchedRoute.scope !== 'any' &&
        !(record.scopes as readonly string[]).includes(matchedRoute.scope)
      ) {
        sendError(res, 'token_scope_forbidden', '访问令牌不能用于此操作。', { status: 403 });
        return;
      }
      authedToken = record;
      authedUser = owner;
      recordEntry.tokenId = record.id;
    } else {
      if (!matchedRoute) {
        sendError(res, 'not_found', '未找到请求的接口。', { status: 404 });
        return;
      }
      if (!matchedRoute.publicRead) {
        const code =
          pathname === ROUTES.meWhoami || pathname === ROUTES.authTokenRevoke
            ? 'token_invalid'
            : 'unauthenticated';
        sendError(res, code, '请先登录。', { status: 401 });
        return;
      }
    }

    // Public read endpoints
    if (method === 'GET' && pathname === ROUTES.catalogCourses) {
      const qParsed = emptyQuerySchema.safeParse(query);
      if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
      sendJson(res, 200, catalogCoursesResponseSchema, { items: courses });
      return;
    }

    if (method === 'GET' && pathname === ROUTES.catalogSearch) {
      const qParsed = catalogSearchQuerySchema.safeParse(query);
      if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
      const { q, kind, limit } = qParsed.data;
      const needle = q.toLowerCase();
      const codeNeedle = q.startsWith('#') ? q.slice(1).toUpperCase() : null;
      const filtered = catalogItems.filter((item) => {
        if (kind !== 'all' && item.kind !== kind) return false;
        if (codeNeedle) return item.code.replace(/^#/, '').toUpperCase() === codeNeedle;
        const hay = [
          item.title,
          item.path,
          item.code,
          item.kind === 'page' ? item.summary : '',
          item.kind === 'material' ? `${item.course} ${item.courseKey}` : '',
          item.kind === 'event' ? `${item.topic} ${item.eventKind}` : '',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(needle);
      });
      sendJson(res, 200, catalogSearchResponseSchema, {
        items: filtered.slice(0, limit),
        total: filtered.length,
        degraded: degradedSearch,
      });
      return;
    }

    if (method === 'GET' && pathname === ROUTES.pageSource) {
      const qParsed = pageSourceQuerySchema.safeParse(query);
      if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
      if (qParsed.data.path.startsWith('/events/') || qParsed.data.path.endsWith('/index')) {
        sendError(res, 'page_not_found', '未找到对应页面。', { status: 404 });
        return;
      }
      const page = pages.get(qParsed.data.path);
      if (!page) {
        sendError(res, 'page_not_found', '未找到对应页面。', { status: 404 });
        return;
      }
      if (page.takenDown) {
        sendError(res, 'page_taken_down', '该页面已下架。', { status: 409 });
        return;
      }
      const { takenDown: _ignored, ...responsePage } = page;
      sendJson(res, 200, pageSourceResponseSchema, responsePage);
      return;
    }

    // Authenticated token routes
    const tokenRecord = authedToken!;
    const user = authedUser!;

    if (method === 'GET' && pathname === ROUTES.meWhoami) {
      const qParsed = emptyQuerySchema.safeParse(query);
      if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
      sendJson(res, 200, whoamiResponseSchema, {
        user: {
          handle: user.handle,
          displayName: user.displayName,
          totalPoints: user.totalPoints,
          semester: user.semester,
          semesterPoints: user.semesterPoints,
        },
        token: {
          id: tokenRecord.id,
          name: tokenRecord.name,
          kind: tokenRecord.kind,
          tokenPrefix: tokenRecord.tokenPrefix,
          scopes: tokenRecord.scopes,
          expiresAt: tokenRecord.expiresAt,
        },
      });
      return;
    }

    if (method === 'POST' && pathname === ROUTES.authTokenRevoke) {
      const bParsed = emptyRequestSchema.safeParse(bodyRead.value);
      if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
      tokenRecord.revokedAt = new Date().toISOString();
      tokenRecord.revokedReason = 'logout';
      sendJson(res, 200, revokeOwnTokenResponseSchema, { ok: true });
      return;
    }

    // Idempotency helper for POST /submissions, POST /attachments, POST /submissions/:id/submit
    const rawBody = bodyRead.raw;
    function checkIdempotency():
      | { replay: true; status: number; payload: unknown }
      | { replay: false; conflict: true }
      | { replay: false; conflict: false; storeKey?: string } {
      if (!idempotencyKey) return { replay: false, conflict: false };
      const storeKey = `${user.id}:${method}:${pathname}:${idempotencyKey}`;
      const existing = idempotencyStore.get(storeKey);
      if (!existing) return { replay: false, conflict: false, storeKey };
      if (existing.bodyRaw !== rawBody) return { replay: false, conflict: true };
      return { replay: true, status: existing.status, payload: existing.payload };
    }

    if (method === 'POST' && pathname === ROUTES.submissions) {
      const idem = checkIdempotency();
      if (idem.replay) {
        sendJson(res, idem.status, submissionResponseSchema, idem.payload);
        return;
      }
      if (idem.conflict) {
        sendError(res, 'idempotency_key_reused', '幂等键已被其他请求参数使用。', { status: 409 });
        return;
      }
      const parsed = createSubmissionSchema.safeParse(bodyRead.value);
      if (!parsed.success) return sendZodValidationError(res, parsed.error);
      const now = new Date().toISOString();
      const id = randomUUID();
      const payload = structuredClone(parsed.data.payload) as Record<string, unknown>;
      const type = parsed.data.payload.type;
      const full = payloadSchemaByType[type].safeParse(payload);
      const detail: SubmissionDetail = {
        id,
        type,
        status: 'draft',
        title: draftTitle(payload),
        creditMode: parsed.data.creditMode,
        targetKey: full.success ? targetKeyOf(full.data) : null,
        pagePath: full.success ? pagePathOf(full.data) : null,
        payload: parsed.data.payload,
        currentRevisionNo: 0,
        lockVersion: 1,
        attachments: [],
        awardedPoints: null,
        gitSyncStatus: 'not_required',
        baseState: null,
        latestReview: null,
        submittedAt: null,
        decidedAt: null,
        createdAt: now,
        updatedAt: now,
        submittedVia: via,
      };
      const courseKey =
        type === 'course_material' && typeof payload.courseKey === 'string'
          ? payload.courseKey
          : undefined;
      const stored: StoredSubmission = { userId: user.id, courseKey, detail };
      submissions.set(id, stored);
      const out = hydrateSubmission(stored);
      if (idem.storeKey) {
        idempotencyStore.set(idem.storeKey, { bodyRaw: bodyRead.raw, status: 201, payload: out });
      }
      sendJson(res, 201, submissionResponseSchema, out);
      return;
    }

    if (method === 'GET' && pathname === ROUTES.submissions) {
      const qParsed = submissionsQuerySchema.safeParse(query);
      if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
      const { status, type, limit, cursor } = qParsed.data;
      const owned = [...submissions.values()]
        .filter((s) => s.userId === user.id)
        .map((s) => hydrateSubmission(s))
        .filter((s) => (!status || s.status === status) && (!type || s.type === type));
      const startIndex = cursor ? Math.max(0, owned.findIndex((s) => s.id === cursor) + 1) : 0;
      const slice = owned
        .slice(startIndex, startIndex + limit)
        .map(({ payload: _p, ...rest }) => rest);
      const nextCursor =
        startIndex + limit < owned.length ? (slice[slice.length - 1]?.id ?? null) : null;
      sendJson(res, 200, submissionsResponseSchema, { items: slice, nextCursor });
      return;
    }

    const subSubmitMatch = /^\/api\/v1\/submissions\/([^/]+)\/submit$/.exec(pathname);
    if (method === 'POST' && subSubmitMatch) {
      const idem = checkIdempotency();
      if (idem.replay) {
        sendJson(res, idem.status, submissionResponseSchema, idem.payload);
        return;
      }
      if (idem.conflict) {
        sendError(res, 'idempotency_key_reused', '幂等键已被其他请求参数使用。', { status: 409 });
        return;
      }
      const id = decodeURIComponent(subSubmitMatch[1]);
      const bParsed = submitSubmissionSchema.safeParse(bodyRead.value);
      if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
      const stored = submissions.get(id);
      if (!stored || stored.userId !== user.id) {
        sendError(res, 'not_found', '未找到该投稿。', { status: 404 });
        return;
      }
      if (!['draft', 'changes_requested'].includes(stored.detail.status)) {
        sendError(res, 'invalid_state', '当前状态不能提交审核。', { status: 409 });
        return;
      }
      if (bParsed.data.lockVersion !== stored.detail.lockVersion) {
        sendError(res, 'version_conflict', '稿件版本已变化，请刷新后重试。', { status: 409 });
        return;
      }
      const rawPayload = stored.detail.payload as Record<string, unknown>;
      if (
        stored.detail.type === 'course_material' &&
        (!Array.isArray(rawPayload.files) || rawPayload.files.length === 0)
      ) {
        sendError(res, 'attachments_required', '课程资料投稿至少需要一个已上传附件。', {
          status: 400,
        });
        return;
      }
      const full = payloadSchemaByType[stored.detail.type].safeParse(rawPayload);
      if (!full.success) return sendZodValidationError(res, full.error);
      const validPayload: SubmissionPayload = full.data;

      if (validPayload.type === 'course_material') {
        const linked = linkedAttachmentsOf(stored.detail.id, true);
        if (linked.length === 0) {
          sendError(res, 'attachments_required', '课程资料投稿至少需要一个已上传附件。', {
            status: 400,
          });
          return;
        }
        const wantedIds = courseMaterialPayloadSchema
          .parse(validPayload)
          .files.map((item) => item.attachmentId);
        if (new Set(wantedIds).size !== wantedIds.length) {
          sendError(res, 'validation_failed', 'files 中包含重复的附件编号。', { status: 400 });
          return;
        }
        const linkedIds = linked.map((a) => a.record.id);
        const allQuarantined = linked.every((a) => a.record.status === 'quarantined');
        const exactSetMatch =
          wantedIds.length === linkedIds.length &&
          wantedIds.every((wanted) => linkedIds.includes(wanted));
        if (!allQuarantined || !exactSetMatch) {
          sendError(
            res,
            'attachments_not_ready',
            '关联附件与 files 列表不一致，或部分附件尚未完成安全扫描。',
            { status: 409 },
          );
          return;
        }
      } else {
        if (linkedAttachmentsOf(stored.detail.id, true).length > 0) {
          sendError(res, 'attachments_not_ready', '非资料投稿不能包含关联附件。', { status: 409 });
          return;
        }
        if (validPayload.type === 'page_revision' || validPayload.type === 'quick_fix') {
          const page = pages.get(validPayload.pagePath);
          if (!page) {
            sendError(res, 'page_not_found', '目标页面不存在。', { status: 404 });
            return;
          }
          if (page.takenDown) {
            sendError(res, 'page_taken_down', '目标页面已下架。', { status: 409 });
            return;
          }
          if (
            validPayload.baseCommit !== page.baseCommit ||
            validPayload.baseSha256 !== page.baseSha256
          ) {
            sendError(res, 'base_mismatch', '页面基础版本不匹配，请重新读取最新源文。', {
              status: 409,
            });
            return;
          }
        }
      }

      const now = new Date().toISOString();
      stored.detail = {
        ...stored.detail,
        status: 'submitted',
        title: titleOf(validPayload),
        targetKey: targetKeyOf(validPayload),
        pagePath: pagePathOf(validPayload),
        payload: validPayload,
        currentRevisionNo: stored.detail.currentRevisionNo + 1,
        lockVersion: stored.detail.lockVersion + 1,
        baseState:
          validPayload.type === 'page_revision' || validPayload.type === 'quick_fix'
            ? 'current'
            : null,
        submittedAt: now,
        updatedAt: now,
        submittedVia: promoteChannel(stored.detail.submittedVia ?? 'web', via),
      };
      const out = hydrateSubmission(stored);
      if (idem.storeKey) {
        idempotencyStore.set(idem.storeKey, { bodyRaw: bodyRead.raw, status: 200, payload: out });
      }
      sendJson(res, 200, submissionResponseSchema, out);
      return;
    }

    const subWithdrawMatch = /^\/api\/v1\/submissions\/([^/]+)\/withdraw$/.exec(pathname);
    if (method === 'POST' && subWithdrawMatch) {
      const id = decodeURIComponent(subWithdrawMatch[1]);
      const bParsed = emptyRequestSchema.safeParse(bodyRead.value);
      if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
      const stored = submissions.get(id);
      if (!stored || stored.userId !== user.id) {
        sendError(res, 'not_found', '未找到该投稿。', { status: 404 });
        return;
      }
      if (['approved', 'rejected', 'withdrawn'].includes(stored.detail.status)) {
        sendError(res, 'invalid_state', '当前状态不能撤回。', { status: 409 });
        return;
      }
      stored.detail = {
        ...stored.detail,
        status: 'withdrawn',
        lockVersion: stored.detail.lockVersion + 1,
        updatedAt: new Date().toISOString(),
      };
      sendJson(res, 200, submissionResponseSchema, hydrateSubmission(stored));
      return;
    }

    const subItemMatch = /^\/api\/v1\/submissions\/([^/]+)$/.exec(pathname);
    if (subItemMatch) {
      const id = decodeURIComponent(subItemMatch[1]);
      const stored = submissions.get(id);
      if (!stored || stored.userId !== user.id) {
        sendError(res, 'not_found', '未找到该投稿。', { status: 404 });
        return;
      }
      if (method === 'GET') {
        const qParsed = emptyQuerySchema.safeParse(query);
        if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
        sendJson(res, 200, submissionResponseSchema, hydrateSubmission(stored));
        return;
      }
      if (method === 'PATCH') {
        const bParsed = updateSubmissionSchema.safeParse(bodyRead.value);
        if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
        if (!['draft', 'changes_requested'].includes(stored.detail.status)) {
          sendError(res, 'invalid_state', '只能修改草稿或被要求修改的投稿。', { status: 409 });
          return;
        }
        if (bParsed.data.lockVersion !== stored.detail.lockVersion) {
          sendError(res, 'version_conflict', '稿件版本已变化。', { status: 409 });
          return;
        }
        const nextPayload = bParsed.data.payload
          ? (structuredClone(bParsed.data.payload) as z.infer<
              typeof createSubmissionSchema
            >['payload'])
          : stored.detail.payload;
        if (nextPayload.type !== stored.detail.type) {
          sendError(res, 'validation_failed', '不能更改投稿类型。', { status: 400 });
          return;
        }
        const full = payloadSchemaByType[stored.detail.type].safeParse(nextPayload);
        if (
          stored.detail.type === 'course_material' &&
          typeof (nextPayload as Record<string, unknown>).courseKey === 'string'
        ) {
          stored.courseKey = (nextPayload as Record<string, unknown>).courseKey as string;
        }
        stored.detail = {
          ...stored.detail,
          creditMode: bParsed.data.creditMode ?? stored.detail.creditMode,
          payload: nextPayload,
          title: draftTitle(nextPayload as Record<string, unknown>),
          targetKey: full.success ? targetKeyOf(full.data) : stored.detail.targetKey,
          pagePath: full.success ? pagePathOf(full.data) : stored.detail.pagePath,
          lockVersion: stored.detail.lockVersion + 1,
          updatedAt: new Date().toISOString(),
          submittedVia: promoteChannel(stored.detail.submittedVia ?? 'web', via),
        };
        sendJson(res, 200, submissionResponseSchema, hydrateSubmission(stored));
        return;
      }
    }

    if (method === 'POST' && pathname === ROUTES.attachments) {
      const idem = checkIdempotency();
      if (idem.replay) {
        sendJson(res, idem.status, createAttachmentResponseSchema, idem.payload);
        return;
      }
      if (idem.conflict) {
        sendError(res, 'idempotency_key_reused', '幂等键已被其他请求参数使用。', { status: 409 });
        return;
      }
      const bParsed = createAttachmentRequestSchema.safeParse(bodyRead.value);
      if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
      const { submissionId, fileName, sizeBytes, mime, sha256 } = bParsed.data;
      const storedSub = submissions.get(submissionId);
      if (!storedSub || storedSub.userId !== user.id) {
        sendError(res, 'not_found', '未找到关联的投稿。', { status: 404 });
        return;
      }
      if (
        storedSub.detail.type !== 'course_material' ||
        !['draft', 'changes_requested'].includes(storedSub.detail.status)
      ) {
        sendError(res, 'invalid_state', '只能向草稿或待修改的课程资料上传附件。', { status: 409 });
        return;
      }
      const ext = uploadExtensionOf(fileName);
      if (!ext || uploadPolicy.types[ext].mime !== mime) {
        sendError(res, 'file_type_not_allowed', '不支持的文件类型。', { status: 400 });
        return;
      }
      if (sizeBytes > uploadPolicy.types[ext].maxBytes) {
        sendError(res, 'file_too_large', '文件大小超出单文件限制。', { status: 413 });
        return;
      }
      const activeLinked = linkedAttachmentsOf(submissionId, false);
      const currentBytes = activeLinked.reduce((sum, item) => sum + item.record.sizeBytes, 0);
      if (
        activeLinked.length + 1 > uploadPolicy.maxFilesPerSubmission ||
        currentBytes + sizeBytes > uploadPolicy.maxBytesPerSubmission
      ) {
        sendError(res, 'attachment_limit', '已达到单次投稿附件数量或容量上限。', { status: 409 });
        return;
      }

      const id = randomUUID();
      const signature = randomUUID().replace(/-/g, '');
      const uploadExpiresAt = Date.now() + 15 * 60 * 1000;
      const outcome = scanOutcomes.shift() ?? { status: 'quarantined', polls: 0 };
      const record: Attachment = {
        id,
        status: 'pending_upload',
        fileName,
        sizeBytes,
        rejectCode: null,
        url: null,
      };
      attachments.set(id, {
        userId: user.id,
        submissionId,
        mime,
        sha256,
        signature,
        uploadExpiresAt,
        scanRemainingPolls: outcome.polls ?? 0,
        scanTargetStatus: outcome.status,
        scanTargetRejectCode: outcome.status === 'rejected' ? outcome.rejectCode : null,
        record,
      });
      storedSub.detail.submittedVia = promoteChannel(storedSub.detail.submittedVia ?? 'web', via);

      const responsePayload = {
        attachment: { ...record },
        upload: {
          method: 'PUT' as const,
          url: `http://127.0.0.1:${storagePort}/scs-quarantine/${encodeURIComponent(id)}?X-Amz-Signature=${signature}&X-Amz-Expires=900`,
          headers: { 'content-type': mime },
          expiresAt: new Date(uploadExpiresAt).toISOString(),
        },
      };
      if (idem.storeKey) {
        idempotencyStore.set(idem.storeKey, {
          bodyRaw: bodyRead.raw,
          status: 201,
          payload: responsePayload,
        });
      }
      sendJson(res, 201, createAttachmentResponseSchema, responsePayload);
      return;
    }

    const attCompleteMatch = /^\/api\/v1\/attachments\/([^/]+)\/complete$/.exec(pathname);
    if (method === 'POST' && attCompleteMatch) {
      const id = decodeURIComponent(attCompleteMatch[1]);
      const bParsed = emptyRequestSchema.safeParse(bodyRead.value);
      if (!bParsed.success) return sendZodValidationError(res, bParsed.error);
      const stored = attachments.get(id);
      if (!stored || stored.userId !== user.id || stored.record.status === 'deleted') {
        sendError(res, 'not_found', '未找到该附件。', { status: 404 });
        return;
      }
      if (stored.record.status === 'expired' || Date.now() >= stored.uploadExpiresAt) {
        stored.record.status = 'expired';
        sendError(res, 'upload_expired', '上传地址已过期，请重新上传。', { status: 410 });
        return;
      }
      if (stored.uploadedBytes === undefined) {
        sendError(res, 'upload_missing', '存储服务未收到上传文件。', { status: 409 });
        return;
      }
      if (stored.uploadedBytes !== stored.record.sizeBytes) {
        sendError(res, 'size_mismatch', '上传文件大小与声明不一致。', { status: 409 });
        return;
      }
      if (stored.uploadedSha256 !== stored.sha256) {
        stored.record.status = 'rejected';
        stored.record.rejectCode = 'hash_mismatch';
      } else if (stored.scanRemainingPolls > 0) {
        stored.record.status = 'scanning';
      } else {
        stored.record.status = stored.scanTargetStatus;
        stored.record.rejectCode = stored.scanTargetRejectCode;
      }
      sendJson(res, 200, attachmentResponseSchema, { attachment: { ...stored.record } });
      return;
    }

    const attItemMatch = /^\/api\/v1\/attachments\/([^/]+)$/.exec(pathname);
    if (attItemMatch) {
      const id = decodeURIComponent(attItemMatch[1]);
      const stored = attachments.get(id);
      if (!stored || stored.userId !== user.id || stored.record.status === 'deleted') {
        sendError(res, 'not_found', '未找到该附件。', { status: 404 });
        return;
      }
      if (method === 'GET') {
        const qParsed = emptyQuerySchema.safeParse(query);
        if (!qParsed.success) return sendZodValidationError(res, qParsed.error);
        if (stored.record.status === 'scanning' || stored.record.status === 'uploaded') {
          if (stored.scanRemainingPolls > 1) {
            stored.scanRemainingPolls -= 1;
            stored.record.status = 'scanning';
          } else {
            stored.scanRemainingPolls = 0;
            stored.record.status = stored.scanTargetStatus;
            stored.record.rejectCode = stored.scanTargetRejectCode;
          }
        }
        sendJson(res, 200, attachmentResponseSchema, { attachment: { ...stored.record } });
        return;
      }
      if (method === 'DELETE') {
        stored.record.status = 'deleted';
        sendJson(res, 200, deleteAttachmentResponseSchema, { ok: true });
        return;
      }
    }

    sendError(res, 'not_found', '未找到请求的接口。', { status: 404 });
  }

  apiServer.listen(0, '127.0.0.1');
  await once(apiServer, 'listening');
  const apiAddr = apiServer.address();
  if (!apiAddr || typeof apiAddr === 'string') {
    throw new Error('Fake API server failed to bind');
  }
  apiPort = apiAddr.port;

  function createTokenRecord(
    input: {
      userId?: string;
      handle?: string;
      displayName?: string;
      kind?: 'device' | 'manual';
      name?: string;
      scopes?: ScopeTuple;
      clientInfo?: ClientInfo | null;
      expiresAt?: string | null;
      suspended?: boolean;
    } = {},
  ): FakeTokenRecord {
    let user: FakeUser;
    if (input.userId && users.has(input.userId)) {
      user = users.get(input.userId)!;
      if (input.suspended !== undefined) user.suspended = input.suspended;
    } else if (!input.userId && !input.handle) {
      user = defaultUser;
      if (input.suspended !== undefined) user.suspended = input.suspended;
    } else {
      const id = input.userId ?? randomUUID();
      user = {
        id,
        handle: input.handle ?? `user-${id.slice(0, 8)}`,
        displayName: input.displayName ?? '测试同学',
        totalPoints: 60,
        semester: '2026-Fall',
        semesterPoints: 20,
        suspended: input.suspended ?? false,
      };
      users.set(id, user);
    }

    const token = generatePat();
    const kind = input.kind ?? 'manual';
    const record: FakeTokenRecord = {
      id: randomUUID(),
      userId: user.id,
      token,
      tokenPrefix: token.slice(0, 12),
      name: input.name ?? (kind === 'device' ? 'scswiki · macOS' : '测试令牌'),
      kind,
      scopes: input.scopes ?? ['contribute:read', 'contribute:write'],
      clientInfo:
        kind === 'device'
          ? (input.clientInfo ?? { name: 'scswiki', version: '0.1.0', os: 'macos' })
          : null,
      expiresAt:
        input.expiresAt !== undefined
          ? input.expiresAt
          : new Date(Date.now() + 90 * 86_400_000).toISOString(),
      revokedAt: null,
      revokedReason: null,
      createdAt: new Date().toISOString(),
    };
    tokens.set(token, record);
    return record;
  }

  function findDeviceFlow(codeOrUserCode: string): FakeDeviceFlow {
    const byDevice = deviceFlowsByCode.get(codeOrUserCode);
    if (byDevice) return byDevice;
    const byUser = deviceFlowsByUserCode.get(normalizeUserCode(codeOrUserCode));
    if (byUser) return byUser;
    throw new Error(`Device flow not found for code: ${codeOrUserCode}`);
  }

  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    storageUrl: `http://127.0.0.1:${storagePort}`,
    apiPort,
    storagePort,
    apiFaults,
    storageFaults,
    get faults() {
      return [...apiFaults, ...storageFaults];
    },
    requests,
    storagePuts,
    courses,
    catalogItems,
    defaultUser,

    setDeviceOptions(next: {
      intervalSeconds?: number;
      expiresInSeconds?: number;
      enforceEarlyPollSlowDown?: boolean;
    }) {
      if (next.intervalSeconds !== undefined) deviceIntervalSeconds = next.intervalSeconds;
      if (next.expiresInSeconds !== undefined) deviceExpiresInSeconds = next.expiresInSeconds;
      if (next.enforceEarlyPollSlowDown !== undefined) {
        enforceEarlyPollSlowDown = next.enforceEarlyPollSlowDown;
      }
    },

    setDegradedSearch(value: boolean) {
      degradedSearch = value;
    },

    issueToken: createTokenRecord,

    getToken(plaintext: string) {
      return tokens.get(plaintext);
    },

    latestDeviceFlow(): FakeDeviceFlow | undefined {
      const all = [...deviceFlowsByCode.values()];
      return all[all.length - 1];
    },

    approveDevice(
      codeOrUserCode: string,
      opts: { scopes?: ScopeTuple; userId?: string } = {},
    ): FakeDeviceFlow {
      const flow = findDeviceFlow(codeOrUserCode);
      flow.status = 'approved';
      flow.userId = opts.userId ?? defaultUser.id;
      flow.grantedScopes = opts.scopes ?? flow.requestedScopes;
      return flow;
    },

    denyDevice(codeOrUserCode: string): FakeDeviceFlow {
      const flow = findDeviceFlow(codeOrUserCode);
      flow.status = 'denied';
      flow.grantedScopes = null;
      return flow;
    },

    expireDevice(codeOrUserCode: string): FakeDeviceFlow {
      const flow = findDeviceFlow(codeOrUserCode);
      flow.status = 'expired';
      return flow;
    },

    enqueueDevicePoll(
      codeOrUserCode: string,
      response: z.infer<typeof devicePollResponseSchema>,
    ): FakeDeviceFlow {
      const flow = findDeviceFlow(codeOrUserCode);
      flow.queuedPolls.push(devicePollResponseSchema.parse(response));
      return flow;
    },

    setPage,
    getPage(path: string) {
      return pages.get(path);
    },

    enqueueFault(rule: FaultRule) {
      faultQueue.push(rule);
    },

    enqueueUploadBehavior(behavior: UploadBehavior) {
      uploadBehaviors.push(behavior);
    },

    pauseNextUpload(
      onFirstChunk?: (info: { attachmentId: string; fileName: string }) => Promise<void> | void,
    ) {
      const started = deferred<{ attachmentId: string; fileName: string }>();
      const gate = deferred<void>();
      uploadBehaviors.push({
        kind: 'pause',
        onFirstChunk,
        notifyStarted: started.resolve,
        waitRelease: gate.promise,
      });
      return {
        started: started.promise,
        release: gate.resolve,
      };
    },

    enqueueScanOutcome(outcome: ScanOutcome) {
      scanOutcomes.push(outcome);
    },

    seedSubmission(input: {
      userId?: string;
      payload: z.infer<typeof createSubmissionSchema>['payload'];
      status?: SubmissionDetail['status'];
      creditMode?: SubmissionDetail['creditMode'];
      submittedVia?: SubmissionChannel;
      awardedPoints?: number | null;
      latestReview?: SubmissionDetail['latestReview'];
    }): SubmissionDetail {
      const now = new Date().toISOString();
      const id = randomUUID();
      const type = input.payload.type;
      const full = payloadSchemaByType[type].safeParse(input.payload);
      const detail: SubmissionDetail = {
        id,
        type,
        status: input.status ?? 'draft',
        title: draftTitle(input.payload as Record<string, unknown>),
        creditMode: input.creditMode ?? 'public',
        targetKey: full.success ? targetKeyOf(full.data) : null,
        pagePath: full.success ? pagePathOf(full.data) : null,
        payload: structuredClone(input.payload),
        currentRevisionNo: input.status && input.status !== 'draft' ? 1 : 0,
        lockVersion: 1,
        attachments: [],
        awardedPoints: input.awardedPoints ?? null,
        gitSyncStatus: 'not_required',
        baseState: null,
        latestReview: input.latestReview ?? null,
        submittedAt: input.status && input.status !== 'draft' ? now : null,
        decidedAt: null,
        createdAt: now,
        updatedAt: now,
        submittedVia: input.submittedVia ?? 'web',
      };
      const stored: StoredSubmission = {
        userId: input.userId ?? defaultUser.id,
        courseKey:
          type === 'course_material' &&
          typeof (input.payload as Record<string, unknown>).courseKey === 'string'
            ? ((input.payload as Record<string, unknown>).courseKey as string)
            : undefined,
        detail,
      };
      submissions.set(id, stored);
      return hydrateSubmission(stored);
    },

    updateSubmissionState(
      id: string,
      patch: Partial<
        Pick<
          SubmissionDetail,
          'status' | 'awardedPoints' | 'latestReview' | 'submittedVia' | 'lockVersion'
        >
      >,
    ): SubmissionDetail {
      const stored = submissions.get(id);
      if (!stored) throw new Error(`Submission not found: ${id}`);
      stored.detail = {
        ...stored.detail,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      return hydrateSubmission(stored);
    },

    seedAttachment(input: {
      submissionId: string;
      userId?: string;
      fileName: string;
      sizeBytes: number;
      mime?: string;
      status?: Attachment['status'];
      rejectCode?: AttachmentRejectCode | null;
      pollsBeforeTerminal?: number;
      targetStatus?: 'quarantined' | 'rejected' | 'expired';
    }): Attachment {
      const id = randomUUID();
      const ext = uploadExtensionOf(input.fileName);
      const mime = input.mime ?? (ext ? uploadPolicy.types[ext].mime : 'application/pdf');
      const record: Attachment = attachmentResponseSchema.parse({
        attachment: {
          id,
          status: input.status ?? 'quarantined',
          fileName: input.fileName,
          sizeBytes: input.sizeBytes,
          rejectCode: input.rejectCode ?? null,
          url: null,
        },
      }).attachment;
      attachments.set(id, {
        userId: input.userId ?? defaultUser.id,
        submissionId: input.submissionId,
        mime,
        sha256: sha256Hex(id),
        signature: randomUUID().replace(/-/g, ''),
        uploadExpiresAt: Date.now() + 900_000,
        uploadedBytes: input.sizeBytes,
        uploadedSha256: sha256Hex(id),
        scanRemainingPolls: input.pollsBeforeTerminal ?? 0,
        scanTargetStatus: input.targetStatus ?? 'quarantined',
        scanTargetRejectCode: input.rejectCode ?? null,
        record,
      });
      return record;
    },

    clearFaults() {
      apiFaults.length = 0;
      storageFaults.length = 0;
    },

    getSubmission(id: string): SubmissionDetail | undefined {
      const stored = submissions.get(id);
      return stored ? hydrateSubmission(stored) : undefined;
    },

    getAttachment(id: string): Attachment | undefined {
      const stored = attachments.get(id);
      return stored ? { ...stored.record } : undefined;
    },

    async close() {
      const closeHttp = async (srv: ReturnType<typeof createServer>) => {
        if (!srv.listening) return;
        const closed = once(srv, 'close');
        srv.close();
        srv.closeAllConnections();
        await closed;
      };
      await Promise.all([closeHttp(apiServer), closeHttp(storageServer)]);
    },
  };
}

export type FakeApi = Awaited<ReturnType<typeof startFakeApi>>;

export function samplePdf(label = 'notes'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${label}\n%%EOF\n`, 'utf8');
}

export function sampleZip(payloadText = 'hello zip'): Buffer {
  const data = Buffer.from(payloadText, 'utf8');
  const name = Buffer.from('note.txt', 'utf8');
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  return Buffer.concat([local, data]);
}

export function samplePng(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('IHDR-minimal-png-fixture', 'utf8'),
  ]);
}

export function sampleJpg(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0minimal-jpeg', 'utf8'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

export function sampleWebp(): Buffer {
  const body = Buffer.from('VP8 \x04\x00\x00\x00data', 'binary');
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}
