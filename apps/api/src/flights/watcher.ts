import { assessFlight, todayIST, type Alerted, type FlightState } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import type { UserMessenger } from '../notify/direct.js';
import type { FlightStatusProvider } from './provider.js';

/** Pre-approved WhatsApp Utility template used when the person has no working device. Submit to Meta before launch. */
export const FLIGHT_TEMPLATE = 'flight_alert_v1';

export interface StoredStatus {
  state: FlightState;
  delayMinutes: number;
  estDepAt?: string;
  estArrAt?: string;
  checkedAt: string;
  alerted?: Alerted;
}

interface Row {
  leg_id: string; gig_id: string; workspace_id: string; traveler: string | null; carrier: string; no: string; origin: string | null; dest: string | null;
  dep: string; arr: string | null; status: StoredStatus | null; first_call: string | null; title: string;
}

const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Polls a flight status service for flights leaving soon, keeps the latest status on the leg, and tells the traveller and the
 * bandleader when a flight is delayed, cancelled or diverted (US-05.09). Runs as the system role: it reads legs across workspaces.
 */
export class FlightWatcher {
  constructor(private readonly db: Db, private readonly provider: FlightStatusProvider, private readonly messenger: UserMessenger, private readonly opts: { lookAheadHours?: number } = {}) {}

  async tick(now: Date = new Date()): Promise<{ checked: number; alerts: number; errors: number }> {
    const ahead = (this.opts.lookAheadHours ?? 36) * 3_600_000;
    const rows = (
      await this.db.query<Row>(
        `SELECT l.leg_id, l.gig_id, l.workspace_id, l.traveler_user_id AS traveler, l.carrier_code AS carrier, l.flight_number AS no, l.origin_iata AS origin, l.dest_iata AS dest,
                ${ISO('l.dep_at')} AS dep, ${ISO('l.arr_at')} AS arr, l.status_json AS status, g.title,
                ${ISO('COALESCE(g.load_in_at, g.soundcheck_at, g.set_start_at)')} AS first_call
         FROM travel_legs l JOIN gigs g ON g.gig_id = l.gig_id
         WHERE l.mode = 'FLIGHT' AND l.carrier_code IS NOT NULL AND l.flight_number IS NOT NULL AND l.dep_at IS NOT NULL
           AND l.dep_at BETWEEN $1 AND $2 AND g.status <> 'CANCELLED' AND COALESCE(l.status_json->>'state', '') <> 'LANDED'
         ORDER BY l.dep_at`,
        [new Date(now.getTime() - 2 * 3_600_000).toISOString(), new Date(now.getTime() + ahead).toISOString()],
      )
    ).rows;
    const out = { checked: 0, alerts: 0, errors: 0 };
    for (const r of rows) {
      // Look often when the flight is close, rarely when it is a day away.
      const everyMs = Date.parse(r.dep) - now.getTime() < 6 * 3_600_000 ? 10 * 60_000 : 60 * 60_000;
      if (r.status?.checkedAt && now.getTime() - Date.parse(r.status.checkedAt) < everyMs) continue;
      try {
        const s = await this.provider.status(r.carrier, r.no, todayIST(new Date(r.dep)));
        out.checked++;
        if (!s) {
          await this.save(r.leg_id, { ...(r.status ?? { state: 'SCHEDULED', delayMinutes: 0 }), checkedAt: now.toISOString() });
          continue;
        }
        const a = assessFlight({ carrierCode: r.carrier, flightNumber: r.no, originIata: r.origin, destIata: r.dest, depAt: r.dep, arrAt: r.arr }, s, r.status?.alerted ?? null, r.first_call);
        await this.save(r.leg_id, { state: s.state, delayMinutes: a.delayMinutes, ...(s.estDepAt ? { estDepAt: s.estDepAt } : {}), ...(s.estArrAt ? { estArrAt: s.estArrAt } : {}), checkedAt: now.toISOString(), alerted: a.alerted });
        if (a.alert) {
          out.alerts++;
          for (const u of await this.recipients(r)) {
            await this.messenger.tell(u, { title: a.alert.title, body: a.alert.body, data: { type: 'FLIGHT', gigId: r.gig_id }, template: { name: FLIGHT_TEMPLATE, params: [a.alert.title, a.alert.body] } }).catch(() => 'NONE');
          }
        }
      } catch {
        out.errors++; // the service was down or refused: try again next time, tell nobody
      }
    }
    return out;
  }

  private async save(legId: string, s: StoredStatus) {
    await this.db.query(`UPDATE travel_legs SET status_json = $2::jsonb WHERE leg_id = $1`, [legId, JSON.stringify(s)]);
  }

  /** The traveller, and everyone who can manage the workspace. */
  private async recipients(r: Row): Promise<string[]> {
    const m = await this.db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role IN ('ROLE_SOLO', 'ROLE_ADMIN')`, [r.workspace_id]);
    return [...new Set([...(r.traveler ? [r.traveler] : []), ...m.rows.map((x) => x.user_id)])];
  }
}
