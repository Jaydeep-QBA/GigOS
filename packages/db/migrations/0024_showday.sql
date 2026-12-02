-- Show-day drift log (US-04.09) and the Safe-Gig toolkit (US-04.10).

-- Each report says how far behind the schedule the show is at that moment. The log is never edited.
CREATE TABLE gig_delays (
  seq           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('SOUNDCHECK_LATE', 'EARLIER_ACT_LATE', 'OTHER')),
  delay_minutes int NOT NULL CHECK (delay_minutes BETWEEN 0 AND 600),
  actual_at     timestamptz,
  note          text,
  recorded_by   uuid REFERENCES users(user_id),
  recorded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gig_delays_gig ON gig_delays (gig_id, seq);
ALTER TABLE gig_delays ENABLE ROW LEVEL SECURITY;
ALTER TABLE gig_delays FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON gig_delays TO app_user, app_system;
-- The artist or admin, and the crew on the gig (the stage manager is usually crew), can see and report delays.
CREATE POLICY gd_read ON gig_delays FOR SELECT USING (app.can_manage(workspace_id) OR app.is_assigned(gig_id));
CREATE POLICY gd_write ON gig_delays FOR INSERT WITH CHECK ((app.can_manage(workspace_id) OR app.is_assigned(gig_id)) AND recorded_by = app.current_user_id());
CREATE TRIGGER gig_delays_append_only BEFORE UPDATE OR DELETE ON gig_delays FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- One trusted contact per person, for the location message.
CREATE TABLE safety_contacts (
  user_id       uuid PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  contact_name  text NOT NULL CHECK (length(btrim(contact_name)) > 0),
  contact_phone text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE safety_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_contacts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON safety_contacts TO app_user, app_system;
CREATE POLICY sc_self ON safety_contacts FOR ALL USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- Private incident entries. The phone encrypts each entry with a key that never leaves it; the server holds only the
-- sealed bytes, their fingerprints and the time it received them. Band admins, promoters and support see nothing:
-- the rows are the owner's alone, and what is in them could not be read by anyone else anyway.
CREATE TABLE incidents (
  incident_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('TEXT', 'PHOTO', 'AUDIO')),
  gig_id            uuid REFERENCES gigs(gig_id) ON DELETE SET NULL,
  cipher            text NOT NULL DEFAULT 'xchacha20poly1305',
  nonce_b64         text NOT NULL,
  object_key        text NOT NULL UNIQUE,
  cipher_sha256     char(64) NOT NULL CHECK (cipher_sha256 ~ '^[0-9a-f]{64}$'),
  plain_sha256      char(64) NOT NULL CHECK (plain_sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes        bigint NOT NULL CHECK (size_bytes > 0),
  captured_at       timestamptz,
  received_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX incidents_user ON incidents (user_id, received_at DESC);
ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE incidents FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON incidents TO app_user, app_system;
CREATE POLICY inc_self ON incidents FOR ALL USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
