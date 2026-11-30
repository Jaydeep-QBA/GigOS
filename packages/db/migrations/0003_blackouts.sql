-- Personal blackouts (US-03.05): a musician blocks dates across all their bands. The reason is private;
-- band admins will see only "Unavailable" through a dedicated view added with the staffing work (US-03.10+).
CREATE TABLE blackouts (
  blackout_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX blackouts_user_time ON blackouts (user_id, starts_at);

ALTER TABLE blackouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE blackouts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON blackouts TO app_user, app_system;
CREATE POLICY blackouts_own ON blackouts USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- Audit trail for gig status changes, including conflict overrides (US-03.06 AC-2).
CREATE TABLE gig_status_log (
  log_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  from_status   text,
  to_status     text NOT NULL,
  changed_by    uuid REFERENCES users(user_id),
  override_reason text,
  at            timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE gig_status_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE gig_status_log FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON gig_status_log TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON gig_status_log TO app_system;
CREATE POLICY gsl_select ON gig_status_log FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY gsl_insert ON gig_status_log FOR INSERT WITH CHECK (app.can_manage(workspace_id));
CREATE TRIGGER gsl_append_only BEFORE UPDATE OR DELETE ON gig_status_log FOR EACH ROW EXECUTE FUNCTION app.append_only();
