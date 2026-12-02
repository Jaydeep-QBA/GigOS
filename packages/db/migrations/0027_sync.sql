-- Offline write queue support (US-00.07, 00.08): every queued write carries an id made on the phone, and the server remembers
-- what it did with it, so a write sent twice (a lost reply, a retry after the signal came back) is never applied twice.
CREATE TABLE sync_ops (
  user_id     uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  op_id       uuid NOT NULL,
  kind        text NOT NULL,
  status      text NOT NULL CHECK (status IN ('APPLIED', 'CONFLICT', 'REJECTED')),
  result      jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
ALTER TABLE sync_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_ops FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON sync_ops TO app_user, app_system;
CREATE POLICY sync_ops_self ON sync_ops FOR ALL USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
