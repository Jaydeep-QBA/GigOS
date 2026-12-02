-- The gentle s.43B(h) notice (US-08.09) and the BSA s.63(4)(c) certificate bundle (US-09.04).
-- Both leave an append-only log row and a hashed evidence record; each is written in one step so neither can exist without the other.

CREATE TABLE invoice_notices (
  notice_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL REFERENCES invoices(invoice_id),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  sent_by       uuid NOT NULL REFERENCES users(user_id),
  kind          text NOT NULL DEFAULT 'GENTLE_43BH' CHECK (kind IN ('GENTLE_43BH')),
  channel       text NOT NULL CHECK (channel IN ('EMAIL', 'WHATSAPP')),
  recipient     text NOT NULL,
  subject       text,
  body          text NOT NULL,
  body_sha256   char(64) NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  artifact_id   uuid REFERENCES evidence_artifacts(artifact_id),
  status        text NOT NULL CHECK (status IN ('SENT', 'FAILED')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invoice_notices_invoice ON invoice_notices (invoice_id, created_at DESC);
ALTER TABLE invoice_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_notices FORCE ROW LEVEL SECURITY;
GRANT SELECT ON invoice_notices TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_notices TO app_system;
CREATE POLICY inotice_select ON invoice_notices FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE TRIGGER invoice_notices_append_only BEFORE UPDATE OR DELETE ON invoice_notices FOR EACH ROW EXECUTE FUNCTION app.append_only();

CREATE FUNCTION app.record_invoice_notice(p_invoice uuid, p_channel text, p_recipient text, p_subject text, p_body text, p_key text, p_sha text, p_size bigint, p_status text, p_error text, p_at timestamptz DEFAULT now()) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i invoices%ROWTYPE; aid uuid; nid uuid;
BEGIN
  SELECT * INTO i FROM invoices WHERE invoice_id = p_invoice;
  IF NOT FOUND OR NOT app.can_manage(i.workspace_id) THEN RAISE EXCEPTION 'NOTICE_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (i.workspace_id, i.gig_id, 'APP', p_key, p_sha, 'text/plain', p_size,
          jsonb_build_object('userId', app.current_user_id(), 'kind', 'NOTICE_43BH', 'invoiceId', p_invoice, 'channel', p_channel, 'status', p_status), 'APPROVED')
  ON CONFLICT (raw_object_key) DO NOTHING RETURNING artifact_id INTO aid;
  IF aid IS NULL THEN SELECT artifact_id INTO aid FROM evidence_artifacts WHERE raw_object_key = p_key; END IF;
  INSERT INTO invoice_notices (invoice_id, workspace_id, sent_by, channel, recipient, subject, body, body_sha256, artifact_id, status, error, created_at)
  VALUES (p_invoice, i.workspace_id, app.current_user_id(), p_channel, p_recipient, p_subject, p_body, p_sha, aid, p_status, p_error, p_at) RETURNING notice_id INTO nid;
  RETURN nid;
END $$;
GRANT EXECUTE ON FUNCTION app.record_invoice_notice(uuid, text, text, text, text, text, text, bigint, text, text, timestamptz) TO app_user;

CREATE TABLE bsa_bundles (
  bundle_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  created_by     uuid NOT NULL REFERENCES users(user_id),
  artifact_ids   uuid[] NOT NULL,
  zip_sha256     char(64) NOT NULL CHECK (zip_sha256 ~ '^[0-9a-f]{64}$'),
  zip_size_bytes bigint NOT NULL,
  artifact_id    uuid REFERENCES evidence_artifacts(artifact_id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bsa_bundles_ws ON bsa_bundles (workspace_id, created_at DESC);
ALTER TABLE bsa_bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE bsa_bundles FORCE ROW LEVEL SECURITY;
GRANT SELECT ON bsa_bundles TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON bsa_bundles TO app_system;
CREATE POLICY bsa_select ON bsa_bundles FOR SELECT USING (app.can_manage(workspace_id));
CREATE TRIGGER bsa_bundles_append_only BEFORE UPDATE OR DELETE ON bsa_bundles FOR EACH ROW EXECUTE FUNCTION app.append_only();

CREATE FUNCTION app.record_bsa_bundle(p_ws uuid, p_ids uuid[], p_key text, p_sha text, p_size bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE aid uuid; bid uuid;
BEGIN
  IF NOT app.can_manage(p_ws) THEN RAISE EXCEPTION 'BSA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (SELECT count(*) FROM evidence_artifacts WHERE workspace_id = p_ws AND artifact_id = ANY (p_ids)) <> cardinality(p_ids) THEN
    RAISE EXCEPTION 'BSA_UNKNOWN_ARTIFACT';
  END IF;
  INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (p_ws, 'APP', p_key, p_sha, 'application/zip', p_size, jsonb_build_object('userId', app.current_user_id(), 'kind', 'BSA_BUNDLE', 'count', cardinality(p_ids)), 'APPROVED')
  ON CONFLICT (raw_object_key) DO NOTHING RETURNING artifact_id INTO aid;
  IF aid IS NULL THEN SELECT artifact_id INTO aid FROM evidence_artifacts WHERE raw_object_key = p_key; END IF;
  INSERT INTO bsa_bundles (workspace_id, created_by, artifact_ids, zip_sha256, zip_size_bytes, artifact_id)
  VALUES (p_ws, app.current_user_id(), p_ids, p_sha, p_size, aid) RETURNING bundle_id INTO bid;
  RETURN bid;
END $$;
GRANT EXECUTE ON FUNCTION app.record_bsa_bundle(uuid, uuid[], text, text, bigint) TO app_user;
