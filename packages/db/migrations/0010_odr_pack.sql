-- MSME ODR filing pack (US-08.05 AC-3, US-08.08): the Udyam certificate is stored as hashed evidence, and every exported
-- pack is logged with the SHA-256 of its ZIP.

ALTER TABLE workspace_tax_profiles ADD COLUMN udyam_cert_evidence_id uuid REFERENCES evidence_artifacts(artifact_id);

CREATE FUNCTION app.attach_udyam_certificate(p_ws uuid, p_key text, p_sha text, p_type text, p_size bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE aid uuid;
BEGIN
  IF NOT app.can_manage(p_ws) THEN RAISE EXCEPTION 'UDYAM_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT EXISTS (SELECT 1 FROM workspace_tax_profiles WHERE workspace_id = p_ws AND udyam_number IS NOT NULL) THEN
    RAISE EXCEPTION 'UDYAM_NO_PROFILE: save your Udyam number in the tax profile first';
  END IF;
  INSERT INTO evidence_artifacts (workspace_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (p_ws, 'APP', p_key, p_sha, p_type, p_size, jsonb_build_object('userId', app.current_user_id(), 'kind', 'UDYAM_CERTIFICATE'), 'APPROVED')
  RETURNING artifact_id INTO aid;
  UPDATE workspace_tax_profiles SET udyam_cert_evidence_id = aid WHERE workspace_id = p_ws;
  RETURN aid;
END $$;
GRANT EXECUTE ON FUNCTION app.attach_udyam_certificate(uuid, text, text, text, bigint) TO app_user;

CREATE TABLE odr_exports (
  export_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       uuid NOT NULL REFERENCES invoices(invoice_id),
  workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  exported_by      uuid NOT NULL REFERENCES users(user_id),
  as_of            date NOT NULL,
  principal_paise  bigint NOT NULL,
  interest_paise   bigint NOT NULL,
  zip_sha256       char(64) NOT NULL CHECK (zip_sha256 ~ '^[0-9a-f]{64}$'),
  zip_size_bytes   bigint NOT NULL,
  artifact_id      uuid REFERENCES evidence_artifacts(artifact_id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX odr_exports_invoice ON odr_exports (invoice_id, created_at DESC);
ALTER TABLE odr_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE odr_exports FORCE ROW LEVEL SECURITY;
GRANT SELECT ON odr_exports TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON odr_exports TO app_system;
CREATE POLICY odr_select ON odr_exports FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE TRIGGER odr_exports_append_only BEFORE UPDATE OR DELETE ON odr_exports FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- Stores the pack's evidence record and the export log row together; managers only.
CREATE FUNCTION app.record_odr_export(p_invoice uuid, p_as_of date, p_principal bigint, p_interest bigint, p_key text, p_sha text, p_size bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i invoices%ROWTYPE; aid uuid; eid uuid;
BEGIN
  SELECT * INTO i FROM invoices WHERE invoice_id = p_invoice;
  IF NOT FOUND OR NOT app.can_manage(i.workspace_id) THEN RAISE EXCEPTION 'ODR_FORBIDDEN' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO evidence_artifacts (workspace_id, gig_id, source_channel, raw_object_key, sha256_hex, content_type, size_bytes, sender_meta, approval_status)
  VALUES (i.workspace_id, i.gig_id, 'APP', p_key, p_sha, 'application/zip', p_size, jsonb_build_object('userId', app.current_user_id(), 'kind', 'ODR_PACK', 'invoiceId', p_invoice), 'APPROVED')
  ON CONFLICT (raw_object_key) DO NOTHING RETURNING artifact_id INTO aid;
  -- The same inputs give the same ZIP (same hash, same key): it is one piece of evidence, exported more than once.
  IF aid IS NULL THEN SELECT artifact_id INTO aid FROM evidence_artifacts WHERE raw_object_key = p_key; END IF;
  INSERT INTO odr_exports (invoice_id, workspace_id, exported_by, as_of, principal_paise, interest_paise, zip_sha256, zip_size_bytes, artifact_id)
  VALUES (p_invoice, i.workspace_id, app.current_user_id(), p_as_of, p_principal, p_interest, p_sha, p_size, aid) RETURNING export_id INTO eid;
  RETURN eid;
END $$;
GRANT EXECUTE ON FUNCTION app.record_odr_export(uuid, date, bigint, bigint, text, text, bigint) TO app_user;
