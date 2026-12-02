import { findConflicts, mergeNotes, type EditConflict, type LoggedChange } from '@stageledger/domain';
import type { Db } from '../auth/users.js';
import type { DaySheetRepo } from '../gigs/daysheet.js';
import { GigError, type EditFields, type GigRepo, type NewGig } from '../gigs/repo.js';
import { mapDbError, WsError } from '../workspaces/repo.js';

/** Change-log field codes for the fields that need the person's say when two edits meet. */
const CRITICAL: Record<string, keyof EditFields> = { LOAD_IN: 'loadInAt', SOUNDCHECK: 'soundcheckAt', SET_START: 'setStartAt', SET_END: 'setEndAt', CURFEW: 'curfewAt', VENUE: 'venueName', DATE: 'eventDate' };
const NOTES: (keyof EditFields)[] = ['hospitalityNotes', 'dressCode'];
const PATCHABLE = new Set<string>(['title', 'venueName', 'cityIata', 'stateCode', 'eventDate', 'loadInAt', 'soundcheckAt', 'setStartAt', 'setEndAt', 'curfewAt', 'pocName', 'pocPhone', 'dressCode', 'hospitalityNotes']);

export type SyncOp =
  | { opId: string; kind: 'GIG_EDIT'; gigId: string; baseVersion: number; patch: EditFields; baseNotes?: Partial<Record<'hospitalityNotes' | 'dressCode', string | null>>; resolution?: 'MINE' | 'THEIRS' }
  | { opId: string; kind: 'GIG_CREATE'; gig: NewGig }
  | { opId: string; kind: 'ACK'; gigId: string }
  | { opId: string; kind: 'INVOICE_EDIT'; invoiceId: string; patch: Record<string, unknown> };

export type SyncResult =
  | { opId: string; status: 'APPLIED'; duplicate?: boolean; gigId?: string; warnings?: { type: string; blocking: boolean }[]; version?: number; mergedNotes?: string[]; kept?: 'MINE' | 'THEIRS' }
  | { opId: string; status: 'CONFLICT'; duplicate?: boolean; currentVersion: number; conflicts: (EditConflict & { label: string })[] }
  | { opId: string; status: 'REJECTED'; duplicate?: boolean; message: string };

const LABEL: Record<string, string> = { LOAD_IN: 'Load-in', SOUNDCHECK: 'Soundcheck', SET_START: 'Set start', SET_END: 'Set end', CURFEW: 'Curfew', VENUE: 'Venue', DATE: 'Date' };

/**
 * Applies the writes a phone queued while it had no signal. Each write has an id made on the phone, so a retry changes nothing.
 * Notes merge on their own; timings, venue and date stop for the person to choose when someone else changed them first.
 */
export class SyncService {
  constructor(private readonly db: Db, private readonly gigs: GigRepo, private readonly daySheets: DaySheetRepo) {}

  async apply(userId: string, ops: SyncOp[]): Promise<SyncResult[]> {
    const out: SyncResult[] = [];
    for (const op of ops) {
      const seen = await this.db.asUser(userId, async (tx) => (await tx.query<{ result: SyncResult }>(`SELECT result FROM sync_ops WHERE user_id = $1 AND op_id = $2`, [userId, op.opId])).rows[0]?.result ?? null);
      if (seen) { out.push({ ...seen, duplicate: true } as SyncResult); continue; }
      const r = await this.one(userId, op).catch((e: unknown): SyncResult => {
        if (e instanceof GigError || e instanceof WsError) return { opId: op.opId, status: 'REJECTED', message: e.code === 'NOT_FOUND' ? 'That item is no longer available.' : e.code === 'FORBIDDEN' ? 'You can no longer change that.' : (e.message || 'Could not apply that change.') };
        throw e;
      });
      await this.db.asUser(userId, (tx) => tx.query(`INSERT INTO sync_ops (user_id, op_id, kind, status, result) VALUES ($1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING`, [userId, op.opId, op.kind, r.status, JSON.stringify(r)])).catch(mapDbError);
      out.push(r);
    }
    return out;
  }

  private async one(userId: string, op: SyncOp): Promise<SyncResult> {
    if (op.kind === 'ACK') {
      const a = await this.daySheets.acknowledge(userId, op.gigId);
      return { opId: op.opId, status: 'APPLIED', version: a.version };
    }
    if (op.kind === 'GIG_CREATE') {
      // The same checks as adding a gig online: the Free plan's monthly limit, and a warning (not a refusal) when the date clashes.
      const r = await this.gigs.create(userId, op.gig);
      return { opId: op.opId, status: 'APPLIED', gigId: r.gig.id, version: 1, ...(r.warnings.length ? { warnings: r.warnings.map((w) => ({ type: w.type, blocking: w.blocking })) } : {}) };
    }
    if (op.kind === 'INVOICE_EDIT') {
      // A final invoice is never changed by sync: the fix is a credit note (US-07.15).
      const st = await this.db.asUser(userId, async (tx) => (await tx.query<{ status: string }>(`SELECT status FROM invoices WHERE invoice_id = $1`, [op.invoiceId])).rows[0]?.status ?? null);
      if (!st) return { opId: op.opId, status: 'REJECTED', message: 'That invoice is no longer available.' };
      return { opId: op.opId, status: 'REJECTED', message: st === 'DRAFT' ? 'Open this invoice when you are online to change it.' : 'This invoice has been issued and cannot be changed. Issue a credit note instead.' };
    }
    return this.gigEdit(userId, op);
  }

  private async gigEdit(userId: string, op: Extract<SyncOp, { kind: 'GIG_EDIT' }>): Promise<SyncResult> {
    for (const k of Object.keys(op.patch)) if (!PATCHABLE.has(k)) return { opId: op.opId, status: 'REJECTED', message: `${k} cannot be edited offline.` };
    const cur = await this.gigs.get(userId, op.gigId);
    const changes = await this.db.asUser(userId, async (tx) =>
      (await tx.query<{ version: number; field: string; o: string | null; n: string | null }>(`SELECT version, field, old_value AS o, new_value AS n FROM gig_changes WHERE gig_id = $1 ORDER BY version, change_id`, [op.gigId])).rows
        .map((c): LoggedChange => ({ version: c.version, field: c.field, oldValue: c.o, newValue: c.n })));

    if (op.resolution === 'THEIRS') return { opId: op.opId, status: 'APPLIED', kept: 'THEIRS', version: cur.dayVersion };

    const patch: EditFields = { ...op.patch };
    const mergedNotes: string[] = [];
    for (const f of NOTES) {
      if (patch[f] === undefined) continue;
      const m = mergeNotes(op.baseNotes?.[f as 'hospitalityNotes' | 'dressCode'] ?? null, patch[f] as string, (cur[f] ?? null) as string | null);
      patch[f] = (m.text ?? '') as never;
      if (m.merged) mergedNotes.push(f);
    }

    if (op.resolution !== 'MINE') {
      const mine: Record<string, string | null> = {};
      const current: Record<string, string | null> = {};
      for (const [code, key] of Object.entries(CRITICAL)) {
        if (patch[key] === undefined) continue;
        const isTime = code !== 'VENUE' && code !== 'DATE';
        mine[code] = isTime ? new Date(patch[key] as string).toISOString() : (patch[key] as string);
        current[code] = (cur[key as keyof typeof cur] ?? null) as string | null;
      }
      const conflicts = findConflicts(mine, current, changes, op.baseVersion);
      if (conflicts.length) return { opId: op.opId, status: 'CONFLICT', currentVersion: cur.dayVersion, conflicts: conflicts.map((c) => ({ ...c, label: LABEL[c.field] ?? c.field })) };
      // Fields the other side already set to the same value are left alone.
      for (const code of Object.keys(mine)) if (mine[code] === current[code]) delete (patch as Record<string, unknown>)[CRITICAL[code]!];
    }

    const after = await this.gigs.update(userId, op.gigId, patch); // a change here goes out to the crew like any other edit (US-04.06)
    return { opId: op.opId, status: 'APPLIED', version: after.dayVersion, ...(mergedNotes.length ? { mergedNotes } : {}), ...(op.resolution === 'MINE' ? { kept: 'MINE' as const } : {}) };
  }
}
