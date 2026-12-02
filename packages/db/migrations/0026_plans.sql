-- Plan tiers and usage limits (US-00.13).

ALTER TABLE workspaces ADD COLUMN plan text NOT NULL DEFAULT 'FREE' CHECK (plan IN ('FREE', 'SOLO_PRO', 'ADMIN_SEAT'));

-- A workspace cannot upgrade itself: the plan changes only through billing (the system role), never through an admin's own session.
CREATE FUNCTION app.protect_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.plan IS DISTINCT FROM OLD.plan AND current_user = 'app_user' THEN
    RAISE EXCEPTION 'PLAN_BILLING_ONLY: the plan is changed by billing, not from inside the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspaces_protect_plan BEFORE UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION app.protect_plan();

-- Monthly counters. period is the calendar month in India, as YYYY-MM.
CREATE TABLE usage_counters (
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  period       char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  kind         text NOT NULL CHECK (kind IN ('AI_DOC')),
  used         int NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (workspace_id, period, kind)
);
ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_counters FORCE ROW LEVEL SECURITY;
GRANT SELECT ON usage_counters TO app_user;
GRANT SELECT, INSERT, UPDATE ON usage_counters TO app_system;
CREATE POLICY usage_read ON usage_counters FOR SELECT USING (app.can_manage(workspace_id));
