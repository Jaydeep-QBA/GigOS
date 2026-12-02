-- Studio session credit sheets and the producer co-sign (EP-10). One sheet per track per version; a co-signed sheet never changes.
CREATE TABLE credit_sheets (
  sheet_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(workspace_id),
  gig_id          uuid NOT NULL REFERENCES gigs(gig_id),
  version         int  NOT NULL DEFAULT 1,
  supersedes      uuid REFERENCES credit_sheets(sheet_id),
  track_title     text NOT NULL,
  composer        text,
  producer_name   text,
  producer_phone  text,
  producer_email  text,
  label           text,
  studio          text,
  session_date    date NOT NULL,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'AWAITING_PRODUCER', 'CO_SIGNED', 'DISPUTED', 'SUPERSEDED')),
  token_hash      text,
  token_expires_at timestamptz,
  requested_at    timestamptz,
  requested_via   text CHECK (requested_via IN ('WHATSAPP', 'EMAIL')),
  signer_name     text,
  signer_phone    text,
  cosigned_at     timestamptz,
  dispute_comment text,
  pdf_key         text,
  pdf_sha256      char(64),
  meta_sha256     char(64),
  created_by      uuid NOT NULL REFERENCES users(user_id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gig_id, track_title, version)
);
CREATE UNIQUE INDEX credit_sheets_token ON credit_sheets (token_hash) WHERE token_hash IS NOT NULL;

CREATE TABLE credit_sheet_lines (
  line_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id         uuid NOT NULL REFERENCES credit_sheets(sheet_id),
  workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id),
  musician_user_id uuid REFERENCES users(user_id),
  legal_name       text NOT NULL,
  stage_name       text,
  role             text NOT NULL,
  ipi_id           text,
  iprs_id          text,
  isamra_id        text,
  rights_type      text NOT NULL CHECK (rights_type IN ('WORK_FOR_HIRE', 'PERFORMER_ROYALTY_RETAINED')),
  publishing_pct   numeric(5, 2) CHECK (publishing_pct IS NULL OR (publishing_pct >= 0 AND publishing_pct <= 100)),
  fee_paise        bigint NOT NULL DEFAULT 0 CHECK (fee_paise >= 0)
);
CREATE INDEX credit_lines_sheet ON credit_sheet_lines (sheet_id);
CREATE INDEX credit_lines_musician ON credit_sheet_lines (musician_user_id);

-- Immutability: once co-signed, nothing but the move to SUPERSEDED (by a newer version) may change.
CREATE FUNCTION app.protect_credit_sheet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('DRAFT') THEN RAISE EXCEPTION 'CREDIT_SHEET_IMMUTABLE: only a draft can be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('CO_SIGNED', 'SUPERSEDED') THEN
    IF OLD.status = 'CO_SIGNED' AND NEW.status = 'SUPERSEDED' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CREDIT_SHEET_IMMUTABLE: a co-signed sheet cannot change; make a new version';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_sheet_protect BEFORE UPDATE OR DELETE ON credit_sheets FOR EACH ROW EXECUTE FUNCTION app.protect_credit_sheet();

CREATE FUNCTION app.protect_credit_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM credit_sheets WHERE sheet_id = COALESCE(OLD.sheet_id, NEW.sheet_id);
  IF st IN ('AWAITING_PRODUCER', 'CO_SIGNED', 'SUPERSEDED') THEN RAISE EXCEPTION 'CREDIT_SHEET_IMMUTABLE: the sheet is locked'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER credit_line_protect BEFORE INSERT OR UPDATE OR DELETE ON credit_sheet_lines FOR EACH ROW EXECUTE FUNCTION app.protect_credit_line();

ALTER TABLE credit_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_sheets FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_sheet_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_sheet_lines FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON credit_sheets, credit_sheet_lines TO app_user;
GRANT SELECT, INSERT, UPDATE ON credit_sheets, credit_sheet_lines TO app_system;

-- Managers see and change their workspace's sheets. A musician sees the lines that name them, and the sheet once it is co-signed,
-- in any workspace: the discography stays with the person (US-10.03).
CREATE POLICY cs_manage ON credit_sheets FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY cs_musician ON credit_sheets FOR SELECT USING (status = 'CO_SIGNED' AND EXISTS (SELECT 1 FROM credit_sheet_lines l WHERE l.sheet_id = credit_sheets.sheet_id AND l.musician_user_id = app.current_user_id()));
CREATE POLICY cl_manage ON credit_sheet_lines FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY cl_musician ON credit_sheet_lines FOR SELECT USING (musician_user_id = app.current_user_id());
