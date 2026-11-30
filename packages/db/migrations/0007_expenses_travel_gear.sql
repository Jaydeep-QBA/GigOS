-- Expenses, travel and gear (FR-04.1 – 04.4, FR-05.1).

-- Musician gear profile (US-05.04): reusable items with weights, used by the instrument-baggage guardrail.
CREATE TABLE gear_items (
  item_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  name         text NOT NULL,
  weight_grams int  NOT NULL CHECK (weight_grams > 0 AND weight_grams <= 100000),
  cabin        boolean NOT NULL DEFAULT false,      -- carried into the cabin rather than checked
  lithium      boolean NOT NULL DEFAULT false,      -- lithium battery / pedalboard flag
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE gear_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE gear_items FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON gear_items TO app_user, app_system;
CREATE POLICY gear_own ON gear_items USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- Crew add and remove their OWN travel for gigs they are on (a flight they booked, their hotel).
CREATE POLICY travel_crew_insert ON travel_legs FOR INSERT WITH CHECK (traveler_user_id = app.current_user_id() AND app.is_assigned(gig_id) AND workspace_id = app.gig_workspace(gig_id));
CREATE POLICY travel_crew_delete ON travel_legs FOR DELETE USING (traveler_user_id = app.current_user_id() AND app.is_assigned(gig_id));

-- Expenses: crew may submit only for gigs they are on, and may edit or withdraw their own while still SUBMITTED.
-- They can never approve their own expense (approval_status stays SUBMITTED under WITH CHECK).
DROP POLICY exp_crew_insert ON expenses;
CREATE POLICY exp_crew_insert ON expenses FOR INSERT WITH CHECK (
  paid_by_user_id = app.current_user_id() AND app.role_in(workspace_id) = 'ROLE_CREW' AND approval_status = 'SUBMITTED'
  AND app.is_assigned(gig_id) AND workspace_id = app.gig_workspace(gig_id));
CREATE POLICY exp_crew_update ON expenses FOR UPDATE USING (paid_by_user_id = app.current_user_id() AND approval_status = 'SUBMITTED')
  WITH CHECK (paid_by_user_id = app.current_user_id() AND approval_status = 'SUBMITTED' AND billed_invoice_id IS NULL);
CREATE POLICY exp_crew_delete ON expenses FOR DELETE USING (paid_by_user_id = app.current_user_id() AND approval_status = 'SUBMITTED');

ALTER TABLE expenses ADD COLUMN receipt_content_type text;
ALTER TABLE expenses ADD CONSTRAINT expenses_gst_within_amount CHECK (gst_paise <= amount_paise);
ALTER TABLE expenses ADD CONSTRAINT expenses_category_known CHECK (category IN ('FLIGHT','TRAIN','HOTEL','CAB_TOLL','EXCESS_BAGGAGE','MEALS','BACKLINE','OTHER'));

-- Receipt photo → hashed evidence. The photo's SHA-256 goes in the evidence ledger (append-only) and the expense points
-- at the stored object. SECURITY DEFINER because crew cannot write to the evidence table directly.
CREATE FUNCTION app.attach_receipt(p_expense uuid, p_key text, p_sha text, p_type text, p_size bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e expenses%ROWTYPE; aid uuid;
BEGIN
  SELECT * INTO e FROM expenses WHERE expense_id = p_expense;
  IF NOT FOUND OR NOT (e.paid_by_user_id = app.current_user_id() OR app.can_manage(e.workspace_id)) THEN
    RAISE EXCEPTION 'RECEIPT_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Once a manager has approved it, only a manager may swap the receipt.
  IF e.approval_status <> 'SUBMITTED' AND NOT app.can_manage(e.workspace_id) THEN
    RAISE EXCEPTION 'RECEIPT_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (e.workspace_id, e.gig_id, 'APP', p_key, p_sha, p_type, p_size,
          jsonb_build_object('userId', app.current_user_id(), 'kind', 'EXPENSE_RECEIPT', 'expenseId', p_expense), 'APPROVED')
  RETURNING artifact_id INTO aid;
  UPDATE expenses SET receipt_object_key = p_key, receipt_content_type = p_type WHERE expense_id = p_expense;
  RETURN aid;
END $$;
GRANT EXECUTE ON FUNCTION app.attach_receipt(uuid, text, text, text, bigint) TO app_user;
