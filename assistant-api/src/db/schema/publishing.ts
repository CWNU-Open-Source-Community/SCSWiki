import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  gitSyncStatusEnum,
  gitBatchStatusEnum,
  patchOpEnum,
  patchStatusEnum,
  jobStatusEnum,
  pk,
  tz,
  createdAt,
  updatedAt,
} from './_shared';
import { submissions, type Resolution } from './submissions';

export const knowledgePatches = pgTable(
  'knowledge_patches',
  {
    id: pk(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'restrict' }),
    op: patchOpEnum('op').notNull(),
    targetUrl: text('target_url').notNull(), // normalized site path, no hash
    pageSource: text('page_source'), // rendered file (front matter + body); '' hides a taken-down page; null for course_material
    status: patchStatusEnum('status').notNull().default('active'),
    version: integer('version').notNull().default(1), // +1 on every change; API diffs (id, version)
    syncedCommit: text('synced_commit'), // set when git_sync_jobs becomes synced
    removalCommit: text('removal_commit'), // only when page_source = '': the commit that removed this text
    retiredAt: tz('retired_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('knowledge_patches_submission_uq').on(t.submissionId),
    uniqueIndex('knowledge_patches_active_page_uq')
      .on(t.targetUrl)
      .where(sql`${t.status} = 'active' and ${t.op} = 'replace_page'`),
    index('knowledge_patches_active_idx')
      .on(t.createdAt, t.id)
      .where(sql`${t.status} = 'active'`),
    check(
      'knowledge_patches_url_ck',
      sql`${t.targetUrl} like '/%' and position('#' in ${t.targetUrl}) = 0`,
    ),
    check(
      'knowledge_patches_source_ck',
      sql`${t.op} <> 'replace_page' or ${t.pageSource} is not null`,
    ),
    check('knowledge_patches_retired_ck', sql`(${t.status} = 'active') = (${t.retiredAt} is null)`),
    check(
      'knowledge_patches_removal_ck',
      sql`${t.removalCommit} is null or (${t.pageSource} = '' and ${t.removalCommit} ~ '^[0-9a-f]{40}$')`,
    ),
    check(
      'knowledge_patches_commit_ck',
      sql`${t.syncedCommit} is null or ${t.syncedCommit} ~ '^[0-9a-f]{40}$'`,
    ),
  ],
);

export const knowledgePatchChunks = pgTable(
  'knowledge_patch_chunks',
  {
    patchId: uuid('patch_id')
      .notNull()
      .references(() => knowledgePatches.id, { onDelete: 'cascade' }),
    ordinal: smallint('ordinal').notNull(),
    chunk: jsonb('chunk').$type<Record<string, unknown>>().notNull(), // IndexedChunk without embedding
    embedding: real('embedding').array(),
    embeddingModel: text('embedding_model'),
    embeddedAt: tz('embedded_at'),
  },
  (t) => [
    primaryKey({ name: 'knowledge_patch_chunks_pk', columns: [t.patchId, t.ordinal] }),
    index('knowledge_patch_chunks_missing_idx')
      .on(t.patchId)
      .where(sql`${t.embedding} is null`),
    check(
      'knowledge_patch_chunks_embedding_ck',
      sql`(${t.embedding} is null) = (${t.embeddingModel} is null) and (${t.embedding} is null) = (${t.embeddedAt} is null)`,
    ),
  ],
);

// One sync pull request. Holds 1..10 submissions, one commit each (F5.6).
export const gitSyncBatches = pgTable(
  'git_sync_batches',
  {
    id: pk(),
    branch: text('branch').notNull(), // content-sync/<first 12 hex of sha256(sorted submission ids)>
    status: gitBatchStatusEnum('status').notNull().default('open'),
    baseSha: text('base_sha'),
    headSha: text('head_sha'), // the head whose checks were read; sent as `sha` when merging
    prNumber: integer('pr_number'),
    prUrl: text('pr_url'),
    mergeCommitSha: text('merge_commit_sha'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('git_sync_batches_one_open_uq')
      .on(t.status)
      .where(sql`${t.status} = 'open'`),
    index('git_sync_batches_branch_idx').on(t.branch),
    check(
      'git_sync_batches_merged_ck',
      sql`(${t.status} = 'merged') = (${t.mergeCommitSha} is not null)`,
    ),
  ],
);

export const gitSyncJobs = pgTable(
  'git_sync_jobs',
  {
    id: pk(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'restrict' }),
    status: gitSyncStatusEnum('status').notNull().default('pending'),
    batchId: uuid('batch_id').references(() => gitSyncBatches.id, { onDelete: 'restrict' }),
    isolated: boolean('isolated').notNull().default(false), // retried alone after a failed batch
    creditTrailer: text('credit_trailer').notNull(), // exact trailer line, snapshotted at approval (F5.5)
    resolution: jsonb('resolution').$type<Resolution>(), // copied at approval, replaced by /resolve; the mutator uses it instead of the payload text
    commitSha: text('commit_sha'), // the submission's own commit
    mergeCommitSha: text('merge_commit_sha'),
    attempts: smallint('attempts').notNull().default(0),
    maxAttempts: smallint('max_attempts').notNull().default(8),
    nextAttemptAt: tz('next_attempt_at').notNull().defaultNow(),
    lockedBy: text('locked_by'),
    lockedUntil: tz('locked_until'),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'), // tokens redacted, max 500 chars
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('git_sync_jobs_submission_uq').on(t.submissionId),
    index('git_sync_jobs_batch_idx').on(t.batchId),
    index('git_sync_jobs_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} in ('pending', 'syncing', 'pr_open', 'failed_retryable')`),
    check('git_sync_jobs_required_ck', sql`${t.status} <> 'not_required'`),
    check('git_sync_jobs_lock_ck', sql`(${t.lockedBy} is null) = (${t.lockedUntil} is null)`),
    check('git_sync_jobs_pr_ck', sql`${t.status} <> 'pr_open' or ${t.batchId} is not null`),
    check(
      'git_sync_jobs_synced_ck',
      sql`${t.status} <> 'synced' or ${t.mergeCommitSha} is not null`,
    ),
    check(
      'git_sync_jobs_taken_down_ck',
      sql`${t.lastErrorCode} is distinct from 'taken_down' or ${t.status} = 'failed_terminal'`,
    ),
    check('git_sync_jobs_attempts_ck', sql`${t.attempts} between 0 and ${t.maxAttempts}`),
  ],
);

export const outboxJobs = pgTable(
  'outbox_jobs',
  {
    id: pk(),
    topic: text('topic').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(), // ids only, never PII or codes
    status: jobStatusEnum('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    maxAttempts: smallint('max_attempts').notNull().default(8),
    nextAttemptAt: tz('next_attempt_at').notNull().defaultNow(),
    lockedBy: text('locked_by'),
    lockedUntil: tz('locked_until'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    finishedAt: tz('finished_at'),
  },
  (t) => [
    unique('outbox_jobs_dedupe_uq').on(t.dedupeKey),
    index('outbox_jobs_due_idx')
      .on(t.nextAttemptAt, t.createdAt)
      .where(sql`${t.status} in ('pending', 'processing', 'failed_retryable')`),
    check(
      'outbox_jobs_topic_ck',
      sql`${t.topic} in ('attachment.scan', 'attachment.promote', 'attachment.delete_object', 'knowledge.embed', 'knowledge.reindex', 'bot.fanout', 'git_authors.refresh', 'submission.ai_prereview', 'bot.submission_status', 'bot.review_alert')`,
    ),
    check('outbox_jobs_lock_ck', sql`(${t.lockedBy} is null) = (${t.lockedUntil} is null)`),
    check(
      'outbox_jobs_finished_ck',
      sql`(${t.status} in ('done', 'dead')) = (${t.finishedAt} is not null)`,
    ),
  ],
);
