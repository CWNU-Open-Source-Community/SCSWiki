CREATE TABLE IF NOT EXISTS "submission_ai_prereviews" (
	"submission_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"risk_level" text,
	"model" text,
	"report" jsonb,
	"static_checks" jsonb,
	"error_message" text,
	"triggered_by_user_id" uuid,
	"generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submission_ai_prereviews_pk" PRIMARY KEY("submission_id","revision_no"),
	CONSTRAINT "submission_ai_prereviews_status_ck" CHECK ("submission_ai_prereviews"."status" in ('pending', 'running', 'completed', 'failed')),
	CONSTRAINT "submission_ai_prereviews_risk_ck" CHECK ("submission_ai_prereviews"."risk_level" is null or "submission_ai_prereviews"."risk_level" in ('low', 'medium', 'high')),
	CONSTRAINT "submission_ai_prereviews_completed_ck" CHECK (("submission_ai_prereviews"."status" = 'completed') = ("submission_ai_prereviews"."report" is not null and "submission_ai_prereviews"."risk_level" is not null and "submission_ai_prereviews"."generated_at" is not null))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "submission_ai_prereviews" ADD CONSTRAINT "submission_ai_prereviews_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "submission_ai_prereviews" ADD CONSTRAINT "submission_ai_prereviews_revision_fk" FOREIGN KEY ("submission_id","revision_no") REFERENCES "public"."submission_revisions"("submission_id","revision_no") ON DELETE restrict ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "submission_ai_prereviews_status_idx" ON "submission_ai_prereviews" USING btree ("status","updated_at") WHERE "submission_ai_prereviews"."status" in ('pending', 'running');
--> statement-breakpoint
ALTER TABLE "outbox_jobs" DROP CONSTRAINT IF EXISTS "outbox_jobs_topic_ck";
--> statement-breakpoint
ALTER TABLE "outbox_jobs" ADD CONSTRAINT "outbox_jobs_topic_ck" CHECK ("outbox_jobs"."topic" in ('attachment.scan', 'attachment.promote', 'attachment.delete_object', 'knowledge.embed', 'knowledge.reindex', 'bot.fanout', 'git_authors.refresh', 'submission.ai_prereview'));
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scs_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "submission_ai_prereviews" TO scs_app;
  END IF;
END $$;
