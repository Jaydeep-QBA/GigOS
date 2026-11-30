-- Crew alerts (US-04.06, FR-03.2): transactional outbox + device tokens.
-- A change to a critical Day Sheet field queues one push and one WhatsApp alert per affected crew member IN THE SAME
-- TRANSACTION as the change itself, so an alert can never be forgotten or sent for a change that rolled back.

CREATE TABLE push_tokens (
  token       text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  platform    text NOT NULL CHECK (platform IN ('android', 'ios')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);
CREATE INDEX push_tokens_user ON push_tokens (user_id) WHERE disabled_at IS NULL;

CREATE TABLE notifications (
  notification_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  gig_id              uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  kind                text NOT NULL DEFAULT 'GIG_CHANGE',
  version             int  NOT NULL,                      -- day_sheet_version that triggered it
  channel             text NOT NULL CHECK (channel IN ('PUSH', 'WHATSAPP')),
  status              text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED')),
  attempts            int  NOT NULL DEFAULT 0,
  next_attempt_at     timestamptz NOT NULL DEFAULT now(),
  last_error          text,
  skip_reason         text,
  provider_message_id text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  UNIQUE (gig_id, user_id, version, channel, kind)       -- one alert per person per version per channel, however many fields changed
);
CREATE INDEX notifications_due ON notifications (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX notifications_gig ON notifications (gig_id, version);

ALTER TABLE push_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON push_tokens, notifications TO app_system;
GRANT SELECT, DELETE ON push_tokens TO app_user;
GRANT SELECT ON notifications TO app_user;               -- users never write alerts; only the trigger and the delivery worker do

CREATE POLICY push_own ON push_tokens USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
-- A person sees their own alerts; managers see delivery status for their gigs (to know who needs a phone call).
CREATE POLICY notif_select ON notifications FOR SELECT USING (user_id = app.current_user_id() OR app.can_manage(workspace_id));

-- Register (or move) a device token for the current user. A token that used to belong to someone else — a shared or
-- resold phone — is reassigned, which row-level security alone would block, hence SECURITY DEFINER.
CREATE FUNCTION app.register_push_token(p_token text, p_platform text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO push_tokens (token, user_id, platform) VALUES (p_token, app.current_user_id(), p_platform)
  ON CONFLICT (token) DO UPDATE SET user_id = app.current_user_id(), platform = p_platform, updated_at = now(), disabled_at = NULL
$$;
GRANT EXECUTE ON FUNCTION app.register_push_token(text, text) TO app_user;

CREATE FUNCTION app.enqueue_change_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO notifications (workspace_id, gig_id, user_id, version, channel)
  SELECT NEW.workspace_id, NEW.gig_id, s.user_id, NEW.version, ch.channel
  FROM gig_lineup_splits s
  CROSS JOIN (VALUES ('PUSH'), ('WHATSAPP')) AS ch(channel)
  WHERE s.gig_id = NEW.gig_id AND s.offer_status <> 'DECLINED' AND s.user_id IS DISTINCT FROM NEW.changed_by
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER gig_changes_enqueue_alerts AFTER INSERT ON gig_changes FOR EACH ROW EXECUTE FUNCTION app.enqueue_change_alerts();
