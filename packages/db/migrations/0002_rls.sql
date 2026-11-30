-- Row-Level Security (US-00.05, NFR-03). The API connects as a login role that does `SET LOCAL ROLE app_user`
-- and sets `app.user_id` per request; system jobs (webhooks, workers) use `app_system`, which bypasses RLS and
-- is only ever used by named, audited jobs. Every tenant table has RLS enabled AND forced.

CREATE ROLE app_user NOLOGIN;
CREATE ROLE app_system NOLOGIN BYPASSRLS;

CREATE FUNCTION app.current_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- SECURITY DEFINER helpers avoid policy recursion on workspace_members.
CREATE FUNCTION app.role_in(ws uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT role FROM workspace_members WHERE workspace_id = ws AND user_id = app.current_user_id() $$;

CREATE FUNCTION app.is_member(ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ws AND user_id = app.current_user_id()) $$;

-- Solo artists and band admins can manage a workspace's data.
CREATE FUNCTION app.can_manage(ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT coalesce(app.role_in(ws) IN ('ROLE_SOLO', 'ROLE_ADMIN'), false) $$;

CREATE FUNCTION app.is_ca(ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT coalesce(app.role_in(ws) = 'ROLE_CA_READONLY', false) $$;

CREATE FUNCTION app.is_assigned(g uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM gig_lineup_splits WHERE gig_id = g AND user_id = app.current_user_id()) $$;

CREATE FUNCTION app.gig_workspace(g uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT workspace_id FROM gigs WHERE gig_id = g $$;

CREATE FUNCTION app.owns_workspace(ws uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM workspaces WHERE workspace_id = ws AND owner_user_id = app.current_user_id()) $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','workspaces','workspace_members','clients_promoters','gigs','gig_financials',
    'gig_lineup_splits','travel_legs','expenses','invoices','tds_ledger','evidence_artifacts','session_credits','dpdp_consent_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA app TO app_user, app_system;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO app_user, app_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, workspaces, workspace_members, clients_promoters, gigs, gig_financials,
  gig_lineup_splits, travel_legs, expenses, invoices, tds_ledger, session_credits TO app_user;
GRANT SELECT, INSERT, UPDATE ON evidence_artifacts TO app_user;     -- never DELETE (append-only, also trigger-enforced)
GRANT SELECT, INSERT ON dpdp_consent_logs TO app_user;              -- never UPDATE/DELETE
GRANT SELECT ON current_consents TO app_user;

-- users: own row only. Teammates' names come from member_directory, which never exposes PAN/bank/DOB.
CREATE POLICY users_self ON users USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

CREATE VIEW member_directory AS
SELECT m.workspace_id, u.user_id, u.stage_name, u.legal_name, m.role, m.default_instrument, m.sub_call_rank
FROM workspace_members m JOIN users u ON u.user_id = m.user_id
WHERE app.is_member(m.workspace_id);
GRANT SELECT ON member_directory TO app_user;

-- workspaces / members
CREATE POLICY ws_select ON workspaces FOR SELECT USING (app.is_member(workspace_id) OR owner_user_id = app.current_user_id());
CREATE POLICY ws_insert ON workspaces FOR INSERT WITH CHECK (owner_user_id = app.current_user_id());
CREATE POLICY ws_update ON workspaces FOR UPDATE USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

CREATE POLICY wm_select ON workspace_members FOR SELECT USING (app.is_member(workspace_id) OR user_id = app.current_user_id());
-- Owner bootstraps the first membership; admins and solo owners manage the rest.
CREATE POLICY wm_insert ON workspace_members FOR INSERT WITH CHECK (app.can_manage(workspace_id) OR app.owns_workspace(workspace_id));
CREATE POLICY wm_update ON workspace_members FOR UPDATE USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY wm_delete ON workspace_members FOR DELETE USING (app.can_manage(workspace_id));

-- clients: managers read/write; CA reads; crew none
CREATE POLICY clients_select ON clients_promoters FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY clients_write ON clients_promoters FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- gigs: managers all; crew only gigs they are lined up for; CA none (no day sheets, US-11.02 AC-3)
CREATE POLICY gigs_select ON gigs FOR SELECT USING (app.can_manage(workspace_id) OR (app.is_member(workspace_id) AND app.role_in(workspace_id) = 'ROLE_CREW' AND app.is_assigned(gig_id)));
CREATE POLICY gigs_write ON gigs FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- gig_financials: hidden from crew unless the admin shared the gross fee on that gig; CA reads
CREATE POLICY gf_select ON gig_financials FOR SELECT USING (
  app.can_manage(workspace_id) OR app.is_ca(workspace_id)
  OR (app.role_in(workspace_id) = 'ROLE_CREW' AND app.is_assigned(gig_id)
      AND EXISTS (SELECT 1 FROM gigs g WHERE g.gig_id = gig_financials.gig_id AND g.share_gross_fee_with_crew)));
CREATE POLICY gf_write ON gig_financials FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- lineup / own payout: managers all; crew see and answer their own line; CA reads (payout ledger)
CREATE POLICY splits_select ON gig_lineup_splits FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id) OR user_id = app.current_user_id());
CREATE POLICY splits_write ON gig_lineup_splits FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY splits_crew_answer ON gig_lineup_splits FOR UPDATE USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- Crew may only change offer_status on their own line (accept / decline) — never money.
CREATE FUNCTION app.crew_split_columns() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' AND NOT app.can_manage(NEW.workspace_id) THEN
    IF NEW.payout_paise <> OLD.payout_paise OR NEW.payout_status <> OLD.payout_status
       OR NEW.utr_reference IS DISTINCT FROM OLD.utr_reference OR NEW.role_label <> OLD.role_label
       OR NEW.user_id <> OLD.user_id OR NEW.gig_id <> OLD.gig_id THEN
      RAISE EXCEPTION 'CREW_COLUMN_LOCK: crew may only change offer_status' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER splits_crew_lock BEFORE UPDATE ON gig_lineup_splits FOR EACH ROW EXECUTE FUNCTION app.crew_split_columns();

-- travel: managers all; crew their own legs
CREATE POLICY travel_select ON travel_legs FOR SELECT USING (app.can_manage(workspace_id) OR traveler_user_id = app.current_user_id());
CREATE POLICY travel_write ON travel_legs FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- expenses: managers all; CA reads; crew read and submit their own
CREATE POLICY exp_select ON expenses FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id) OR paid_by_user_id = app.current_user_id());
CREATE POLICY exp_write ON expenses FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY exp_crew_insert ON expenses FOR INSERT WITH CHECK (
  paid_by_user_id = app.current_user_id() AND app.role_in(workspace_id) = 'ROLE_CREW' AND approval_status = 'SUBMITTED');

-- finance: managers all, CA reads, crew nothing
CREATE POLICY inv_select ON invoices FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY inv_write ON invoices FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY tds_select ON tds_ledger FOR SELECT USING (app.can_manage(workspace_id) OR app.is_ca(workspace_id));
CREATE POLICY tds_write ON tds_ledger FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- evidence vault: managers only (CA and crew never see it)
CREATE POLICY ev_select ON evidence_artifacts FOR SELECT USING (app.can_manage(workspace_id));
CREATE POLICY ev_insert ON evidence_artifacts FOR INSERT WITH CHECK (app.can_manage(workspace_id));
CREATE POLICY ev_update ON evidence_artifacts FOR UPDATE USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- session credits: managers all; a musician sees their own credits
CREATE POLICY sc_select ON session_credits FOR SELECT USING (app.can_manage(workspace_id) OR musician_user_id = app.current_user_id());
CREATE POLICY sc_write ON session_credits FOR ALL USING (app.can_manage(workspace_id)) WITH CHECK (app.can_manage(workspace_id));

-- consent log: a user reads and appends their own rows only
CREATE POLICY consent_select ON dpdp_consent_logs FOR SELECT USING (user_id = app.current_user_id());
CREATE POLICY consent_insert ON dpdp_consent_logs FOR INSERT WITH CHECK (user_id = app.current_user_id());
