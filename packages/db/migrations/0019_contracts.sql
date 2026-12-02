-- Performance and studio-session contracts, e-signed by the client with an OTP link (US-09.05).
CREATE TABLE contracts (
  contract_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id),
  gig_id           uuid NOT NULL REFERENCES gigs(gig_id),
  client_id        uuid REFERENCES clients_promoters(client_id),
  version          int  NOT NULL DEFAULT 1,
  kind             text NOT NULL CHECK (kind IN ('PERFORMANCE', 'STUDIO_SESSION')),
  status           text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'SIGNED', 'DECLINED', 'CANCELLED')),
  clauses          jsonb NOT NULL,
  fee_paise        bigint NOT NULL CHECK (fee_paise >= 0),
  fee_includes_travel boolean NOT NULL DEFAULT false,
  template_version text NOT NULL,
  -- Set when it is sent: the exact text the client saw, and its hash.
  doc              jsonb,
  doc_sha256       char(64),
  signer_phone     text,
  signer_email     text,
  token_hash       text,
  token_expires_at timestamptz,
  sent_at          timestamptz,
  sent_via         text CHECK (sent_via IN ('WHATSAPP', 'EMAIL')),
  signed_at        timestamptz,
  signer_name      text,
  otp_verified_at  timestamptz,
  ip_hash          text,
  pdf_key          text,
  pdf_sha256       char(64),
  audit_sha256     char(64),
  decline_comment  text,
  gig_note         text,
  created_by       uuid NOT NULL REFERENCES users(user_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gig_id, version)
);
CREATE UNIQUE INDEX contracts_token ON contracts (token_hash) WHERE token_hash IS NOT NULL;

CREATE TABLE contract_events (
  event_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  contract_id  uuid NOT NULL REFERENCES contracts(contract_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(workspace_id),
  at           timestamptz NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('CREATED', 'SENT', 'VIEWED', 'OTP_SENT', 'OTP_VERIFIED', 'SIGNED', 'DECLINED', 'CANCELLED', 'GIG_CONFIRMED', 'SEND_FAILED')),
  actor        text,
  ip_hash      text,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX contract_events_contract ON contract_events (contract_id, seq);
CREATE TRIGGER contract_events_append_only BEFORE UPDATE OR DELETE ON contract_events FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- Once sent, the wording and money never change. Once signed, nothing does, apart from the note about the gig.
CREATE FUNCTION app.protect_contract() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'CONTRACT_IMMUTABLE: only a draft can be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'SIGNED' THEN
    IF (to_jsonb(NEW) - 'gig_note') = (to_jsonb(OLD) - 'gig_note') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CONTRACT_IMMUTABLE: a signed contract cannot change';
  END IF;
  IF OLD.status = 'SENT' AND NEW.status = 'DRAFT' AND NEW.sent_at IS NULL THEN RETURN NEW; END IF; -- a send that never went out is taken back
  IF OLD.status IN ('SENT', 'DECLINED', 'CANCELLED') THEN
    IF NEW.clauses IS DISTINCT FROM OLD.clauses OR NEW.fee_paise <> OLD.fee_paise OR NEW.doc IS DISTINCT FROM OLD.doc OR NEW.doc_sha256 IS DISTINCT FROM OLD.doc_sha256 OR NEW.kind <> OLD.kind THEN
      RAISE EXCEPTION 'CONTRACT_IMMUTABLE: the wording of a contract that was sent cannot change';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contract_protect BEFORE UPDATE OR DELETE ON contracts FOR EACH ROW EXECUTE FUNCTION app.protect_contract();

ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE contract_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_events FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON contracts TO app_user;
GRANT SELECT, INSERT ON contract_events TO app_user;
GRANT SELECT, INSERT, UPDATE ON contracts TO app_system;
GRANT SELECT, INSERT ON contract_events TO app_system;
CREATE POLICY ct_manage ON contracts FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY ce_select ON contract_events FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY ce_insert ON contract_events FOR INSERT WITH CHECK (app.can_manage(workspace_id));
