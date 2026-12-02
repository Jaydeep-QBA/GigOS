-- Tech riders, input lists and stage plots (US-04.07) and the promoter's show advance by link (US-04.08).

CREATE TABLE riders (
  rider_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX riders_name ON riders (workspace_id, lower(btrim(name)));
CREATE UNIQUE INDEX riders_default ON riders (workspace_id) WHERE is_default;
ALTER TABLE riders ENABLE ROW LEVEL SECURITY;
ALTER TABLE riders FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON riders TO app_user, app_system;
CREATE POLICY riders_manage ON riders FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
-- Everyone in the band can read the rider: it is part of the Day Sheet.
CREATE POLICY riders_read ON riders FOR SELECT USING (app.is_member(workspace_id) AND NOT app.is_ca(workspace_id));

CREATE TABLE rider_versions (
  version_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id      uuid NOT NULL REFERENCES riders(rider_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  version       int NOT NULL CHECK (version > 0),
  label         text NOT NULL CHECK (length(btrim(label)) > 0),
  -- [{ channel, source, mic, stand }]
  input_list    jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The things the venue has to provide, one sentence each: what the promoter ticks "provided" or "gap".
  requirements  jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes         text,
  pdf_key       text,
  pdf_sha256    char(64),
  plot_key      text,
  plot_sha256   char(64),
  plot_type     text,
  created_by    uuid REFERENCES users(user_id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rider_id, version)
);
ALTER TABLE rider_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_versions FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON rider_versions TO app_user, app_system;
CREATE POLICY rv_manage ON rider_versions FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY rv_read ON rider_versions FOR SELECT USING (app.is_member(workspace_id) AND NOT app.is_ca(workspace_id));

-- A version never changes once saved. The two files can be attached once, right after it is created.
CREATE FUNCTION app.protect_rider_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rider_id <> OLD.rider_id OR NEW.version <> OLD.version OR NEW.label <> OLD.label OR NEW.input_list <> OLD.input_list
     OR NEW.requirements <> OLD.requirements OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.workspace_id <> OLD.workspace_id THEN
    RAISE EXCEPTION 'RIDER_VERSION_LOCKED: save a new version instead';
  END IF;
  IF OLD.pdf_key IS NOT NULL AND (NEW.pdf_key IS DISTINCT FROM OLD.pdf_key OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256) THEN
    RAISE EXCEPTION 'RIDER_VERSION_LOCKED: the rider PDF cannot be replaced';
  END IF;
  IF OLD.plot_key IS NOT NULL AND (NEW.plot_key IS DISTINCT FROM OLD.plot_key OR NEW.plot_sha256 IS DISTINCT FROM OLD.plot_sha256) THEN
    RAISE EXCEPTION 'RIDER_VERSION_LOCKED: the stage plot cannot be replaced';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rider_versions_lock BEFORE UPDATE ON rider_versions FOR EACH ROW EXECUTE FUNCTION app.protect_rider_version();

-- A gig can use a different version from the default.
ALTER TABLE gigs ADD COLUMN rider_version_id uuid REFERENCES rider_versions(version_id);

-- ---- the promoter's advance ---------------------------------------------------------------------------------
CREATE TABLE gig_advances (
  advance_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id           uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CONFIRMED', 'REVOKED')),
  token_hash       text UNIQUE,
  expires_at       timestamptz NOT NULL,
  contact_phone    text NOT NULL,
  rider_version_id uuid REFERENCES rider_versions(version_id),
  promoter_name    text,
  confirmed_at     timestamptz,
  addendum_key     text,
  addendum_sha256  char(64),
  created_by       uuid REFERENCES users(user_id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
-- At most one live link per gig.
CREATE UNIQUE INDEX one_open_advance ON gig_advances (gig_id) WHERE status = 'OPEN';
ALTER TABLE gig_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE gig_advances FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON gig_advances TO app_user, app_system;
CREATE POLICY adv_manage ON gig_advances FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

CREATE TABLE advance_rider_marks (
  advance_id   uuid NOT NULL REFERENCES gig_advances(advance_id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  item_index   int NOT NULL CHECK (item_index >= 0),
  item_text    text NOT NULL,
  mark         text NOT NULL CHECK (mark IN ('VENUE', 'GAP')),
  comment      text,
  marked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (advance_id, item_index)
);
ALTER TABLE advance_rider_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE advance_rider_marks FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON advance_rider_marks TO app_user, app_system;
CREATE POLICY arm_manage ON advance_rider_marks FOR SELECT USING (app.can_manage(workspace_id));

CREATE TABLE advance_times (
  advance_id   uuid NOT NULL REFERENCES gig_advances(advance_id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  field        text NOT NULL CHECK (field IN ('LOAD_IN', 'SOUNDCHECK', 'CURFEW')),
  proposed_at  timestamptz NOT NULL,
  PRIMARY KEY (advance_id, field)
);
ALTER TABLE advance_times ENABLE ROW LEVEL SECURITY;
ALTER TABLE advance_times FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON advance_times TO app_user, app_system;
CREATE POLICY at_manage ON advance_times FOR SELECT USING (app.can_manage(workspace_id));

-- Every action by the promoter, with the network fingerprint and (once it is verified) their number.
CREATE TABLE advance_events (
  seq          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  advance_id   uuid NOT NULL REFERENCES gig_advances(advance_id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  at           timestamptz NOT NULL,
  kind         text NOT NULL,
  actor        text,
  ip_hash      text,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE advance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE advance_events FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON advance_events TO app_user, app_system;
CREATE POLICY ae_manage ON advance_events FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE TRIGGER advance_events_append_only BEFORE UPDATE OR DELETE ON advance_events FOR EACH ROW EXECUTE FUNCTION app.append_only();
