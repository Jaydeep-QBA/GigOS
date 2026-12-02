-- What a WhatsApp message to the studio number turned into, waiting for the artist to approve (EP-02, NFR-06: no unverified writes).
-- A text enquiry becomes a draft gig, a pasted booking becomes proposed travel legs, anything else (voice note, photo, document, chat)
-- is listed so it is not lost. Nothing here touches a gig or a Day Sheet until a manager approves it.
CREATE TABLE ingest_proposals (
  proposal_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  source_message_id text NOT NULL,
  sender_wa_id      text,
  sender_name       text,
  kind              text NOT NULL CHECK (kind IN ('GIG_ENQUIRY', 'TRAVEL', 'MEDIA', 'NOTE')),
  message_type      text NOT NULL,
  body              text CHECK (body IS NULL OR length(body) <= 8000),
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'DISMISSED')),
  gig_id            uuid REFERENCES gigs(gig_id) ON DELETE SET NULL,
  decided_by        uuid REFERENCES users(user_id),
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, source_message_id)
);
CREATE INDEX ingest_proposals_open ON ingest_proposals (workspace_id, created_at DESC) WHERE status = 'PENDING';
ALTER TABLE ingest_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_proposals FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON ingest_proposals TO app_user, app_system;
CREATE POLICY ingest_manage ON ingest_proposals FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
