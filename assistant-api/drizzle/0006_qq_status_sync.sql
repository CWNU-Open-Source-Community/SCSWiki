CREATE TABLE IF NOT EXISTS "bot_submission_deliveries" (
	"dedupe_key" text NOT NULL,
	"target_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_submission_deliveries_pk" PRIMARY KEY("dedupe_key","target_key"),
	CONSTRAINT "bot_submission_deliveries_status_ck" CHECK ("bot_submission_deliveries"."status" in ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "bot_submission_deliveries_attempts_ck" CHECK ("bot_submission_deliveries"."attempts" >= 0),
	CONSTRAINT "bot_submission_deliveries_delivered_ck" CHECK (("bot_submission_deliveries"."status" = 'sent') = ("bot_submission_deliveries"."delivered_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "qq_group_notify_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_groups" ADD COLUMN IF NOT EXISTS "submission_notify_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_groups" ADD COLUMN IF NOT EXISTS "review_notify_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "bot_groups" SET "submission_notify_enabled" = true WHERE "proactive_enabled" = true AND NOT "submission_notify_enabled";
--> statement-breakpoint
ALTER TABLE "outbox_jobs" DROP CONSTRAINT IF EXISTS "outbox_jobs_topic_ck";
--> statement-breakpoint
ALTER TABLE "outbox_jobs" ADD CONSTRAINT "outbox_jobs_topic_ck" CHECK ("outbox_jobs"."topic" in ('attachment.scan', 'attachment.promote', 'attachment.delete_object', 'knowledge.embed', 'knowledge.reindex', 'bot.fanout', 'git_authors.refresh', 'submission.ai_prereview', 'bot.submission_status', 'bot.review_alert'));
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scs_app') THEN
    REVOKE DELETE ON "bot_submission_deliveries" FROM scs_app;
    GRANT SELECT, INSERT, UPDATE ON "bot_submission_deliveries" TO scs_app;
  END IF;
END $$;
