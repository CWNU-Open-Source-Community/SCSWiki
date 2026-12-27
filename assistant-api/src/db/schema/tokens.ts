import type { ClientInfo } from '@scswiki/shared/contracts/tokens';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  char,
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { accessTokenKindEnum, createdAt, deviceAuthStatusEnum, pk, tz } from './_shared';
import { users } from './identity';

const scopeSets = (column: AnyPgColumn) =>
  sql`${column} = array['contribute:read']::text[] or ${column} = array['contribute:read','contribute:write']::text[]`;

export const personalAccessTokens = pgTable(
  'personal_access_tokens',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: accessTokenKindEnum('kind').notNull(),
    tokenHash: char('token_hash', { length: 64 }).notNull(), // sha256 hex; the plaintext is never stored
    tokenPrefix: text('token_prefix').notNull(), // 'scs_pat_' + 4 characters, display only
    scopes: text('scopes').array().notNull(),
    clientInfo: jsonb('client_info').$type<ClientInfo>(), // device tokens only; reported by the client
    lastUsedAt: tz('last_used_at'),
    expiresAt: tz('expires_at'),
    revokedAt: tz('revoked_at'),
    revokedReason: text('revoked_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('personal_access_tokens_token_hash_uq').on(t.tokenHash),
    index('personal_access_tokens_user_idx').on(t.userId, t.createdAt.desc(), t.id),
    index('personal_access_tokens_expires_idx').on(t.expiresAt),
    check('personal_access_tokens_name_ck', sql`char_length(${t.name}) between 1 and 60`),
    check('personal_access_tokens_token_hash_ck', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'personal_access_tokens_token_prefix_ck',
      sql`${t.tokenPrefix} ~ '^scs_pat_[A-Za-z0-9_-]{4}$'`,
    ),
    check('personal_access_tokens_scopes_ck', scopeSets(t.scopes)),
    check(
      'personal_access_tokens_client_ck',
      sql`(${t.kind} = 'device') = (${t.clientInfo} is not null)`,
    ),
    check(
      'personal_access_tokens_expiry_ck',
      sql`${t.expiresAt} is null or ${t.expiresAt} > ${t.createdAt}`,
    ),
    check(
      'personal_access_tokens_revoked_ck',
      sql`(${t.revokedAt} is null) = (${t.revokedReason} is null)`,
    ),
  ],
);

export const deviceAuthRequests = pgTable(
  'device_auth_requests',
  {
    id: pk(),
    deviceCodeHash: char('device_code_hash', { length: 64 }).notNull(), // sha256 of the device code
    userCodeHmac: char('user_code_hmac', { length: 64 }).notNull(), // hmac(otpPepper, 'device:' + code)
    status: deviceAuthStatusEnum('status').notNull().default('pending'),
    requestedScopes: text('requested_scopes').array().notNull(),
    grantedScopes: text('granted_scopes').array(),
    clientInfo: jsonb('client_info').$type<ClientInfo>().notNull(),
    requestIpHash: char('request_ip_hash', { length: 64 }).notNull(), // hmac(piiHmacKey, ip)
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    tokenId: uuid('token_id').references(() => personalAccessTokens.id, { onDelete: 'set null' }),
    pollIntervalSeconds: smallint('poll_interval_seconds').notNull().default(5),
    lastPolledAt: tz('last_polled_at'),
    decidedAt: tz('decided_at'),
    consumedAt: tz('consumed_at'),
    expiresAt: tz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('device_auth_requests_device_code_uq').on(t.deviceCodeHash),
    unique('device_auth_requests_user_code_uq').on(t.userCodeHmac),
    index('device_auth_requests_user_idx').on(t.userId),
    index('device_auth_requests_expires_idx').on(t.expiresAt),
    check('device_auth_requests_requested_ck', scopeSets(t.requestedScopes)),
    check(
      'device_auth_requests_granted_ck',
      sql`(${t.status} in ('approved', 'consumed')) = (${t.grantedScopes} is not null) and (${t.grantedScopes} is null or (${t.grantedScopes} <@ ${t.requestedScopes} and 'contribute:read' = any(${t.grantedScopes})))`,
    ),
    check(
      'device_auth_requests_decided_ck',
      sql`(${t.status} = 'pending') = (${t.userId} is null) and (${t.status} = 'pending') = (${t.decidedAt} is null)`,
    ),
    check(
      'device_auth_requests_consumed_ck',
      sql`(${t.status} = 'consumed') = (${t.consumedAt} is not null) and (${t.tokenId} is null or ${t.status} = 'consumed')`,
    ),
    check('device_auth_requests_interval_ck', sql`${t.pollIntervalSeconds} between 5 and 60`),
    check('device_auth_requests_expiry_ck', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
