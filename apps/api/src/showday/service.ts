import { countdownCues, driftPlan, formatTimeIST, NATIONAL_EMERGENCY, scheduleUpdateText, type Cue, type DelayKind, type DriftPlan, type EmergencyNumber, type IncidentKind } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import { normalizePhone } from '../auth/phone.js';
import { sha256Hex, type EvidenceStore } from '../evidence.js';
import type { EditFields } from '../gigs/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
export const MAX_INCIDENT_BYTES = 8 * 1024 * 1024;

export interface DelayOut { seq: number; kind: DelayKind; delayMinutes: number; actualAt: string | null; note: string | null; recordedAt: string; recordedBy: string | null }
export interface DriftState { gigId: string; title: string; canManage: boolean; plan: DriftPlan; delays: DelayOut[]; cues: Cue[]; nextCue: Cue | null; minutesLeft: number | null; update: string }
export interface GigUpdater { update(userId: string, id: string, patch: EditFields): Promise<unknown> }

/** Show-day drift: record a delay, see the new set time and how much fits before the curfew, apply it (US-04.09). */
export class DriftService {
  constructor(private readonly db: Db, private readonly gigs: GigUpdater, private readonly now: () => Date = () => new Date()) {}

  private async load(tx: Db, userId: string, gigId: string) {
    const g = await tx.query<{ title: string; ws: string; ss: string | null; se: string | null; sc: string | null; cf: string | null; manage: boolean }>(
      `SELECT title, workspace_id AS ws, ${TS('set_start_at')} AS ss, ${TS('set_end_at')} AS se, ${TS('soundcheck_at')} AS sc, ${TS('curfew_at')} AS cf, app.can_manage(workspace_id) AS manage FROM gigs WHERE gig_id = $1`, [gigId]);
    const x = g.rows[0];
    if (!x) throw new WsError('NOT_FOUND');
    const d = await tx.query<{ seq: string; kind: DelayKind; m: number; at: string | null; note: string | null; rec: string; by: string | null }>(
      `SELECT seq::text, kind, delay_minutes AS m, ${TS('actual_at')} AS at, note, ${TS('recorded_at')} AS rec, recorded_by AS by FROM gig_delays WHERE gig_id = $1 ORDER BY seq`, [gigId]);
    const delays: DelayOut[] = d.rows.map((r) => ({ seq: Number(r.seq), kind: r.kind, delayMinutes: r.m, actualAt: r.at, note: r.note, recordedAt: r.rec, recordedBy: r.by }));
    return { ...x, delays, userId };
  }

  private state(gigId: string, x: Awaited<ReturnType<DriftService['load']>>, now: Date): DriftState {
    const delay = x.delays.at(-1)?.delayMinutes ?? 0;
    const plan = driftPlan({ setStartAt: x.ss, setEndAt: x.se, curfewAt: x.cf, delayMinutes: delay });
    const c = countdownCues(plan.wrapUpAt, now);
    return { gigId, title: x.title, canManage: x.manage, plan, delays: x.delays, cues: c.cues, nextCue: c.next, minutesLeft: c.minutesLeft, update: scheduleUpdateText(x.title, plan, formatTimeIST) };
  }

  get(userId: string, gigId: string): Promise<DriftState> {
    return this.db.asUser(userId, async (tx) => this.state(gigId, await this.load(tx, userId, gigId), this.now())).catch(mapDbError);
  }

  /**
   * Report where the show is. Pass `minutes` for "running 20 minutes late", or `actualAt` for "soundcheck actually started at 18:40"
   * (the delay is worked out from the planned soundcheck). The latest report is the one that counts.
   */
  record(userId: string, gigId: string, p: { kind: DelayKind; minutes?: number; actualAt?: string; note?: string }): Promise<DriftState> {
    return this.db.asUser(userId, async (tx) => {
      const x = await this.load(tx, userId, gigId);
      let minutes = p.minutes;
      if (minutes === undefined) {
        if (!p.actualAt) throw new WsError('INVALID', 'Say how many minutes late, or when it actually started');
        if (p.kind !== 'SOUNDCHECK_LATE' || !x.sc) throw new WsError('INVALID', 'An actual start time only works for the soundcheck, and the gig needs a soundcheck time');
        minutes = Math.max(0, Math.round((Date.parse(p.actualAt) - Date.parse(x.sc)) / 60_000));
      }
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 600) throw new WsError('INVALID', 'The delay must be between 0 and 600 minutes');
      await tx.query(`INSERT INTO gig_delays (gig_id, workspace_id, kind, delay_minutes, actual_at, note, recorded_by, recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [gigId, x.ws, p.kind, minutes, p.actualAt ?? null, p.note?.trim().slice(0, 300) || null, userId, this.now().toISOString()]);
      return this.state(gigId, await this.load(tx, userId, gigId), this.now());
    }).catch((e: Error) => {
      if (/row-level security/i.test(e.message)) throw new WsError('FORBIDDEN');
      return mapDbError(e);
    });
  }

  /** Move the set to the recommended time. This is a normal edit, so the crew get the usual before and after alert (US-04.06). */
  async apply(userId: string, gigId: string, option: 'KEEP_LENGTH' | 'SHORTEN'): Promise<DriftState> {
    const st = await this.get(userId, gigId);
    if (!st.canManage) throw new WsError('FORBIDDEN', 'Only the artist or a band admin can change the set time');
    const opt = option === 'SHORTEN' ? st.plan.shortened : st.plan.keepLength;
    if (!opt) throw new WsError('INVALID', option === 'SHORTEN' ? 'No shortened set is needed or possible' : 'There is no set to move');
    if (option === 'KEEP_LENGTH' && st.plan.keepLength && st.plan.keepLength.overrunMinutes > 0) throw new WsError('INVALID', 'The full set would run past the curfew. Choose the shorter set.');
    await this.gigs.update(userId, gigId, { setStartAt: opt.startAt, setEndAt: opt.endAt }).catch((e) => mapDbError(e));
    return this.get(userId, gigId);
  }
}

export interface IncidentOut { incidentId: string; kind: IncidentKind; gigId: string | null; cipher: string; nonceB64: string; cipherSha256: string; plainSha256: string; sizeBytes: number; capturedAt: string | null; receivedAt: string }
interface IncRow { id: string; kind: IncidentKind; gig: string | null; cipher: string; nonce: string; csha: string; psha: string; size: string; cap: string | null; rec: string }
const INC = `incident_id AS id, kind, gig_id AS gig, cipher, nonce_b64 AS nonce, cipher_sha256 AS csha, plain_sha256 AS psha, size_bytes::text AS size, ${TS('captured_at')} AS cap, ${TS('received_at')} AS rec`;
const incOut = (r: IncRow): IncidentOut => ({ incidentId: r.id, kind: r.kind, gigId: r.gig, cipher: r.cipher, nonceB64: r.nonce, cipherSha256: r.csha, plainSha256: r.psha, sizeBytes: Number(r.size), capturedAt: r.cap, receivedAt: r.rec });

/** Safe-Gig: emergency numbers, a trusted contact, and incident entries that only the person's own phone can read (US-04.10). */
export class SafetyService {
  constructor(private readonly db: Db, private readonly store: EvidenceStore, private readonly now: () => Date = () => new Date()) {}

  emergency(): { numbers: readonly EmergencyNumber[]; note: string } {
    return { numbers: NATIONAL_EMERGENCY, note: 'Call 112 first. Keep the venue address and the on-site contact from your Day Sheet ready.' };
  }

  contact(userId: string): Promise<{ name: string; phone: string } | null> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query<{ n: string; p: string }>(`SELECT contact_name AS n, contact_phone AS p FROM safety_contacts WHERE user_id = $1`, [userId]);
      return r.rows[0] ? { name: r.rows[0].n, phone: r.rows[0].p } : null;
    }).catch(mapDbError);
  }

  setContact(userId: string, name: string, phone: string): Promise<{ name: string; phone: string }> {
    const num = normalizePhone(phone);
    if (!num) throw new WsError('INVALID', 'Enter a valid mobile number');
    return this.db.asUser(userId, async (tx) => {
      await tx.query(
        `INSERT INTO safety_contacts (user_id, contact_name, contact_phone, updated_at) VALUES ($1, btrim($2), $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET contact_name = EXCLUDED.contact_name, contact_phone = EXCLUDED.contact_phone, updated_at = EXCLUDED.updated_at`, [userId, name, num, this.now().toISOString()]);
      return { name: name.trim(), phone: num };
    }).catch(mapDbError);
  }

  clearContact(userId: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => { await tx.query(`DELETE FROM safety_contacts WHERE user_id = $1`, [userId]); }).catch(mapDbError);
  }

  /** Stores sealed bytes. The server cannot open them; it records what it got and when. */
  async addIncident(userId: string, p: { kind: IncidentKind; gigId?: string | null; nonceB64: string; cipher: Uint8Array; plainSha256: string; capturedAt?: string | null }): Promise<IncidentOut> {
    if (!p.cipher.length) throw new WsError('INVALID', 'The entry is empty');
    if (p.cipher.length > MAX_INCIDENT_BYTES) throw new WsError('INVALID', 'The entry is larger than 8 MB');
    if (!/^[0-9a-f]{64}$/.test(p.plainSha256)) throw new WsError('INVALID', 'Missing the entry’s fingerprint');
    const cipherSha = sha256Hex(p.cipher);
    const key = `incidents/${userId}/${cipherSha}`;
    await this.store.putOnce(key, p.cipher);
    return this.db.asUser(userId, async (tx) => {
      if (p.gigId && !(await tx.query(`SELECT 1 FROM gigs WHERE gig_id = $1`, [p.gigId])).rows.length) throw new WsError('NOT_FOUND', 'That gig is not yours');
      const r = await tx.query<IncRow>(
        `INSERT INTO incidents (user_id, kind, gig_id, nonce_b64, object_key, cipher_sha256, plain_sha256, size_bytes, captured_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${INC}`,
        [userId, p.kind, p.gigId ?? null, p.nonceB64, key, cipherSha, p.plainSha256, p.cipher.length, p.capturedAt ?? null, this.now().toISOString()]);
      return incOut(r.rows[0] as IncRow);
    }).catch((e: Error) => {
      if (/incidents_object_key_key|duplicate key/i.test(e.message)) throw new WsError('DUPLICATE', 'That entry was already saved');
      return mapDbError(e);
    });
  }

  list(userId: string): Promise<IncidentOut[]> {
    return this.db.asUser(userId, async (tx) => (await tx.query<IncRow>(`SELECT ${INC} FROM incidents ORDER BY received_at DESC, incident_id`)).rows.map(incOut)).catch(mapDbError);
  }

  async get(userId: string, id: string): Promise<{ incident: IncidentOut; cipher: Uint8Array }> {
    const r = await this.db.asUser(userId, async (tx) => {
      const x = await tx.query<IncRow & { key: string }>(`SELECT ${INC}, object_key AS key FROM incidents WHERE incident_id = $1`, [id]);
      if (!x.rows[0]) throw new WsError('NOT_FOUND');
      return x.rows[0];
    }).catch(mapDbError);
    return { incident: incOut(r), cipher: await this.store.get(r.key) };
  }

  remove(userId: string, id: string): Promise<void> {
    return this.db.asUser(userId, async (tx) => {
      const r = await tx.query(`DELETE FROM incidents WHERE incident_id = $1 RETURNING incident_id`, [id]);
      if (!r.rows.length) throw new WsError('NOT_FOUND');
    }).catch(mapDbError);
  }
}
