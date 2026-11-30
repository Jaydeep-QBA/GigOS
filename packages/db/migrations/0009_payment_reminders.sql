-- Payment reminders (US-07.13): four follow-ups per invoice to the client, stopped the moment the invoice is paid.

ALTER TABLE clients_promoters ADD COLUMN reminders_paused boolean NOT NULL DEFAULT false;

-- Per-invoice switch (default on = no row).
CREATE TABLE invoice_reminder_settings (
  invoice_id   uuid PRIMARY KEY REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  enabled      boolean NOT NULL DEFAULT true,
  updated_by   uuid REFERENCES users(user_id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE invoice_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_reminder_settings FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON invoice_reminder_settings TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_reminder_settings TO app_system;
CREATE POLICY irs_select ON invoice_reminder_settings FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY irs_write ON invoice_reminder_settings FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- The timeline. Rows are planned and updated only by the reminder worker (system role); people read them.
CREATE TABLE payment_reminders (
  reminder_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  workspace_id    uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  step            text NOT NULL CHECK (step IN ('DUE_MINUS_2', 'DUE', 'OVERDUE_7', 'OVERDUE_30')),
  scheduled_for   date NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED', 'CANCELLED')),
  channel         text CHECK (channel IN ('WHATSAPP', 'EMAIL')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  error           text,
  skip_reason     text,
  sent_at         timestamptz,
  UNIQUE (invoice_id, step)
);
CREATE INDEX payment_reminders_due ON payment_reminders (scheduled_for) WHERE status = 'PENDING';
ALTER TABLE payment_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_reminders FORCE ROW LEVEL SECURITY;
GRANT SELECT ON payment_reminders TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_reminders TO app_system;
CREATE POLICY pr_select ON payment_reminders FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));

-- Paid or cancelled: nothing already queued may go out afterwards (AC-3). Enforced in the database so no code path can forget it.
CREATE FUNCTION app.cancel_reminders_when_settled() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE payment_reminders SET status = 'CANCELLED', skip_reason = NEW.status WHERE invoice_id = NEW.invoice_id AND status = 'PENDING';
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_cancel_reminders AFTER UPDATE OF status ON invoices FOR EACH ROW
  WHEN (NEW.status IN ('PAID', 'CANCELLED') AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app.cancel_reminders_when_settled();

-- DPDP: reminders go to the artist's clients only if a manager of the workspace has granted the CLIENT_PAYMENT_REMINDERS purpose.
CREATE FUNCTION app.reminders_consented(p_ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_members m JOIN current_consents c ON c.user_id = m.user_id
    WHERE m.workspace_id = p_ws AND m.role IN ('ROLE_SOLO', 'ROLE_ADMIN') AND c.purpose_code = 'CLIENT_PAYMENT_REMINDERS' AND c.action = 'GRANTED'
  )
$$;
GRANT EXECUTE ON FUNCTION app.reminders_consented(uuid) TO app_user, app_system;

-- The cancel trigger above runs as the table owner, which FORCE ROW LEVEL SECURITY also binds. app_user holds no UPDATE
-- privilege on this table, so this policy opens nothing to people; it only lets that trigger (and the system role) update rows.
CREATE POLICY pr_system_update ON payment_reminders FOR UPDATE USING (true) WITH CHECK (true);
