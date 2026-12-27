CREATE TYPE "public"."submission_channel" AS ENUM('web', 'cli', 'mcp');--> statement-breakpoint
CREATE TYPE "public"."access_token_kind" AS ENUM('device', 'manual');--> statement-breakpoint
CREATE TYPE "public"."device_auth_status" AS ENUM('pending', 'approved', 'denied', 'consumed');--> statement-breakpoint
CREATE TABLE "personal_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "access_token_kind" NOT NULL,
	"token_hash" char(64) NOT NULL,
	"token_prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"client_info" jsonb,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_access_tokens_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "personal_access_tokens_name_ck" CHECK (char_length("personal_access_tokens"."name") between 1 and 60),
	CONSTRAINT "personal_access_tokens_token_hash_ck" CHECK ("personal_access_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "personal_access_tokens_token_prefix_ck" CHECK ("personal_access_tokens"."token_prefix" ~ '^scs_pat_[A-Za-z0-9_-]{4}$'),
	CONSTRAINT "personal_access_tokens_scopes_ck" CHECK ("personal_access_tokens"."scopes" = array['contribute:read']::text[] or "personal_access_tokens"."scopes" = array['contribute:read','contribute:write']::text[]),
	CONSTRAINT "personal_access_tokens_client_ck" CHECK (("personal_access_tokens"."kind" = 'device') = ("personal_access_tokens"."client_info" is not null)),
	CONSTRAINT "personal_access_tokens_expiry_ck" CHECK ("personal_access_tokens"."expires_at" is null or "personal_access_tokens"."expires_at" > "personal_access_tokens"."created_at"),
	CONSTRAINT "personal_access_tokens_revoked_ck" CHECK (("personal_access_tokens"."revoked_at" is null) = ("personal_access_tokens"."revoked_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "device_auth_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_code_hash" char(64) NOT NULL,
	"user_code_hmac" char(64) NOT NULL,
	"status" "device_auth_status" DEFAULT 'pending' NOT NULL,
	"requested_scopes" text[] NOT NULL,
	"granted_scopes" text[],
	"client_info" jsonb NOT NULL,
	"request_ip_hash" char(64) NOT NULL,
	"user_id" uuid,
	"token_id" uuid,
	"poll_interval_seconds" smallint DEFAULT 5 NOT NULL,
	"last_polled_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_auth_requests_device_code_uq" UNIQUE("device_code_hash"),
	CONSTRAINT "device_auth_requests_user_code_uq" UNIQUE("user_code_hmac"),
	CONSTRAINT "device_auth_requests_requested_ck" CHECK ("device_auth_requests"."requested_scopes" = array['contribute:read']::text[] or "device_auth_requests"."requested_scopes" = array['contribute:read','contribute:write']::text[]),
	CONSTRAINT "device_auth_requests_granted_ck" CHECK (("device_auth_requests"."status" in ('approved', 'consumed')) = ("device_auth_requests"."granted_scopes" is not null) and ("device_auth_requests"."granted_scopes" is null or ("device_auth_requests"."granted_scopes" <@ "device_auth_requests"."requested_scopes" and 'contribute:read' = any("device_auth_requests"."granted_scopes")))),
	CONSTRAINT "device_auth_requests_decided_ck" CHECK (("device_auth_requests"."status" = 'pending') = ("device_auth_requests"."user_id" is null) and ("device_auth_requests"."status" = 'pending') = ("device_auth_requests"."decided_at" is null)),
	CONSTRAINT "device_auth_requests_consumed_ck" CHECK (("device_auth_requests"."status" = 'consumed') = ("device_auth_requests"."consumed_at" is not null) and ("device_auth_requests"."token_id" is null or "device_auth_requests"."status" = 'consumed')),
	CONSTRAINT "device_auth_requests_interval_ck" CHECK ("device_auth_requests"."poll_interval_seconds" between 5 and 60),
	CONSTRAINT "device_auth_requests_expiry_ck" CHECK ("device_auth_requests"."expires_at" > "device_auth_requests"."created_at")
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "submitted_via" "submission_channel" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD CONSTRAINT "personal_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_auth_requests" ADD CONSTRAINT "device_auth_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_auth_requests" ADD CONSTRAINT "device_auth_requests_token_id_personal_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."personal_access_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_access_tokens_user_idx" ON "personal_access_tokens" USING btree ("user_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "personal_access_tokens_expires_idx" ON "personal_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "device_auth_requests_user_idx" ON "device_auth_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_auth_requests_expires_idx" ON "device_auth_requests" USING btree ("expires_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "personal_access_tokens", "device_auth_requests" TO scs_app;--> statement-breakpoint
REVOKE UPDATE ON "personal_access_tokens" FROM scs_app;--> statement-breakpoint
GRANT UPDATE ("last_used_at", "revoked_at", "revoked_reason") ON "personal_access_tokens" TO scs_app;
