import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  pointReasonEnum,
  creditModeEnum,
  ledgerKindEnum,
  claimStatusEnum,
  claimEvidenceEnum,
  contributorSourceEnum,
  pk,
  tz,
  createdAt,
} from './_shared';
import { users } from './identity';
import { submissions } from './submissions';

// Snapshot of commit authors, refreshed by the worker from the content clone.
export const gitAuthors = pgTable(
  'git_authors',
  {
    id: pk(),
    emailHmac: char('email_hmac', { length: 64 }).notNull(),
    emailMasked: text('email_masked').notNull(),
    authorName: text('author_name').notNull(),
    githubUserId: text('github_user_id'), // parsed from <id>+<login>@users.noreply.github.com
    commitCount: integer('commit_count').notNull(),
    commitsBySemester: jsonb('commits_by_semester').$type<Record<string, number>>().notNull(),
    firstCommitAt: tz('first_commit_at').notNull(),
    lastCommitAt: tz('last_commit_at').notNull(),
    refreshedAt: tz('refreshed_at').notNull().defaultNow(),
  },
  (t) => [
    unique('git_authors_email_hmac_uq').on(t.emailHmac),
    index('git_authors_github_user_idx').on(t.githubUserId),
    check('git_authors_count_ck', sql`${t.commitCount} >= 1`),
  ],
);

export const gitIdentityClaims = pgTable(
  'git_identity_claims',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    gitAuthorId: uuid('git_author_id')
      .notNull()
      .references(() => gitAuthors.id, { onDelete: 'restrict' }),
    evidence: claimEvidenceEnum('evidence').notNull(),
    status: claimStatusEnum('status').notNull().default('pending'),
    statement: text('statement'), // user's explanation for admin_review
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    decidedAt: tz('decided_at'),
    decisionNote: text('decision_note'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('git_identity_claims_verified_uq')
      .on(t.gitAuthorId)
      .where(sql`${t.status} = 'verified'`),
    uniqueIndex('git_identity_claims_open_uq')
      .on(t.gitAuthorId, t.userId)
      .where(sql`${t.status} = 'pending'`),
    index('git_identity_claims_user_idx').on(t.userId),
    index('git_identity_claims_status_idx').on(t.status, t.createdAt),
    check(
      'git_identity_claims_decided_ck',
      sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`,
    ),
    check(
      'git_identity_claims_admin_ck',
      sql`${t.evidence} <> 'admin_review' or ${t.status} = 'pending' or ${t.decidedByUserId} is not null`,
    ),
  ],
);

export const contributionLedger = pgTable(
  'contribution_ledger',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    kind: ledgerKindEnum('kind').notNull(),
    deltaPoints: integer('delta_points').notNull(),
    reasonCode: pointReasonEnum('reason_code'), // award only; kind explains the other rows
    semesterKey: text('semester_key').notNull(), // e.g. 2026-Fall, computed by semesterKey() in shared
    submissionId: uuid('submission_id').references(() => submissions.id, { onDelete: 'restrict' }),
    gitClaimId: uuid('git_claim_id').references(() => gitIdentityClaims.id, {
      onDelete: 'restrict',
    }),
    reversesLedgerId: uuid('reverses_ledger_id').references(
      (): AnyPgColumn => contributionLedger.id,
      { onDelete: 'restrict' },
    ),
    mergedIntoLedgerId: uuid('merged_into_ledger_id').references(
      (): AnyPgColumn => contributionLedger.id,
      { onDelete: 'restrict' },
    ), // B4.6a: micro-edit folded into an earlier award
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'restrict' }), // null only for an automatic legacy award
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('ledger_one_award_per_submission_uq')
      .on(t.submissionId)
      .where(sql`${t.kind} = 'award'`),
    uniqueIndex('ledger_one_reversal_per_entry_uq')
      .on(t.reversesLedgerId)
      .where(sql`${t.kind} = 'reversal'`),
    uniqueIndex('ledger_one_legacy_award_per_claim_semester_uq')
      .on(t.gitClaimId, t.semesterKey)
      .where(sql`${t.kind} = 'legacy_award'`),
    index('ledger_user_created_idx').on(t.userId, t.createdAt.desc(), t.id),
    index('ledger_semester_user_idx').on(t.semesterKey, t.userId),
    index('ledger_merged_into_idx').on(t.mergedIntoLedgerId),
    check('ledger_semester_ck', sql`${t.semesterKey} ~ '^20[0-9]{2}-(Spring|Fall)$'`),
    check(
      'ledger_points_nonzero_ck',
      sql`${t.deltaPoints} <> 0 or (${t.kind} = 'award' and ${t.mergedIntoLedgerId} is not null)`,
    ),
    check(
      'ledger_merged_ck',
      sql`${t.mergedIntoLedgerId} is null or (${t.kind} = 'award' and ${t.reasonCode} in ('quick_fix', 'page_revision') and ${t.deltaPoints} between 0 and 30)`,
    ),
    check('ledger_reviewer_ck', sql`${t.kind} = 'legacy_award' or ${t.reviewerId} is not null`),
    check(
      'ledger_award_ck',
      sql`${t.kind} <> 'award' or (${t.submissionId} is not null and ${t.reasonCode} is not null and ${t.gitClaimId} is null and ${t.reversesLedgerId} is null)`,
    ),
    check(
      'ledger_award_bounds_ck',
      sql`${t.kind} <> 'award' or ${t.mergedIntoLedgerId} is not null or case ${t.reasonCode} when 'quick_fix' then ${t.deltaPoints} between 5 and 10 when 'course_material' then ${t.deltaPoints} between 30 and 50 when 'major_guide' then ${t.deltaPoints} between 60 and 100 else ${t.deltaPoints} between 15 and 30 end`,
    ),
    check(
      'ledger_legacy_ck',
      sql`${t.kind} <> 'legacy_award' or (${t.gitClaimId} is not null and ${t.submissionId} is null and ${t.reversesLedgerId} is null and ${t.deltaPoints} between 1 and 50)`,
    ),
    check(
      'ledger_reversal_ck',
      sql`(${t.kind} = 'reversal') = (${t.reversesLedgerId} is not null)`,
    ),
    check(
      'ledger_adjustment_ck',
      sql`${t.kind} <> 'adjustment' or (${t.deltaPoints} between -200 and 200 and ${t.gitClaimId} is null)`,
    ),
    check(
      'ledger_note_ck',
      sql`${t.kind} not in ('reversal', 'adjustment') or char_length(coalesce(${t.note}, '')) >= 4`,
    ),
  ],
);

export const pageContributors = pgTable(
  'page_contributors',
  {
    id: pk(),
    pagePath: text('page_path').notNull(), // site path without .html / hash, e.g. /events/icpc
    source: contributorSourceEnum('source').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    submissionId: uuid('submission_id').references(() => submissions.id, { onDelete: 'restrict' }),
    gitAuthorId: uuid('git_author_id').references(() => gitAuthors.id, { onDelete: 'cascade' }),
    creditMode: creditModeEnum('credit_mode').notNull().default('public'),
    contributionCount: integer('contribution_count').notNull().default(1),
    lastContributedAt: tz('last_contributed_at').notNull(),
  },
  (t) => [
    uniqueIndex('page_contributors_submission_uq')
      .on(t.pagePath, t.submissionId)
      .where(sql`${t.source} = 'submission'`),
    uniqueIndex('page_contributors_git_uq')
      .on(t.pagePath, t.gitAuthorId)
      .where(sql`${t.source} = 'git_history'`),
    index('page_contributors_page_idx').on(t.pagePath, t.lastContributedAt.desc()),
    index('page_contributors_user_idx').on(t.userId),
    check(
      'page_contributors_source_ck',
      sql`(${t.source} = 'submission' and ${t.userId} is not null and ${t.submissionId} is not null and ${t.gitAuthorId} is null) or (${t.source} = 'git_history' and ${t.gitAuthorId} is not null and ${t.submissionId} is null and ${t.userId} is null)`,
    ),
    check('page_contributors_path_ck', sql`${t.pagePath} like '/%'`),
    check('page_contributors_count_ck', sql`${t.contributionCount} >= 1`),
  ],
);
