import { MATERIAL_CDN_ORIGIN, type Attachment, type UploadExtension } from '@scswiki/shared';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { audit, job } from '../../content/actions';
import type { Origin } from '../../http/guards';
import { fail } from '../../http/errors';

export type FileRow = {
  id: string;
  status: Attachment['status'];
  original_name: string;
  extension: UploadExtension;
  declared_mime: string;
  detected_mime: string | null;
  size_bytes: string | number;
  sha256: string;
  sha256_verified_at: Date | null;
  source_etag: string | null;
  quarantine_key: string | null;
  public_key: string | null;
  scan_result: Record<string, unknown> | null;
  reject_code: Attachment['rejectCode'];
  uploader_user_id: string | null;
  upload_expires_at: Date;
  submission_id: string | null;
  position: number;
};
export async function file(tx: Sql, id: string, lock = false) {
  const [row] = await tx.query<FileRow>(
    `SELECT a.*,sa.submission_id,sa.position FROM attachments a LEFT JOIN submission_attachments sa ON sa.attachment_id=a.id WHERE a.id=$1 ${lock ? 'FOR UPDATE OF a' : ''}`,
    [id],
  );
  if (!row) fail('not_found');
  return row;
}
export async function files(tx: Sql, id: string, lock = false) {
  const rows = await tx.query<FileRow>(
    `SELECT a.*,sa.submission_id,sa.position FROM attachments a JOIN submission_attachments sa ON sa.attachment_id=a.id WHERE sa.submission_id=$1 ORDER BY a.id ${lock ? 'FOR UPDATE OF a' : ''}`,
    [id],
  );
  return rows.sort((a, b) => a.position - b.position);
}
export function attachment(ctx: Context, a: FileRow): Attachment {
  const origin = ctx.env.storagePublicBaseUrl ?? MATERIAL_CDN_ORIGIN;
  return {
    id: a.id,
    status: a.status,
    fileName: a.original_name,
    sizeBytes: Number(a.size_bytes),
    rejectCode: a.reject_code,
    url: a.status === 'public' ? origin.replace(/\/$/, '') + '/' + a.public_key : null,
  };
}
export async function discard(
  tx: Sql,
  a: FileRow,
  status: 'deleted' | 'rejected' | 'expired',
  actor: string | null,
  code?: Attachment['rejectCode'],
  source?: Origin,
) {
  const changed = await tx.query(
    `UPDATE attachments SET status=$2::attachment_status,updated_at=now(),deleted_at=CASE WHEN $2::attachment_status='deleted' THEN now() END,reject_code=$4 WHERE id=$1 AND status=$3 RETURNING id`,
    [a.id, status, a.status, code ?? null],
  );
  if (!changed.length) fail('invalid_state');
  await tx.query('DELETE FROM submission_attachments WHERE attachment_id=$1', [a.id]);
  await job(tx, 'attachment.delete_object', { attachmentId: a.id });
  await audit(tx, actor, 'attachment.' + status, 'attachment', a.id, { status, code, ...source });
}
export async function duplicate(tx: Sql, course: string, sha: string) {
  if (
    (
      await tx.query(
        `SELECT 1 FROM attachments WHERE course_key=$1 AND sha256=$2 AND status IN ('promoting','public') LIMIT 1`,
        [course, sha],
      )
    ).length
  )
    fail('duplicate_file');
}
