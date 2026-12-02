-- DPDP rights: the log of every rights request, a nominee, erasure audit, breach incidents, third-party removal requests.

CREATE TABLE rights_requests (
  request_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigint GENERATED ALWAYS AS IDENTITY,   -- strict order of events
  user_id      uuid NOT NULL REFERENCES users(user_id),
  kind         text NOT NULL CHECK (kind IN ('EXPORT', 'ERASURE', 'CORRECTION', 'WITHDRAWAL', 'NOMINATION', 'NOMINEE_CLAIM', 'BREACH_NOTICE')),
  status       text NOT NULL DEFAULT 'DONE' CHECK (status IN ('PENDING', 'DONE', 'CANCELLED', 'REFUSED')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  -- ERASURE: when deletion will happen (at least 48 hours after the request).
  due_at       timestamptz,
  completed_at timestamptz,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX rights_requests_user ON rights_requests (user_id, requested_at DESC);
CREATE UNIQUE INDEX rights_one_pending_erasure ON rights_requests (user_id) WHERE kind = 'ERASURE' AND status = 'PENDING';
ALTER TABLE rights_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE rights_requests FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON rights_requests TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON rights_requests TO app_system;
CREATE POLICY rr_select ON rights_requests FOR SELECT USING (user_id = app.current_user_id());
CREATE POLICY rr_insert ON rights_requests FOR INSERT WITH CHECK (user_id = app.current_user_id());
CREATE POLICY rr_update ON rights_requests FOR UPDATE USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

CREATE TABLE nominees (
  user_id      uuid PRIMARY KEY REFERENCES users(user_id),
  name         text NOT NULL,
  phone_e164   text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  relationship text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE nominees ENABLE ROW LEVEL SECURITY;
ALTER TABLE nominees FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON nominees TO app_user, app_system;
CREATE POLICY nom_all ON nominees FOR ALL USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- What was deleted, when, and the legal basis for what was kept. Kept for a year, then purged. No policy for app_user: system only.
CREATE TABLE deletion_audit (
  audit_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_ref     char(64) NOT NULL,   -- SHA-256 of the user id, so the record cannot be traced back without it
  deleted_at   timestamptz NOT NULL DEFAULT now(),
  deleted      jsonb NOT NULL,
  kept         jsonb NOT NULL,
  purge_after  timestamptz NOT NULL DEFAULT now() + interval '1 year'
);
ALTER TABLE deletion_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_audit FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON deletion_audit TO app_system;

CREATE TABLE breach_incidents (
  incident_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  detected_at         timestamptz NOT NULL,
  description         text NOT NULL,
  categories          text[] NOT NULL CHECK (cardinality(categories) > 0),
  -- The full report to the Data Protection Board is due 72 hours after detection.
  report_due_at       timestamptz NOT NULL,
  board_reported_at   timestamptz,
  users_notified_at   timestamptz,
  users_notified      integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE breach_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE breach_incidents FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON breach_incidents TO app_system;

CREATE TABLE breach_drills (
  drill_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  held_on     date NOT NULL,
  summary     text NOT NULL,
  next_due_on date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE breach_drills ENABLE ROW LEVEL SECURITY;
ALTER TABLE breach_drills FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON breach_drills TO app_system;

CREATE TABLE third_party_requests (
  request_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164  text,
  email       text,
  note        text,
  status      text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'DONE')),
  received_at timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  records_changed integer,
  CHECK (phone_e164 IS NOT NULL OR email IS NOT NULL)
);
ALTER TABLE third_party_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE third_party_requests FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON third_party_requests TO app_system;
