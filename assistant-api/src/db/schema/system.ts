import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { actorTypeEnum, idempotencyStatusEnum, tz, createdAt } from './_shared';
import { users } from './identity';

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    occurredAt: tz('occurred_at').notNull().defaultNow(),
    actorType: actorTypeEnum('actor_type').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    actorBotClientId: uuid('actor_bot_client_id'), // no FK: history must outlive a deleted client
    actorLabel: text('actor_label'), // CLI operator or worker id
    action: text('action').notNull(), // e.g. submission.approve
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
    ipHash: char('ip_hash', { length: 64 }),
    requestId: text('request_id'),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entityType, t.entityId, t.id.desc()),
    index('audit_logs_actor_idx').on(t.actorUserId, t.id.desc()),
    index('audit_logs_action_idx').on(t.action, t.id.desc()),
    check(
      'audit_logs_actor_ck',
      sql`(${t.actorType} = 'user' and ${t.actorUserId} is not null) or (${t.actorType} = 'bot' and ${t.actorBotClientId} is not null) or (${t.actorType} in ('system', 'cli') and ${t.actorLabel} is not null)`,
    ),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    actorKey: text('actor_key').notNull(), // user:<uuid> | bot:<uuid>
    route: text('route').notNull(), // METHOD + route pattern
    key: text('key').notNull(), // Idempotency-Key header or bot messageId
    requestSha256: char('request_sha256', { length: 64 }).notNull(),
    status: idempotencyStatusEnum('status').notNull().default('in_progress'),
    responseStatus: smallint('response_status'),
    responseBody: jsonb('response_body').$type<unknown>(),
    createdAt: createdAt(),
    expiresAt: tz('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'idempotency_keys_pk', columns: [t.actorKey, t.route, t.key] }),
    index('idempotency_keys_expires_idx').on(t.expiresAt),
    check('idempotency_keys_key_ck', sql`char_length(${t.key}) between 8 and 128`),
    check(
      'idempotency_keys_done_ck',
      sql`(${t.status} = 'completed') = (${t.responseStatus} is not null and ${t.responseBody} is not null)`,
    ),
  ],
);
