import { payloadSchemaByType, type SubmissionDetail } from '@scswiki/shared';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { iso } from '../../content/actions';
import { baseState } from '../../content/page-source';
import { files, attachment } from '../attachments/repo';

export type Sub = {
  id: string;
  type: SubmissionDetail['type'];
  status: SubmissionDetail['status'];
  author_user_id: string;
  title: string;
  payload: SubmissionDetail['payload'];
  credit_mode: SubmissionDetail['creditMode'];
  target_key: string | null;
  page_path: string | null;
  current_revision_no: number;
  lock_version: number;
  awarded_points: number | null;
  git_sync_status: SubmissionDetail['gitSyncStatus'];
  claimed_by_user_id: string | null;
  claim_expires_at: Date | null;
  submitted_at: Date | null;
  submitted_via: NonNullable<SubmissionDetail['submittedVia']>;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
};
export async function submission(tx: Sql, id: string, owner?: string, lock = false) {
  const [row] = await tx.query<Sub>(
    `SELECT * FROM submissions WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`,
    [id],
  );
  if (!row || (owner && row.author_user_id !== owner)) fail('not_found');
  return row;
}
export function version(s: Sub, v: number) {
  if (!['draft', 'changes_requested'].includes(s.status)) fail('invalid_state');
  if (s.lock_version !== v) fail('version_conflict');
}
export async function detail(
  ctx: Context,
  tx: Sql,
  s: Sub,
  state?: SubmissionDetail['baseState'],
): Promise<SubmissionDetail> {
  const [review] = await tx.query<{
    action: NonNullable<SubmissionDetail['latestReview']>['action'];
    note_to_author: string | null;
    created_at: Date;
  }>(
    `SELECT action,note_to_author,created_at
     FROM moderation_reviews
     WHERE submission_id=$1
       AND (action IN ('approve','reject','request_changes') OR (action='comment' AND note_to_author IS NOT NULL))
     ORDER BY created_at DESC,id DESC LIMIT 1`,
    [s.id],
  );
  if (
    state === undefined &&
    s.current_revision_no &&
    (s.type === 'quick_fix' || s.type === 'page_revision')
  ) {
    const parsed = payloadSchemaByType[s.type].safeParse(s.payload);
    if (parsed.success) state = (await baseState(ctx, parsed.data, tx)).state;
  }
  return {
    id: s.id,
    type: s.type,
    status: s.status,
    title: s.title,
    creditMode: s.credit_mode,
    targetKey: s.target_key,
    pagePath: s.page_path,
    payload: s.payload,
    currentRevisionNo: s.current_revision_no,
    lockVersion: s.lock_version,
    attachments: (await files(tx, s.id)).map((a) => attachment(ctx, a)),
    awardedPoints: s.awarded_points,
    gitSyncStatus: s.git_sync_status,
    baseState: state ?? null,
    latestReview: review
      ? {
          action: review.action,
          noteToAuthor: review.note_to_author,
          createdAt: iso(review.created_at),
        }
      : null,
    submittedVia: s.submitted_via,
    submittedAt: s.submitted_at ? iso(s.submitted_at) : null,
    decidedAt: s.decided_at ? iso(s.decided_at) : null,
    createdAt: iso(s.created_at),
    updatedAt: iso(s.updated_at),
  };
}
