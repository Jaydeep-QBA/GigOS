-- TDS reconciliation against Form 26AS / AIS (US-08.03, US-08.04). The uploaded file is parsed in memory and is not kept:
-- only its SHA-256, the counts and the entries that matched nothing are stored.

CREATE TABLE tds_imports (
  import_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  imported_by    uuid NOT NULL REFERENCES users(user_id),
  source_format  text NOT NULL CHECK (source_format IN ('AIS_JSON', 'CSV', '26AS_TEXT', 'EXCEL')),
  file_sha256    char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  fy_code        text NOT NULL,
  entries_read   int NOT NULL,
  counts         jsonb NOT NULL,
  result         jsonb NOT NULL,          -- entries nobody claimed, rows that could not be read
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tds_imports_ws ON tds_imports (workspace_id, created_at DESC);
ALTER TABLE tds_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE tds_imports FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON tds_imports TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON tds_imports TO app_system;
CREATE POLICY tdsi_select ON tds_imports FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY tdsi_insert ON tds_imports FOR INSERT WITH CHECK (app.can_manage(workspace_id));
CREATE TRIGGER tds_imports_append_only BEFORE UPDATE OR DELETE ON tds_imports FOR EACH ROW EXECUTE FUNCTION app.append_only();

ALTER TABLE tds_ledger
  ADD COLUMN reconciliation_note       text,
  ADD COLUMN reconciled_at             timestamptz,
  ADD COLUMN reconciliation_import_id  uuid REFERENCES tds_imports(import_id),
  ADD CONSTRAINT tds_ledger_status_known CHECK (reconciliation_status IN ('PENDING', 'MATCHED', 'MISSING_IN_26AS', 'MISMATCH', 'TIMING_LAG'));
CREATE INDEX tds_ledger_ws_fy ON tds_ledger (workspace_id, fy_code, quarter, deductor_tan);
