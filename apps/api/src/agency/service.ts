import {
  agencyTotals, checkRoute, detectConflicts, festivalCheck, gigWindow, rosterDays,
  type ActReport, type AgencyTotals, type Commitment, type FestivalCheck, type FestivalRules, type FestivalSlot, type GigStatus, type RosterDay, type RouteCheck, type TourStop,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { TS, type GigRepo } from '../gigs/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

const num = (v: string | number | null | undefined) => Number(v ?? 0);
const DAY = 'YYYY-MM-DD';

export interface Act { actId: string; name: string; homeCityIata: string | null; active: boolean }
export interface StopIn { eventDate: string; cityIata: string; venueName?: string | null; loadInAt?: string | null; setStartAt?: string | null; setEndAt?: string | null; feePaise?: number }
export interface Stop extends Required<Pick<StopIn, 'eventDate' | 'cityIata'>> { stopId: string; seq: number; venueName: string | null; loadInAt: string | null; setStartAt: string | null; setEndAt: string | null; feePaise: number; gigId: string | null }
export interface Tour { tourId: string; workspaceId: string; actId: string; actName: string; name: string; status: 'DRAFT' | 'HELD'; stops: Stop[]; check: RouteCheck }
export interface Festival { festivalId: string; workspaceId: string; name: string; eventDate: string; curfewAt: string; changeoverMinutes: number; actTravelMinutes: number }
export interface SlotIn { stage: string; act: string; startAt: string; endAt: string }
export interface RosterAct { actId: string; name: string; days: RosterDay[]; gigsInConflict: number }
export interface HoldResult { created: number; skipped: number; tour: Tour; warnings: number }

interface StopRow { stop_id: string; seq: number; d: string; city: string; venue: string | null; li: string | null; ss: string | null; se: string | null; fee: string; gig_id: string | null }
const STOP_COLS = `stop_id, seq, to_char(event_date, '${DAY}') AS d, city_iata AS city, venue_name AS venue, ${TS('load_in_at')} AS li, ${TS('set_start_at')} AS ss, ${TS('set_end_at')} AS se, fee_paise::text AS fee, gig_id`;
const toStop = (r: StopRow): Stop => ({ stopId: r.stop_id, seq: r.seq, eventDate: r.d, cityIata: r.city, venueName: r.venue, loadInAt: r.li, setStartAt: r.ss, setEndAt: r.se, feePaise: num(r.fee), gigId: r.gig_id });
const toRouteStop = (s: Stop): TourStop => ({ id: s.stopId, eventDate: s.eventDate, cityIata: s.cityIata, loadInAt: s.loadInAt, setStartAt: s.setStartAt, setEndAt: s.setEndAt });

interface FestRow { festival_id: string; workspace_id: string; name: string; d: string; curfew: string; co: number; tr: number }
const FEST_COLS = `festival_id, workspace_id, name, to_char(event_date, '${DAY}') AS d, ${TS('curfew_at')} AS curfew, changeover_minutes AS co, act_travel_minutes AS tr`;
const toFest = (r: FestRow): Festival => ({ festivalId: r.festival_id, workspaceId: r.workspace_id, name: r.name, eventDate: r.d, curfewAt: r.curfew, changeoverMinutes: r.co, actTravelMinutes: r.tr });
const rulesOf = (f: Festival): FestivalRules => ({ curfewAt: f.curfewAt, changeoverMinutes: f.changeoverMinutes, actTravelMinutes: f.actTravelMinutes });

/** Roster, tour routing, festival interlocking and reporting for AGENCY workspaces (US-11.07). Managers only. */
export class AgencyService {
  constructor(private readonly db: Db, private readonly gigs: GigRepo) {}

  private async requireAgency(tx: Db, ws: string): Promise<void> {
    const r = await tx.query<{ role: string | null; type: string | null }>(`SELECT app.role_in($1) AS role, (SELECT type FROM workspaces WHERE workspace_id = $1) AS type`, [ws]);
    const row = r.rows[0];
    if (!row?.role) throw new WsError('NOT_FOUND');
    if (row.role !== 'ROLE_ADMIN' && row.role !== 'ROLE_SOLO') throw new WsError('FORBIDDEN');
    if (row.type !== 'AGENCY') throw new WsError('INVALID', 'This is only for agency workspaces');
  }

  private async actName(tx: Db, ws: string, actId: string): Promise<string> {
    const r = await tx.query<{ name: string }>(`SELECT name FROM agency_acts WHERE act_id = $1 AND workspace_id = $2 AND active`, [actId, ws]);
    if (!r.rows[0]) throw new WsError('NOT_FOUND', 'That act is not on your roster');
    return r.rows[0].name;
  }

  // ---- acts -----------------------------------------------------------------------------------------------------
  acts(userId: string, ws: string): Promise<Act[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query<{ act_id: string; name: string; home: string | null; active: boolean }>(
        `SELECT act_id, name, home_city_iata AS home, active FROM agency_acts WHERE workspace_id = $1 AND active ORDER BY lower(name)`, [ws]);
      return r.rows.map((x) => ({ actId: x.act_id, name: x.name, homeCityIata: x.home, active: x.active }));
    }).catch(mapDbError);
  }

  addAct(userId: string, ws: string, p: { name: string; homeCityIata?: string | null }): Promise<Act> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query<{ act_id: string }>(
        `INSERT INTO agency_acts (workspace_id, name, home_city_iata) VALUES ($1, btrim($2), $3) RETURNING act_id`, [ws, p.name, p.homeCityIata ?? null]);
      return { actId: (r.rows[0] as { act_id: string }).act_id, name: p.name.trim(), homeCityIata: p.homeCityIata ?? null, active: true };
    }).catch((e: Error) => {
      if (/agency_acts_name/.test(e.message)) throw new WsError('DUPLICATE', 'That act is already on your roster');
      return mapDbError(e);
    });
  }

  /** Archived, not deleted: the act's gigs and commission history stay attached to it. */
  archiveAct(userId: string, ws: string, actId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query(`UPDATE agency_acts SET active = false WHERE act_id = $1 AND workspace_id = $2 AND active RETURNING act_id`, [actId, ws]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    }).catch(mapDbError);
  }

  // ---- roster ---------------------------------------------------------------------------------------------------
  roster(userId: string, ws: string, from: string, to: string): Promise<{ from: string; to: string; acts: RosterAct[] }> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const acts = await tx.query<{ act_id: string; name: string }>(`SELECT act_id, name FROM agency_acts WHERE workspace_id = $1 AND active ORDER BY lower(name)`, [ws]);
      const g = await tx.query<{ act_id: string; gig_id: string; title: string; status: GigStatus; d: string; city: string | null; li: string | null; sc: string | null; ss: string | null; se: string | null; cf: string | null }>(
        `SELECT act_id, gig_id, title, status, to_char(event_date, '${DAY}') AS d, venue_city_iata AS city, ${TS('load_in_at')} AS li, ${TS('soundcheck_at')} AS sc, ${TS('set_start_at')} AS ss, ${TS('set_end_at')} AS se, ${TS('curfew_at')} AS cf
         FROM gigs WHERE workspace_id = $1 AND act_id IS NOT NULL AND event_date BETWEEN $2 AND $3 ORDER BY event_date, created_at, gig_id`, [ws, from, to]);
      const out: RosterAct[] = acts.rows.map((a) => {
        const mine = g.rows.filter((x) => x.act_id === a.act_id);
        const commitments: Commitment[] = mine.map((x) => ({ id: x.gig_id, personId: a.act_id, kind: 'GIG', status: x.status, city: x.city, title: x.title, ...gigWindow({ eventDate: x.d, loadInAt: x.li, soundcheckAt: x.sc, setStartAt: x.ss, setEndAt: x.se, curfewAt: x.cf }) }));
        return {
          actId: a.act_id,
          name: a.name,
          days: rosterDays(mine.map((x) => ({ gigId: x.gig_id, title: x.title, status: x.status, eventDate: x.d, cityIata: x.city }))),
          gigsInConflict: new Set(commitmentsConflicts(commitments)).size,
        };
      });
      return { from, to, acts: out };
    }).catch(mapDbError);
  }

  // ---- tours ----------------------------------------------------------------------------------------------------
  /** The act's other gigs near the tour's dates, as commitments, so the route is also checked against what is already booked. */
  private async existing(tx: Db, ws: string, actId: string, stops: readonly TourStop[], ownGigIds: readonly string[]): Promise<Commitment[]> {
    if (!stops.length) return [];
    const dates = stops.map((s) => s.eventDate).sort();
    const r = await tx.query<{ gig_id: string; title: string; status: GigStatus; d: string; city: string | null; li: string | null; sc: string | null; ss: string | null; se: string | null; cf: string | null }>(
      `SELECT gig_id, title, status, to_char(event_date, '${DAY}') AS d, venue_city_iata AS city, ${TS('load_in_at')} AS li, ${TS('soundcheck_at')} AS sc, ${TS('set_start_at')} AS ss, ${TS('set_end_at')} AS se, ${TS('curfew_at')} AS cf
       FROM gigs WHERE workspace_id = $1 AND act_id = $2 AND status IN ('FIRST_HOLD','SECOND_HOLD','CONFIRMED')
         AND event_date BETWEEN ($3::date - 2) AND ($4::date + 2) AND NOT (gig_id = ANY($5::uuid[]))`,
      [ws, actId, dates[0], dates[dates.length - 1], ownGigIds]);
    return r.rows.map((x) => ({ id: x.gig_id, personId: actId, kind: 'GIG' as const, status: x.status, city: x.city, title: x.title, ...gigWindow({ eventDate: x.d, loadInAt: x.li, soundcheckAt: x.sc, setStartAt: x.ss, setEndAt: x.se, curfewAt: x.cf }) }));
  }

  /** Dry run: check a run of dates without saving anything. */
  checkTour(userId: string, ws: string, p: { actId: string; stops: StopIn[] }): Promise<RouteCheck> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      await this.actName(tx, ws, p.actId);
      const stops: TourStop[] = p.stops.map((s, i) => ({ id: `new-${i}`, eventDate: s.eventDate, cityIata: s.cityIata.toUpperCase(), loadInAt: s.loadInAt ?? null, setStartAt: s.setStartAt ?? null, setEndAt: s.setEndAt ?? null }));
      return checkRoute(p.actId, stops, await this.existing(tx, ws, p.actId, stops, []));
    }).catch(mapDbError);
  }

  private async insertStops(tx: Db, ws: string, tourId: string, stops: readonly StopIn[]): Promise<void> {
    const sorted = [...stops].sort((a, b) => (a.eventDate === b.eventDate ? 0 : a.eventDate < b.eventDate ? -1 : 1));
    let seq = 1;
    for (const s of sorted) {
      await tx.query(
        `INSERT INTO tour_stops (tour_id, workspace_id, seq, event_date, city_iata, venue_name, load_in_at, set_start_at, set_end_at, fee_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [tourId, ws, seq++, s.eventDate, s.cityIata.toUpperCase(), s.venueName ?? null, s.loadInAt ?? null, s.setStartAt ?? null, s.setEndAt ?? null, s.feePaise ?? 0]);
    }
  }

  private async load(tx: Db, tourId: string): Promise<Tour> {
    const t = await tx.query<{ tour_id: string; workspace_id: string; act_id: string; act: string; name: string; status: 'DRAFT' | 'HELD' }>(
      `SELECT t.tour_id, t.workspace_id, t.act_id, a.name AS act, t.name, t.status FROM tours t JOIN agency_acts a ON a.act_id = t.act_id WHERE t.tour_id = $1`, [tourId]);
    const row = t.rows[0];
    if (!row) throw new WsError('NOT_FOUND');
    await this.requireAgency(tx, row.workspace_id);
    const s = await tx.query<StopRow>(`SELECT ${STOP_COLS} FROM tour_stops WHERE tour_id = $1 ORDER BY seq`, [tourId]);
    const stops = s.rows.map(toStop);
    const rs = stops.map(toRouteStop);
    const own = stops.map((x) => x.gigId).filter((x): x is string => !!x);
    return { tourId: row.tour_id, workspaceId: row.workspace_id, actId: row.act_id, actName: row.act, name: row.name, status: row.status, stops, check: checkRoute(row.act_id, rs, await this.existing(tx, row.workspace_id, row.act_id, rs, own)) };
  }

  createTour(userId: string, ws: string, p: { actId: string; name: string; stops: StopIn[] }): Promise<Tour> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      await this.actName(tx, ws, p.actId);
      const t = await tx.query<{ tour_id: string }>(`INSERT INTO tours (workspace_id, act_id, name, created_by) VALUES ($1,$2,btrim($3),$4) RETURNING tour_id`, [ws, p.actId, p.name, userId]);
      const id = (t.rows[0] as { tour_id: string }).tour_id;
      await this.insertStops(tx, ws, id, p.stops);
      return this.load(tx, id);
    }).catch(mapDbError);
  }

  tours(userId: string, ws: string): Promise<{ tourId: string; name: string; actId: string; actName: string; status: string; stops: number; firstDate: string | null; lastDate: string | null }[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query<{ tour_id: string; name: string; act_id: string; act: string; status: string; n: string; a: string | null; b: string | null }>(
        `SELECT t.tour_id, t.name, t.act_id, a.name AS act, t.status, (SELECT count(*) FROM tour_stops s WHERE s.tour_id = t.tour_id)::text AS n,
                (SELECT to_char(min(event_date), '${DAY}') FROM tour_stops s WHERE s.tour_id = t.tour_id) AS a, (SELECT to_char(max(event_date), '${DAY}') FROM tour_stops s WHERE s.tour_id = t.tour_id) AS b
         FROM tours t JOIN agency_acts a ON a.act_id = t.act_id WHERE t.workspace_id = $1 ORDER BY t.created_at DESC, t.tour_id`, [ws]);
      return r.rows.map((x) => ({ tourId: x.tour_id, name: x.name, actId: x.act_id, actName: x.act, status: x.status, stops: num(x.n), firstDate: x.a, lastDate: x.b }));
    }).catch(mapDbError);
  }

  tour(userId: string, tourId: string): Promise<Tour> {
    return this.db.asUser(userId, (tx) => this.load(tx, tourId)).catch(mapDbError);
  }

  /** Replace the plan. Stops that already have holds cannot be rewritten, so the route and the calendar never disagree. */
  replaceStops(userId: string, tourId: string, stops: StopIn[]): Promise<Tour> {
    return this.db.asUser(userId, async (tx) => {
      const cur = await this.load(tx, tourId);
      if (cur.stops.some((s) => s.gigId)) throw new WsError('INVALID', 'Holds have been placed for this tour. Cancel them first to change the route.');
      await tx.query(`DELETE FROM tour_stops WHERE tour_id = $1`, [tourId]);
      await this.insertStops(tx, cur.workspaceId, tourId, stops);
      return this.load(tx, tourId);
    }).catch(mapDbError);
  }

  /** Places a first hold for every stop that does not have one yet. Safe to run again after a partial failure. */
  async holdAll(userId: string, tourId: string, now: Date = new Date()): Promise<HoldResult> {
    const tour = await this.tour(userId, tourId);
    if (tour.check.conflicts.some((c) => c.blocking)) throw new WsError('INVALID', 'Another confirmed gig clashes with this route. Fix it before placing holds.');
    let created = 0;
    let warnings = 0;
    for (const s of tour.stops) {
      if (s.gigId) continue;
      const made = await this.gigs.create(userId, {
        workspaceId: tour.workspaceId, actId: tour.actId, title: `${tour.actName}: ${s.venueName ?? s.cityIata}`, status: 'FIRST_HOLD', eventDate: s.eventDate, cityIata: s.cityIata,
        ...(s.venueName ? { venueName: s.venueName } : {}), ...(s.loadInAt ? { loadInAt: s.loadInAt } : {}), ...(s.setStartAt ? { setStartAt: s.setStartAt } : {}), ...(s.setEndAt ? { setEndAt: s.setEndAt } : {}),
        grossFeePaise: s.feePaise,
      }, now);
      warnings += made.warnings.length;
      created++;
      await this.db.asUser(userId, (tx) => tx.query(`UPDATE tour_stops SET gig_id = $1 WHERE stop_id = $2`, [made.gig.id, s.stopId])).catch(mapDbError);
    }
    await this.db.asUser(userId, (tx) => tx.query(`UPDATE tours SET status = 'HELD' WHERE tour_id = $1`, [tourId])).catch(mapDbError);
    return { created, skipped: tour.stops.length - created, tour: await this.tour(userId, tourId), warnings };
  }

  // ---- festivals ------------------------------------------------------------------------------------------------
  createFestival(userId: string, ws: string, p: { name: string; eventDate: string; curfewAt: string; changeoverMinutes?: number; actTravelMinutes?: number }): Promise<Festival> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query<FestRow>(
        `INSERT INTO festivals (workspace_id, name, event_date, curfew_at, changeover_minutes, act_travel_minutes) VALUES ($1, btrim($2), $3, $4, $5, $6) RETURNING ${FEST_COLS}`,
        [ws, p.name, p.eventDate, p.curfewAt, p.changeoverMinutes ?? 15, p.actTravelMinutes ?? 30]);
      return toFest(r.rows[0] as FestRow);
    }).catch(mapDbError);
  }

  festivals(userId: string, ws: string): Promise<Festival[]> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const r = await tx.query<FestRow>(`SELECT ${FEST_COLS} FROM festivals WHERE workspace_id = $1 ORDER BY event_date DESC, created_at DESC, festival_id`, [ws]);
      return r.rows.map(toFest);
    }).catch(mapDbError);
  }

  private async loadFestival(tx: Db, id: string): Promise<{ festival: Festival; slots: (FestivalSlot & { startAt: string; endAt: string })[] }> {
    const f = await tx.query<FestRow>(`SELECT ${FEST_COLS} FROM festivals WHERE festival_id = $1`, [id]);
    if (!f.rows[0]) throw new WsError('NOT_FOUND');
    const festival = toFest(f.rows[0]);
    await this.requireAgency(tx, festival.workspaceId);
    const s = await tx.query<{ slot_id: string; stage: string; act: string; s: string; e: string }>(
      `SELECT slot_id, stage, act_name AS act, ${TS('start_at')} AS s, ${TS('end_at')} AS e FROM festival_slots WHERE festival_id = $1 ORDER BY stage, start_at, slot_id`, [id]);
    return { festival, slots: s.rows.map((x) => ({ id: x.slot_id, stage: x.stage, act: x.act, startAt: x.s, endAt: x.e })) };
  }

  festival(userId: string, id: string, slip: { slotId: string; minutes: number } | null = null): Promise<{ festival: Festival; check: FestivalCheck; slip: { slotId: string; minutes: number } | null }> {
    return this.db.asUser(userId, async (tx) => {
      const { festival, slots } = await this.loadFestival(tx, id);
      if (slip && !slots.some((s) => s.id === slip.slotId)) throw new WsError('NOT_FOUND', 'That set is not in this festival');
      return { festival, check: festivalCheck(slots, rulesOf(festival), slip), slip };
    }).catch(mapDbError);
  }

  setSlots(userId: string, id: string, slots: SlotIn[]): Promise<{ festival: Festival; check: FestivalCheck; slip: null }> {
    return this.db.asUser(userId, async (tx) => {
      const { festival } = await this.loadFestival(tx, id);
      for (const s of slots) if (Date.parse(s.endAt) <= Date.parse(s.startAt)) throw new WsError('INVALID', `${s.act}: the set must end after it starts`);
      await tx.query(`DELETE FROM festival_slots WHERE festival_id = $1`, [id]);
      for (const s of slots) {
        await tx.query(`INSERT INTO festival_slots (festival_id, workspace_id, stage, act_name, start_at, end_at) VALUES ($1,$2,btrim($3),btrim($4),$5,$6)`, [id, festival.workspaceId, s.stage, s.act, s.startAt, s.endAt]);
      }
      const again = await this.loadFestival(tx, id);
      return { festival, check: festivalCheck(again.slots, rulesOf(festival), null), slip: null };
    }).catch(mapDbError);
  }

  // ---- reporting ------------------------------------------------------------------------------------------------
  report(userId: string, ws: string, from: string, to: string): Promise<{ from: string; to: string; acts: ActReport[]; totals: AgencyTotals; unassignedGigs: number }> {
    return this.db.asUser(userId, async (tx) => {
      await this.requireAgency(tx, ws);
      const acts = await tx.query<{ act_id: string; name: string }>(`SELECT act_id, name FROM agency_acts WHERE workspace_id = $1 ORDER BY lower(name)`, [ws]);
      const gigs = await tx.query<{ act_id: string | null; n: string; gross: string }>(
        `SELECT g.act_id, count(*)::text AS n, coalesce(sum(f.gross_fee_paise), 0)::text AS gross FROM gigs g LEFT JOIN gig_financials f ON f.gig_id = g.gig_id
         WHERE g.workspace_id = $1 AND g.status IN ('CONFIRMED','COMPLETED') AND g.event_date BETWEEN $2 AND $3 GROUP BY g.act_id`, [ws, from, to]);
      const com = await tx.query<{ act_id: string; amt: string }>(
        `SELECT g.act_id, coalesce(sum(l.amount_paise), 0)::text AS amt FROM commission_lines l JOIN gigs g ON g.gig_id = l.gig_id
         WHERE l.workspace_id = $1 AND g.act_id IS NOT NULL AND l.event_date BETWEEN $2 AND $3 GROUP BY g.act_id`, [ws, from, to]);
      const pay = await tx.query<{ act_id: string; owed: string; paid: string }>(
        `SELECT g.act_id, coalesce(sum(p.amount_paise), 0)::text AS owed, coalesce(sum(p.paid_paise), 0)::text AS paid FROM band_payout_lines p JOIN gigs g ON g.gig_id = p.gig_id
         WHERE p.workspace_id = $1 AND g.act_id IS NOT NULL AND g.event_date BETWEEN $2 AND $3 GROUP BY g.act_id`, [ws, from, to]);
      const rows: ActReport[] = acts.rows.map((a) => {
        const g = gigs.rows.find((x) => x.act_id === a.act_id);
        const c = com.rows.find((x) => x.act_id === a.act_id);
        const p = pay.rows.find((x) => x.act_id === a.act_id);
        return { actId: a.act_id, name: a.name, gigs: num(g?.n), grossPaise: num(g?.gross), commissionPaise: num(c?.amt), payoutOwedPaise: num(p?.owed), payoutPaidPaise: num(p?.paid) };
      });
      return { from, to, acts: rows, totals: agencyTotals(rows), unassignedGigs: num(gigs.rows.find((x) => x.act_id === null)?.n) };
    }).catch(mapDbError);
  }

  async reportCsv(userId: string, ws: string, from: string, to: string): Promise<string> {
    const r = await this.report(userId, ws, from, to);
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rupees = (p: number) => (p / 100).toFixed(2);
    const lines = ['Act,Gigs,Gross fee (INR),Commission (INR),Payouts owed (INR),Payouts paid (INR),Payouts outstanding (INR)'];
    for (const a of r.acts) lines.push([q(a.name), a.gigs, rupees(a.grossPaise), rupees(a.commissionPaise), rupees(a.payoutOwedPaise), rupees(a.payoutPaidPaise), rupees(Math.max(0, a.payoutOwedPaise - a.payoutPaidPaise))].join(','));
    const t = r.totals;
    lines.push(['Total', t.gigs, rupees(t.grossPaise), rupees(t.commissionPaise), rupees(t.payoutOwedPaise), rupees(t.payoutPaidPaise), rupees(t.payoutOutstandingPaise)].join(','));
    return lines.join('\r\n') + '\r\n';
  }
}

/** Ids of the gigs that are in at least one conflict. */
function commitmentsConflicts(c: Commitment[]): string[] {
  return detectConflicts(c).flatMap((x) => [x.a.id, x.b.id]);
}
