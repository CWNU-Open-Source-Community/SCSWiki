-- assistant-api/drizzle/0001_guards.sql
CREATE FUNCTION scs_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP USING ERRCODE = '23001';
END $$;
--> statement-breakpoint
CREATE TRIGGER contribution_ledger_append_only
  BEFORE UPDATE OR DELETE ON contribution_ledger
  FOR EACH ROW EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER contribution_ledger_no_truncate
  BEFORE TRUNCATE ON contribution_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER submission_revisions_append_only
  BEFORE UPDATE OR DELETE ON submission_revisions
  FOR EACH ROW EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER submission_revisions_no_truncate
  BEFORE TRUNCATE ON submission_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION scs_forbid_mutation();
--> statement-breakpoint
CREATE FUNCTION scs_effective_user(target uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(merged_into_user_id, id) FROM users WHERE id = target
$$;
--> statement-breakpoint
CREATE FUNCTION scs_check_ledger_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sub submissions%ROWTYPE;
  anchor contribution_ledger%ROWTYPE;
  anchor_page text;
  original contribution_ledger%ROWTYPE;
BEGIN
  IF scs_effective_user(NEW.reviewer_id) = scs_effective_user(NEW.user_id) THEN
    RAISE EXCEPTION 'nobody may write a ledger row for themselves' USING ERRCODE = '23514';
  END IF;
  IF NEW.kind = 'award' THEN
    SELECT * INTO sub FROM submissions WHERE id = NEW.submission_id;
    IF sub.status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'award requires an approved submission' USING ERRCODE = '23514';
    END IF;
    IF NEW.user_id <> sub.author_user_id
       OR NEW.reviewer_id <> sub.decided_by_user_id
       OR NEW.delta_points <> sub.awarded_points THEN
      RAISE EXCEPTION 'award must match the submission decision' USING ERRCODE = '23514';
    END IF;
    IF NEW.reason_code::text <> sub.type::text
       AND NOT (NEW.reason_code = 'major_guide' AND sub.type = 'faq_guide' AND sub.payload->>'kind' = 'guide') THEN
      RAISE EXCEPTION 'reason does not fit the submission type' USING ERRCODE = '23514';
    END IF;
    IF NEW.merged_into_ledger_id IS NOT NULL THEN
      SELECT * INTO anchor FROM contribution_ledger WHERE id = NEW.merged_into_ledger_id;
      SELECT page_path INTO anchor_page FROM submissions WHERE id = anchor.submission_id;
      IF anchor.kind <> 'award' OR anchor.merged_into_ledger_id IS NOT NULL
         OR anchor.reason_code NOT IN ('quick_fix', 'page_revision')
         OR scs_effective_user(anchor.user_id) <> scs_effective_user(NEW.user_id)
         OR anchor_page IS DISTINCT FROM sub.page_path
         OR anchor.created_at < now() - interval '7 days'
         OR EXISTS (SELECT 1 FROM contribution_ledger x WHERE x.reverses_ledger_id = anchor.id) THEN
        RAISE EXCEPTION 'merge target must be a recent unmerged micro-edit of the same user and page' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF NEW.kind = 'reversal' THEN
    SELECT * INTO original FROM contribution_ledger WHERE id = NEW.reverses_ledger_id;
    IF original.kind = 'reversal' THEN
      RAISE EXCEPTION 'a reversal cannot be reversed' USING ERRCODE = '23514';
    END IF;
    IF NEW.user_id <> original.user_id
       OR NEW.delta_points <> -original.delta_points
       OR NEW.semester_key <> original.semester_key
       OR NEW.submission_id IS DISTINCT FROM original.submission_id
       OR NEW.git_claim_id IS DISTINCT FROM original.git_claim_id THEN
      RAISE EXCEPTION 'reversal must mirror the original entry' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER contribution_ledger_check_insert
  BEFORE INSERT ON contribution_ledger
  FOR EACH ROW EXECUTE FUNCTION scs_check_ledger_insert();
--> statement-breakpoint
CREATE VIEW contribution_entries_effective AS
  SELECT l.id, coalesce(u.merged_into_user_id, u.id) AS user_id, l.kind, l.delta_points AS points,
         l.reason_code, l.semester_key, l.submission_id, l.merged_into_ledger_id, l.created_at
  FROM contribution_ledger l JOIN users u ON u.id = l.user_id;
