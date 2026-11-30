-- Day Sheet change log and acknowledgements (US-04.05, US-04.06).

-- Before → After record of every critical-field change. Append-only; visible to managers and to crew on that gig.
CREATE TABLE gig_changes (
  change_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  version       int  NOT NULL,                       -- gigs.day_sheet_version after this change
  field         text NOT NULL CHECK (field IN ('LOAD_IN','SOUNDCHECK','SET_START','SET_END','CURFEW','VENUE','DATE','STATUS')),
  old_value     text,
  new_value     text,
  changed_by    uuid REFERENCES users(user_id),
  at            timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gig_changes_gig ON gig_changes (gig_id, version);

-- "I have read the Day Sheet up to this version." One row per person per version; re-acknowledging is a no-op.
CREATE TABLE gig_acks (
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(user_id),
  version       int  NOT NULL,
  acked_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (gig_id, user_id, version)
);

ALTER TABLE gig_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE gig_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE gig_acks ENABLE ROW LEVEL SECURITY;
ALTER TABLE gig_acks FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON gig_changes, gig_acks TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON gig_changes, gig_acks TO app_system;

CREATE TRIGGER gig_changes_append_only BEFORE UPDATE OR DELETE ON gig_changes FOR EACH ROW EXECUTE FUNCTION app.append_only();
CREATE TRIGGER gig_acks_append_only BEFORE UPDATE OR DELETE ON gig_acks FOR EACH ROW EXECUTE FUNCTION app.append_only();

CREATE POLICY gc_select ON gig_changes FOR SELECT USING (app.can_manage(workspace_id) OR app.is_assigned(gig_id));
CREATE POLICY gc_insert ON gig_changes FOR INSERT WITH CHECK (app.can_manage(workspace_id));

-- Managers see everyone's acknowledgements (to know who to phone); each person sees and writes only their own.
CREATE POLICY ack_select ON gig_acks FOR SELECT USING (app.can_manage(workspace_id) OR user_id = app.current_user_id());
CREATE POLICY ack_insert ON gig_acks FOR INSERT WITH CHECK (
  user_id = app.current_user_id() AND (app.is_assigned(gig_id) OR app.can_manage(workspace_id)));
