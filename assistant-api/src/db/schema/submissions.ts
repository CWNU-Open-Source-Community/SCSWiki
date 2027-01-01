import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  submissionTypeEnum,
  submissionStatusEnum,
  gitSyncStatusEnum,
  submissionChannelEnum,
  attachmentStatusEnum,
  pointReasonEnum,
  attachmentSourceEnum,
  creditModeEnum,
  reviewActionEnum,
  pk,
  tz,
  createdAt,
  updatedAt,
} from './_shared';
import { users } from './identity';

export const submissions = pgTable(
  'submissions',
  {
    id: pk(),
    authorUserId: uuid('author_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    type: submissionTypeEnum('type').notNull(),
    status: submissionStatusEnum('status').notNull().default('draft'),
    title: text('title').notNull(), // derived by titleOf(payload); never sent by the client
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(), // draft: any object of the type; validated strictly at submit
    payloadVersion: smallint('payload_version').notNull().default(1),
    targetKey: text('target_key'), // targetKeyOf(payload); null while an incomplete draft
    pagePath: text('page_path'), // pagePathOf(payload); page credited and used by the merge rule
    creditMode: creditModeEnum('credit_mode').notNull().default('public'),
    currentRevisionNo: integer('current_revision_no').notNull().default(0), // 0 until first submit
    lockVersion: integer('lock_version').notNull().default(1), // optimistic lock for author edits
    claimedByUserId: uuid('claimed_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    claimExpiresAt: tz('claim_expires_at'),
    submittedAt: tz('submitted_at'),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    decidedAt: tz('decided_at'),
    awardedPoints: smallint('awarded_points'),
    gitSyncStatus: gitSyncStatusEnum('git_sync_status').notNull().default('not_required'),
    submittedVia: submissionChannelEnum('submitted_via').notNull().default('web'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('submissions_author_idx').on(t.authorUserId, t.createdAt.desc(), t.id),
    index('submissions_queue_idx')
      .on(t.status, t.submittedAt, t.id)
      .where(sql`${t.status} in ('submitted', 'in_review')`),
    index('submissions_type_target_idx').on(t.type, t.targetKey),
    index('submissions_git_sync_idx')
      .on(t.gitSyncStatus, t.decidedAt)
      .where(sql`${t.gitSyncStatus} not in ('not_required', 'synced')`),
    check('submissions_title_ck', sql`char_length(${t.title}) between 2 and 80`),
    check(
      'submissions_target_ck',
      sql`(${t.targetKey} is null or char_length(${t.targetKey}) between 1 and 200) and (${t.status} in ('draft', 'withdrawn') or (${t.targetKey} is not null and ${t.pagePath} is not null))`,
    ),
    check(
      'submissions_revision_ck',
      sql`${t.currentRevisionNo} >= 0 and (${t.status} in ('draft', 'withdrawn') or ${t.currentRevisionNo} >= 1)`,
    ),
    check(
      'submissions_claim_ck',
      sql`(${t.status} = 'in_review') = (${t.claimedByUserId} is not null and ${t.claimExpiresAt} is not null)`,
    ),
    check(
      'submissions_claim_pair_ck',
      sql`(${t.claimedByUserId} is null) = (${t.claimExpiresAt} is null)`,
    ),
    check(
      'submissions_decided_ck',
      sql`(${t.status} in ('approved', 'rejected')) = (${t.decidedByUserId} is not null and ${t.decidedAt} is not null)`,
    ),
    check(
      'submissions_no_self_review_ck',
      sql`(${t.claimedByUserId} is null or ${t.claimedByUserId} <> ${t.authorUserId}) and (${t.decidedByUserId} is null or ${t.decidedByUserId} <> ${t.authorUserId})`,
    ),
    check(
      'submissions_points_ck',
      sql`(${t.status} = 'approved') = (${t.awardedPoints} is not null) and (${t.awardedPoints} is null or ${t.awardedPoints} between 0 and 100)`,
    ),
    check(
      'submissions_sync_ck',
      sql`${t.status} = 'approved' or ${t.gitSyncStatus} = 'not_required'`,
    ),
  ],
);

// Immutable snapshot written on every submit / resubmit.
export const submissionRevisions = pgTable(
  'submission_revisions',
  {
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'restrict' }),
    revisionNo: integer('revision_no').notNull(),
    title: text('title').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    payloadVersion: smallint('payload_version').notNull(),
    payloadSha256: char('payload_sha256', { length: 64 }).notNull(),
    attachmentIds: uuid('attachment_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'submission_revisions_pk', columns: [t.submissionId, t.revisionNo] }),
    check('submission_revisions_no_ck', sql`${t.revisionNo} >= 1`),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: pk(),
    source: attachmentSourceEnum('source').notNull().default('submission'),
    uploaderUserId: uuid('uploader_user_id').references(() => users.id, { onDelete: 'restrict' }),
    status: attachmentStatusEnum('status').notNull().default('pending_upload'),
    originalName: text('original_name').notNull(),
    extension: text('extension').notNull(), // lower-case, no dot
    declaredMime: text('declared_mime').notNull(),
    detectedMime: text('detected_mime'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: char('sha256', { length: 64 }).notNull(), // declared by the client, proven by the worker
    sha256VerifiedAt: tz('sha256_verified_at'),
    courseKey: text('course_key'),
    quarantineKey: text('quarantine_key'),
    sourceEtag: text('source_etag'), // ETag of the scanned object; used as copy precondition
    publicKey: text('public_key'),
    scanResult: jsonb('scan_result').$type<Record<string, unknown>>(),
    rejectCode: text('reject_code'),
    uploadExpiresAt: tz('upload_expires_at'),
    uploadedAt: tz('uploaded_at'),
    publishedAt: tz('published_at'),
    deletedAt: tz('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('attachments_quarantine_key_uq').on(t.quarantineKey),
    uniqueIndex('attachments_public_key_uq')
      .on(t.publicKey)
      .where(sql`${t.status} in ('promoting', 'public')`),
    index('attachments_uploader_created_idx').on(t.uploaderUserId, t.createdAt),
    index('attachments_sha256_idx').on(t.sha256),
    index('attachments_sweep_idx')
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} not in ('public', 'deleted')`),
    check(
      'attachments_source_ck',
      sql`(${t.source} = 'submission' and ${t.uploaderUserId} is not null and ${t.quarantineKey} is not null) or (${t.source} = 'legacy_import' and ${t.uploaderUserId} is null and ${t.quarantineKey} is null and ${t.publicKey} is not null and ${t.status} in ('promoting', 'public', 'deleted'))`,
    ),
    check(
      'attachments_public_ck',
      sql`${t.status} not in ('promoting', 'public') or (${t.publicKey} is not null and ${t.courseKey} is not null and ${t.detectedMime} is not null and ${t.scanResult} is not null and ${t.sha256VerifiedAt} is not null)`,
    ),
    check('attachments_published_ck', sql`${t.status} <> 'public' or ${t.publishedAt} is not null`),
    check('attachments_reject_ck', sql`${t.status} <> 'rejected' or ${t.rejectCode} is not null`),
    check('attachments_deleted_ck', sql`(${t.status} = 'deleted') = (${t.deletedAt} is not null)`),
    check(
      'attachments_size_ck',
      sql`${t.sizeBytes} > 0 and ${t.sizeBytes} <= case when ${t.source} = 'legacy_import' then 209715200 else 104857600 end`,
    ),
    check('attachments_sha256_ck', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('attachments_extension_ck', sql`${t.extension} ~ '^[a-z0-9]{1,8}$'`),
    check('attachments_name_ck', sql`char_length(${t.originalName}) between 1 and 200`),
  ],
);

export const submissionAttachments = pgTable(
  'submission_attachments',
  {
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'restrict' }),
    attachmentId: uuid('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'restrict' }),
    position: smallint('position').notNull(), // slot 0..4, assigned by the server
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'submission_attachments_pk', columns: [t.submissionId, t.attachmentId] }),
    unique('submission_attachments_attachment_uq').on(t.attachmentId),
    unique('submission_attachments_position_uq').on(t.submissionId, t.position),
    check('submission_attachments_position_ck', sql`${t.position} between 0 and 4`),
  ],
);

// Text supplied by the reviewer. `againstBody` is the page body the reviewer had in front of them, stored
// by the server; it is the merge base when the resolution is published.
export type Resolution =
  | { resolvedBody: string; againstSha256: string; againstBody: string }
  | { resolvedQuote: string; resolvedReplacement: string };

export const moderationReviews = pgTable(
  'moderation_reviews',
  {
    id: pk(),
    submissionId: uuid('submission_id').notNull(),
    revisionNo: integer('revision_no').notNull(),
    reviewerUserId: uuid('reviewer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    action: reviewActionEnum('action').notNull(),
    points: smallint('points'),
    pointReason: pointReasonEnum('point_reason'),
    noteToAuthor: text('note_to_author'),
    internalNote: text('internal_note'),
    resolution: jsonb('resolution').$type<Resolution>(), // approve only: text supplied by the reviewer
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'moderation_reviews_revision_fk',
      columns: [t.submissionId, t.revisionNo],
      foreignColumns: [submissionRevisions.submissionId, submissionRevisions.revisionNo],
    }).onDelete('restrict'),
    index('moderation_reviews_submission_idx').on(t.submissionId, t.createdAt),
    index('moderation_reviews_reviewer_idx').on(t.reviewerUserId, t.createdAt),
    uniqueIndex('moderation_reviews_one_decision_uq')
      .on(t.submissionId)
      .where(sql`${t.action} in ('approve', 'reject')`),
    check(
      'moderation_reviews_points_ck',
      sql`(${t.action} = 'approve') = (${t.points} is not null and ${t.pointReason} is not null)`,
    ),
    check(
      'moderation_reviews_resolution_ck',
      sql`${t.resolution} is null or ${t.action} = 'approve'`,
    ),
    check(
      'moderation_reviews_note_ck',
      sql`${t.action} not in ('reject', 'request_changes') or char_length(coalesce(${t.noteToAuthor}, '')) >= 2`,
    ),
  ],
);

export const submissionAiPrereviews = pgTable(
  'submission_ai_prereviews',
  {
    submissionId: uuid('submission_id').notNull(),
    revisionNo: integer('revision_no').notNull(),
    status: text('status').notNull().default('pending'),
    riskLevel: text('risk_level'),
    model: text('model'),
    report: jsonb('report').$type<Record<string, unknown>>(),
    staticChecks: jsonb('static_checks').$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    generatedAt: tz('generated_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({
      name: 'submission_ai_prereviews_pk',
      columns: [t.submissionId, t.revisionNo],
    }),
    foreignKey({
      name: 'submission_ai_prereviews_revision_fk',
      columns: [t.submissionId, t.revisionNo],
      foreignColumns: [submissionRevisions.submissionId, submissionRevisions.revisionNo],
    }).onDelete('restrict'),
    index('submission_ai_prereviews_status_idx')
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} in ('pending', 'running')`),
    check(
      'submission_ai_prereviews_status_ck',
      sql`${t.status} in ('pending', 'running', 'completed', 'failed')`,
    ),
    check(
      'submission_ai_prereviews_risk_ck',
      sql`${t.riskLevel} is null or ${t.riskLevel} in ('low', 'medium', 'high')`,
    ),
    check(
      'submission_ai_prereviews_completed_ck',
      sql`(${t.status} = 'completed') = (${t.report} is not null and ${t.riskLevel} is not null and ${t.generatedAt} is not null)`,
    ),
  ],
);
