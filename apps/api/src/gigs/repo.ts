import {
  assertTransition,
  checkConfirmation,
  detectConflicts,
  gigWindow,
  type Commitment,
  type Conflict,
  type GigStatus,
} from '@stageledger/domain';
import type { Db } from '../auth/users.js';

/** Timestamps and dates are returned as ISO strings regardless of driver, so the JSON contract is stable. */
const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const COLS = `
  g.gig_id AS id, g.workspace_id, w.name AS workspace_name, w.type AS workspace_type,
  g.title, g.category, g.status, ${TS('g.hold_expires_at')} AS hold_expires_at,
  to_char(g.event_date, 'YYYY-MM-DD') AS event_date, g.venue_name, g.venue_city_iata AS city_iata, g.venue_state_code AS state_code,
  ${TS('g.load_in_at')} AS load_in_at, ${TS('g.soundcheck_at')} AS soundcheck_at, ${TS('g.set_start_at')} AS set_start_at,
  ${TS('g.set_end_at')} AS set_end_at, ${TS('g.curfew_at')} AS curfew_at,
  f.deal_structure, f.gross_fee_paise::bigint AS gross_fee_paise`;
const FROM = `FROM gigs g JOIN workspaces w ON w.workspace_id = g.workspace_id LEFT JOIN gig_financials f ON f.gig_id = g.gig_id`;

export interface GigRow {
  id: string;
  workspace_id: string;
  workspace_name: string;
  workspace_type: string;
  title: string;
  category: string;
  status: GigStatus;
  hold_expires_at: string | null;
  event_date: string;
  venue_name: string | null;
  city_iata: string | null;
  state_code: string | null;
  load_in_at: string | null;
  soundcheck_at: string | null;
  set_start_at: string | null;
  set_end_at: string | null;
  curfew_at: string | null;
  deal_structure: string | null;
  /** null when the viewer is not allowed to see money (crew) — masked by row-level security. */
  gross_fee_paise: string | number | null;
}

export interface Gig {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  title: string;
  category: string;
  status: GigStatus;
  holdExpiresAt: string | null;
  eventDate: string;
  venueName: string | null;
  cityIata: string | null;
  stateCode: string | null;
  loadInAt: string | null;
  soundcheckAt: string | null;
  setStartAt: string | null;
  setEndAt: string | null;
  curfewAt: string | null;
  dealStructure: string | null;
  grossFeePaise: number | null;
  /** The first-hold this second hold sits behind, if any (US-03.04). */
  behindGigId?: string | null;
}

export const toGig = (r: GigRow): Gig => ({
  id: r.id,
  workspaceId: r.workspace_id,
  workspaceName: r.workspace_name,
  workspaceType: r.workspace_type,
  title: r.title,
  category: r.category,
  status: r.status,
  holdExpiresAt: r.hold_expires_at,
  eventDate: r.event_date,
  venueName: r.venue_name,
  cityIata: r.city_iata,
  stateCode: r.state_code,
  loadInAt: r.load_in_at,
  soundcheckAt: r.soundcheck_at,
  setStartAt: r.set_start_at,
  setEndAt: r.set_end_at,
  curfewAt: r.curfew_at,
  dealStructure: r.deal_structure,
  grossFeePaise: r.gross_fee_paise === null ? null : Number(r.gross_fee_paise),
});

export interface NewGig {
  workspaceId: string;
  title: string;
  category?: string;
  status: Exclude<GigStatus, 'COMPLETED' | 'CANCELLED'>;
  eventDate: string;
  venueName?: string;
  cityIata?: string;
  stateCode?: string;
  loadInAt?: string;
  soundcheckAt?: string;
  setStartAt?: string;
  setEndAt?: string;
  curfewAt?: string;
  holdExpiresAt?: string;
  dealStructure?: 'LANDED' | 'PLUS_TRAVEL';
  grossFeePaise?: number;
  overrideReason?: string;
}

export interface BlackoutRow {
  id: string;
  startsAt: string;
  endsAt: string;
  reason: string | null;
}

export class GigError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'FORBIDDEN' | 'INVALID_TRANSITION' | 'CONFLICT' | 'INVALID',
    readonly conflicts?: Conflict[],
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** Default hold length when none is given (prototype/FRD example: 48 h). Workspace-configurable later (OQ-06). */
export const DEFAULT_HOLD_HOURS = 48;

/**
 * Gig data access. EVERY method runs inside `db.asUser(userId, …)`, so Postgres row-level security decides what the
 * caller may see or change — the application never filters by role itself.
 */
export class GigRepo {
  constructor(private readonly db: Db) {}

  workspaces(userId: string) {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ workspace_id: string; name: string; type: string; role: string }>(
        `SELECT w.workspace_id, w.name, w.type, m.role FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.workspace_id AND m.user_id = $1 ORDER BY w.created_at`,
        [userId],
      );
      return r.rows.map((x) => ({ id: x.workspace_id, name: x.name, type: x.type, role: x.role }));
    });
  }

  list(userId: string, from: string, to: string): Promise<Gig[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<GigRow>(`SELECT ${COLS} ${FROM} WHERE g.event_date BETWEEN $1 AND $2 ORDER BY g.event_date, g.created_at`, [from, to]);
      const gigs = r.rows.map(toGig);
      await this.annotateHolds(tx, gigs);
      return gigs;
    });
  }

  get(userId: string, id: string): Promise<Gig> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<GigRow>(`SELECT ${COLS} ${FROM} WHERE g.gig_id = $1`, [id]);
      if (!r.rows[0]) throw new GigError('NOT_FOUND');
      const gig = toGig(r.rows[0]);
      await this.annotateHolds(tx, [gig]);
      return gig;
    });
  }

  /** A second hold sits "behind" the first hold on the same date that this person also holds (US-03.04 AC-1). */
  private async annotateHolds(tx: Db, gigs: Gig[]): Promise<void> {
    for (const g of gigs) {
      if (g.status !== 'SECOND_HOLD') continue;
      g.behindGigId = gigs.find((o) => o.status === 'FIRST_HOLD' && o.eventDate === g.eventDate && o.id !== g.id)?.id ?? null;
    }
  }

  /** The person's own commitments: gigs in their solo workspace, gigs they are lined up for, and their blackouts. */
  private async commitments(tx: Db, userId: string, from: string, to: string): Promise<Commitment[]> {
    const g = await tx.query<GigRow>(
      `SELECT ${COLS} ${FROM}
       WHERE g.event_date BETWEEN $2 AND $3 AND (
         EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = g.workspace_id AND m.user_id = $1 AND m.role = 'ROLE_SOLO')
         OR EXISTS (SELECT 1 FROM gig_lineup_splits s WHERE s.gig_id = g.gig_id AND s.user_id = $1 AND s.offer_status <> 'DECLINED'))`,
      [userId, from, to],
    );
    const out: Commitment[] = g.rows.map((r) => {
      const w = gigWindow({ eventDate: r.event_date, loadInAt: r.load_in_at, soundcheckAt: r.soundcheck_at, setStartAt: r.set_start_at, setEndAt: r.set_end_at, curfewAt: r.curfew_at });
      return { id: r.id, personId: userId, kind: 'GIG', status: r.status, start: w.start, end: w.end, city: r.city_iata, title: r.title };
    });
    const b = await tx.query<{ blackout_id: string; s: string; e: string; reason: string | null }>(
      `SELECT blackout_id, ${TS('starts_at')} AS s, ${TS('ends_at')} AS e, reason FROM blackouts
       WHERE user_id = $1 AND ends_at >= $2::date AND starts_at <= ($3::date + 1)`,
      [userId, from, to],
    );
    for (const x of b.rows) out.push({ id: x.blackout_id, personId: userId, kind: 'BLACKOUT', start: x.s, end: x.e, title: 'Unavailable' });
    return out;
  }

  conflicts(userId: string, from: string, to: string): Promise<Conflict[]> {
    return this.db.asUser(userId, async (tx) => detectConflicts(await this.commitments(tx, userId, from, to)));
  }

  create(userId: string, g: NewGig, now: Date = new Date()): Promise<{ gig: Gig; warnings: Conflict[] }> {
    return this.db.asUser(userId, async (tx) => {
      const holdExpires =
        g.holdExpiresAt ?? (g.status === 'FIRST_HOLD' ? new Date(now.getTime() + DEFAULT_HOLD_HOURS * 3_600_000).toISOString() : null);
      const ins = await tx
        .query<{ gig_id: string }>(
          `INSERT INTO gigs (workspace_id, title, category, status, hold_expires_at, event_date, venue_name, venue_city_iata, venue_state_code,
             load_in_at, soundcheck_at, set_start_at, set_end_at, curfew_at, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING gig_id`,
          [g.workspaceId, g.title, g.category ?? 'OTHER', 'INQUIRY', holdExpires, g.eventDate, g.venueName ?? null, g.cityIata ?? null, g.stateCode ?? null,
           g.loadInAt ?? null, g.soundcheckAt ?? null, g.setStartAt ?? null, g.setEndAt ?? null, g.curfewAt ?? null, userId],
        )
        .catch((e: Error) => {
          if (/row-level security|violates/i.test(e.message)) throw new GigError('FORBIDDEN');
          throw e;
        });
      const id = (ins.rows[0] as { gig_id: string }).gig_id;
      await tx.query(
        `INSERT INTO gig_financials (gig_id, workspace_id, deal_structure, gross_fee_paise) VALUES ($1,$2,$3,$4)`,
        [id, g.workspaceId, g.dealStructure ?? 'PLUS_TRAVEL', g.grossFeePaise ?? 0],
      );
      await tx.query(`INSERT INTO gig_status_log (gig_id, workspace_id, from_status, to_status, changed_by) VALUES ($1,$2,NULL,'INQUIRY',$3)`, [id, g.workspaceId, userId]);
      // Move from INQUIRY to the requested status through the same state machine and conflict rules as any later change.
      const warnings = g.status === 'INQUIRY' ? [] : await this.applyStatus(tx, userId, id, g.status, g.overrideReason);
      const gig = await this.getInTx(tx, id);
      return { gig, warnings };
    });
  }

  private async getInTx(tx: Db, id: string): Promise<Gig> {
    const r = await tx.query<GigRow>(`SELECT ${COLS} ${FROM} WHERE g.gig_id = $1`, [id]);
    if (!r.rows[0]) throw new GigError('NOT_FOUND');
    const gig = toGig(r.rows[0]);
    const same = await tx.query<GigRow>(`SELECT ${COLS} ${FROM} WHERE g.event_date = $1`, [gig.eventDate]);
    await this.annotateHolds(tx, [gig, ...same.rows.map(toGig).filter((x) => x.id !== gig.id)]);
    gig.behindGigId =
      gig.status === 'SECOND_HOLD' ? (same.rows.map(toGig).find((x) => x.status === 'FIRST_HOLD' && x.id !== gig.id)?.id ?? null) : undefined;
    return gig;
  }

  /** 404 if the caller cannot see the gig at all; 403 if they can see it but are not allowed to change it (e.g. crew). */
  private async assertCanManage(tx: Db, id: string): Promise<void> {
    const r = await tx.query<{ ok: boolean }>(`SELECT app.can_manage(workspace_id) AS ok FROM gigs WHERE gig_id = $1`, [id]);
    if (!r.rows[0]) throw new GigError('NOT_FOUND');
    if (!r.rows[0].ok) throw new GigError('FORBIDDEN');
  }

  /** Move a gig to a new status. CONFIRMED is blocked by blocking conflicts unless an override reason is given. */
  setStatus(userId: string, id: string, to: GigStatus, overrideReason?: string): Promise<{ gig: Gig; warnings: Conflict[] }> {
    return this.db.asUser(userId, async (tx) => {
      const warnings = await this.applyStatus(tx, userId, id, to, overrideReason);
      return { gig: await this.getInTx(tx, id), warnings };
    });
  }

  private async applyStatus(tx: Db, userId: string, id: string, to: GigStatus, overrideReason?: string): Promise<Conflict[]> {
    await this.assertCanManage(tx, id);
    const cur = await tx.query<GigRow & { workspace_id: string }>(`SELECT ${COLS} ${FROM} WHERE g.gig_id = $1`, [id]);
    const row = cur.rows[0];
    if (!row) throw new GigError('NOT_FOUND');
    try {
      assertTransition(row.status, to);
    } catch {
      throw new GigError('INVALID_TRANSITION', undefined, `Cannot move a gig from ${row.status} to ${to}`);
    }

    let warnings: Conflict[] = [];
    let usedOverride: string | null = null;
    if (to === 'FIRST_HOLD' || to === 'SECOND_HOLD' || to === 'CONFIRMED') {
      const all = await this.commitments(tx, userId, row.event_date, row.event_date);
      const w = gigWindow({ eventDate: row.event_date, loadInAt: row.load_in_at, soundcheckAt: row.soundcheck_at, setStartAt: row.set_start_at, setEndAt: row.set_end_at, curfewAt: row.curfew_at });
      const me: Commitment = { id, personId: userId, kind: 'GIG', status: to, start: w.start, end: w.end, city: row.city_iata, title: row.title };
      if (to === 'CONFIRMED') {
        const check = checkConfirmation(me, all, overrideReason);
        if (!check.allowed) throw new GigError('CONFLICT', check.blocking, 'Confirming this gig clashes with another commitment');
        warnings = check.warnings;
        if (check.blocking.length) usedOverride = overrideReason!.trim();
      } else {
        // holds may overlap (they only warn), so report conflicts but never block
        warnings = detectConflicts([me, ...all.filter((c) => c.id !== id)]).filter((c) => c.a.id === id || c.b.id === id);
      }
    }

    await tx.query(`UPDATE gigs SET status = $2, updated_at = now(), confirm_override_reason = COALESCE($3, confirm_override_reason) WHERE gig_id = $1`, [id, to, usedOverride]);
    await tx.query(`INSERT INTO gig_status_log (gig_id, workspace_id, from_status, to_status, changed_by, override_reason) VALUES ($1,$2,$3,$4,$5,$6)`, [id, row.workspace_id, row.status, to, userId, usedOverride]);
    return warnings;
  }

  /** Edit schedule fields. Critical-field changes bump day_sheet_version (diff broadcast comes with the Day Sheet work). */
  update(userId: string, id: string, patch: Partial<Pick<NewGig, 'title' | 'venueName' | 'cityIata' | 'stateCode' | 'loadInAt' | 'soundcheckAt' | 'setStartAt' | 'setEndAt' | 'curfewAt' | 'eventDate'>>): Promise<Gig> {
    const map: Record<string, string> = { title: 'title', venueName: 'venue_name', cityIata: 'venue_city_iata', stateCode: 'venue_state_code', loadInAt: 'load_in_at', soundcheckAt: 'soundcheck_at', setStartAt: 'set_start_at', setEndAt: 'set_end_at', curfewAt: 'curfew_at', eventDate: 'event_date' };
    const critical = new Set(['loadInAt', 'soundcheckAt', 'setStartAt', 'setEndAt', 'curfewAt', 'venueName', 'eventDate']);
    return this.db.asUser(userId, async (tx) => {
      await this.assertCanManage(tx, id);
      const sets: string[] = [];
      const vals: unknown[] = [id];
      let bump = false;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || !map[k]) continue;
        vals.push(v);
        sets.push(`${map[k]} = $${vals.length}`);
        if (critical.has(k)) bump = true;
      }
      if (!sets.length) return this.getInTx(tx, id);
      if (bump) sets.push('day_sheet_version = day_sheet_version + 1');
      sets.push('updated_at = now()');
      await tx.query(`UPDATE gigs SET ${sets.join(', ')} WHERE gig_id = $1`, vals);
      return this.getInTx(tx, id);
    });
  }

  blackouts(userId: string): Promise<BlackoutRow[]> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ blackout_id: string; s: string; e: string; reason: string | null }>(`SELECT blackout_id, ${TS('starts_at')} AS s, ${TS('ends_at')} AS e, reason FROM blackouts ORDER BY starts_at`);
      return r.rows.map((x) => ({ id: x.blackout_id, startsAt: x.s, endsAt: x.e, reason: x.reason }));
    });
  }

  addBlackout(userId: string, b: { startsAt: string; endsAt: string; reason?: string }): Promise<BlackoutRow> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ blackout_id: string }>(`INSERT INTO blackouts (user_id, starts_at, ends_at, reason) VALUES ($1,$2,$3,$4) RETURNING blackout_id`, [userId, b.startsAt, b.endsAt, b.reason ?? null]);
      return { id: (r.rows[0] as { blackout_id: string }).blackout_id, startsAt: b.startsAt, endsAt: b.endsAt, reason: b.reason ?? null };
    });
  }

  removeBlackout(userId: string, id: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      await tx.query(`DELETE FROM blackouts WHERE blackout_id = $1`, [id]);
    });
  }
}
