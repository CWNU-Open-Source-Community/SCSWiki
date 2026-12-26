-- assistant-api/drizzle/0002_grants.sql; in production the operator creates scs_app
-- (LOGIN, password) before the first migration; this block covers empty development and CI databases.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scs_app') THEN
    CREATE ROLE scs_app NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO scs_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO scs_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO scs_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON contribution_ledger, audit_logs, submission_revisions FROM scs_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO scs_app;
