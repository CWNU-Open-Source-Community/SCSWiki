CREATE TABLE "bot_broadcast_deliveries" (
	"broadcast_key" text NOT NULL,
	"group_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tier" text,
	"fallback_code" integer,
	"code" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_broadcast_deliveries_broadcast_key_group_id_pk" PRIMARY KEY("broadcast_key","group_id"),
	CONSTRAINT "bot_broadcast_deliveries_status_ck" CHECK ("bot_broadcast_deliveries"."status" in ('pending','sending','sent','failed','unknown','skipped'))
);
--> statement-breakpoint
CREATE TABLE "bot_broadcasts" (
	"key" text PRIMARY KEY NOT NULL,
	"content_hash" text,
	"docs" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_broadcasts_status_ck" CHECK ("bot_broadcasts"."status" in ('pending','sent','partial','failed','skipped_no_updates','skipped_no_groups','expired'))
);
--> statement-breakpoint
CREATE TABLE "bot_digest_state" (
	"name" text PRIMARY KEY NOT NULL,
	"watermark_at" timestamp with time zone NOT NULL,
	"last_git_commit" text NOT NULL,
	"last_checked_date" date
);
--> statement-breakpoint
CREATE TABLE "bot_digest_submissions" (
	"submission_id" uuid PRIMARY KEY NOT NULL,
	"broadcast_key" text
);
--> statement-breakpoint
ALTER TABLE "bot_broadcast_deliveries" ADD CONSTRAINT "bot_broadcast_deliveries_broadcast_key_bot_broadcasts_key_fk" FOREIGN KEY ("broadcast_key") REFERENCES "public"."bot_broadcasts"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_broadcast_deliveries" ADD CONSTRAINT "bot_broadcast_deliveries_group_id_bot_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."bot_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_digest_submissions" ADD CONSTRAINT "bot_digest_submissions_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_digest_submissions" ADD CONSTRAINT "bot_digest_submissions_broadcast_key_bot_broadcasts_key_fk" FOREIGN KEY ("broadcast_key") REFERENCES "public"."bot_broadcasts"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_digest_submissions_key_idx" ON "bot_digest_submissions" USING btree ("broadcast_key");
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scs_app') THEN
    -- 0002 also granted DELETE via default privileges. Keep the dedupe ledger durable.
    REVOKE DELETE ON bot_digest_state, bot_broadcasts, bot_digest_submissions, bot_broadcast_deliveries FROM scs_app;
    GRANT SELECT, INSERT, UPDATE ON bot_digest_state, bot_broadcasts, bot_digest_submissions, bot_broadcast_deliveries TO scs_app;
  END IF;
END $$;
