-- Integrity checks of stored evidence (US-09.03). Each check re-hashes the stored object. A mismatch is a P1 incident.
CREATE TABLE evidence_checks (
  check_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id),
  artifact_id   uuid NOT NULL REFERENCES evidence_artifacts(artifact_id),
  checked_by    uuid NOT NULL REFERENCES users(user_id),
  checked_at    timestamptz NOT NULL DEFAULT now(),
  result        text NOT NULL CHECK (result IN ('MATCH', 'MISMATCH', 'UNREADABLE')),
  expected_sha  char(64) NOT NULL,
  actual_sha    char(64),
  severity      text CHECK (severity IN ('P1')),
  CHECK ((result = 'MATCH') = (severity IS NULL))
);
CREATE INDEX evidence_checks_artifact ON evidence_checks (artifact_id, checked_at DESC);
ALTER TABLE evidence_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence_checks FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON evidence_checks TO app_user;
CREATE POLICY ec_select ON evidence_checks FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY ec_insert ON evidence_checks FOR INSERT WITH CHECK (app.can_manage(workspace_id) AND checked_by = app.current_user_id());
GRANT SELECT ON evidence_checks TO app_system;
