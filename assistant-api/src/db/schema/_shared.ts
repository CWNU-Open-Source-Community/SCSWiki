import { pgEnum, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  userRoles,
  submissionTypes,
  submissionStatuses,
  gitSyncStatuses,
  attachmentStatuses,
  pointReasons,
  botOutputModes,
  submissionChannels,
  accessTokenKinds,
} from '@scswiki/shared/enums';

export const userRoleEnum = pgEnum('user_role', userRoles);
export const submissionTypeEnum = pgEnum('submission_type', submissionTypes);
export const submissionStatusEnum = pgEnum('submission_status', submissionStatuses);
export const gitSyncStatusEnum = pgEnum('git_sync_status', gitSyncStatuses);
export const attachmentStatusEnum = pgEnum('attachment_status', attachmentStatuses);
export const pointReasonEnum = pgEnum('point_reason', pointReasons);
export const botOutputModeEnum = pgEnum('bot_output_mode', botOutputModes);
export const submissionChannelEnum = pgEnum('submission_channel', submissionChannels);
export const accessTokenKindEnum = pgEnum('access_token_kind', accessTokenKinds);
export const deviceAuthStatusEnum = pgEnum('device_auth_status', [
  'pending',
  'approved',
  'denied',
  'consumed',
]);
export const userStatusEnum = pgEnum('user_status', ['active', 'suspended', 'merged', 'deleted']);
export const identityProviderEnum = pgEnum('identity_provider', ['email', 'github', 'google']);
export const otpPurposeEnum = pgEnum('otp_purpose', ['login', 'link_email', 'step_up']);
export const otpStatusEnum = pgEnum('otp_status', [
  'pending',
  'consumed',
  'expired',
  'locked',
  'superseded',
]);
export const oauthIntentEnum = pgEnum('oauth_intent', ['login', 'link']);
export const identityTicketKindEnum = pgEnum('identity_ticket_kind', ['link_after_login', 'merge']);
export const authMethodEnum = pgEnum('auth_method', ['email_otp', 'password', 'github', 'google']);
export const attachmentSourceEnum = pgEnum('attachment_source', ['submission', 'legacy_import']);
export const creditModeEnum = pgEnum('credit_mode', ['public', 'anonymous']);
export const gitAttributionEnum = pgEnum('git_attribution', ['alias', 'github']);
export const gitBatchStatusEnum = pgEnum('git_batch_status', ['open', 'merged', 'abandoned']);
export const reviewActionEnum = pgEnum('review_action', [
  'claim',
  'release',
  'approve',
  'reject',
  'request_changes',
  'comment',
]);
export const ledgerKindEnum = pgEnum('ledger_kind', [
  'award',
  'legacy_award',
  'reversal',
  'adjustment',
]);
export const claimStatusEnum = pgEnum('claim_status', [
  'pending',
  'verified',
  'rejected',
  'revoked',
]);
export const claimEvidenceEnum = pgEnum('claim_evidence', [
  'verified_email',
  'github_noreply_id',
  'admin_review',
]);
export const patchOpEnum = pgEnum('patch_op', ['add', 'replace_page']);
export const patchStatusEnum = pgEnum('patch_status', [
  'active',
  'superseded',
  'retired',
  'revoked',
]);
export const jobStatusEnum = pgEnum('job_status', [
  'pending',
  'processing',
  'done',
  'failed_retryable',
  'dead',
]);
export const botKindEnum = pgEnum('bot_kind', ['onebot', 'qq_official', 'custom']);
export const botClientStatusEnum = pgEnum('bot_client_status', ['active', 'disabled']);
export const botGroupStatusEnum = pgEnum('bot_group_status', ['active', 'muted', 'blocked']);
export const externalIdKindEnum = pgEnum('external_id_kind', [
  'qq_number',
  'user_openid',
  'member_openid',
]);
export const contributorSourceEnum = pgEnum('contributor_source', ['submission', 'git_history']);
export const actorTypeEnum = pgEnum('actor_type', ['user', 'bot', 'system', 'cli']);
export const idempotencyStatusEnum = pgEnum('idempotency_status', ['in_progress', 'completed']);

export const pk = () => uuid('id').primaryKey().defaultRandom();
export const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
export const createdAt = () => tz('created_at').notNull().defaultNow();
export const updatedAt = () =>
  tz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
