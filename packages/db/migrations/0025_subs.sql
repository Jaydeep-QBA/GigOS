-- Sub ("dep") roster and the sub cascade: Auto-Book one after another, or Shotgun to everyone at once (US-03.13, 03.14, 03.15).

CREATE TABLE subs (
  sub_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  phone_e164    text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  role_label    text NOT NULL CHECK (length(btrim(role_label)) > 0),
  city_iata     char(3),
  -- 1 is the first call. Lower numbers are asked first.
  call_rank     int NOT NULL DEFAULT 100 CHECK (call_rank > 0),
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX subs_person_role ON subs (workspace_id, phone_e164, lower(btrim(role_label)));
ALTER TABLE subs ENABLE ROW LEVEL SECURITY;
ALTER TABLE subs FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON subs TO app_user, app_system;
CREATE POLICY subs_manage ON subs FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- One call for one role on one gig. It stays OPEN until someone accepts, it runs out of people, or the admin cancels it.
CREATE TABLE sub_slots (
  slot_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gig_id            uuid NOT NULL REFERENCES gigs(gig_id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  replaces_split_id uuid REFERENCES gig_lineup_splits(split_id) ON DELETE SET NULL,
  role_label        text NOT NULL,
  payout_paise      bigint NOT NULL DEFAULT 0 CHECK (payout_paise >= 0),
  mode              text NOT NULL CHECK (mode IN ('AUTO', 'SHOTGUN')),
  timer_minutes     int NOT NULL DEFAULT 120 CHECK (timer_minutes BETWEEN 5 AND 1440),
  status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FILLED', 'EXHAUSTED', 'CANCELLED')),
  filled_sub_id     uuid REFERENCES subs(sub_id),
  filled_at         timestamptz,
  -- ADDED: the sub already had an account and is now on the gig. INVITED: they have no account yet, so an invitation was made.
  onboarding        text CHECK (onboarding IN ('ADDED', 'INVITED')),
  created_by        uuid REFERENCES users(user_id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sub_slots_one_open ON sub_slots (gig_id, lower(btrim(role_label))) WHERE status = 'OPEN';
CREATE INDEX sub_slots_gig ON sub_slots (gig_id, created_at);
ALTER TABLE sub_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE sub_slots FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON sub_slots TO app_user, app_system;
CREATE POLICY sub_slots_manage ON sub_slots FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- The ask sent to one sub. Only the hash of the link is kept. QUEUED offers have no link yet: it is made when their turn comes.
CREATE TABLE sub_offers (
  offer_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id       uuid NOT NULL REFERENCES sub_slots(slot_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  sub_id        uuid NOT NULL REFERENCES subs(sub_id),
  step          int NOT NULL CHECK (step > 0),
  status        text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CLOSED')),
  token_hash    char(64) UNIQUE,
  sent_at       timestamptz,
  expires_at    timestamptz,
  responded_at  timestamptz,
  UNIQUE (slot_id, sub_id)
);
CREATE INDEX sub_offers_due ON sub_offers (expires_at) WHERE status = 'PENDING';
ALTER TABLE sub_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sub_offers FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON sub_offers TO app_user, app_system;
CREATE POLICY sub_offers_manage ON sub_offers FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- What happened and when, never edited: the feed the admin watches.
CREATE TABLE sub_events (
  seq           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slot_id       uuid NOT NULL REFERENCES sub_slots(slot_id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  at            timestamptz NOT NULL DEFAULT now(),
  kind          text NOT NULL,
  sub_name      text,
  detail        text
);
CREATE INDEX sub_events_slot ON sub_events (slot_id, seq);
ALTER TABLE sub_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sub_events FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON sub_events TO app_user, app_system;
CREATE POLICY sub_events_manage ON sub_events FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE TRIGGER sub_events_append_only BEFORE UPDATE OR DELETE ON sub_events FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- Is this person already booked on another live gig that day? Managers only: it looks at a number's owner across the app.
CREATE FUNCTION app.sub_is_busy(p_ws uuid, p_phone text, p_gig uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app.can_manage(p_ws) AND EXISTS (
    SELECT 1 FROM users u
      JOIN gig_lineup_splits s ON s.user_id = u.user_id AND s.offer_status IN ('PENDING', 'ACCEPTED')
      JOIN gigs g ON g.gig_id = s.gig_id AND g.status IN ('FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED')
      JOIN gigs me ON me.gig_id = p_gig AND me.event_date = g.event_date
    WHERE u.phone_e164 = p_phone AND g.gig_id <> p_gig)
$$;
GRANT EXECUTE ON FUNCTION app.sub_is_busy(uuid, text, uuid) TO app_user;
