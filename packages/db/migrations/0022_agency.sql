-- Agency suite (US-11.07): acts under an agency workspace, tour plans, and festival running orders.

CREATE TABLE agency_acts (
  act_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(btrim(name)) > 0),
  home_city_iata  char(3),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (act_id, workspace_id)
);
CREATE UNIQUE INDEX agency_acts_name ON agency_acts (workspace_id, lower(btrim(name))) WHERE active;
ALTER TABLE agency_acts ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_acts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON agency_acts TO app_user, app_system;
CREATE POLICY aa_manage ON agency_acts FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- A gig can belong to one act of the agency; the act must be in the same workspace.
ALTER TABLE gigs ADD COLUMN act_id uuid;
ALTER TABLE gigs ADD CONSTRAINT gigs_act_ws FOREIGN KEY (act_id, workspace_id) REFERENCES agency_acts (act_id, workspace_id);
CREATE INDEX gigs_act ON gigs (act_id, event_date) WHERE act_id IS NOT NULL;

CREATE TABLE tours (
  tour_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  act_id        uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'HELD')),
  created_by    uuid REFERENCES users(user_id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (act_id, workspace_id) REFERENCES agency_acts (act_id, workspace_id)
);
ALTER TABLE tours ENABLE ROW LEVEL SECURITY;
ALTER TABLE tours FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON tours TO app_user, app_system;
CREATE POLICY tours_manage ON tours FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

CREATE TABLE tour_stops (
  stop_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tour_id       uuid NOT NULL REFERENCES tours(tour_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  seq           int NOT NULL,
  event_date    date NOT NULL,
  city_iata     char(3) NOT NULL,
  venue_name    text,
  load_in_at    timestamptz,
  set_start_at  timestamptz,
  set_end_at    timestamptz,
  fee_paise     bigint NOT NULL DEFAULT 0 CHECK (fee_paise >= 0),
  gig_id        uuid REFERENCES gigs(gig_id) ON DELETE SET NULL,
  UNIQUE (tour_id, seq)
);
ALTER TABLE tour_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE tour_stops FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON tour_stops TO app_user, app_system;
CREATE POLICY ts_manage ON tour_stops FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

CREATE TABLE festivals (
  festival_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (length(btrim(name)) > 0),
  event_date          date NOT NULL,
  curfew_at           timestamptz NOT NULL,
  changeover_minutes  int NOT NULL DEFAULT 15 CHECK (changeover_minutes BETWEEN 0 AND 240),
  act_travel_minutes  int NOT NULL DEFAULT 30 CHECK (act_travel_minutes BETWEEN 0 AND 240),
  created_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE festivals ENABLE ROW LEVEL SECURITY;
ALTER TABLE festivals FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON festivals TO app_user, app_system;
CREATE POLICY fest_manage ON festivals FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

CREATE TABLE festival_slots (
  slot_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  festival_id   uuid NOT NULL REFERENCES festivals(festival_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  stage         text NOT NULL CHECK (length(btrim(stage)) > 0),
  act_name      text NOT NULL CHECK (length(btrim(act_name)) > 0),
  start_at      timestamptz NOT NULL,
  end_at        timestamptz NOT NULL,
  CHECK (end_at > start_at)
);
CREATE INDEX festival_slots_fest ON festival_slots (festival_id);
ALTER TABLE festival_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE festival_slots FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON festival_slots TO app_user, app_system;
CREATE POLICY fslot_manage ON festival_slots FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
