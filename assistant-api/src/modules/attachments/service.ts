import { randomUUID } from 'node:crypto';
import {
  uploadExtensionOf,
  uploadPolicy,
  uploadTypes,
  type createAttachmentRequestSchema,
} from '@scswiki/shared';
import type { z } from 'zod';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import type { Origin } from '../../http/guards';
import { fail } from '../../http/errors';
import { audit, job, iso } from '../../content/actions';
import { attachment, file, files, duplicate, type FileRow } from './repo';

export async function storage<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch {
    fail('storage_unavailable');
  }
}
export async function editable(tx: Sql, id: string | null, user: string) {
  if (!id) fail('invalid_state');
  const [sub] = await tx.query<{ type: string; status: string; course: string }>(
    `SELECT type,status,payload->>'courseKey' course FROM submissions WHERE id=$1 AND author_user_id=$2 FOR UPDATE`,
    [id, user],
  );
  if (!sub) fail('not_found');
  if (sub.type !== 'course_material' || !['draft', 'changes_requested'].includes(sub.status))
    fail('invalid_state');
  return sub;
}

export async function prepareUpload(
  ctx: Context,
  input: z.infer<typeof createAttachmentRequestSchema>,
  user: string,
  source: Origin,
) {
  const { fileName, submissionId, sizeBytes, mime, sha256 } = input;
  const ext = uploadExtensionOf(fileName);
  if (!ext || /[\\/\x00-\x1f\x7f]/.test(fileName) || mime.toLowerCase() !== uploadTypes[ext].mime)
    fail('file_type_not_allowed');
  if (sizeBytes > uploadTypes[ext].maxBytes) fail('file_too_large');
  await editable(ctx.db, submissionId, user);
  const id = randomUUID();
  const now = new Date();
  const key =
    'quarantine/' +
    now.toISOString().slice(0, 7).replace('-', '/') +
    '/' +
    id +
    '/' +
    sha256 +
    '.' +
    ext;
  const expiresAt = iso(new Date(now.getTime() + 900000));
  const url = await storage(() => ctx.storage.presignPut(key, sizeBytes, mime));
  return async (tx: Sql) => {
    await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
    const sub = await editable(tx, submissionId, user);
    const existing = await files(tx, submissionId, true);
    const { maxBytesPerSubmission, maxFilesPerSubmission, maxPresignsPerDay, maxBytesPerDay } =
      uploadPolicy;
    if (
      existing.length >= maxFilesPerSubmission ||
      existing.reduce((n, a) => n + Number(a.size_bytes), sizeBytes) > maxBytesPerSubmission
    )
      fail('attachment_limit');
    const [day] = await tx.query<{ count: string; bytes: string }>(
      `SELECT count(*),COALESCE(sum(size_bytes),0) bytes FROM attachments WHERE uploader_user_id=$1 AND created_at>now()-interval '1 day'`,
      [user],
    );
    if (Number(day.count) >= maxPresignsPerDay || Number(day.bytes) + sizeBytes > maxBytesPerDay)
      fail('upload_quota_exceeded');
    if (sub.course) await duplicate(tx, sub.course, sha256);
    const position = Array.from({ length: maxFilesPerSubmission }, (_, i) => i).find(
      (i) => !existing.some((a) => a.position === i),
    );
    const [row] = await tx.query<FileRow>(
      `INSERT INTO attachments(id,uploader_user_id,original_name,extension,declared_mime,size_bytes,sha256,quarantine_key,upload_expires_at,course_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [id, user, fileName, ext, mime, sizeBytes, sha256, key, expiresAt, sub.course],
    );
    await tx.query(
      'INSERT INTO submission_attachments(submission_id,attachment_id,position) VALUES($1,$2,$3)',
      [submissionId, id, position],
    );
    await audit(tx, user, 'attachment.create', 'attachment', id, { status: row.status, ...source });
    return {
      attachment: attachment(ctx, row),
      upload: { method: 'PUT', url, headers: { 'content-type': mime }, expiresAt },
    };
  };
}

export async function complete(ctx: Context, id: string, user: string, source: Origin) {
  const a = await file(ctx.db, id);
  if (a.uploader_user_id !== user) fail('not_found');
  if (
    a.status === 'expired' ||
    (a.status === 'pending_upload' && new Date(a.upload_expires_at).getTime() <= Date.now())
  )
    fail('upload_expired');
  if (a.status !== 'pending_upload') return attachment(ctx, a);
  const head = await storage(() => ctx.storage.head(a.quarantine_key!));
  if (!head) fail('upload_missing');
  if (head.size !== Number(a.size_bytes)) fail('size_mismatch');
  return ctx.db.tx(async (tx) => {
    const current = await file(tx, id, true);
    if (current.status !== 'pending_upload') return attachment(ctx, current);
    const [row] = await tx.query<FileRow>(
      `UPDATE attachments SET status='uploaded',uploaded_at=now(),updated_at=now()
       WHERE id=$1 AND status='pending_upload' AND upload_expires_at>now() RETURNING *`,
      [id],
    );
    if (!row) fail('upload_expired');
    await job(tx, 'attachment.scan', { attachmentId: id });
    await audit(tx, user, 'attachment.uploaded', 'attachment', id, {
      status: row.status,
      ...source,
    });
    return attachment(ctx, row);
  });
}
