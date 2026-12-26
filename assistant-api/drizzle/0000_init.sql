CREATE TYPE "public"."actor_type" AS ENUM('user', 'bot', 'system', 'cli');--> statement-breakpoint
CREATE TYPE "public"."attachment_source" AS ENUM('submission', 'legacy_import');--> statement-breakpoint
CREATE TYPE "public"."attachment_status" AS ENUM('pending_upload', 'uploaded', 'scanning', 'quarantined', 'promoting', 'public', 'rejected', 'expired', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."auth_method" AS ENUM('email_otp', 'password', 'github', 'google');--> statement-breakpoint
CREATE TYPE "public"."bot_client_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."bot_group_status" AS ENUM('active', 'muted', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."bot_kind" AS ENUM('onebot', 'qq_official', 'custom');--> statement-breakpoint
CREATE TYPE "public"."bot_output_mode" AS ENUM('standard', 'qq_official_safe');--> statement-breakpoint
CREATE TYPE "public"."claim_evidence" AS ENUM('verified_email', 'github_noreply_id', 'admin_review');--> statement-breakpoint
CREATE TYPE "public"."claim_status" AS ENUM('pending', 'verified', 'rejected', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."contributor_source" AS ENUM('submission', 'git_history');--> statement-breakpoint
CREATE TYPE "public"."credit_mode" AS ENUM('public', 'anonymous');--> statement-breakpoint
CREATE TYPE "public"."external_id_kind" AS ENUM('qq_number', 'user_openid', 'member_openid');--> statement-breakpoint
CREATE TYPE "public"."git_attribution" AS ENUM('alias', 'github');--> statement-breakpoint
CREATE TYPE "public"."git_batch_status" AS ENUM('open', 'merged', 'abandoned');--> statement-breakpoint
CREATE TYPE "public"."git_sync_status" AS ENUM('not_required', 'pending', 'syncing', 'pr_open', 'synced', 'failed_retryable', 'failed_terminal');--> statement-breakpoint
CREATE TYPE "public"."idempotency_status" AS ENUM('in_progress', 'completed');--> statement-breakpoint
CREATE TYPE "public"."identity_provider" AS ENUM('email', 'github', 'google');--> statement-breakpoint
CREATE TYPE "public"."identity_ticket_kind" AS ENUM('link_after_login', 'merge');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('pending', 'processing', 'done', 'failed_retryable', 'dead');--> statement-breakpoint
CREATE TYPE "public"."ledger_kind" AS ENUM('award', 'legacy_award', 'reversal', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."oauth_intent" AS ENUM('login', 'link');--> statement-breakpoint
CREATE TYPE "public"."otp_purpose" AS ENUM('login', 'link_email', 'step_up');--> statement-breakpoint
CREATE TYPE "public"."otp_status" AS ENUM('pending', 'consumed', 'expired', 'locked', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."patch_op" AS ENUM('add', 'replace_page');--> statement-breakpoint
CREATE TYPE "public"."patch_status" AS ENUM('active', 'superseded', 'retired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."point_reason" AS ENUM('quick_fix', 'faq_guide', 'event_entry', 'page_revision', 'course_material', 'major_guide');--> statement-breakpoint
CREATE TYPE "public"."review_action" AS ENUM('claim', 'release', 'approve', 'reject', 'request_changes', 'comment');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('draft', 'submitted', 'in_review', 'approved', 'rejected', 'changes_requested', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."submission_type" AS ENUM('course_material', 'event_entry', 'page_revision', 'faq_guide', 'quick_fix');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('student', 'reviewer', 'admin');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('active', 'suspended', 'merged', 'deleted');--> statement-breakpoint
CREATE TABLE "email_otps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_normalized" text NOT NULL,
	"purpose" "otp_purpose" NOT NULL,
	"user_id" uuid,
	"code_hmac" char(64) NOT NULL,
	"binding_hash" char(64) NOT NULL,
	"status" "otp_status" DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"max_attempts" smallint DEFAULT 5 NOT NULL,
	"request_ip_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_otps_attempts_ck" CHECK ("email_otps"."attempts" between 0 and "email_otps"."max_attempts"),
	CONSTRAINT "email_otps_consumed_ck" CHECK (("email_otps"."status" = 'consumed') = ("email_otps"."consumed_at" is not null)),
	CONSTRAINT "email_otps_user_ck" CHECK ("email_otps"."purpose" = 'login' or "email_otps"."user_id" is not null),
	CONSTRAINT "email_otps_expiry_ck" CHECK ("email_otps"."expires_at" > "email_otps"."created_at")
);
--> statement-breakpoint
CREATE TABLE "identity_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "identity_ticket_kind" NOT NULL,
	"ticket_hash" char(64) NOT NULL,
	"binding_hash" char(64) NOT NULL,
	"provider" "identity_provider" NOT NULL,
	"provider_subject" text NOT NULL,
	"email_normalized" text,
	"email_verified" boolean DEFAULT false NOT NULL,
	"display_name" text,
	"source_user_id" uuid,
	"target_user_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_tickets_hash_uq" UNIQUE("ticket_hash"),
	CONSTRAINT "identity_tickets_merge_ck" CHECK ("identity_tickets"."kind" <> 'merge' or ("identity_tickets"."source_user_id" is not null and "identity_tickets"."target_user_id" is not null and "identity_tickets"."source_user_id" <> "identity_tickets"."target_user_id"))
);
--> statement-breakpoint
CREATE TABLE "oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state_hash" char(64) NOT NULL,
	"provider" "identity_provider" NOT NULL,
	"intent" "oauth_intent" NOT NULL,
	"user_id" uuid,
	"session_id" uuid,
	"code_verifier_enc" text NOT NULL,
	"nonce" text,
	"return_to" text DEFAULT '/' NOT NULL,
	"binding_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_states_state_hash_uq" UNIQUE("state_hash"),
	CONSTRAINT "oauth_states_provider_ck" CHECK ("oauth_states"."provider" in ('github', 'google')),
	CONSTRAINT "oauth_states_nonce_ck" CHECK (("oauth_states"."provider" = 'google') = ("oauth_states"."nonce" is not null)),
	CONSTRAINT "oauth_states_link_ck" CHECK (("oauth_states"."intent" = 'link') = ("oauth_states"."user_id" is not null and "oauth_states"."session_id" is not null)),
	CONSTRAINT "oauth_states_return_to_ck" CHECK ("oauth_states"."return_to" like '/%' and "oauth_states"."return_to" not like '//%' and position('\' in "oauth_states"."return_to") = 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" char(64) NOT NULL,
	"auth_method" "auth_method" NOT NULL,
	"user_agent" text,
	"ip_hash" char(64),
	"authenticated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "sessions_expiry_ck" CHECK ("sessions"."idle_expires_at" <= "sessions"."expires_at"),
	CONSTRAINT "sessions_revoked_ck" CHECK (("sessions"."revoked_at" is null) = ("sessions"."revoked_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "identity_provider" NOT NULL,
	"provider_subject" text NOT NULL,
	"email_normalized" text,
	"email_verified_at" timestamp with time zone,
	"display_name" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "user_identities_provider_subject_uq" UNIQUE("provider","provider_subject"),
	CONSTRAINT "user_identities_email_ck" CHECK ("user_identities"."provider" <> 'email' or ("user_identities"."email_normalized" is not null and "user_identities"."email_normalized" = "user_identities"."provider_subject" and "user_identities"."email_verified_at" is not null)),
	CONSTRAINT "user_identities_email_norm_ck" CHECK ("user_identities"."email_normalized" is null or "user_identities"."email_normalized" = lower("user_identities"."email_normalized"))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"bio" text,
	"role" "user_role" DEFAULT 'student' NOT NULL,
	"status" "user_status" DEFAULT 'active' NOT NULL,
	"merged_into_user_id" uuid,
	"password_hash" text,
	"password_updated_at" timestamp with time zone,
	"is_profile_public" boolean DEFAULT true NOT NULL,
	"is_on_leaderboard" boolean DEFAULT true NOT NULL,
	"git_attribution" "git_attribution" DEFAULT 'alias' NOT NULL,
	"handle_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_handle_ck" CHECK ("users"."handle" ~ '^[a-z0-9][a-z0-9-]{2,29}$'),
	CONSTRAINT "users_display_name_ck" CHECK (char_length("users"."display_name") between 1 and 40),
	CONSTRAINT "users_bio_ck" CHECK ("users"."bio" is null or char_length("users"."bio") <= 200),
	CONSTRAINT "users_merged_ck" CHECK (("users"."status" = 'merged') = ("users"."merged_into_user_id" is not null)),
	CONSTRAINT "users_not_self_merged_ck" CHECK ("users"."merged_into_user_id" is null or "users"."merged_into_user_id" <> "users"."id"),
	CONSTRAINT "users_password_ck" CHECK (("users"."password_hash" is null) = ("users"."password_updated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "attachment_source" DEFAULT 'submission' NOT NULL,
	"uploader_user_id" uuid,
	"status" "attachment_status" DEFAULT 'pending_upload' NOT NULL,
	"original_name" text NOT NULL,
	"extension" text NOT NULL,
	"declared_mime" text NOT NULL,
	"detected_mime" text,
	"size_bytes" bigint NOT NULL,
	"sha256" char(64) NOT NULL,
	"sha256_verified_at" timestamp with time zone,
	"course_key" text,
	"quarantine_key" text,
	"source_etag" text,
	"public_key" text,
	"scan_result" jsonb,
	"reject_code" text,
	"upload_expires_at" timestamp with time zone,
	"uploaded_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_source_ck" CHECK (("attachments"."source" = 'submission' and "attachments"."uploader_user_id" is not null and "attachments"."quarantine_key" is not null) or ("attachments"."source" = 'legacy_import' and "attachments"."uploader_user_id" is null and "attachments"."quarantine_key" is null and "attachments"."public_key" is not null and "attachments"."status" in ('promoting', 'public', 'deleted'))),
	CONSTRAINT "attachments_public_ck" CHECK ("attachments"."status" not in ('promoting', 'public') or ("attachments"."public_key" is not null and "attachments"."course_key" is not null and "attachments"."detected_mime" is not null and "attachments"."scan_result" is not null and "attachments"."sha256_verified_at" is not null)),
	CONSTRAINT "attachments_published_ck" CHECK ("attachments"."status" <> 'public' or "attachments"."published_at" is not null),
	CONSTRAINT "attachments_reject_ck" CHECK ("attachments"."status" <> 'rejected' or "attachments"."reject_code" is not null),
	CONSTRAINT "attachments_deleted_ck" CHECK (("attachments"."status" = 'deleted') = ("attachments"."deleted_at" is not null)),
	CONSTRAINT "attachments_size_ck" CHECK ("attachments"."size_bytes" > 0 and "attachments"."size_bytes" <= case when "attachments"."source" = 'legacy_import' then 209715200 else 104857600 end),
	CONSTRAINT "attachments_sha256_ck" CHECK ("attachments"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "attachments_extension_ck" CHECK ("attachments"."extension" ~ '^[a-z0-9]{1,8}$'),
	CONSTRAINT "attachments_name_ck" CHECK (char_length("attachments"."original_name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "moderation_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"reviewer_user_id" uuid NOT NULL,
	"action" "review_action" NOT NULL,
	"points" smallint,
	"point_reason" "point_reason",
	"note_to_author" text,
	"internal_note" text,
	"resolution" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_reviews_points_ck" CHECK (("moderation_reviews"."action" = 'approve') = ("moderation_reviews"."points" is not null and "moderation_reviews"."point_reason" is not null)),
	CONSTRAINT "moderation_reviews_resolution_ck" CHECK ("moderation_reviews"."resolution" is null or "moderation_reviews"."action" = 'approve'),
	CONSTRAINT "moderation_reviews_note_ck" CHECK ("moderation_reviews"."action" not in ('reject', 'request_changes') or char_length(coalesce("moderation_reviews"."note_to_author", '')) >= 2)
);
--> statement-breakpoint
CREATE TABLE "submission_attachments" (
	"submission_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submission_attachments_pk" PRIMARY KEY("submission_id","attachment_id"),
	CONSTRAINT "submission_attachments_attachment_uq" UNIQUE("attachment_id"),
	CONSTRAINT "submission_attachments_position_uq" UNIQUE("submission_id","position"),
	CONSTRAINT "submission_attachments_position_ck" CHECK ("submission_attachments"."position" between 0 and 4)
);
--> statement-breakpoint
CREATE TABLE "submission_revisions" (
	"submission_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"title" text NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_version" smallint NOT NULL,
	"payload_sha256" char(64) NOT NULL,
	"attachment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submission_revisions_pk" PRIMARY KEY("submission_id","revision_no"),
	CONSTRAINT "submission_revisions_no_ck" CHECK ("submission_revisions"."revision_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_user_id" uuid NOT NULL,
	"type" "submission_type" NOT NULL,
	"status" "submission_status" DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_version" smallint DEFAULT 1 NOT NULL,
	"target_key" text,
	"page_path" text,
	"credit_mode" "credit_mode" DEFAULT 'public' NOT NULL,
	"current_revision_no" integer DEFAULT 0 NOT NULL,
	"lock_version" integer DEFAULT 1 NOT NULL,
	"claimed_by_user_id" uuid,
	"claim_expires_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"awarded_points" smallint,
	"git_sync_status" "git_sync_status" DEFAULT 'not_required' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submissions_title_ck" CHECK (char_length("submissions"."title") between 2 and 80),
	CONSTRAINT "submissions_target_ck" CHECK (("submissions"."target_key" is null or char_length("submissions"."target_key") between 1 and 200) and ("submissions"."status" in ('draft', 'withdrawn') or ("submissions"."target_key" is not null and "submissions"."page_path" is not null))),
	CONSTRAINT "submissions_revision_ck" CHECK ("submissions"."current_revision_no" >= 0 and ("submissions"."status" in ('draft', 'withdrawn') or "submissions"."current_revision_no" >= 1)),
	CONSTRAINT "submissions_claim_ck" CHECK (("submissions"."status" = 'in_review') = ("submissions"."claimed_by_user_id" is not null and "submissions"."claim_expires_at" is not null)),
	CONSTRAINT "submissions_claim_pair_ck" CHECK (("submissions"."claimed_by_user_id" is null) = ("submissions"."claim_expires_at" is null)),
	CONSTRAINT "submissions_decided_ck" CHECK (("submissions"."status" in ('approved', 'rejected')) = ("submissions"."decided_by_user_id" is not null and "submissions"."decided_at" is not null)),
	CONSTRAINT "submissions_no_self_review_ck" CHECK (("submissions"."claimed_by_user_id" is null or "submissions"."claimed_by_user_id" <> "submissions"."author_user_id") and ("submissions"."decided_by_user_id" is null or "submissions"."decided_by_user_id" <> "submissions"."author_user_id")),
	CONSTRAINT "submissions_points_ck" CHECK (("submissions"."status" = 'approved') = ("submissions"."awarded_points" is not null) and ("submissions"."awarded_points" is null or "submissions"."awarded_points" between 0 and 100)),
	CONSTRAINT "submissions_sync_ck" CHECK ("submissions"."status" = 'approved' or "submissions"."git_sync_status" = 'not_required')
);
--> statement-breakpoint
CREATE TABLE "contribution_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "ledger_kind" NOT NULL,
	"delta_points" integer NOT NULL,
	"reason_code" "point_reason",
	"semester_key" text NOT NULL,
	"submission_id" uuid,
	"git_claim_id" uuid,
	"reverses_ledger_id" uuid,
	"merged_into_ledger_id" uuid,
	"reviewer_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_semester_ck" CHECK ("contribution_ledger"."semester_key" ~ '^20[0-9]{2}-(Spring|Fall)$'),
	CONSTRAINT "ledger_points_nonzero_ck" CHECK ("contribution_ledger"."delta_points" <> 0 or ("contribution_ledger"."kind" = 'award' and "contribution_ledger"."merged_into_ledger_id" is not null)),
	CONSTRAINT "ledger_merged_ck" CHECK ("contribution_ledger"."merged_into_ledger_id" is null or ("contribution_ledger"."kind" = 'award' and "contribution_ledger"."reason_code" in ('quick_fix', 'page_revision') and "contribution_ledger"."delta_points" between 0 and 30)),
	CONSTRAINT "ledger_reviewer_ck" CHECK ("contribution_ledger"."kind" = 'legacy_award' or "contribution_ledger"."reviewer_id" is not null),
	CONSTRAINT "ledger_award_ck" CHECK ("contribution_ledger"."kind" <> 'award' or ("contribution_ledger"."submission_id" is not null and "contribution_ledger"."reason_code" is not null and "contribution_ledger"."git_claim_id" is null and "contribution_ledger"."reverses_ledger_id" is null)),
	CONSTRAINT "ledger_award_bounds_ck" CHECK ("contribution_ledger"."kind" <> 'award' or "contribution_ledger"."merged_into_ledger_id" is not null or case "contribution_ledger"."reason_code" when 'quick_fix' then "contribution_ledger"."delta_points" between 5 and 10 when 'course_material' then "contribution_ledger"."delta_points" between 30 and 50 when 'major_guide' then "contribution_ledger"."delta_points" between 60 and 100 else "contribution_ledger"."delta_points" between 15 and 30 end),
	CONSTRAINT "ledger_legacy_ck" CHECK ("contribution_ledger"."kind" <> 'legacy_award' or ("contribution_ledger"."git_claim_id" is not null and "contribution_ledger"."submission_id" is null and "contribution_ledger"."reverses_ledger_id" is null and "contribution_ledger"."delta_points" between 1 and 50)),
	CONSTRAINT "ledger_reversal_ck" CHECK (("contribution_ledger"."kind" = 'reversal') = ("contribution_ledger"."reverses_ledger_id" is not null)),
	CONSTRAINT "ledger_adjustment_ck" CHECK ("contribution_ledger"."kind" <> 'adjustment' or ("contribution_ledger"."delta_points" between -200 and 200 and "contribution_ledger"."git_claim_id" is null)),
	CONSTRAINT "ledger_note_ck" CHECK ("contribution_ledger"."kind" not in ('reversal', 'adjustment') or char_length(coalesce("contribution_ledger"."note", '')) >= 4)
);
--> statement-breakpoint
CREATE TABLE "git_authors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_hmac" char(64) NOT NULL,
	"email_masked" text NOT NULL,
	"author_name" text NOT NULL,
	"github_user_id" text,
	"commit_count" integer NOT NULL,
	"commits_by_semester" jsonb NOT NULL,
	"first_commit_at" timestamp with time zone NOT NULL,
	"last_commit_at" timestamp with time zone NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_authors_email_hmac_uq" UNIQUE("email_hmac"),
	CONSTRAINT "git_authors_count_ck" CHECK ("git_authors"."commit_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "git_identity_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"git_author_id" uuid NOT NULL,
	"evidence" "claim_evidence" NOT NULL,
	"status" "claim_status" DEFAULT 'pending' NOT NULL,
	"statement" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_identity_claims_decided_ck" CHECK (("git_identity_claims"."status" = 'pending') = ("git_identity_claims"."decided_at" is null)),
	CONSTRAINT "git_identity_claims_admin_ck" CHECK ("git_identity_claims"."evidence" <> 'admin_review' or "git_identity_claims"."status" = 'pending' or "git_identity_claims"."decided_by_user_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "page_contributors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_path" text NOT NULL,
	"source" "contributor_source" NOT NULL,
	"user_id" uuid,
	"submission_id" uuid,
	"git_author_id" uuid,
	"credit_mode" "credit_mode" DEFAULT 'public' NOT NULL,
	"contribution_count" integer DEFAULT 1 NOT NULL,
	"last_contributed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "page_contributors_source_ck" CHECK (("page_contributors"."source" = 'submission' and "page_contributors"."user_id" is not null and "page_contributors"."submission_id" is not null and "page_contributors"."git_author_id" is null) or ("page_contributors"."source" = 'git_history' and "page_contributors"."git_author_id" is not null and "page_contributors"."submission_id" is null and "page_contributors"."user_id" is null)),
	CONSTRAINT "page_contributors_path_ck" CHECK ("page_contributors"."page_path" like '/%'),
	CONSTRAINT "page_contributors_count_ck" CHECK ("page_contributors"."contribution_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "git_sync_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch" text NOT NULL,
	"status" "git_batch_status" DEFAULT 'open' NOT NULL,
	"base_sha" text,
	"head_sha" text,
	"pr_number" integer,
	"pr_url" text,
	"merge_commit_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_sync_batches_merged_ck" CHECK (("git_sync_batches"."status" = 'merged') = ("git_sync_batches"."merge_commit_sha" is not null))
);
--> statement-breakpoint
CREATE TABLE "git_sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"status" "git_sync_status" DEFAULT 'pending' NOT NULL,
	"batch_id" uuid,
	"isolated" boolean DEFAULT false NOT NULL,
	"credit_trailer" text NOT NULL,
	"resolution" jsonb,
	"commit_sha" text,
	"merge_commit_sha" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"max_attempts" smallint DEFAULT 8 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by" text,
	"locked_until" timestamp with time zone,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_sync_jobs_submission_uq" UNIQUE("submission_id"),
	CONSTRAINT "git_sync_jobs_required_ck" CHECK ("git_sync_jobs"."status" <> 'not_required'),
	CONSTRAINT "git_sync_jobs_lock_ck" CHECK (("git_sync_jobs"."locked_by" is null) = ("git_sync_jobs"."locked_until" is null)),
	CONSTRAINT "git_sync_jobs_pr_ck" CHECK ("git_sync_jobs"."status" <> 'pr_open' or "git_sync_jobs"."batch_id" is not null),
	CONSTRAINT "git_sync_jobs_synced_ck" CHECK ("git_sync_jobs"."status" <> 'synced' or "git_sync_jobs"."merge_commit_sha" is not null),
	CONSTRAINT "git_sync_jobs_taken_down_ck" CHECK ("git_sync_jobs"."last_error_code" is distinct from 'taken_down' or "git_sync_jobs"."status" = 'failed_terminal'),
	CONSTRAINT "git_sync_jobs_attempts_ck" CHECK ("git_sync_jobs"."attempts" between 0 and "git_sync_jobs"."max_attempts")
);
--> statement-breakpoint
CREATE TABLE "knowledge_patch_chunks" (
	"patch_id" uuid NOT NULL,
	"ordinal" smallint NOT NULL,
	"chunk" jsonb NOT NULL,
	"embedding" real[],
	"embedding_model" text,
	"embedded_at" timestamp with time zone,
	CONSTRAINT "knowledge_patch_chunks_pk" PRIMARY KEY("patch_id","ordinal"),
	CONSTRAINT "knowledge_patch_chunks_embedding_ck" CHECK (("knowledge_patch_chunks"."embedding" is null) = ("knowledge_patch_chunks"."embedding_model" is null) and ("knowledge_patch_chunks"."embedding" is null) = ("knowledge_patch_chunks"."embedded_at" is null))
);
--> statement-breakpoint
CREATE TABLE "knowledge_patches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"op" "patch_op" NOT NULL,
	"target_url" text NOT NULL,
	"page_source" text,
	"status" "patch_status" DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"synced_commit" text,
	"removal_commit" text,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_patches_submission_uq" UNIQUE("submission_id"),
	CONSTRAINT "knowledge_patches_url_ck" CHECK ("knowledge_patches"."target_url" like '/%' and position('#' in "knowledge_patches"."target_url") = 0),
	CONSTRAINT "knowledge_patches_source_ck" CHECK ("knowledge_patches"."op" <> 'replace_page' or "knowledge_patches"."page_source" is not null),
	CONSTRAINT "knowledge_patches_retired_ck" CHECK (("knowledge_patches"."status" = 'active') = ("knowledge_patches"."retired_at" is null)),
	CONSTRAINT "knowledge_patches_removal_ck" CHECK ("knowledge_patches"."removal_commit" is null or ("knowledge_patches"."page_source" = '' and "knowledge_patches"."removal_commit" ~ '^[0-9a-f]{40}$')),
	CONSTRAINT "knowledge_patches_commit_ck" CHECK ("knowledge_patches"."synced_commit" is null or "knowledge_patches"."synced_commit" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
CREATE TABLE "outbox_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"max_attempts" smallint DEFAULT 8 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by" text,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "outbox_jobs_dedupe_uq" UNIQUE("dedupe_key"),
	CONSTRAINT "outbox_jobs_topic_ck" CHECK ("outbox_jobs"."topic" in ('attachment.scan', 'attachment.promote', 'attachment.delete_object', 'knowledge.embed', 'knowledge.reindex', 'bot.fanout', 'git_authors.refresh')),
	CONSTRAINT "outbox_jobs_lock_ck" CHECK (("outbox_jobs"."locked_by" is null) = ("outbox_jobs"."locked_until" is null)),
	CONSTRAINT "outbox_jobs_finished_ck" CHECK (("outbox_jobs"."status" in ('done', 'dead')) = ("outbox_jobs"."finished_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "bot_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" "bot_kind" NOT NULL,
	"status" "bot_client_status" DEFAULT 'active' NOT NULL,
	"output_mode" "bot_output_mode" NOT NULL,
	"scopes" text[] NOT NULL,
	"secret_enc" text NOT NULL,
	"previous_secret_enc" text,
	"previous_secret_expires_at" timestamp with time zone,
	"ip_allowlist" text[] DEFAULT '{}'::text[] NOT NULL,
	"webhook_url" text,
	"webhook_secret_enc" text,
	"qq_app_id" text,
	"qq_app_secret_enc" text,
	"created_by_user_id" uuid NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_clients_key_id_uq" UNIQUE("key_id"),
	CONSTRAINT "bot_clients_key_id_ck" CHECK ("bot_clients"."key_id" ~ '^bk_[0-9A-Z]{12}$'),
	CONSTRAINT "bot_clients_scopes_ck" CHECK (cardinality("bot_clients"."scopes") > 0 and "bot_clients"."scopes" <@ array['bot:read', 'bot:ask', 'bot:bind']::text[]),
	CONSTRAINT "bot_clients_official_ck" CHECK ("bot_clients"."kind" <> 'qq_official' or ("bot_clients"."output_mode" = 'qq_official_safe' and "bot_clients"."qq_app_id" is not null)),
	CONSTRAINT "bot_clients_rotation_ck" CHECK (("bot_clients"."previous_secret_enc" is null) = ("bot_clients"."previous_secret_expires_at" is null)),
	CONSTRAINT "bot_clients_webhook_ck" CHECK (("bot_clients"."webhook_url" is null) = ("bot_clients"."webhook_secret_enc" is null) and ("bot_clients"."webhook_url" is null or "bot_clients"."webhook_url" like 'https://%'))
);
--> statement-breakpoint
CREATE TABLE "bot_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_client_id" uuid NOT NULL,
	"external_group_id" text NOT NULL,
	"display_name" text,
	"status" "bot_group_status" DEFAULT 'active' NOT NULL,
	"ask_per_minute" smallint DEFAULT 10 NOT NULL,
	"ask_per_day" integer DEFAULT 200 NOT NULL,
	"proactive_enabled" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_groups_external_uq" UNIQUE("bot_client_id","external_group_id"),
	CONSTRAINT "bot_groups_limits_ck" CHECK ("bot_groups"."ask_per_minute" between 0 and 60 and "bot_groups"."ask_per_day" between 0 and 5000)
);
--> statement-breakpoint
CREATE TABLE "bot_inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_client_id" uuid NOT NULL,
	"external_message_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"replies_sent" smallint DEFAULT 0 NOT NULL,
	"reply_deadline_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_inbound_events_message_uq" UNIQUE("bot_client_id","external_message_id"),
	CONSTRAINT "bot_inbound_events_replies_ck" CHECK ("bot_inbound_events"."replies_sent" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"bot_delivered_at" timestamp with time zone,
	"bot_client_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_dedupe_uq" UNIQUE("dedupe_key"),
	CONSTRAINT "notifications_kind_ck" CHECK ("notifications"."kind" in ('submission.approved', 'submission.rejected', 'submission.changes_requested', 'points.adjusted', 'git_claim.decided'))
);
--> statement-breakpoint
CREATE TABLE "qq_bind_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hmac" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"consumed_binding_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "qq_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_client_id" uuid NOT NULL,
	"platform" "bot_kind" NOT NULL,
	"external_id_kind" "external_id_kind" NOT NULL,
	"external_user_hmac" char(64) NOT NULL,
	"external_user_enc" text NOT NULL,
	"external_user_masked" text NOT NULL,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unbound_at" timestamp with time zone,
	CONSTRAINT "qq_bindings_kind_ck" CHECK ("qq_bindings"."platform" <> 'qq_official' or "qq_bindings"."external_id_kind" in ('user_openid', 'member_openid'))
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_client_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"response_status" smallint,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_deliveries_once_uq" UNIQUE("bot_client_id","notification_id"),
	CONSTRAINT "webhook_deliveries_done_ck" CHECK (("webhook_deliveries"."status" = 'done') = ("webhook_deliveries"."delivered_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" "actor_type" NOT NULL,
	"actor_user_id" uuid,
	"actor_bot_client_id" uuid,
	"actor_label" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"ip_hash" char(64),
	"request_id" text,
	CONSTRAINT "audit_logs_actor_ck" CHECK (("audit_logs"."actor_type" = 'user' and "audit_logs"."actor_user_id" is not null) or ("audit_logs"."actor_type" = 'bot' and "audit_logs"."actor_bot_client_id" is not null) or ("audit_logs"."actor_type" in ('system', 'cli') and "audit_logs"."actor_label" is not null))
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"actor_key" text NOT NULL,
	"route" text NOT NULL,
	"key" text NOT NULL,
	"request_sha256" char(64) NOT NULL,
	"status" "idempotency_status" DEFAULT 'in_progress' NOT NULL,
	"response_status" smallint,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("actor_key","route","key"),
	CONSTRAINT "idempotency_keys_key_ck" CHECK (char_length("idempotency_keys"."key") between 8 and 128),
	CONSTRAINT "idempotency_keys_done_ck" CHECK (("idempotency_keys"."status" = 'completed') = ("idempotency_keys"."response_status" is not null and "idempotency_keys"."response_body" is not null))
);
--> statement-breakpoint
ALTER TABLE "email_otps" ADD CONSTRAINT "email_otps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_tickets" ADD CONSTRAINT "identity_tickets_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_tickets" ADD CONSTRAINT "identity_tickets_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_merged_into_user_id_users_id_fk" FOREIGN KEY ("merged_into_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploader_user_id_users_id_fk" FOREIGN KEY ("uploader_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reviews" ADD CONSTRAINT "moderation_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reviews" ADD CONSTRAINT "moderation_reviews_revision_fk" FOREIGN KEY ("submission_id","revision_no") REFERENCES "public"."submission_revisions"("submission_id","revision_no") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_attachments" ADD CONSTRAINT "submission_attachments_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_attachments" ADD CONSTRAINT "submission_attachments_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_revisions" ADD CONSTRAINT "submission_revisions_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_revisions" ADD CONSTRAINT "submission_revisions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_claimed_by_user_id_users_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_git_claim_id_git_identity_claims_id_fk" FOREIGN KEY ("git_claim_id") REFERENCES "public"."git_identity_claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_reverses_ledger_id_contribution_ledger_id_fk" FOREIGN KEY ("reverses_ledger_id") REFERENCES "public"."contribution_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_merged_into_ledger_id_contribution_ledger_id_fk" FOREIGN KEY ("merged_into_ledger_id") REFERENCES "public"."contribution_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_ledger" ADD CONSTRAINT "contribution_ledger_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_identity_claims" ADD CONSTRAINT "git_identity_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_identity_claims" ADD CONSTRAINT "git_identity_claims_git_author_id_git_authors_id_fk" FOREIGN KEY ("git_author_id") REFERENCES "public"."git_authors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_identity_claims" ADD CONSTRAINT "git_identity_claims_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_contributors" ADD CONSTRAINT "page_contributors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_contributors" ADD CONSTRAINT "page_contributors_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_contributors" ADD CONSTRAINT "page_contributors_git_author_id_git_authors_id_fk" FOREIGN KEY ("git_author_id") REFERENCES "public"."git_authors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_sync_jobs" ADD CONSTRAINT "git_sync_jobs_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_sync_jobs" ADD CONSTRAINT "git_sync_jobs_batch_id_git_sync_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."git_sync_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_patch_chunks" ADD CONSTRAINT "knowledge_patch_chunks_patch_id_knowledge_patches_id_fk" FOREIGN KEY ("patch_id") REFERENCES "public"."knowledge_patches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_patches" ADD CONSTRAINT "knowledge_patches_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_clients" ADD CONSTRAINT "bot_clients_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_groups" ADD CONSTRAINT "bot_groups_bot_client_id_bot_clients_id_fk" FOREIGN KEY ("bot_client_id") REFERENCES "public"."bot_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_inbound_events" ADD CONSTRAINT "bot_inbound_events_bot_client_id_bot_clients_id_fk" FOREIGN KEY ("bot_client_id") REFERENCES "public"."bot_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_bot_client_id_bot_clients_id_fk" FOREIGN KEY ("bot_client_id") REFERENCES "public"."bot_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qq_bind_codes" ADD CONSTRAINT "qq_bind_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qq_bind_codes" ADD CONSTRAINT "qq_bind_codes_consumed_binding_id_qq_bindings_id_fk" FOREIGN KEY ("consumed_binding_id") REFERENCES "public"."qq_bindings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qq_bindings" ADD CONSTRAINT "qq_bindings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qq_bindings" ADD CONSTRAINT "qq_bindings_bot_client_id_bot_clients_id_fk" FOREIGN KEY ("bot_client_id") REFERENCES "public"."bot_clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_bot_client_id_bot_clients_id_fk" FOREIGN KEY ("bot_client_id") REFERENCES "public"."bot_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_otps_one_pending_uq" ON "email_otps" USING btree ("email_normalized","purpose") WHERE "email_otps"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "email_otps_email_created_idx" ON "email_otps" USING btree ("email_normalized","created_at");--> statement-breakpoint
CREATE INDEX "email_otps_expires_idx" ON "email_otps" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "identity_tickets_expires_idx" ON "identity_tickets" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_states_expires_idx" ON "oauth_states" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_user_active_idx" ON "sessions" USING btree ("user_id") WHERE "sessions"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "user_identities_user_idx" ON "user_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_identities_email_idx" ON "user_identities" USING btree ("email_normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "users_handle_uq" ON "users" USING btree ("handle");--> statement-breakpoint
CREATE INDEX "users_role_idx" ON "users" USING btree ("role") WHERE "users"."role" <> 'student';--> statement-breakpoint
CREATE INDEX "users_merged_into_idx" ON "users" USING btree ("merged_into_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_quarantine_key_uq" ON "attachments" USING btree ("quarantine_key");--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_public_key_uq" ON "attachments" USING btree ("public_key") WHERE "attachments"."status" in ('promoting', 'public');--> statement-breakpoint
CREATE INDEX "attachments_uploader_created_idx" ON "attachments" USING btree ("uploader_user_id","created_at");--> statement-breakpoint
CREATE INDEX "attachments_sha256_idx" ON "attachments" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "attachments_sweep_idx" ON "attachments" USING btree ("status","updated_at") WHERE "attachments"."status" not in ('public', 'deleted');--> statement-breakpoint
CREATE INDEX "moderation_reviews_submission_idx" ON "moderation_reviews" USING btree ("submission_id","created_at");--> statement-breakpoint
CREATE INDEX "moderation_reviews_reviewer_idx" ON "moderation_reviews" USING btree ("reviewer_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_reviews_one_decision_uq" ON "moderation_reviews" USING btree ("submission_id") WHERE "moderation_reviews"."action" in ('approve', 'reject');--> statement-breakpoint
CREATE INDEX "submissions_author_idx" ON "submissions" USING btree ("author_user_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "submissions_queue_idx" ON "submissions" USING btree ("status","submitted_at","id") WHERE "submissions"."status" in ('submitted', 'in_review');--> statement-breakpoint
CREATE INDEX "submissions_type_target_idx" ON "submissions" USING btree ("type","target_key");--> statement-breakpoint
CREATE INDEX "submissions_git_sync_idx" ON "submissions" USING btree ("git_sync_status","decided_at") WHERE "submissions"."git_sync_status" not in ('not_required', 'synced');--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_one_award_per_submission_uq" ON "contribution_ledger" USING btree ("submission_id") WHERE "contribution_ledger"."kind" = 'award';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_one_reversal_per_entry_uq" ON "contribution_ledger" USING btree ("reverses_ledger_id") WHERE "contribution_ledger"."kind" = 'reversal';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_one_legacy_award_per_claim_semester_uq" ON "contribution_ledger" USING btree ("git_claim_id","semester_key") WHERE "contribution_ledger"."kind" = 'legacy_award';--> statement-breakpoint
CREATE INDEX "ledger_user_created_idx" ON "contribution_ledger" USING btree ("user_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "ledger_semester_user_idx" ON "contribution_ledger" USING btree ("semester_key","user_id");--> statement-breakpoint
CREATE INDEX "ledger_merged_into_idx" ON "contribution_ledger" USING btree ("merged_into_ledger_id");--> statement-breakpoint
CREATE INDEX "git_authors_github_user_idx" ON "git_authors" USING btree ("github_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_identity_claims_verified_uq" ON "git_identity_claims" USING btree ("git_author_id") WHERE "git_identity_claims"."status" = 'verified';--> statement-breakpoint
CREATE UNIQUE INDEX "git_identity_claims_open_uq" ON "git_identity_claims" USING btree ("git_author_id","user_id") WHERE "git_identity_claims"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "git_identity_claims_user_idx" ON "git_identity_claims" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "git_identity_claims_status_idx" ON "git_identity_claims" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "page_contributors_submission_uq" ON "page_contributors" USING btree ("page_path","submission_id") WHERE "page_contributors"."source" = 'submission';--> statement-breakpoint
CREATE UNIQUE INDEX "page_contributors_git_uq" ON "page_contributors" USING btree ("page_path","git_author_id") WHERE "page_contributors"."source" = 'git_history';--> statement-breakpoint
CREATE INDEX "page_contributors_page_idx" ON "page_contributors" USING btree ("page_path","last_contributed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "page_contributors_user_idx" ON "page_contributors" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_sync_batches_one_open_uq" ON "git_sync_batches" USING btree ("status") WHERE "git_sync_batches"."status" = 'open';--> statement-breakpoint
CREATE INDEX "git_sync_batches_branch_idx" ON "git_sync_batches" USING btree ("branch");--> statement-breakpoint
CREATE INDEX "git_sync_jobs_batch_idx" ON "git_sync_jobs" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "git_sync_jobs_due_idx" ON "git_sync_jobs" USING btree ("next_attempt_at") WHERE "git_sync_jobs"."status" in ('pending', 'syncing', 'pr_open', 'failed_retryable');--> statement-breakpoint
CREATE INDEX "knowledge_patch_chunks_missing_idx" ON "knowledge_patch_chunks" USING btree ("patch_id") WHERE "knowledge_patch_chunks"."embedding" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_patches_active_page_uq" ON "knowledge_patches" USING btree ("target_url") WHERE "knowledge_patches"."status" = 'active' and "knowledge_patches"."op" = 'replace_page';--> statement-breakpoint
CREATE INDEX "knowledge_patches_active_idx" ON "knowledge_patches" USING btree ("created_at","id") WHERE "knowledge_patches"."status" = 'active';--> statement-breakpoint
CREATE INDEX "outbox_jobs_due_idx" ON "outbox_jobs" USING btree ("next_attempt_at","created_at") WHERE "outbox_jobs"."status" in ('pending', 'processing', 'failed_retryable');--> statement-breakpoint
CREATE UNIQUE INDEX "bot_clients_qq_app_id_uq" ON "bot_clients" USING btree ("qq_app_id");--> statement-breakpoint
CREATE INDEX "bot_inbound_events_received_idx" ON "bot_inbound_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "notifications_bot_pending_idx" ON "notifications" USING btree ("user_id","created_at") WHERE "notifications"."bot_delivered_at" is null and "notifications"."kind" = 'submission.approved';--> statement-breakpoint
CREATE UNIQUE INDEX "qq_bind_codes_live_code_uq" ON "qq_bind_codes" USING btree ("code_hmac") WHERE "qq_bind_codes"."consumed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "qq_bind_codes_live_user_uq" ON "qq_bind_codes" USING btree ("user_id") WHERE "qq_bind_codes"."consumed_at" is null;--> statement-breakpoint
CREATE INDEX "qq_bind_codes_expires_idx" ON "qq_bind_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "qq_bindings_active_external_uq" ON "qq_bindings" USING btree ("bot_client_id","external_user_hmac") WHERE "qq_bindings"."unbound_at" is null;--> statement-breakpoint
CREATE INDEX "qq_bindings_user_active_idx" ON "qq_bindings" USING btree ("user_id") WHERE "qq_bindings"."unbound_at" is null;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE "webhook_deliveries"."status" in ('pending', 'processing', 'failed_retryable');--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity_type","entity_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_user_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_logs_action_idx" ON "audit_logs" USING btree ("action","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_idx" ON "idempotency_keys" USING btree ("expires_at");