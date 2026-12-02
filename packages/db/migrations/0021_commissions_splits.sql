-- Commission rules and statements, band split rules and payout ledger (EP-06: US-06.04 to US-06.07).

-- ---- commission -----------------------------------------------------------------------------------------------
CREATE TABLE commission_rules (
  rule_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  gig_id        uuid REFERENCES gigs(gig_id) ON DELETE CASCADE,          -- null = the workspace default; set = overrides it for that gig
  payee_name    text NOT NULL CHECK (length(btrim(payee_name)) > 0),
  role          text NOT NULL CHECK (role IN ('BOOKING_AGENT', 'MANAGER', 'COMBINED')),
  bps           int NOT NULL CHECK (bps > 0 AND bps <= 3500),
  base          text NOT NULL DEFAULT 'GROSS_FEE' CHECK (base IN ('GROSS_FEE', 'NET_AFTER_AGREED_EXPENSES')),
  categories    text[],
  term_ends_on  date,
  sunset        jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by    uuid REFERENCES users(user_id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commission_rules_ws ON commission_rules (workspace_id, gig_id);
ALTER TABLE commission_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission_rules FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON commission_rules TO app_user, app_system;
CREATE POLICY cr_manage ON commission_rules FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY cr_ca ON commission_rules FOR SELECT USING (app.is_ca(workspace_id));

-- The rules in force, copied onto the gig when it is confirmed so later edits never change a confirmed deal.
ALTER TABLE gig_financials ADD COLUMN commission_snapshot jsonb;

CREATE TABLE commission_lines (
  line_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  rule_index    int NOT NULL,
  gig_title     text NOT NULL DEFAULT '',
  payee_name    text NOT NULL,
  role          text NOT NULL,
  base          text NOT NULL,
  base_paise    bigint NOT NULL CHECK (base_paise >= 0),
  rate_bps      int NOT NULL CHECK (rate_bps >= 0),
  amount_paise  bigint NOT NULL CHECK (amount_paise >= 0),
  tier          text NOT NULL,
  event_date    date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gig_id, rule_index)
);
CREATE INDEX commission_lines_ws ON commission_lines (workspace_id, event_date);
ALTER TABLE commission_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission_lines FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON commission_lines TO app_user, app_system;
CREATE POLICY cl2_manage ON commission_lines FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY cl2_ca ON commission_lines FOR SELECT USING (app.is_ca(workspace_id));

-- ---- band splits ----------------------------------------------------------------------------------------------
CREATE TABLE band_split_rules (
  rule_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  gig_id        uuid REFERENCES gigs(gig_id) ON DELETE CASCADE,
  mode          text NOT NULL CHECK (mode IN ('EQUAL', 'FIXED_FEE', 'PERCENT_AFTER_FUND')),
  fund_bps      int NOT NULL DEFAULT 0 CHECK (fund_bps BETWEEN 0 AND 10000),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX band_rule_ws ON band_split_rules (workspace_id) WHERE gig_id IS NULL;
CREATE UNIQUE INDEX band_rule_gig ON band_split_rules (gig_id) WHERE gig_id IS NOT NULL;
ALTER TABLE band_split_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE band_split_rules FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON band_split_rules TO app_user, app_system;
CREATE POLICY bsr_manage ON band_split_rules FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- Each member's share of what is left after the band fund, and the UPI address the manager pays them at.
CREATE TABLE band_members (
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(user_id),
  share_bps     int NOT NULL DEFAULT 0 CHECK (share_bps BETWEEN 0 AND 10000),
  upi_vpa       text,
  PRIMARY KEY (workspace_id, user_id)
);
ALTER TABLE band_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE band_members FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON band_members TO app_user, app_system;
CREATE POLICY bm_manage ON band_members FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- One run per gig: the pool that was split and what went to the band fund.
CREATE TABLE band_payout_runs (
  gig_id        uuid PRIMARY KEY REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  mode          text NOT NULL,
  fund_bps      int NOT NULL,
  pool_paise    bigint NOT NULL CHECK (pool_paise >= 0),
  fund_paise    bigint NOT NULL CHECK (fund_paise >= 0),
  shortfall_paise bigint NOT NULL DEFAULT 0 CHECK (shortfall_paise >= 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE band_payout_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE band_payout_runs FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON band_payout_runs TO app_user, app_system;
CREATE POLICY bpr_manage ON band_payout_runs FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY bpr_ca ON band_payout_runs FOR SELECT USING (app.is_ca(workspace_id));

CREATE TABLE band_payout_lines (
  line_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  gig_id        uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(user_id),
  role_label    text NOT NULL,
  amount_paise  bigint NOT NULL CHECK (amount_paise >= 0),
  paid_paise    bigint NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),
  status        text NOT NULL DEFAULT 'OWED' CHECK (status IN ('OWED', 'PARTIALLY_PAID', 'SETTLED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gig_id, user_id, role_label)
);
CREATE INDEX bpl_user ON band_payout_lines (user_id);
ALTER TABLE band_payout_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE band_payout_lines FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON band_payout_lines TO app_user, app_system;
CREATE POLICY bpl_manage ON band_payout_lines FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY bpl_ca ON band_payout_lines FOR SELECT USING (app.is_ca(workspace_id));
-- A member sees only their own line (US-00.06).
CREATE POLICY bpl_self ON band_payout_lines FOR SELECT USING (user_id = app.current_user_id());

-- The amount owed never changes once calculated; only the paid total and status move.
CREATE FUNCTION app.protect_payout_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount_paise <> OLD.amount_paise OR NEW.user_id <> OLD.user_id OR NEW.gig_id <> OLD.gig_id THEN
    RAISE EXCEPTION 'PAYOUT_LINE_LOCKED: the amount owed cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER band_payout_lines_lock BEFORE UPDATE ON band_payout_lines FOR EACH ROW EXECUTE FUNCTION app.protect_payout_line();

-- Money the manager actually sent. Append only; the UTR is the proof.
CREATE TABLE band_payments (
  payment_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  line_id       uuid NOT NULL REFERENCES band_payout_lines(line_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(user_id),
  amount_paise  bigint NOT NULL CHECK (amount_paise > 0),
  utr           text NOT NULL CHECK (length(utr) >= 6),
  paid_on       date NOT NULL,
  recorded_by   uuid REFERENCES users(user_id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX band_payments_utr_once ON band_payments (workspace_id, utr);
ALTER TABLE band_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE band_payments FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON band_payments TO app_user, app_system;
CREATE POLICY bp_manage ON band_payments FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id) AND recorded_by = app.current_user_id());
CREATE POLICY bp_ca ON band_payments FOR SELECT USING (app.is_ca(workspace_id));
CREATE POLICY bp_self ON band_payments FOR SELECT USING (user_id = app.current_user_id());
CREATE TRIGGER band_payments_append_only BEFORE UPDATE OR DELETE ON band_payments FOR EACH ROW EXECUTE FUNCTION app.append_only();
