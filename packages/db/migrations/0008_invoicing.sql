-- GST invoicing (EP-07, EP-08).

-- The SUPPLIER on an invoice is the workspace: a solo artist's personal workspace, or the band/agency itself. Its tax profile
-- lives in its own table so crew (who can read the workspace row) never see PAN or bank details. PAN and bank account
-- are encrypted by the application with a KMS-managed key (NFR-03); only the last digits are kept readable.
CREATE TABLE workspace_tax_profiles (
  workspace_id    uuid PRIMARY KEY REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  legal_name      text NOT NULL,
  trade_name      text,
  address         text NOT NULL,
  state_code      char(2) NOT NULL,
  gst_status      text NOT NULL DEFAULT 'UNREGISTERED' CHECK (gst_status IN ('UNREGISTERED', 'REGULAR', 'COMPOSITION')),
  gstin           text,
  pan_encrypted   bytea NOT NULL,
  pan_hash        text NOT NULL,                 -- keyed hash, so PAN-wide turnover can be summed without decrypting
  pan_last4       text NOT NULL,
  udyam_number    text,
  udyam_reg_date  date,
  upi_vpa         text,
  bank_encrypted  bytea,
  bank_last4      text,
  ifsc            text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (gst_status <> 'REGULAR' OR gstin IS NOT NULL)
);
ALTER TABLE workspace_tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_tax_profiles FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON workspace_tax_profiles TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_tax_profiles TO app_system;
-- Managers and the workspace's accountant can read it; only managers can change it. Crew never see it.
CREATE POLICY wtp_select ON workspace_tax_profiles FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY wtp_write ON workspace_tax_profiles FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- Invoices keep a full snapshot of what was issued, plus settlement progress.
ALTER TABLE invoices
  ADD COLUMN issued_by uuid REFERENCES users(user_id),
  ADD COLUMN snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN fee_base_paise bigint NOT NULL DEFAULT 0,
  ADD COLUMN amount_settled_paise bigint NOT NULL DEFAULT 0 CHECK (amount_settled_paise >= 0),   -- bank credits + TDS applied
  ADD COLUMN reason text;
ALTER TABLE expenses ADD CONSTRAINT expenses_billed_invoice_fk FOREIGN KEY (billed_invoice_id) REFERENCES invoices(invoice_id) ON DELETE SET NULL;

-- Issued invoices stay immutable (US-07.07 AC-4) except for payment progress: status and the settled amount.
CREATE OR REPLACE FUNCTION app.protect_issued_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'ISSUED_INVOICE_IMMUTABLE: issue a credit note instead'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'DRAFT' AND (to_jsonb(NEW) - 'status' - 'amount_settled_paise') <> (to_jsonb(OLD) - 'status' - 'amount_settled_paise') THEN
    RAISE EXCEPTION 'ISSUED_INVOICE_IMMUTABLE: issue a credit note instead';
  END IF;
  RETURN NEW;
END $$;

-- Gap-free numbering (US-07.07 AC-1): the counter is incremented in the SAME transaction as the invoice insert, so a
-- rolled-back invoice never burns a number, and the row lock serialises concurrent issuers.
CREATE TABLE invoice_counters (
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  fy_code      text NOT NULL,
  series       text NOT NULL,
  last_value   int  NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, fy_code, series)
);
ALTER TABLE invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_counters FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON invoice_counters TO app_system;

CREATE FUNCTION app.next_invoice_number(p_ws uuid, p_fy text, p_series text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  IF NOT app.can_manage(p_ws) THEN RAISE EXCEPTION 'INVOICE_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO invoice_counters (workspace_id, fy_code, series, last_value) VALUES (p_ws, p_fy, p_series, 1)
  ON CONFLICT (workspace_id, fy_code, series) DO UPDATE SET last_value = invoice_counters.last_value + 1
  RETURNING last_value INTO n;
  -- lpad() would TRUNCATE a number longer than the pad width (1234 -> '123'), so only pad short ones.
  RETURN p_series || '-' || p_fy || '/' || CASE WHEN n < 100 THEN lpad(n::text, 3, '0') ELSE n::text END;
END $$;
GRANT EXECUTE ON FUNCTION app.next_invoice_number(uuid, text, text) TO app_user;

-- Payments received against an invoice. Append-only; one UTR can only be recorded once.
CREATE TABLE payments (
  payment_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id   uuid NOT NULL REFERENCES invoices(invoice_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  credit_paise bigint NOT NULL CHECK (credit_paise > 0),           -- what landed in the bank
  tds_paise    bigint NOT NULL DEFAULT 0 CHECK (tds_paise >= 0),   -- what the client deducted
  received_on  date NOT NULL,
  utr          text,
  method       text NOT NULL DEFAULT 'UPI' CHECK (method IN ('UPI', 'NEFT', 'RTGS', 'CASH', 'CHEQUE', 'OTHER')),
  tds_check    text,                                               -- MATCH / TDS_ON_GST / NO_PAN_206AA / SHORT_PAID …
  recorded_by  uuid REFERENCES users(user_id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payments_utr_once ON payments (workspace_id, utr) WHERE utr IS NOT NULL;
CREATE INDEX payments_invoice ON payments (invoice_id);
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON payments TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON payments TO app_system;
CREATE POLICY pay_select ON payments FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY pay_insert ON payments FOR INSERT WITH CHECK (app.can_manage(workspace_id) AND recorded_by = app.current_user_id());
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- The client's written authorisation to incur an expense on their behalf (Rule 33 pure-agent condition 1, US-07.06).
-- Stored as hashed evidence and linked to the expense. Managers only.
CREATE FUNCTION app.attach_authorization(p_expense uuid, p_key text, p_sha text, p_type text, p_size bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e expenses%ROWTYPE; aid uuid;
BEGIN
  SELECT * INTO e FROM expenses WHERE expense_id = p_expense;
  IF NOT FOUND OR NOT app.can_manage(e.workspace_id) THEN RAISE EXCEPTION 'AUTH_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (e.workspace_id, e.gig_id, 'APP', p_key, p_sha, p_type, p_size,
          jsonb_build_object('userId', app.current_user_id(), 'kind', 'CLIENT_AUTHORIZATION', 'expenseId', p_expense), 'APPROVED')
  RETURNING artifact_id INTO aid;
  UPDATE expenses SET prior_auth_evidence_id = aid WHERE expense_id = p_expense;
  RETURN aid;
END $$;
GRANT EXECUTE ON FUNCTION app.attach_authorization(uuid, text, text, text, bigint) TO app_user;
