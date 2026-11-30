-- Band invites (US-00.04). An invitation is addressed to a PHONE NUMBER. The invitee proves they own that number by
-- signing in with it (OTP), then sees and accepts the invitation — there is no invite link to leak or forward.

CREATE TABLE invitations (
  invite_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
  phone_e164         text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  role               text NOT NULL CHECK (role IN ('ROLE_ADMIN', 'ROLE_CREW', 'ROLE_CA_READONLY')),
  default_instrument text,
  default_fee_paise  bigint CHECK (default_fee_paise >= 0),
  invited_by         uuid NOT NULL REFERENCES users(user_id),
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL DEFAULT now() + interval '14 days',
  resolved_at        timestamptz,
  accepted_by        uuid REFERENCES users(user_id),
  -- delivery of the invite message (worker-owned): WhatsApp first, SMS if WhatsApp cannot reach them
  delivery_status    text NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED')),
  delivery_channel   text NOT NULL DEFAULT 'WHATSAPP' CHECK (delivery_channel IN ('WHATSAPP', 'SMS')),
  delivery_attempts  int  NOT NULL DEFAULT 0,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  delivery_error     text,
  delivered_at       timestamptz
);
-- At most one open invitation per number per workspace, and at most one open accountant invitation (one CA seat).
CREATE UNIQUE INDEX one_pending_invite ON invitations (workspace_id, phone_e164) WHERE status = 'PENDING';
CREATE UNIQUE INDEX one_pending_ca_invite ON invitations (workspace_id) WHERE status = 'PENDING' AND role = 'ROLE_CA_READONLY';
CREATE INDEX invitations_due ON invitations (next_attempt_at) WHERE status = 'PENDING' AND delivery_status = 'PENDING';

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON invitations TO app_user;
GRANT UPDATE (status, resolved_at) ON invitations TO app_user;      -- managers can revoke; they cannot touch delivery fields
GRANT SELECT, INSERT, UPDATE, DELETE ON invitations TO app_system;
CREATE POLICY inv_mgr_select ON invitations FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY inv_mgr_insert ON invitations FOR INSERT WITH CHECK (app.can_manage(workspace_id) AND invited_by = app.current_user_id());
CREATE POLICY inv_mgr_update ON invitations FOR UPDATE USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- The invitee's view: pending, unexpired invitations addressed to THEIR verified phone number.
CREATE FUNCTION app.my_invitations() RETURNS TABLE (invite_id uuid, ws_id uuid, ws_name text, ws_type text, role text, instrument text, inviter text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.invite_id, i.workspace_id, w.name, w.type, i.role, i.default_instrument, COALESCE(u.stage_name, u.legal_name), i.expires_at
  FROM invitations i
  JOIN workspaces w ON w.workspace_id = i.workspace_id
  LEFT JOIN users u ON u.user_id = i.invited_by
  WHERE i.status = 'PENDING' AND i.expires_at > now()
    AND i.phone_e164 = (SELECT phone_e164 FROM users WHERE user_id = app.current_user_id())
  ORDER BY i.created_at
$$;

CREATE FUNCTION app.accept_invitation(p_invite uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE inv invitations%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM invitations WHERE invite_id = p_invite FOR UPDATE;
  IF NOT FOUND OR inv.status <> 'PENDING' OR inv.expires_at <= now()
     OR inv.phone_e164 <> (SELECT phone_e164 FROM users WHERE user_id = app.current_user_id()) THEN
    RAISE EXCEPTION 'INVITE_INVALID: this invitation is not available' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = inv.workspace_id AND user_id = app.current_user_id()) THEN
    UPDATE invitations SET status = 'ACCEPTED', resolved_at = now(), accepted_by = app.current_user_id() WHERE invite_id = p_invite;
    RETURN inv.workspace_id;
  END IF;
  INSERT INTO workspace_members (workspace_id, user_id, role, default_instrument, default_fee_paise)
  VALUES (inv.workspace_id, app.current_user_id(), inv.role, inv.default_instrument, inv.default_fee_paise);
  UPDATE invitations SET status = 'ACCEPTED', resolved_at = now(), accepted_by = app.current_user_id() WHERE invite_id = p_invite;
  RETURN inv.workspace_id;
END $$;

CREATE FUNCTION app.decline_invitation(p_invite uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE invitations SET status = 'DECLINED', resolved_at = now()
  WHERE invite_id = p_invite AND status = 'PENDING'
    AND phone_e164 = (SELECT phone_e164 FROM users WHERE user_id = app.current_user_id());
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_INVALID: this invitation is not available' USING ERRCODE = 'check_violation'; END IF;
END $$;

-- Is this number already a member? Managers only (users' phone numbers are otherwise private).
CREATE FUNCTION app.phone_is_member(p_ws uuid, p_phone text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app.can_manage(p_ws) AND EXISTS (
    SELECT 1 FROM workspace_members m JOIN users u ON u.user_id = m.user_id WHERE m.workspace_id = p_ws AND u.phone_e164 = p_phone)
$$;

GRANT EXECUTE ON FUNCTION app.my_invitations(), app.accept_invitation(uuid), app.decline_invitation(uuid), app.phone_is_member(uuid, text) TO app_user;

-- A workspace can never be left without someone who can manage it.
CREATE FUNCTION app.protect_last_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role IN ('ROLE_ADMIN', 'ROLE_SOLO') AND (TG_OP = 'DELETE' OR NEW.role <> OLD.role) THEN
    IF NOT EXISTS (SELECT 1 FROM workspaces WHERE workspace_id = OLD.workspace_id) THEN RETURN OLD; END IF;   -- workspace itself is being deleted
    IF NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = OLD.workspace_id AND user_id <> OLD.user_id AND role IN ('ROLE_ADMIN', 'ROLE_SOLO')) THEN
      RAISE EXCEPTION 'LAST_ADMIN: a workspace must keep at least one admin' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_members_last_admin BEFORE UPDATE OF role OR DELETE ON workspace_members FOR EACH ROW EXECUTE FUNCTION app.protect_last_admin();

-- Privacy fix: members' default fees are private. A member sees their own membership row; managers see all.
-- Teammates' names, roles and instruments stay visible to every member through member_directory (which has no fee).
DROP POLICY wm_select ON workspace_members;
CREATE POLICY wm_select ON workspace_members FOR SELECT USING (app.can_manage(workspace_id) OR user_id = app.current_user_id());
-- Anyone may leave a workspace themselves (the last-admin guard still applies).
CREATE POLICY wm_leave ON workspace_members FOR DELETE USING (user_id = app.current_user_id());

-- Leaving (or being removed from) a workspace takes you off its FUTURE gigs. Past gigs keep their lineup rows so payout
-- history stays intact.
CREATE FUNCTION app.cleanup_lineup_on_leave() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM gig_lineup_splits s USING gigs g
  WHERE s.gig_id = g.gig_id AND s.user_id = OLD.user_id AND g.workspace_id = OLD.workspace_id AND g.event_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date;
  RETURN OLD;
END $$;
CREATE TRIGGER workspace_members_cleanup_lineup AFTER DELETE ON workspace_members FOR EACH ROW EXECUTE FUNCTION app.cleanup_lineup_on_leave();

-- Alerts go only to people who are still members (a stale lineup row must never leak a change to someone who left).
CREATE OR REPLACE FUNCTION app.enqueue_change_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO notifications (workspace_id, gig_id, user_id, version, channel)
  SELECT NEW.workspace_id, NEW.gig_id, s.user_id, NEW.version, ch.channel
  FROM gig_lineup_splits s
  CROSS JOIN (VALUES ('PUSH'), ('WHATSAPP')) AS ch(channel)
  WHERE s.gig_id = NEW.gig_id AND s.offer_status <> 'DECLINED' AND s.user_id IS DISTINCT FROM NEW.changed_by
    AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = NEW.workspace_id AND m.user_id = s.user_id)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
