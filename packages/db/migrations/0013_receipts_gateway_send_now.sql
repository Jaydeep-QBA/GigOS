-- WhatsApp delivery receipts, the payment-gateway webhook, and "send reminder now".

-- One row per WhatsApp message we sent about an invoice (a reminder or a notice), keyed by the provider's message id so the
-- delivery callbacks ("delivered", "read", "failed") can be matched to it. Callbacks are applied by the system role.
CREATE TABLE wa_messages (
  provider_message_id text PRIMARY KEY,
  workspace_id        uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  invoice_id          uuid NOT NULL REFERENCES invoices(invoice_id),
  kind                text NOT NULL CHECK (kind IN ('REMINDER', 'NOTICE')),
  ref_id              uuid NOT NULL,
  status              text NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'DELIVERED', 'READ', 'FAILED')),
  sent_at             timestamptz NOT NULL DEFAULT now(),
  delivered_at        timestamptz,
  read_at             timestamptz,
  failure             text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wa_messages_ref ON wa_messages (kind, ref_id);
CREATE INDEX wa_messages_invoice ON wa_messages (invoice_id);
ALTER TABLE wa_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_messages FORCE ROW LEVEL SECURITY;
GRANT SELECT ON wa_messages TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_messages TO app_system;
CREATE POLICY wam_select ON wa_messages FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));

CREATE FUNCTION app.track_wa_message(p_invoice uuid, p_kind text, p_ref uuid, p_provider text, p_at timestamptz DEFAULT now()) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ws uuid;
BEGIN
  SELECT workspace_id INTO ws FROM invoices WHERE invoice_id = p_invoice;
  IF ws IS NULL OR NOT app.can_manage(ws) THEN RAISE EXCEPTION 'WA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO wa_messages (provider_message_id, workspace_id, invoice_id, kind, ref_id, sent_at) VALUES (p_provider, ws, p_invoice, p_kind, p_ref, p_at) ON CONFLICT DO NOTHING;
END $$;
GRANT EXECUTE ON FUNCTION app.track_wa_message(uuid, text, uuid, text, timestamptz) TO app_user;

-- "Send reminder now": a manual reminder is one more row on the timeline, so there can be several; the four planned steps stay unique.
ALTER TABLE payment_reminders DROP CONSTRAINT payment_reminders_step_check;
ALTER TABLE payment_reminders ADD CONSTRAINT payment_reminders_step_check CHECK (step IN ('DUE_MINUS_2', 'DUE', 'OVERDUE_7', 'OVERDUE_30', 'MANUAL'));
ALTER TABLE payment_reminders DROP CONSTRAINT payment_reminders_invoice_id_step_key;
CREATE UNIQUE INDEX payment_reminders_step_once ON payment_reminders (invoice_id, step) WHERE step <> 'MANUAL';

CREATE FUNCTION app.record_manual_reminder(p_invoice uuid, p_channel text, p_status text, p_error text, p_at timestamptz, p_provider text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i invoices%ROWTYPE; rid uuid;
BEGIN
  SELECT * INTO i FROM invoices WHERE invoice_id = p_invoice;
  IF NOT FOUND OR NOT app.can_manage(i.workspace_id) THEN RAISE EXCEPTION 'REMINDER_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO payment_reminders (invoice_id, workspace_id, step, scheduled_for, status, channel, attempts, error, sent_at)
  VALUES (p_invoice, i.workspace_id, 'MANUAL', (p_at AT TIME ZONE 'Asia/Kolkata')::date, p_status, p_channel, 1, p_error, CASE WHEN p_status = 'SENT' THEN p_at END)
  RETURNING reminder_id INTO rid;
  IF p_provider IS NOT NULL THEN
    INSERT INTO wa_messages (provider_message_id, workspace_id, invoice_id, kind, ref_id, sent_at) VALUES (p_provider, i.workspace_id, p_invoice, 'REMINDER', rid, p_at) ON CONFLICT DO NOTHING;
  END IF;
  RETURN rid;
END $$;
GRANT EXECUTE ON FUNCTION app.record_manual_reminder(uuid, text, text, text, timestamptz, text) TO app_user;

-- Payment gateway (Razorpay) events. One row per provider payment, so a retried or repeated webhook is applied once.
ALTER TABLE payments ADD COLUMN source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'GATEWAY'));

CREATE TABLE gateway_events (
  event_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL CHECK (provider IN ('RAZORPAY')),
  provider_event_id   text,
  provider_payment_id text NOT NULL,
  workspace_id        uuid REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  invoice_id          uuid REFERENCES invoices(invoice_id),
  amount_paise        bigint,
  status              text NOT NULL CHECK (status IN ('APPLIED', 'IGNORED', 'REJECTED')),
  reason              text,
  payload_sha256      char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  payment_id          uuid REFERENCES payments(payment_id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id)
);
ALTER TABLE gateway_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_events FORCE ROW LEVEL SECURITY;
GRANT SELECT ON gateway_events TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON gateway_events TO app_system;
CREATE POLICY gwe_select ON gateway_events FOR SELECT USING (workspace_id IS NOT NULL AND app.can_manage(workspace_id));
