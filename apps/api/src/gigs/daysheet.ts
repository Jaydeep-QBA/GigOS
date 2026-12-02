import {
  buildTimeline,
  changedFields,
  curfewMeter,
  FIELD_LABEL,
  gigWindow,
  needsCall,
  pendingChanges,
  type CriticalField,
  type CurfewMeter,
  type TimelineEntry,
  type TravelLegLite,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { COLS, FROM, GigError, toGig, TS, type Gig, type GigRow } from './repo.js';
import { riderForGig, type GigRider } from '../advance/riders.js';

export interface ChangeOut {
  version: number;
  field: CriticalField;
  label: string;
  oldValue: string | null;
  newValue: string | null;
  at: string;
}

export interface TravelLegOut extends TravelLegLite {
  id: string;
  travelerUserId: string | null;
  bookedBy: string | null;
  /** Latest flight status from the status service, once the flight is close enough to be watched (US-05.09). */
  flightStatus?: { state: string; delayMinutes: number; estDepAt?: string; estArrAt?: string; checkedAt: string } | null;
}

export interface ChannelStatus {
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  /** Why it was skipped or failed, e.g. NO_DEVICE, SUPERSEDED, a provider error. */
  reason: string | null;
}

export interface CrewAck {
  userId: string;
  name: string | null;
  role: string;
  acknowledged: boolean;
  /** How the latest change alert reached them, per channel — tells the bandleader whether it is worth a phone call. */
  alerts: { PUSH?: ChannelStatus; WHATSAPP?: ChannelStatus };
  /** Still unacknowledged after the waiting period: phone them (US-04.06 AC-4). */
  needsCall: boolean;
}

export interface DaySheet {
  gig: Gig;
  /** The signed-in user, so the app can tell which expenses and travel legs are theirs. */
  viewerId: string;
  /** The viewer may edit times and details (solo owner or band admin). */
  canManage: boolean;
  version: number;
  timeline: TimelineEntry[];
  curfew: CurfewMeter;
  travel: TravelLegOut[];
  /** Full change history, oldest first. */
  changes: ChangeOut[];
  /** What changed since the viewer last acknowledged: one entry per field, showing what they last knew vs now. */
  pending: { field: CriticalField; label: string; was: string | null; now: string | null }[];
  ack: { lastAckedVersion: number; needsAck: boolean };
  /** The tech rider and input list for this gig, so crew have it on the Day Sheet (US-04.07). */
  rider: GigRider | null;
  /** Managers only: who has acknowledged the latest change (and who needs a phone call). */
  crew?: CrewAck[];
}

export interface NewLeg {
  mode: 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB';
  travelerUserId?: string;
  carrierCode?: string;
  flightNumber?: string;
  pnr?: string;
  originIata?: string;
  destIata?: string;
  depAt?: string;
  arrAt?: string;
  hotelName?: string;
  confirmationNo?: string;
  bookedBy?: 'PROMOTER' | 'ARTIST_OOP';
}

/** Day Sheet reads and acknowledgements. Everything runs under the caller's row-level security. */
export class DaySheetRepo {
  constructor(private readonly db: Db) {}

  daySheet(userId: string, gigId: string, now: Date = new Date()): Promise<DaySheet> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<GigRow & { can_manage: boolean }>(`SELECT ${COLS}, app.can_manage(g.workspace_id) AS can_manage ${FROM} WHERE g.gig_id = $1`, [gigId]);
      const row = g.rows[0];
      if (!row) throw new GigError('NOT_FOUND');
      const gig = toGig(row);

      const legs = await tx.query<{
        leg_id: string; mode: TravelLegLite['mode']; carrier_code: string | null; flight_number: string | null; pnr: string | null; origin_iata: string | null;
        dest_iata: string | null; dep: string | null; arr: string | null; hotel_name: string | null; confirmation_no: string | null; traveler_user_id: string | null; booked_by: string | null;
        status_json: { state: string; delayMinutes: number; estDepAt?: string; estArrAt?: string; checkedAt: string } | null;
      }>(
        `SELECT leg_id, mode, carrier_code, flight_number, pnr, origin_iata, dest_iata, ${TS('dep_at')} AS dep, ${TS('arr_at')} AS arr, hotel_name, confirmation_no, traveler_user_id, booked_by, status_json
         FROM travel_legs WHERE gig_id = $1 AND (traveler_user_id = $2 OR traveler_user_id IS NULL) ORDER BY dep_at`,
        [gigId, userId],
      );
      const travel: TravelLegOut[] = legs.rows.map((l) => ({
        id: l.leg_id, mode: l.mode, carrierCode: l.carrier_code, flightNumber: l.flight_number, pnr: l.pnr, originIata: l.origin_iata, destIata: l.dest_iata,
        depAt: l.dep, arrAt: l.arr, hotelName: l.hotel_name, confirmationNo: l.confirmation_no, travelerUserId: l.traveler_user_id, bookedBy: l.booked_by,
        ...(l.status_json ? { flightStatus: { state: l.status_json.state, delayMinutes: l.status_json.delayMinutes, ...(l.status_json.estDepAt ? { estDepAt: l.status_json.estDepAt } : {}), ...(l.status_json.estArrAt ? { estArrAt: l.status_json.estArrAt } : {}), checkedAt: l.status_json.checkedAt } } : {}),
      }));

      const ch = await tx.query<{ version: number; field: CriticalField; old_value: string | null; new_value: string | null; at: string }>(
        `SELECT version, field, old_value, new_value, ${TS('at')} AS at FROM gig_changes WHERE gig_id = $1 ORDER BY change_id`,
        [gigId],
      );
      const changes: ChangeOut[] = ch.rows.map((c) => ({ version: c.version, field: c.field, label: FIELD_LABEL[c.field], oldValue: c.old_value, newValue: c.new_value, at: c.at }));

      const last = await tx.query<{ v: number }>(`SELECT COALESCE(max(version), 0)::int AS v FROM gig_acks WHERE gig_id = $1 AND user_id = $2`, [gigId, userId]);
      const lastAckedVersion = (last.rows[0] as { v: number }).v;
      const pend = pendingChanges(changes.map((c) => ({ ...c, oldValue: c.oldValue })), lastAckedVersion);
      const was = changedFields(pend);
      const latestNew = new Map<string, string | null>();
      for (const c of pend) latestNew.set(c.field, c.newValue); // pend is oldest → newest, so the last write wins
      const pending = [...was.entries()].map(([field, v]) => ({ field: field as CriticalField, label: FIELD_LABEL[field as CriticalField], was: v.was, now: latestNew.get(field) ?? null }));

      // A studio session carries one more job: lock the credit sheet before wrap (US-10.01 AC-2). Only people who can manage it see the reminder.
      const timeline = buildTimeline(gig, travel);
      if (row.can_manage && gig.category === 'STUDIO_SESSION') {
        const n = await tx.query<{ open: number; total: number }>(`SELECT count(*) FILTER (WHERE status NOT IN ('CO_SIGNED', 'SUPERSEDED'))::int AS open, count(*)::int AS total FROM credit_sheets WHERE gig_id = $1`, [gigId]);
        if ((n.rows[0]?.open ?? 0) > 0 || (n.rows[0]?.total ?? 0) === 0) {
          const at = gig.setEndAt ?? gig.setStartAt ?? gig.loadInAt ?? new Date(`${gig.eventDate}T12:00:00+05:30`).toISOString();
          timeline.push({ at, label: 'Lock the IPRS/ISAMRA session credit sheet before wrap', detail: 'Get the producer to co-sign', kind: 'LOGISTICS' });
          timeline.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
        }
      }

      const sheet: DaySheet = {
        gig,
        viewerId: userId,
        canManage: row.can_manage,
        version: row.day_sheet_version,
        timeline,
        curfew: curfewMeter(gig),
        travel,
        changes,
        pending,
        ack: { lastAckedVersion, needsAck: pending.length > 0 },
        rider: await riderForGig(tx, gigId),
      };

      if (row.can_manage) {
        const latestChange = changes.reduce((m, c) => Math.max(m, c.version), 0);
        const crew = await tx.query<{ user_id: string; name: string | null; role_label: string; acked: number }>(
          `SELECT s.user_id, COALESCE(d.stage_name, d.legal_name) AS name, s.role_label, COALESCE(max(a.version), 0)::int AS acked
           FROM gig_lineup_splits s
           LEFT JOIN member_directory d ON d.user_id = s.user_id AND d.workspace_id = s.workspace_id
           LEFT JOIN gig_acks a ON a.gig_id = s.gig_id AND a.user_id = s.user_id
           WHERE s.gig_id = $1 AND s.offer_status NOT IN ('DECLINED', 'SUB_CASCADED') GROUP BY s.user_id, d.stage_name, d.legal_name, s.role_label ORDER BY name`,
          [gigId],
        );
        const al = await tx.query<{ user_id: string; channel: 'PUSH' | 'WHATSAPP'; status: ChannelStatus['status']; why: string | null }>(
          `SELECT user_id, channel, status, COALESCE(skip_reason, last_error) AS why FROM notifications WHERE gig_id = $1 AND version = $2`,
          [gigId, latestChange],
        );
        const latestAt = changes.filter((c) => c.version === latestChange).map((c) => c.at).sort().at(-1) ?? null;
        const startAt = gigWindow({ eventDate: gig.eventDate, loadInAt: gig.loadInAt, soundcheckAt: gig.soundcheckAt, setStartAt: gig.setStartAt, setEndAt: gig.setEndAt, curfewAt: gig.curfewAt }).start;
        sheet.crew = crew.rows.map((c) => {
          const acknowledged = c.acked >= latestChange;
          const alerts: CrewAck['alerts'] = {};
          for (const a of al.rows) if (a.user_id === c.user_id) alerts[a.channel] = { status: a.status, reason: a.why };
          return { userId: c.user_id, name: c.name, role: c.role_label, acknowledged, alerts, needsCall: needsCall({ acknowledged, latestChangeAt: latestAt, eventStartAt: startAt, now }) };
        });
      }
      return sheet;
    });
  }

  /** "I have read the latest Day Sheet." Idempotent: acknowledging the same version twice changes nothing. */
  acknowledge(userId: string, gigId: string): Promise<{ version: number }> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ workspace_id: string; v: number }>(`SELECT workspace_id, day_sheet_version AS v FROM gigs WHERE gig_id = $1`, [gigId]);
      const row = g.rows[0];
      if (!row) throw new GigError('NOT_FOUND');
      try {
        await tx.query(`INSERT INTO gig_acks (gig_id, workspace_id, user_id, version) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [gigId, row.workspace_id, userId, row.v]);
      } catch (e) {
        if (/row-level security/i.test((e as Error).message)) throw new GigError('FORBIDDEN');
        throw e;
      }
      return { version: row.v };
    });
  }

  /**
   * Manual travel entry (US-05.03). A person adds their own legs; a manager can add them for anyone on the gig.
   * Row-level security enforces both: crew cannot add a leg for someone else or for a gig they are not on.
   */
  addTravel(userId: string, gigId: string, leg: NewLeg): Promise<TravelLegOut> {
    return this.db.asUser(userId, async (tx) => {
      const g = await tx.query<{ workspace_id: string; ok: boolean }>(`SELECT workspace_id, app.can_manage(workspace_id) AS ok FROM gigs WHERE gig_id = $1`, [gigId]);
      const row = g.rows[0];
      if (!row) throw new GigError('NOT_FOUND');
      const traveler = leg.travelerUserId ?? userId;
      if (traveler !== userId && !row.ok) throw new GigError('FORBIDDEN');
      let r;
      try {
        r = await tx.query<{ leg_id: string }>(
          `INSERT INTO travel_legs (gig_id, workspace_id, traveler_user_id, mode, carrier_code, flight_number, pnr, origin_iata, dest_iata, dep_at, arr_at, booked_by, hotel_name, confirmation_no)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING leg_id`,
          [gigId, row.workspace_id, traveler, leg.mode, leg.carrierCode?.toUpperCase() ?? null, leg.flightNumber ?? null, leg.pnr?.toUpperCase() ?? null, leg.originIata ?? null, leg.destIata ?? null,
           leg.depAt ?? null, leg.arrAt ?? null, leg.bookedBy ?? null, leg.hotelName ?? null, leg.confirmationNo ?? null],
        );
      } catch (e) {
        if (/row-level security/i.test((e as Error).message)) throw new GigError('FORBIDDEN');
        throw e;
      }
      return {
        id: (r.rows[0] as { leg_id: string }).leg_id, mode: leg.mode, carrierCode: leg.carrierCode?.toUpperCase() ?? null, flightNumber: leg.flightNumber ?? null, pnr: leg.pnr?.toUpperCase() ?? null,
        originIata: leg.originIata ?? null, destIata: leg.destIata ?? null, depAt: leg.depAt ?? null, arrAt: leg.arrAt ?? null, hotelName: leg.hotelName ?? null,
        confirmationNo: leg.confirmationNo ?? null, travelerUserId: traveler, bookedBy: leg.bookedBy ?? null,
      };
    });
  }

  removeTravel(userId: string, gigId: string, legId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query(`DELETE FROM travel_legs WHERE leg_id = $1 AND gig_id = $2 RETURNING leg_id`, [legId, gigId]);
      if (!r.rows.length) throw new GigError('NOT_FOUND');
    });
  }
}
