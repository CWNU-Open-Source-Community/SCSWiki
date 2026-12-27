import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MATERIAL_CDN_ORIGIN } from '@scswiki/shared';
import type { testDatabase } from '../fixtures/database';

type ObjectInfo = { path: string; size: number; etag: string };
type Upload = { id: string; size: number; mime: string };

// The API signs URLs with its normal S3 client. The worker reads the very bytes
// received over HTTP, using its own signed S3 requests, not the student's token.
export async function startStorage(dir: string, db: Awaited<ReturnType<typeof testDatabase>>) {
  const objects = new Map<string, ObjectInfo>();
  const puts: Upload[] = [];
  const faults: string[] = [];
  let next: 'stall' | 'expire' | undefined;
  let stalledId: string | undefined;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const path = url.pathname;
    const headers = req.headers;
    function reject(reason: string) {
      faults.push(reason);
      res.writeHead(400).end();
    }
    if (headers.cookie !== undefined) return reject('意外收到 Cookie');
    if (req.method === 'PUT' && path.startsWith('/scs-quarantine/')) {
      if (headers.authorization !== undefined) return reject('上传请求携带了身份凭证');
      if (headers['transfer-encoding'] !== undefined) return reject('上传请求使用分块传输');
      const [expected] = await db.query<Upload>(
        `SELECT id, size_bytes::int AS size, declared_mime AS mime FROM attachments
          WHERE quarantine_key=$1 AND status='pending_upload'`,
        [path.slice('/scs-quarantine/'.length)],
      );
      if (!expected || !url.searchParams.has('X-Amz-Signature')) return reject('上传地址无效');
      if (headers['content-length'] !== String(expected.size)) return reject('上传长度与声明不符');
      if (headers['content-type'] !== expected.mime) return reject('上传类型与声明不符');
      const mode = next;
      next = undefined;
      if (mode === 'stall') {
        req.on('error', () => {});
        req.once('data', () => {
          req.pause();
          stalledId = expected.id;
        });
        return;
      }

      const file = join(dir, randomUUID());
      await pipeline(req, createWriteStream(file, { flags: 'wx' }));
      if ((await stat(file)).size !== expected.size) return reject('上传内容不完整');
      const etag = '"' + randomUUID() + '"';
      objects.set(path, { path: file, size: expected.size, etag });
      puts.push(expected);
      if (mode === 'expire') {
        // Make the real complete endpoint answer upload_expired, without waiting 15 min.
        await db.query(
          "UPDATE attachments SET upload_expires_at=now()-interval '1 second' WHERE id=$1",
          [expected.id],
        );
      }
      res.writeHead(200, { etag }).end();
      return;
    }
    if (!headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) return reject('非预期的存储请求');
    if (req.method === 'DELETE') {
      objects.delete(path);
      return res.writeHead(204).end();
    }
    if (req.method === 'PUT' && path.startsWith('/scs-public/')) {
      const source = decodeURIComponent(String(headers['x-amz-copy-source']));
      const obj = objects.get('/' + source.replace(/^\//, ''));
      if (!obj || obj.etag !== headers['x-amz-copy-source-if-match']) return reject('复制来源无效');
      objects.set(path, obj);
      res.setHeader('content-type', 'application/xml');
      return res.end(`<CopyObjectResult><ETag>${obj.etag}</ETag></CopyObjectResult>`);
    }
    const obj = objects.get(path);
    if (!obj) return res.writeHead(404).end();
    res.setHeader('etag', obj.etag);
    res.setHeader('content-length', obj.size);
    if (req.method === 'HEAD') return res.end();
    if (req.method === 'GET') return pipeline(createReadStream(obj.path), res);
    return reject('不支持的存储操作');
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      faults.push(error.message);
      res.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('存储服务未监听');
  return {
    env: {
      SCS_STORAGE_ENDPOINT: `http://127.0.0.1:${address.port}`,
      SCS_STORAGE_FORCE_PATH_STYLE: 'true',
      SCS_STORAGE_PUBLIC_BASE_URL: MATERIAL_CDN_ORIGIN,
      SCS_STORAGE_PUBLIC_BUCKET: 'scs-public',
      SCS_STORAGE_QUARANTINE_BUCKET: 'scs-quarantine',
      SCS_STORAGE_ACCESS_KEY_ID: 'test',
      SCS_STORAGE_SECRET_ACCESS_KEY: randomUUID(),
    },
    faults,
    puts,
    get stalledId() {
      return stalledId;
    },
    stallNext() {
      next = 'stall';
      stalledId = undefined;
    },
    expireNext() {
      next = 'expire';
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
