-- Settings behind the insight views: the cash-flow trough line, the slow-payer line, and the ledger names for the Tally export (EP-11).
CREATE TABLE workspace_insight_settings (
  workspace_id          uuid PRIMARY KEY REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  trough_threshold_paise bigint NOT NULL DEFAULT 5000000 CHECK (trough_threshold_paise >= 0),
  slow_payer_days       int NOT NULL DEFAULT 45 CHECK (slow_payer_days BETWEEN 1 AND 365),
  tally_company         text,
  tally_ledgers         jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE workspace_insight_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_insight_settings FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON workspace_insight_settings TO app_user;
GRANT SELECT, INSERT, UPDATE ON workspace_insight_settings TO app_system;
CREATE POLICY wis_manage ON workspace_insight_settings FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY wis_ca ON workspace_insight_settings FOR SELECT USING (app.is_ca(workspace_id));
