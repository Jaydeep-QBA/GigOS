-- Razorpay payment links: one pay-online link per invoice, for what is still owed.
CREATE TABLE payment_links (
  link_id          uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  invoice_id       uuid NOT NULL REFERENCES invoices(invoice_id),
  provider         text NOT NULL CHECK (provider IN ('RAZORPAY')),
  provider_link_id text NOT NULL,
  short_url        text NOT NULL CHECK (short_url ~ '^https://'),
  amount_paise     bigint NOT NULL CHECK (amount_paise > 0),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAID', 'CANCELLED')),
  expires_at       timestamptz NOT NULL,
  created_by       uuid REFERENCES users(user_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz,
  UNIQUE (provider, provider_link_id)
);
-- At most one live link per invoice: a second one is made only after the first is cancelled.
CREATE UNIQUE INDEX payment_links_one_active ON payment_links (invoice_id) WHERE status = 'ACTIVE';
CREATE INDEX payment_links_ws ON payment_links (workspace_id, created_at DESC);

ALTER TABLE payment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_links FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON payment_links TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_links TO app_system;
CREATE POLICY pl_select ON payment_links FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY pl_insert ON payment_links FOR INSERT WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY pl_update ON payment_links FOR UPDATE USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
