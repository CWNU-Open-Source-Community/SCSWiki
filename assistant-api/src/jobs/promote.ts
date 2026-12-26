import { basename } from 'node:path';
import type { Context } from '../context';
import { audit, job } from '../content/actions';
import { file, discard } from '../modules/attachments/repo';
import { changed, linkPublicFiles } from '../knowledge/patch-store';

export async function deleteObject(ctx: Context, id: string) {
  const a = await ctx.db.tx(async (tx) => {
    const current = await file(tx, id, true);
    if (current.status === 'quarantined') {
      const rows = await tx.query(
        `SELECT 1 FROM submissions WHERE id=$1 AND status='rejected' AND decided_at<=now()-interval '7 days'`,
        [current.submission_id],
      );
      if (rows.length) await discard(tx, current, 'deleted', null);
    }
    return file(tx, id);
  });
  if (!['public', 'deleted', 'rejected', 'expired'].includes(a.status)) return;
  if (a.quarantine_key) await ctx.storage.delete(a.quarantine_key);
  if (a.status === 'deleted' && a.public_key) {
    const used = await ctx.db.query(
      `SELECT 1 FROM attachments WHERE public_key=$1 AND status IN ('promoting','public')`,
      [a.public_key],
    );
    if (!used.length) await ctx.storage.delete(a.public_key);
  }
}

export async function promote(ctx: Context, id: string) {
  const a = await file(ctx.db, id);
  if (a.status === 'public') return deleteObject(ctx, id);
  if (
    a.status !== 'promoting' ||
    !a.public_key ||
    !a.quarantine_key ||
    !a.source_etag ||
    !a.detected_mime
  )
    return;
  const head = await ctx.storage.head(a.quarantine_key);
  if (!head || head.etag !== a.source_etag) {
    await audit(ctx.db, null, 'attachment.etag_mismatch', 'attachment', id);
    throw new Error('Scanned object changed');
  }
  try {
    await ctx.storage.copy(
      a.quarantine_key,
      a.public_key,
      a.source_etag,
      a.detected_mime,
      basename(a.public_key),
    );
  } catch (error) {
    await audit(ctx.db, null, 'attachment.copy_failed', 'attachment', id);
    throw error;
  }
  const copied = await ctx.storage.head(a.public_key);
  if (copied?.size !== Number(a.size_bytes)) throw new Error('Promoted object size mismatch');
  const promoted = await ctx.db.tx(async (tx) => {
    const rows = await tx.query(
      `UPDATE attachments SET status='public',published_at=now(),updated_at=now() WHERE id=$1 AND status='promoting' RETURNING id`,
      [id],
    );
    if (!rows.length) return false;
    await audit(tx, null, 'attachment.public', 'attachment', id);
    if (a.submission_id) await linkPublicFiles(tx, a.submission_id);
    await job(tx, 'attachment.delete_object', { attachmentId: id }, ':quarantine');
    return true;
  });
  await deleteObject(ctx, id);
  if (promoted) await changed(ctx);
}
