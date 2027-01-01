import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Context } from '../context';
import { audit } from '../content/actions';
import { logEvent } from '../lib/logger';
import { discard, file } from '../modules/attachments/repo';
import { checkFile, ScanError } from './archive-check';
import { runAntivirusScan, type AvScanRuntimeDeps } from './virustotal';

async function inspect(ctx: Context, id: string, avDeps?: AvScanRuntimeDeps) {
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
    const avOutcome = await runAntivirusScan(
      name,
      {
        sha256: a.sha256,
        sizeBytes: Number(a.size_bytes),
        fileName: a.original_name,
      },
      ctx.env,
      avDeps,
    );
    if (
      avOutcome.av === 'rate_limited' ||
      avOutcome.av === 'scan_timeout' ||
      avOutcome.av === 'scan_error'
    ) {
      logEvent('attachment.av_degraded');
    }
    const scanResult = {
      detectedMime,
      entries,
      inflatedBytes,
      sha256Verified: true,
      ...avOutcome,
    };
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
export function scan(ctx: Context, attachmentId: string, avDeps?: AvScanRuntimeDeps) {
  const current = previous.then(() => inspect(ctx, attachmentId, avDeps));
  previous = current.catch(() => {});
  return current;
}
