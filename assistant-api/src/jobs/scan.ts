import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Context } from '../context';
import { discard, file } from '../modules/attachments/repo';
import { audit } from '../content/actions';
import { checkFile, ScanError } from './archive-check';

async function antivirus(path: string, server?: string) {
  if (!server) return 'not_configured';
  const [host, port = '3310'] = server.split(':');
  const socket = createConnection({ host, port: Number(port) });
  socket.setTimeout(30000, () => socket.destroy(new Error('Antivirus timeout')));
  try {
    await once(socket, 'connect');
    const result = new Promise<string>((resolve, reject) => {
      let value = '';
      socket.on('data', (data: Buffer) => {
        value += data.toString();
        if (value.length > 1024) reject(new Error('Invalid antivirus response'));
        else if (value.includes('\0')) resolve(value.split('\0')[0]);
      });
      socket.once('error', reject);
      socket.once('close', () => reject(new Error('Antivirus disconnected')));
    });
    await Promise.all([
      result,
      (async () => {
        socket.write('zINSTREAM\0');
        for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length);
          socket.write(size);
          if (!socket.write(chunk)) await once(socket, 'drain');
        }
        socket.write(Buffer.alloc(4));
      })(),
    ]);
    const line = await result;
    if (line.endsWith(' FOUND')) throw new ScanError('malware');
    if (!line.endsWith(' OK')) throw new Error('Antivirus unavailable');
    return 'clean';
  } finally {
    socket.destroy();
  }
}

async function inspect(ctx: Context, id: string) {
  const a = await file(ctx.db, id);
  if (!['uploaded', 'scanning'].includes(a.status) || !a.quarantine_key) return;
  const path = await mkdtemp(join(tmpdir(), 'scs-scan-'));
  const name = join(path, 'object');
  try {
    if (a.status === 'scanning') await reset(ctx, id);
    const { stream, etag } = await ctx.storage.get(a.quarantine_key);
    const acquired = await ctx.db.tx(async (tx) => {
      const rows = await tx.query(
        `UPDATE attachments SET status='scanning',source_etag=$2,updated_at=now() WHERE id=$1 AND status='uploaded' RETURNING id`,
        [id, etag],
      );
      if (rows.length) await audit(tx, null, 'attachment.scanning', 'attachment', id);
      return rows.length > 0;
    });
    if (!acquired) {
      stream.destroy();
      return;
    }
    const hash = createHash('sha256');
    let bytes = 0;
    await pipeline(
      stream,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > Number(a.size_bytes)) throw new ScanError('hash_mismatch');
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(name, { flags: 'wx', mode: 0o600 }),
    );
    if (bytes !== Number(a.size_bytes) || hash.digest('hex') !== a.sha256)
      throw new ScanError('hash_mismatch');
    const { entries, inflatedBytes, detectedMime } = await checkFile(name, a.extension);
    const av = await antivirus(name, ctx.env.clamavHost);
    const scanResult = { detectedMime, entries, inflatedBytes, av, sha256Verified: true };
    await ctx.db.tx(async (tx) => {
      const rows = await tx.query(
        `UPDATE attachments SET status='quarantined',detected_mime=$2,scan_result=$3,sha256_verified_at=now(),updated_at=now() WHERE id=$1 AND status='scanning' AND source_etag=$4 RETURNING id`,
        [id, detectedMime, JSON.stringify(scanResult), etag],
      );
      if (rows.length)
        await audit(tx, null, 'attachment.quarantined', 'attachment', id, scanResult);
    });
  } catch (error) {
    if (error instanceof ScanError) {
      await ctx.db.tx(async (tx) => {
        const current = await file(tx, id, true);
        if (current.status === 'scanning') await discard(tx, current, 'rejected', null, error.code);
      });
    } else {
      await reset(ctx, id);
      throw error;
    }
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}
async function reset(ctx: Context, id: string) {
  await ctx.db.tx(async (tx) => {
    const rows = await tx.query(
      `UPDATE attachments SET status='uploaded',source_etag=NULL,updated_at=now() WHERE id=$1 AND status='scanning' RETURNING id`,
      [id],
    );
    if (rows.length) await audit(tx, null, 'attachment.scan_retry', 'attachment', id);
  });
}
let previous: Promise<void> = Promise.resolve();
export function scan(ctx: Context, attachmentId: string) {
  const current = previous.then(() => inspect(ctx, attachmentId));
  previous = current.catch(() => {});
  return current;
}
