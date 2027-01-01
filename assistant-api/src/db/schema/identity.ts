import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  index,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  userRoleEnum,
  userStatusEnum,
  identityProviderEnum,
  otpPurposeEnum,
  otpStatusEnum,
  oauthIntentEnum,
  identityTicketKindEnum,
  authMethodEnum,
  gitAttributionEnum,
  pk,
  tz,
  createdAt,
  updatedAt,
} from './_shared';

export const users = pgTable(
  'users',
  {
    id: pk(),
    handle: text('handle').notNull(), // public id, default 'u-' + 8 random chars
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url'),
    bio: text('bio'),
    role: userRoleEnum('role').notNull().default('student'),
    status: userStatusEnum('status').notNull().default('active'),
    mergedIntoUserId: uuid('merged_into_user_id').references((): AnyPgColumn => users.id, {
      onDelete: 'restrict',
    }),
    passwordHash: text('password_hash'), // scrypt$N$r$p$salt$hash
    passwordUpdatedAt: tz('password_updated_at'),
    isProfilePublic: boolean('is_profile_public').notNull().default(true),
    isOnLeaderboard: boolean('is_on_leaderboard').notNull().default(true),
    qqGroupNotifyEnabled: boolean('qq_group_notify_enabled').notNull().default(true),
    gitAttribution: gitAttributionEnum('git_attribution').notNull().default('alias'), // F5.5
    handleChangedAt: tz('handle_changed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('users_handle_uq').on(t.handle),
    index('users_role_idx')
      .on(t.role)
      .where(sql`${t.role} <> 'student'`),
    index('users_merged_into_idx').on(t.mergedIntoUserId),
    check('users_handle_ck', sql`${t.handle} ~ '^[a-z0-9][a-z0-9-]{2,29}$'`),
    check('users_display_name_ck', sql`char_length(${t.displayName}) between 1 and 40`),
    check('users_bio_ck', sql`${t.bio} is null or char_length(${t.bio}) <= 200`),
    check('users_merged_ck', sql`(${t.status} = 'merged') = (${t.mergedIntoUserId} is not null)`),
    check(
      'users_not_self_merged_ck',
      sql`${t.mergedIntoUserId} is null or ${t.mergedIntoUserId} <> ${t.id}`,
    ),
    check('users_password_ck', sql`(${t.passwordHash} is null) = (${t.passwordUpdatedAt} is null)`),
  ],
);

export const userIdentities = pgTable(
  'user_identities',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: identityProviderEnum('provider').notNull(),
    providerSubject: text('provider_subject').notNull(), // email: normalized email; github: numeric id; google: sub
    emailNormalized: text('email_normalized'), // NFKC, trimmed, lower-case; no plus/dot folding
    emailVerifiedAt: tz('email_verified_at'),
    displayName: text('display_name'), // github login or google name
    linkedAt: tz('linked_at').notNull().defaultNow(),
    lastUsedAt: tz('last_used_at'),
  },
  (t) => [
    unique('user_identities_provider_subject_uq').on(t.provider, t.providerSubject),
    index('user_identities_user_idx').on(t.userId),
    index('user_identities_email_idx').on(t.emailNormalized),
    check(
      'user_identities_email_ck',
      sql`${t.provider} <> 'email' or (${t.emailNormalized} is not null and ${t.emailNormalized} = ${t.providerSubject} and ${t.emailVerifiedAt} is not null)`,
    ),
    check(
      'user_identities_email_norm_ck',
      sql`${t.emailNormalized} is null or ${t.emailNormalized} = lower(${t.emailNormalized})`,
    ),
  ],
);

export const emailOtps = pgTable(
  'email_otps',
  {
    id: pk(), // returned to the browser as challengeId
    emailNormalized: text('email_normalized').notNull(),
    purpose: otpPurposeEnum('purpose').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    codeHmac: char('code_hmac', { length: 64 }).notNull(),
    bindingHash: char('binding_hash', { length: 64 }).notNull(), // sha256 of the pre-auth cookie
    status: otpStatusEnum('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    maxAttempts: smallint('max_attempts').notNull().default(5),
    requestIpHash: char('request_ip_hash', { length: 64 }).notNull(),
    expiresAt: tz('expires_at').notNull(),
    consumedAt: tz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('email_otps_one_pending_uq')
      .on(t.emailNormalized, t.purpose)
      .where(sql`${t.status} = 'pending'`),
    index('email_otps_email_created_idx').on(t.emailNormalized, t.createdAt),
    index('email_otps_expires_idx').on(t.expiresAt),
    check('email_otps_attempts_ck', sql`${t.attempts} between 0 and ${t.maxAttempts}`),
    check(
      'email_otps_consumed_ck',
      sql`(${t.status} = 'consumed') = (${t.consumedAt} is not null)`,
    ),
    check('email_otps_user_ck', sql`${t.purpose} = 'login' or ${t.userId} is not null`),
    check('email_otps_expiry_ck', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: char('token_hash', { length: 64 }).notNull(), // sha256 hex of the cookie value
    authMethod: authMethodEnum('auth_method').notNull(),
    userAgent: text('user_agent'),
    ipHash: char('ip_hash', { length: 64 }),
    authenticatedAt: tz('authenticated_at').notNull().defaultNow(), // step-up refreshes this
    lastSeenAt: tz('last_seen_at').notNull().defaultNow(),
    idleExpiresAt: tz('idle_expires_at').notNull(),
    expiresAt: tz('expires_at').notNull(),
    revokedAt: tz('revoked_at'),
    revokedReason: text('revoked_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('sessions_token_hash_uq').on(t.tokenHash),
    index('sessions_user_active_idx')
      .on(t.userId)
      .where(sql`${t.revokedAt} is null`),
    index('sessions_expires_idx').on(t.expiresAt),
    check('sessions_expiry_ck', sql`${t.idleExpiresAt} <= ${t.expiresAt}`),
    check('sessions_revoked_ck', sql`(${t.revokedAt} is null) = (${t.revokedReason} is null)`),
  ],
);

export const oauthStates = pgTable(
  'oauth_states',
  {
    id: pk(),
    stateHash: char('state_hash', { length: 64 }).notNull(),
    provider: identityProviderEnum('provider').notNull(),
    intent: oauthIntentEnum('intent').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    codeVerifierEnc: text('code_verifier_enc').notNull(),
    nonce: text('nonce'), // google only
    returnTo: text('return_to').notNull().default('/'),
    bindingHash: char('binding_hash', { length: 64 }).notNull(),
    expiresAt: tz('expires_at').notNull(),
    consumedAt: tz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('oauth_states_state_hash_uq').on(t.stateHash),
    index('oauth_states_expires_idx').on(t.expiresAt),
    check('oauth_states_provider_ck', sql`${t.provider} in ('github', 'google')`),
    check('oauth_states_nonce_ck', sql`(${t.provider} = 'google') = (${t.nonce} is not null)`),
    check(
      'oauth_states_link_ck',
      sql`(${t.intent} = 'link') = (${t.userId} is not null and ${t.sessionId} is not null)`,
    ),
    check(
      'oauth_states_return_to_ck',
      sql`${t.returnTo} like '/%' and ${t.returnTo} not like '//%' and position('\\' in ${t.returnTo}) = 0`,
    ),
  ],
);

// Short-lived proof that the browser controls an external identity.
export const identityTickets = pgTable(
  'identity_tickets',
  {
    id: pk(),
    kind: identityTicketKindEnum('kind').notNull(),
    ticketHash: char('ticket_hash', { length: 64 }).notNull(),
    bindingHash: char('binding_hash', { length: 64 }).notNull(),
    provider: identityProviderEnum('provider').notNull(),
    providerSubject: text('provider_subject').notNull(),
    emailNormalized: text('email_normalized'),
    emailVerified: boolean('email_verified').notNull().default(false),
    displayName: text('display_name'),
    sourceUserId: uuid('source_user_id').references(() => users.id, { onDelete: 'cascade' }), // merge: account that will be absorbed
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'cascade' }), // merge: surviving account
    expiresAt: tz('expires_at').notNull(),
    consumedAt: tz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('identity_tickets_hash_uq').on(t.ticketHash),
    index('identity_tickets_expires_idx').on(t.expiresAt),
    check(
      'identity_tickets_merge_ck',
      sql`${t.kind} <> 'merge' or (${t.sourceUserId} is not null and ${t.targetUserId} is not null and ${t.sourceUserId} <> ${t.targetUserId})`,
    ),
  ],
);
