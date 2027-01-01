import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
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
  botOutputModeEnum,
  jobStatusEnum,
  botKindEnum,
  botClientStatusEnum,
  botGroupStatusEnum,
  externalIdKindEnum,
  pk,
  tz,
  createdAt,
  updatedAt,
} from './_shared';
import { users } from './identity';

export const botClients = pgTable(
  'bot_clients',
  {
    id: pk(),
    keyId: text('key_id').notNull(), // X-Bot-Key, e.g. bk_7Q2M9KXA4TPD
    name: text('name').notNull(),
    kind: botKindEnum('kind').notNull(),
    status: botClientStatusEnum('status').notNull().default('active'),
    outputMode: botOutputModeEnum('output_mode').notNull(),
    scopes: text('scopes').array().notNull(),
    secretEnc: text('secret_enc').notNull(), // AES-256-GCM envelope, see B3.8
    previousSecretEnc: text('previous_secret_enc'),
    previousSecretExpiresAt: tz('previous_secret_expires_at'),
    ipAllowlist: text('ip_allowlist')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // CIDRs; empty = any
    webhookUrl: text('webhook_url'),
    webhookSecretEnc: text('webhook_secret_enc'),
    qqAppId: text('qq_app_id'),
    qqAppSecretEnc: text('qq_app_secret_enc'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    lastUsedAt: tz('last_used_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bot_clients_key_id_uq').on(t.keyId),
    uniqueIndex('bot_clients_qq_app_id_uq').on(t.qqAppId),
    check('bot_clients_key_id_ck', sql`${t.keyId} ~ '^bk_[0-9A-Z]{12}$'`),
    check(
      'bot_clients_scopes_ck',
      sql`cardinality(${t.scopes}) > 0 and ${t.scopes} <@ array['bot:read', 'bot:ask', 'bot:bind']::text[]`,
    ),
    check(
      'bot_clients_official_ck',
      sql`${t.kind} <> 'qq_official' or (${t.outputMode} = 'qq_official_safe' and ${t.qqAppId} is not null)`,
    ),
    check(
      'bot_clients_rotation_ck',
      sql`(${t.previousSecretEnc} is null) = (${t.previousSecretExpiresAt} is null)`,
    ),
    check(
      'bot_clients_webhook_ck',
      sql`(${t.webhookUrl} is null) = (${t.webhookSecretEnc} is null) and (${t.webhookUrl} is null or ${t.webhookUrl} like 'https://%')`,
    ),
  ],
);

export const botGroups = pgTable(
  'bot_groups',
  {
    id: pk(),
    botClientId: uuid('bot_client_id')
      .notNull()
      .references(() => botClients.id, { onDelete: 'cascade' }),
    externalGroupId: text('external_group_id').notNull(), // group number (onebot) or group_openid (official)
    displayName: text('display_name'),
    status: botGroupStatusEnum('status').notNull().default('active'),
    askPerMinute: smallint('ask_per_minute').notNull().default(10),
    askPerDay: integer('ask_per_day').notNull().default(200),
    proactiveEnabled: boolean('proactive_enabled').notNull().default(false),
    submissionNotifyEnabled: boolean('submission_notify_enabled').notNull().default(false),
    reviewNotifyEnabled: boolean('review_notify_enabled').notNull().default(false),
    lastSeenAt: tz('last_seen_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('bot_groups_external_uq').on(t.botClientId, t.externalGroupId),
    check(
      'bot_groups_limits_ck',
      sql`${t.askPerMinute} between 0 and 60 and ${t.askPerDay} between 0 and 5000`,
    ),
  ],
);

// Identity is (bot client, external id): openids are per bot, never a QQ number.
export const qqBindings = pgTable(
  'qq_bindings',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    botClientId: uuid('bot_client_id')
      .notNull()
      .references(() => botClients.id, { onDelete: 'restrict' }),
    platform: botKindEnum('platform').notNull(), // copied from bot_clients.kind
    externalIdKind: externalIdKindEnum('external_id_kind').notNull(),
    externalUserHmac: char('external_user_hmac', { length: 64 }).notNull(),
    externalUserEnc: text('external_user_enc').notNull(),
    externalUserMasked: text('external_user_masked').notNull(), // 123***89 or A1B2…C3D4
    boundAt: tz('bound_at').notNull().defaultNow(),
    unboundAt: tz('unbound_at'),
  },
  (t) => [
    uniqueIndex('qq_bindings_active_external_uq')
      .on(t.botClientId, t.externalUserHmac)
      .where(sql`${t.unboundAt} is null`),
    index('qq_bindings_user_active_idx')
      .on(t.userId)
      .where(sql`${t.unboundAt} is null`),
    check(
      'qq_bindings_kind_ck',
      sql`${t.platform} <> 'qq_official' or ${t.externalIdKind} in ('user_openid', 'member_openid')`,
    ),
  ],
);

export const qqBindCodes = pgTable(
  'qq_bind_codes',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHmac: char('code_hmac', { length: 64 }).notNull(),
    expiresAt: tz('expires_at').notNull(),
    consumedAt: tz('consumed_at'),
    consumedBindingId: uuid('consumed_binding_id').references(() => qqBindings.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('qq_bind_codes_live_code_uq')
      .on(t.codeHmac)
      .where(sql`${t.consumedAt} is null`),
    uniqueIndex('qq_bind_codes_live_user_uq')
      .on(t.userId)
      .where(sql`${t.consumedAt} is null`),
    index('qq_bind_codes_expires_idx').on(t.expiresAt),
  ],
);

// Dedupe and passive-reply bookkeeping for the built-in QQ Official webhook adapter.
export const botInboundEvents = pgTable(
  'bot_inbound_events',
  {
    id: pk(),
    botClientId: uuid('bot_client_id')
      .notNull()
      .references(() => botClients.id, { onDelete: 'cascade' }),
    externalMessageId: text('external_message_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>(), // cleared after processing
    status: jobStatusEnum('status').notNull().default('pending'),
    repliesSent: smallint('replies_sent').notNull().default(0),
    replyDeadlineAt: tz('reply_deadline_at').notNull(),
    lastError: text('last_error'),
    receivedAt: tz('received_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bot_inbound_events_message_uq').on(t.botClientId, t.externalMessageId),
    index('bot_inbound_events_received_idx').on(t.receivedAt),
    check('bot_inbound_events_replies_ck', sql`${t.repliesSent} between 0 and 5`),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    readAt: tz('read_at'), // web inbox
    botDeliveredAt: tz('bot_delivered_at'), // appended to a passive QQ reply or pushed
    botClientId: uuid('bot_client_id').references(() => botClients.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('notifications_dedupe_uq').on(t.dedupeKey),
    index('notifications_user_idx').on(t.userId, t.createdAt.desc(), t.id),
    index('notifications_bot_pending_idx')
      .on(t.userId, t.createdAt)
      .where(sql`${t.botDeliveredAt} is null and ${t.kind} = 'submission.approved'`),
    check(
      'notifications_kind_ck',
      sql`${t.kind} in ('submission.approved', 'submission.rejected', 'submission.changes_requested', 'points.adjusted', 'git_claim.decided')`,
    ),
  ],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: pk(),
    botClientId: uuid('bot_client_id')
      .notNull()
      .references(() => botClients.id, { onDelete: 'cascade' }),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    status: jobStatusEnum('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: tz('next_attempt_at').notNull().defaultNow(),
    lockedUntil: tz('locked_until'),
    responseStatus: smallint('response_status'),
    lastError: text('last_error'),
    deliveredAt: tz('delivered_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('webhook_deliveries_once_uq').on(t.botClientId, t.notificationId),
    index('webhook_deliveries_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} in ('pending', 'processing', 'failed_retryable')`),
    check(
      'webhook_deliveries_done_ck',
      sql`(${t.status} = 'done') = (${t.deliveredAt} is not null)`,
    ),
  ],
);

export const botSubmissionDeliveries = pgTable(
  'bot_submission_deliveries',
  {
    dedupeKey: text('dedupe_key').notNull(),
    targetKey: text('target_key').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    lastError: text('last_error'),
    deliveredAt: tz('delivered_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({
      name: 'bot_submission_deliveries_pk',
      columns: [t.dedupeKey, t.targetKey],
    }),
    check(
      'bot_submission_deliveries_status_ck',
      sql`${t.status} in ('pending', 'sent', 'failed', 'skipped')`,
    ),
    check('bot_submission_deliveries_attempts_ck', sql`${t.attempts} >= 0`),
    check(
      'bot_submission_deliveries_delivered_ck',
      sql`(${t.status} = 'sent') = (${t.deliveredAt} is not null)`,
    ),
  ],
);
