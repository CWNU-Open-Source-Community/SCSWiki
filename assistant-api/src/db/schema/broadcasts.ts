import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, tz } from './_shared';
import { botGroups } from './bot';
import { submissions } from './submissions';

export const botDigestState = pgTable('bot_digest_state', {
  name: text('name').primaryKey(),
  watermarkAt: tz('watermark_at').notNull(),
  lastGitCommit: text('last_git_commit').notNull(),
  lastCheckedDate: date('last_checked_date'),
});

export type DigestAppRelease = { version: string; buildNumber: number; notes: string[] };
export type DigestDocs = {
  // count and titles refer only to direct wiki changes, even on release days.
  count: number;
  titles: string[];
  appRelease?: DigestAppRelease;
};

export const botBroadcasts = pgTable(
  'bot_broadcasts',
  {
    key: text('key').primaryKey(), // manual:<key> or digest:<Shanghai date>
    contentHash: text('content_hash'),
    // Only non-submission changes. Resolve public submission metadata at delivery time.
    docs: jsonb('docs').$type<DigestDocs>(),
    status: text('status').notNull().default('pending'),
    sent: integer('sent').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'bot_broadcasts_status_ck',
      sql`${t.status} in ('pending','sent','partial','failed','skipped_no_updates','skipped_no_groups','expired')`,
    ),
  ],
);

// This is the exact set visible at the watermark, including the silent baseline (NULL key).
// A sync transaction that started before the cutoff can commit after it. Its id is still new.
export const botDigestSubmissions = pgTable(
  'bot_digest_submissions',
  {
    submissionId: uuid('submission_id')
      .primaryKey()
      .references(() => submissions.id),
    broadcastKey: text('broadcast_key').references(() => botBroadcasts.key),
  },
  (t) => [index('bot_digest_submissions_key_idx').on(t.broadcastKey)],
);

export const botBroadcastDeliveries = pgTable(
  'bot_broadcast_deliveries',
  {
    broadcastKey: text('broadcast_key')
      .notNull()
      .references(() => botBroadcasts.key),
    groupId: uuid('group_id')
      .notNull()
      .references(() => botGroups.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('pending'),
    tier: text('tier'),
    fallbackCode: integer('fallback_code'),
    code: integer('code'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.broadcastKey, t.groupId] }),
    check(
      'bot_broadcast_deliveries_status_ck',
      sql`${t.status} in ('pending','sending','sent','failed','unknown','skipped')`,
    ),
  ],
);
