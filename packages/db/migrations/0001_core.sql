-- StageLedger core schema (FRD §5). PostgreSQL 16+.
-- Money columns are BIGINT paise. Times are timestamptz (UTC); business dates are date (IST calendar).
-- Deviation from FRD §5 (documented in packages/db/README.md): gross fee and deal terms live in gig_financials,
-- a 1:1 table, so row-level security can hide them from crew and PowerSync never syncs them to crew devices.

CREATE SCHEMA IF NOT EXISTS app;

-- ---------------------------------------------------------------------------------------------------------
-- Identity & workspaces
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE users (
  user_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164         text NOT NULL UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email              text,
  stage_name         text,
  legal_name         text,
  pan_encrypted      bytea,              -- KMS envelope-encrypted (US-00.10)
  udyam_number       text,
  udyam_reg_date     date,
  home_state_code    char(2),
  gst_status         text NOT NULL DEFAULT 'UNREGISTERED' CHECK (gst_status IN ('UNREGISTERED', 'REGULAR', 'COMPOSITION')),
  gstin              text,
  upi_vpa            text,
  bank_encrypted     bytea,
  iprs_id            text,
  isamra_id          text,
  dob                date NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  deletion_requested_at timestamptz,
  deleted_at         timestamptz
);

-- DPDP hard age gate (US-01.02): no self-signup under 18, enforced in the database as well as the app.
CREATE FUNCTION app.enforce_adult() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.dob > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '18 years' THEN
    RAISE EXCEPTION 'AGE_GATE: users must be 18 or older' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_age_gate BEFORE INSERT OR UPDATE OF dob ON users FOR EACH ROW EXECUTE FUNCTION app.enforce_adult();

CREATE TABLE workspaces (
  workspace_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type                  text NOT NULL CHECK (type IN ('SOLO', 'BAND', 'AGENCY')),
  name                  text NOT NULL,
  owner_user_id         uuid NOT NULL REFERENCES users(user_id),
  inbound_email_alias   text UNIQUE,
  default_sac_code      text NOT NULL DEFAULT '999631',
  default_commission_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  landed_travel_threshold_bps int NOT NULL DEFAULT 3500,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  workspace_id        uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(user_id),
  role                text NOT NULL CHECK (role IN ('ROLE_SOLO', 'ROLE_ADMIN', 'ROLE_CREW', 'ROLE_CA_READONLY')),
  default_instrument  text,
  default_fee_paise   bigint CHECK (default_fee_paise >= 0),
  sub_call_rank       int,
  joined_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
-- One CA seat per workspace (US-00.04 AC-3).
CREATE UNIQUE INDEX one_ca_per_workspace ON workspace_members (workspace_id) WHERE role = 'ROLE_CA_READONLY';
CREATE INDEX workspace_members_user ON workspace_members (user_id);

CREATE TABLE clients_promoters (
  client_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  entity_name            text NOT NULL,
  contact_name           text,
  phone                  text,
  email                  text,
  billing_address        text,
  gstin                  text,
  registered_state_code  char(2),
  tan                    text,
  pan                    text,
  country_code           char(2) NOT NULL DEFAULT 'IN',
  is_registered_b2b      boolean NOT NULL DEFAULT false,
  avg_days_to_pay        int
);

-- ---------------------------------------------------------------------------------------------------------
-- Gigs
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE gigs (
  gig_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  client_id          uuid REFERENCES clients_promoters(client_id),
  title              text NOT NULL,
  category           text NOT NULL DEFAULT 'OTHER',
  status             text NOT NULL DEFAULT 'INQUIRY'
                     CHECK (status IN ('INQUIRY', 'FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED', 'COMPLETED', 'CANCELLED')),
  hold_expires_at    timestamptz,
  event_date         date NOT NULL,
  venue_name         text,
  venue_city_iata    char(3),
  venue_state_code   char(2),
  venue_lat          double precision,
  venue_lng          double precision,
  load_in_at         timestamptz,
  soundcheck_at      timestamptz,
  set_start_at       timestamptz,
  set_end_at         timestamptz,
  curfew_at          timestamptz,
  dress_code         text,
  hospitality_notes  text,
  poc_name           text,
  poc_phone          text,
  day_sheet_version  int NOT NULL DEFAULT 1,
  share_gross_fee_with_crew boolean NOT NULL DEFAULT false,
  confirm_override_reason text,
  created_by         uuid REFERENCES users(user_id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gigs_workspace_date ON gigs (workspace_id, event_date);

CREATE TABLE gig_financials (
  gig_id                  uuid PRIMARY KEY REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id            uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  deal_structure          text NOT NULL DEFAULT 'PLUS_TRAVEL' CHECK (deal_structure IN ('LANDED', 'PLUS_TRAVEL')),
  gross_fee_paise         bigint NOT NULL DEFAULT 0 CHECK (gross_fee_paise >= 0),
  is_folk_classical_exempt boolean NOT NULL DEFAULT false,
  not_brand_ambassador    boolean NOT NULL DEFAULT false,
  commission_bps          int NOT NULL DEFAULT 0,
  commission_base         text NOT NULL DEFAULT 'GROSS_FEE' CHECK (commission_base IN ('GROSS_FEE', 'NET_AFTER_AGREED_EXPENSES'))
);

CREATE TABLE gig_lineup_splits (
  split_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id          uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id    uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(user_id),
  role_label      text NOT NULL,
  offer_status    text NOT NULL DEFAULT 'PENDING' CHECK (offer_status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'SUB_CASCADED')),
  payout_paise    bigint NOT NULL DEFAULT 0 CHECK (payout_paise >= 0),
  payout_status   text NOT NULL DEFAULT 'OWED' CHECK (payout_status IN ('OWED', 'PARTIALLY_PAID', 'SETTLED')),
  utr_reference   text,
  UNIQUE (gig_id, user_id, role_label)
);

-- ---------------------------------------------------------------------------------------------------------
-- Travel & expenses
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE travel_legs (
  leg_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id            uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  traveler_user_id  uuid REFERENCES users(user_id),
  mode              text NOT NULL CHECK (mode IN ('FLIGHT', 'TRAIN', 'HOTEL', 'CAB')),
  carrier_code      text,
  flight_number     text,
  pnr               text,
  origin_iata       char(3),
  dest_iata         char(3),
  dep_at            timestamptz,
  arr_at            timestamptz,
  booked_by         text CHECK (booked_by IN ('PROMOTER', 'ARTIST_OOP')),
  baggage_grams     int,
  cbbg_required     boolean NOT NULL DEFAULT false,
  hotel_name        text,
  confirmation_no   text,
  status_json       jsonb
);

CREATE TABLE expenses (
  expense_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id                 uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id           uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  paid_by_user_id        uuid NOT NULL REFERENCES users(user_id),
  category               text NOT NULL,
  merchant               text,
  expense_date           date,
  amount_paise           bigint NOT NULL CHECK (amount_paise > 0),
  gst_paise              bigint NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  classification         text NOT NULL CHECK (classification IN ('LANDED_COST', 'INCIDENTAL_TAXABLE', 'PURE_AGENT_RULE33')),
  client_gstin_on_bill   text,
  prior_auth_evidence_id uuid,
  receipt_object_key     text,
  approval_status        text NOT NULL DEFAULT 'SUBMITTED' CHECK (approval_status IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
  billed_invoice_id      uuid,
  client_op_id           uuid UNIQUE,     -- idempotency key from the offline queue (US-00.07 AC-3)
  created_at             timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------------------
-- Invoicing & tax
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE invoices (
  invoice_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id                uuid REFERENCES gigs(gig_id),
  workspace_id          uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  client_id             uuid NOT NULL REFERENCES clients_promoters(client_id),
  fy_code               text NOT NULL,
  invoice_number        varchar(16) NOT NULL,
  invoice_date          date NOT NULL,
  invoice_type          text NOT NULL CHECK (invoice_type IN ('ADVANCE', 'BALANCE', 'FULL', 'CREDIT_NOTE', 'DEBIT_NOTE')),
  original_invoice_id   uuid REFERENCES invoices(invoice_id),
  document_title        text NOT NULL CHECK (document_title IN ('INVOICE', 'TAX_INVOICE', 'BILL_OF_SUPPLY', 'CREDIT_NOTE', 'DEBIT_NOTE')),
  sac_code              text NOT NULL,
  pos_state_code        char(2) NOT NULL,
  taxable_paise         bigint NOT NULL,
  cgst_paise            bigint NOT NULL DEFAULT 0,
  sgst_paise            bigint NOT NULL DEFAULT 0,
  igst_paise            bigint NOT NULL DEFAULT 0,
  pure_agent_paise      bigint NOT NULL DEFAULT 0,
  gross_total_paise     bigint NOT NULL,
  expected_tds_section  text,
  expected_tds_paise    bigint NOT NULL DEFAULT 0,
  net_receivable_paise  bigint NOT NULL,
  due_date              date NOT NULL,
  msme_eligible         boolean NOT NULL DEFAULT false,
  status                text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED')),
  pdf_sha256            char(64),
  issued_at             timestamptz,
  UNIQUE (workspace_id, fy_code, invoice_number),
  CHECK ((invoice_type IN ('CREDIT_NOTE', 'DEBIT_NOTE')) = (original_invoice_id IS NOT NULL))
);

-- Issued invoices are immutable apart from payment status (US-07.07 AC-4); corrections need a credit/debit note.
CREATE FUNCTION app.protect_issued_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'ISSUED_INVOICE_IMMUTABLE: issue a credit note instead'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'DRAFT' AND (to_jsonb(NEW) - 'status') <> (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'ISSUED_INVOICE_IMMUTABLE: issue a credit note instead';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION app.protect_issued_invoice();

CREATE TABLE tds_ledger (
  tds_id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id             uuid NOT NULL REFERENCES invoices(invoice_id),
  workspace_id           uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  fy_code                text NOT NULL,
  quarter                text NOT NULL CHECK (quarter IN ('Q1', 'Q2', 'Q3', 'Q4')),
  deductor_tan           text,
  section_code           text NOT NULL,
  tds_expected_paise     bigint NOT NULL DEFAULT 0,
  tds_deducted_paise     bigint NOT NULL DEFAULT 0,
  tds_in_26as_paise      bigint,
  reconciliation_status  text NOT NULL DEFAULT 'PENDING'
);

-- ---------------------------------------------------------------------------------------------------------
-- Evidence vault (FR-08.2, NFR-05) — append-only; hash and object key can never change.
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE evidence_artifacts (
  artifact_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces(workspace_id),
  gig_id             uuid REFERENCES gigs(gig_id),
  source_channel     text NOT NULL CHECK (source_channel IN ('WHATSAPP', 'EMAIL', 'PICKER', 'APP', 'MAGIC_LINK')),
  raw_object_key     text NOT NULL UNIQUE,
  sha256_hex         char(64) NOT NULL CHECK (sha256_hex ~ '^[0-9a-f]{64}$'),
  content_type       text,
  size_bytes         bigint,
  sender_meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_webhook_id  text,
  ingested_at_utc    timestamptz NOT NULL DEFAULT now(),
  server_region      text NOT NULL DEFAULT 'ap-south-1',
  transcript_text    text,
  ai_extraction_json jsonb,
  approval_status    text NOT NULL DEFAULT 'PENDING_REVIEW'
                     CHECK (approval_status IN ('PENDING_REVIEW', 'APPROVED', 'ARCHIVED', 'MANUAL_REVIEW', 'QUARANTINED')),
  UNIQUE (source_channel, source_webhook_id)
);

CREATE FUNCTION app.protect_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'EVIDENCE_APPEND_ONLY: evidence cannot be deleted'; END IF;
  IF NEW.sha256_hex <> OLD.sha256_hex OR NEW.raw_object_key <> OLD.raw_object_key
     OR NEW.ingested_at_utc <> OLD.ingested_at_utc OR NEW.source_channel <> OLD.source_channel
     OR NEW.sender_meta <> OLD.sender_meta OR NEW.workspace_id <> OLD.workspace_id THEN
    RAISE EXCEPTION 'EVIDENCE_IMMUTABLE: chain-of-custody fields cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evidence_immutable BEFORE UPDATE OR DELETE ON evidence_artifacts FOR EACH ROW EXECUTE FUNCTION app.protect_evidence();

CREATE TABLE session_credits (
  credit_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id            uuid NOT NULL REFERENCES gigs(gig_id),
  workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id),
  musician_user_id  uuid REFERENCES users(user_id),
  track_title       text NOT NULL,
  instrument_role   text NOT NULL,
  producer_name     text,
  rights_type       text NOT NULL CHECK (rights_type IN ('WORK_FOR_HIRE', 'PERFORMER_ROYALTY_RETAINED')),
  cosign_status     text NOT NULL DEFAULT 'DRAFT' CHECK (cosign_status IN ('DRAFT', 'AWAITING_PRODUCER', 'CO_SIGNED', 'DISPUTED')),
  cosigned_at       timestamptz
);

-- ---------------------------------------------------------------------------------------------------------
-- DPDP consent log (US-01.01 AC-3/4) — cloud-only, append-only.
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE dpdp_consent_logs (
  consent_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                    bigint GENERATED ALWAYS AS IDENTITY,   -- strict order: a withdrawal always wins over an earlier grant
  user_id                uuid NOT NULL REFERENCES users(user_id),
  purpose_code           text NOT NULL,
  notice_version         text NOT NULL,
  notice_language        text NOT NULL CHECK (notice_language IN ('en', 'hi')),
  action                 text NOT NULL CHECK (action IN ('GRANTED', 'WITHDRAWN')),
  timestamp_utc          timestamptz NOT NULL DEFAULT clock_timestamp(),
  ip_hash                text,
  audit_retention_until  date
);

CREATE FUNCTION app.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: % rows cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE TRIGGER consent_append_only BEFORE UPDATE OR DELETE ON dpdp_consent_logs FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- Latest state per purpose for a user.
CREATE VIEW current_consents AS
SELECT DISTINCT ON (user_id, purpose_code) user_id, purpose_code, action, notice_version, timestamp_utc
FROM dpdp_consent_logs
ORDER BY user_id, purpose_code, seq DESC;
