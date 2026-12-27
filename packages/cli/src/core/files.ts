import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  uploadExtensionOf,
  uploadPolicy,
  type createAttachmentResponseSchema,
  type UploadExtension,
} from '@scswiki/shared';
import type { z } from 'zod';
import { CliError, type Api } from './api';
import { isLoopback } from './config';

type SignedUpload = z.infer<typeof createAttachmentResponseSchema>['upload'];

export type LocalFile = {
  handle: FileHandle;
  mtime: bigint;
  info: { fileName: string; sizeBytes: number; mime: string; sha256: string };
  text?: string;
};

function segments(root: string, file: string) {
  const path = relative(root, file);
  const parts = path.split(sep);
  return path && !isAbsolute(path) && parts[0] !== '..' ? parts : null;
}
const hidden = (parts: string[] | null) => Boolean(parts?.some((part) => part.startsWith('.')));

async function allowedPath(path: string, allowDirs: string[]) {
  const file = await realpath(path);
  const home = homedir();
  const roots = allowDirs.length
    ? allowDirs
    : [process.cwd(), ...['Desktop', 'Documents', 'Downloads'].map((dir) => join(home, dir))];
  for (const dir of roots) {
    const root = await realpath(dir).catch(() => null);
    if (!root) continue;
    // Resolve before checking HOME and filesystem roots, including drive roots on Windows.
    if (
      !allowDirs.length &&
      (root === parse(root).root || root === (await realpath(home).catch(() => home)))
    )
      continue;
    // The real path decides. The path as written may reach the root through a symlink, but
    // must not pass through a hidden entry below it.
    const real = segments(root, file);
    if (
      real &&
      ![real, ...[resolve(dir), root].map((r) => segments(r, resolve(path)))].some(hidden)
    )
      return file;
  }
  throw new CliError(
    'path_not_allowed',
    '文件必须在允许的目录内，且不能位于隐藏路径。请检查 --allow-dir。',
  );
}

function changed() {
  return new CliError('file_changed', '文件大小或修改时间已变化，请重新选择文件。');
}

export async function checkUnchanged(file: LocalFile) {
  const current = await file.handle.stat({ bigint: true });
  if (current.size !== BigInt(file.info.sizeBytes) || current.mtimeNs !== file.mtime)
    throw changed();
}

// Explicit positions let a renewed upload start at byte 0 on the original descriptor.
// Bound all reads to the initial size, even when another process appends to the file.
async function* chunks(handle: FileHandle, size: number, signal: AbortSignal) {
  let position = 0;
  while (position < size) {
    signal.throwIfAborted();
    const buffer = Buffer.allocUnsafe(Math.min(size - position, 128 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (!bytesRead) throw changed();
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

function headerMatches(ext: UploadExtension, bytes: Buffer) {
  const hex = bytes.subarray(0, 12).toString('hex');
  switch (ext) {
    case 'pdf':
      return hex.startsWith('255044462d');
    case 'png':
      return hex.startsWith('89504e470d0a1a0a');
    case 'jpg':
      return hex.startsWith('ffd8ff');
    case 'webp':
      return /^52494646[0-9a-f]{8}57454250$/.test(hex);
    default:
      return hex.startsWith('504b0304');
  }
}

function checkedText(bytes: Buffer) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new CliError('invalid_utf8', '文本文件必须使用 UTF-8 编码。');
  }
  if (text.includes('\0')) throw new CliError('type_mismatch', '文本文件不能包含空字节。');
  if (
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----|scs_pat_|github_pat_|gh[pousr]_|glpat-|(?:AKIA|ASIA)[A-Z0-9]{12,}|xox[baprs]-|sk-(?:proj-)?[a-z0-9_-]{8,}|[rs]k_(?:live|test)_|npm_|hf_[a-z0-9]{8,}|AIza[a-z0-9_-]{12,}|ya29\.[a-z0-9_-]{12,}/i.test(
      text,
    )
  ) {
    throw new CliError('sensitive_content', '文本中可能含有私钥或访问令牌，请移除后重试。');
  }
  return text;
}

export async function openFile(
  path: string,
  signal: AbortSignal,
  allowDirs?: string[],
  body = false,
): Promise<LocalFile> {
  signal.throwIfAborted();
  const fileName = basename(path);
  const ext = uploadExtensionOf(fileName);
  if (
    !ext ||
    (body && ext !== 'md') ||
    fileName.length > 200 ||
    /[\\/\x00-\x1f\x7f]/.test(fileName)
  ) {
    throw new CliError(
      'file_type_not_allowed',
      body ? '正文文件必须是 .md 文件。' : '不支持该文件类型或文件名。',
    );
  }
  const { mime, maxBytes } = uploadPolicy.types[ext];
  const limit = body && allowDirs ? 1024 * 1024 : maxBytes;
  let handle: FileHandle | undefined;
  try {
    const target = allowDirs ? await allowedPath(path, allowDirs) : await realpath(path);
    const flags =
      constants.O_RDONLY |
      (process.platform === 'win32' ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW);
    handle = await open(target, flags);
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || !info.size) throw new CliError('invalid_file', '请选择非空的普通文件。');
    if (info.size > limit)
      throw new CliError('file_too_large', `文件不能超过 ${limit / 1024 / 1024} MiB。`);
    if (allowDirs) {
      // A parent directory could have been swapped after realpath and before open.
      const current = await stat(target, { bigint: true });
      if (
        current.ino !== info.ino ||
        current.dev !== info.dev ||
        (await realpath(target)) !== target
      )
        throw changed();
    }
    const sizeBytes = Number(info.size);
    const hash = createHash('sha256');
    const text = ext === 'txt' || ext === 'md' ? ([] as Buffer[]) : undefined;
    let first = true;
    for await (const bytes of chunks(handle, sizeBytes, signal)) {
      if (text) text.push(bytes);
      else if (first && !headerMatches(ext, bytes))
        throw new CliError('type_mismatch', '文件内容与扩展名不符。');
      first = false;
      hash.update(bytes);
    }
    const file = {
      handle,
      mtime: info.mtimeNs,
      info: { fileName, sizeBytes, mime, sha256: hash.digest('hex') },
      text: text && checkedText(Buffer.concat(text)),
    };
    await checkUnchanged(file);
    signal.throwIfAborted();
    return file;
  } catch (error) {
    await handle?.close();
    signal.throwIfAborted();
    if (error instanceof CliError) throw error;
    throw new CliError('file_unreadable', '无法读取文件，请检查文件路径及权限。');
  }
}

export async function readBody(
  path: string,
  allowDirs?: string[],
  signal = new AbortController().signal,
) {
  const file = await openFile(path, signal, allowDirs, true);
  try {
    return file.text!;
  } finally {
    await file.handle.close();
  }
}

// The signed URL is valid for 15 minutes. A connection that makes no progress is given up earlier.
const uploadLimits = { totalMs: 15 * 60_000, idleMs: 120_000 };

// The storage request never inherits API headers. In particular, fetch can switch a
// Readable to chunked encoding, invalidating a signature over Content-Length.
export async function putFile(
  api: Api,
  file: LocalFile,
  upload: SignedUpload,
  limits = uploadLimits,
) {
  const url = new URL(upload.url);
  const localHttp = url.protocol === 'http:' && isLoopback(url) && isLoopback(new URL(api.origin));
  if (url.username || url.password || (!localHttp && url.protocol !== 'https:')) {
    throw new CliError('unsafe_upload', '上传地址无效，请检查存储服务。', 1);
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(upload.headers)) {
    if (/^(?:(?:proxy-)?authorization|cookie2?|transfer-encoding)$/i.test(key)) {
      throw new CliError('unsafe_upload', '上传请求含有禁止的请求头。', 1);
    }
    if (key.toLowerCase() !== 'content-length') headers[key] = value;
  }
  headers['Content-Length'] = String(file.info.sizeBytes);
  api.signal.throwIfAborted();
  await checkUnchanged(file);
  const deadline = AbortSignal.timeout(limits.totalMs);
  const signal = AbortSignal.any([api.signal, deadline]);
  try {
    const request = (localHttp ? http : https)(url, { method: 'PUT', headers, signal });
    request.setTimeout(limits.idleMs, () => request.destroy(new Error('Upload stalled')));
    const response = once(request, 'response').then(([res]) => {
      res.resume();
      return res.statusCode as number;
    });
    const [status] = await Promise.all([
      response,
      pipeline(chunks(file.handle, file.info.sizeBytes, signal), request, { signal }),
    ]);
    if (status === 410) throw new CliError('upload_expired', '上传地址已过期。', 5);
    if (status < 200 || status >= 300)
      throw new CliError('storage_unavailable', `文件上传失败（HTTP ${status}）。`, 1);
  } catch (error) {
    api.signal.throwIfAborted();
    if (error instanceof CliError) throw error;
    if (deadline.aborted)
      throw new CliError('upload_expired', '上传未能在 15 分钟的有效期内完成。', 5);
    throw new CliError('network_error', '无法上传文件，请检查网络。', 6);
  } finally {
    await checkUnchanged(file);
  }
}

// A temporary id lets the normal payload schema check file metadata. It is never
// sent to the API. Each entry is replaced by the id returned by POST /attachments.
export function localPaths(api: Api, payload: Record<string, unknown>) {
  const paths = new Map<number, string>();
  if (!Array.isArray(payload.files)) return { paths, payload };
  const files = payload.files.map((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object' || !('path' in entry)) return entry;
    const { path, ...rest } = entry;
    if (
      api.client !== 'cli' ||
      payload.type !== 'course_material' ||
      'attachmentId' in rest ||
      typeof path !== 'string' ||
      !path
    ) {
      throw new CliError('validation_failed', '仅命令行课程资料可用 path 代替 attachmentId。');
    }
    paths.set(index, path);
    return { ...rest, attachmentId: randomUUID() };
  });
  return { paths, payload: { ...payload, files } };
}
