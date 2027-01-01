import { randomUUID } from 'node:crypto';
import {
  pagePathOf,
  payloadSchemaByType,
  targetKeyOf,
  titleOf,
  type SubmissionDetail,
  type SubmissionPayload,
} from '@scswiki/shared';
import { courseMaterials } from '../../../../docs/.vitepress/materials';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import type { Origin } from '../../http/guards';
import { fail } from '../../http/errors';
import { audit, job } from '../../content/actions';
import { checkSubmission } from '../../content/page-source';
import { sha256 } from '../../lib/hmac';
import { submission, version, detail, type Sub } from './repo';
import { files, type FileRow } from '../attachments/repo';

export function draftFields(value: SubmissionDetail['payload']) {
  function check(node: unknown, depth: number) {
    if (typeof node === 'string' && node.includes('\0')) fail('validation_failed');
    if (!node || typeof node !== 'object') return;
    if (depth > 6) fail('validation_failed', '草稿层级不能超过六层。');
    for (const [key, child] of Object.entries(node)) {
      if (key.includes('\0')) fail('validation_failed');
      check(child, depth + 1);
    }
  }
  check(value, 1);
  if (Buffer.byteLength(JSON.stringify(value)) > 400 * 1024) fail('payload_too_large');
  const parsed = payloadSchemaByType[value.type].safeParse(value);
  return parsed.success
    ? [titleOf(parsed.data), targetKeyOf(parsed.data), pagePathOf(parsed.data)]
    : ['未命名草稿', null, null];
}
export function parsePayload(row: Sub) {
  if (
    row.type === 'course_material' &&
    (!Array.isArray(row.payload.files) || row.payload.files.length === 0)
  )
    fail('attachments_required');
  const parsed = payloadSchemaByType[row.type].safeParse(row.payload);
  if (!parsed.success)
    fail('validation_failed', undefined, {
      issues: parsed.error.issues.map((i) => ({
        path: ['payload', ...i.path].join('.'),
        message: i.message,
      })),
    });
  const p = parsed.data;
  if (p.type === 'course_material') {
    if (!Object.hasOwn(courseMaterials, p.courseKey)) fail('course_not_found');
    const category = courseMaterials[p.courseKey as keyof typeof courseMaterials].categories.find(
      (c) => c.title === p.category,
    );
    if (!category) fail('category_not_found');
    if (category.resources.some((r) => r.title === p.title)) fail('target_exists');
  }
  return p;
}
export function ready(p: SubmissionPayload, attachments: FileRow[]) {
  const ids = p.type === 'course_material' ? p.files.map((f) => f.attachmentId) : [];
  if (
    ids.length !== attachments.length ||
    new Set(ids).size !== ids.length ||
    attachments.some((a) => !ids.includes(a.id) || a.status !== 'quarantined')
  )
    fail('attachments_not_ready');
  return ids;
}
export async function limitOpen(tx: Sql, user: string, draft: boolean) {
  const locked = await tx.query(`SELECT id FROM users WHERE id=$1 AND status='active' FOR UPDATE`, [
    user,
  ]);
  if (!locked.length) fail('unauthenticated');
  const [row] = await tx.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM submissions WHERE author_user_id=$1 AND ${draft ? "status='draft'" : "status IN ('submitted','in_review')"}`,
    [user],
  );
  if (row.count >= (draft ? 20 : 10)) fail(draft ? 'draft_limit' : 'pending_limit');
}
export async function prepareSubmit(
  ctx: Context,
  id: string,
  user: string,
  lockVersion: number,
  source: Origin,
  requestId: string,
) {
  const prior = await submission(ctx.db, id, user);
  version(prior, lockVersion);
  const p = parsePayload(prior);
  ready(p, await files(ctx.db, id));
  const state = await checkSubmission(ctx, id, p);
  const body = JSON.stringify(p);
  const title = titleOf(p);
  return async (tx: Sql) => {
    await limitOpen(tx, user, false);
    const before = await submission(tx, id, user, true);
    version(before, lockVersion);
    const ids = ready(p, await files(tx, id, true));
    const [row] = await tx.query<Sub>(
      `UPDATE submissions SET status='submitted',title=$3,target_key=$4,page_path=$5,payload=$6,
      submitted_via=greatest(submitted_via,$8::submission_channel),
      lock_version=lock_version+1,current_revision_no=current_revision_no+1,submitted_at=now(),updated_at=now()
      WHERE id=$1 AND status=$2 AND lock_version=$7 RETURNING *`,
      [id, before.status, title, targetKeyOf(p), pagePathOf(p), body, lockVersion, source.via],
    );
    if (!row) fail('invalid_state');
    await tx.query(
      `INSERT INTO submission_revisions(submission_id,revision_no,title,payload,payload_version,payload_sha256,attachment_ids,created_by_user_id)
      VALUES($1,$2,$3,$4,1,$5,$6::uuid[],$7)`,
      [id, row.current_revision_no, title, body, sha256(body), ids, user],
    );
    if (ctx.env.aiPrereviewEnabled) {
      await tx.query(
        `INSERT INTO submission_ai_prereviews(submission_id, revision_no, status, model, report, risk_level, generated_at, error_message, updated_at)
         VALUES ($1, $2, 'pending', $3, NULL, NULL, NULL, NULL, now())
         ON CONFLICT (submission_id, revision_no)
         DO UPDATE SET status = 'pending',
                       model = EXCLUDED.model,
                       report = NULL,
                       risk_level = NULL,
                       generated_at = NULL,
                       error_message = NULL,
                       updated_at = now()`,
        [id, row.current_revision_no, ctx.env.aiPrereviewModel],
      );
      await job(
        tx,
        'submission.ai_prereview',
        {
          submissionId: id,
          revisionNo: String(row.current_revision_no),
        },
        ':submit:' + randomUUID(),
      );
    }
    await job(tx, 'bot.review_alert', {
      submissionId: id,
      revisionNo: String(row.current_revision_no),
    });
    await audit(
      tx,
      user,
      'submission.submit',
      'submission',
      id,
      {
        revisionNo: row.current_revision_no,
        ...source,
      },
      requestId,
    );
    return detail(ctx, tx, row, state);
  };
}
