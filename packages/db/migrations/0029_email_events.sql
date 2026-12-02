-- What the email provider tells us about mail we sent (SES via SNS). A permanent bounce or a spam complaint puts the address on a
-- suppression list, and we never send to it again: repeated sends to dead or unwilling addresses get a sending account shut down.
-- Provider callbacks come from no signed-in user, so these tables are for the system role only.
CREATE TABLE email_suppressions (
  email         text PRIMARY KEY CHECK (email = lower(email)),
  reason        text NOT NULL CHECK (reason IN ('HARD_BOUNCE', 'COMPLAINT')),
  detail        text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  hits          int NOT NULL DEFAULT 1
);
CREATE TABLE email_events (
  event_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ses_message uuid,
  provider_id text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('BOUNCE_PERMANENT', 'BOUNCE_TRANSIENT', 'COMPLAINT', 'DELIVERY')),
  email       text NOT NULL CHECK (email = lower(email)),
  received_at timestamptz NOT NULL DEFAULT now(),
  -- The same notification can arrive twice; it counts once.
  UNIQUE (provider_id, kind, email)
);
ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_suppressions FORCE ROW LEVEL SECURITY;
ALTER TABLE email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_events FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON email_suppressions TO app_system;
GRANT SELECT, INSERT ON email_events TO app_system;
