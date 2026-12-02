/**
 * The phone's queue of writes made while offline (US-00.07, 00.08). Every write gets an id here, on the phone, and keeps it
 * until the server has answered, so sending it twice is harmless: the server remembers what it did with each id.
 */
import type { NewGigPayload } from '../calendar/gigs-api';

export interface EditPatchInput {
  title?: string; venueName?: string; cityIata?: string; stateCode?: string; eventDate?: string;
  loadInAt?: string; soundcheckAt?: string; setStartAt?: string; setEndAt?: string; curfewAt?: string;
  pocName?: string; pocPhone?: string; dressCode?: string; hospitalityNotes?: string;
}

export type NewOp =
  | { kind: 'GIG_CREATE'; gig: NewGigPayload }
  | { kind: 'GIG_EDIT'; gigId: string; baseVersion: number; patch: EditPatchInput; baseNotes?: { hospitalityNotes?: string | null; dressCode?: string | null }; resolution?: 'MINE' | 'THEIRS' }
  | { kind: 'ACK'; gigId: string };

export interface ConflictView { field: string; label: string; before: string | null; theirs: string | null; mine: string | null }
export type QueuedOp = NewOp & { opId: string; queuedAt: string; state: 'PENDING' | 'CONFLICT' | 'REJECTED'; title?: string; conflicts?: ConflictView[]; currentVersion?: number; message?: string };

export type ServerResult =
  | { opId: string; status: 'APPLIED'; duplicate?: boolean }
  | { opId: string; status: 'CONFLICT'; currentVersion: number; conflicts: ConflictView[] }
  | { opId: string; status: 'REJECTED'; message: string };

export interface QueueStore { load(): Promise<QueuedOp[]>; save(ops: QueuedOp[]): Promise<void> }
export interface DrainOutcome { synced: number; conflicts: number; rejected: number; offline: boolean }

/** What goes over the wire: the write and its id, without the phone's own bookkeeping. */
export function toWire(o: QueuedOp): Record<string, unknown> {
  if (o.kind === 'ACK') return { kind: 'ACK', opId: o.opId, gigId: o.gigId };
  if (o.kind === 'GIG_CREATE') return { kind: 'GIG_CREATE', opId: o.opId, gig: o.gig };
  return { kind: 'GIG_EDIT', opId: o.opId, gigId: o.gigId, baseVersion: o.baseVersion, patch: o.patch, ...(o.baseNotes ? { baseNotes: o.baseNotes } : {}), ...(o.resolution ? { resolution: o.resolution } : {}) };
}

export class SyncQueue {
  private busy = false;
  constructor(private readonly store: QueueStore, private readonly newId: () => string, private readonly now: () => Date = () => new Date()) {}

  list(): Promise<QueuedOp[]> { return this.store.load(); }

  /** How many writes are waiting to go: the number on the "Pending sync" badge. */
  async pendingCount(): Promise<number> { return (await this.store.load()).filter((o) => o.state === 'PENDING').length; }
  async attentionCount(): Promise<number> { return (await this.store.load()).filter((o) => o.state !== 'PENDING').length; }

  async enqueue(op: NewOp, title?: string): Promise<QueuedOp> {
    const all = await this.store.load();
    // Several offline edits to the same gig are kept as separate writes, in order: each one is checked on its own.
    const q: QueuedOp = { ...op, opId: this.newId(), queuedAt: this.now().toISOString(), state: 'PENDING', ...(title ? { title } : {}) } as QueuedOp;
    await this.store.save([...all, q]);
    return q;
  }

  /**
   * Sends what is waiting. If the phone is still offline (send throws), nothing is lost and nothing changes.
   * Applied writes leave the queue; conflicts and refusals stay, marked, for the person to look at.
   */
  async drain(send: (ops: QueuedOp[]) => Promise<ServerResult[]>): Promise<DrainOutcome> {
    if (this.busy) return { synced: 0, conflicts: 0, rejected: 0, offline: false };
    this.busy = true;
    try {
      const all = await this.store.load();
      const due = all.filter((o) => o.state === 'PENDING').slice(0, 100);
      if (!due.length) return { synced: 0, conflicts: 0, rejected: 0, offline: false };
      let results: ServerResult[];
      try {
        results = await send(due);
      } catch {
        return { synced: 0, conflicts: 0, rejected: 0, offline: true };
      }
      const byId = new Map(results.map((r) => [r.opId, r]));
      let synced = 0, conflicts = 0, rejected = 0;
      const next: QueuedOp[] = [];
      for (const o of all) {
        const r = byId.get(o.opId);
        if (!r) { next.push(o); continue; }
        if (r.status === 'APPLIED') { synced++; continue; }
        if (r.status === 'CONFLICT') { conflicts++; next.push({ ...o, state: 'CONFLICT', conflicts: r.conflicts, currentVersion: r.currentVersion }); continue; }
        rejected++;
        next.push({ ...o, state: 'REJECTED', message: r.message });
      }
      await this.store.save(next);
      return { synced, conflicts, rejected, offline: false };
    } finally {
      this.busy = false;
    }
  }

  /** The person chose. The old write is replaced by a new one that says which side to keep, against the version they just saw. */
  async resolve(opId: string, choice: 'MINE' | 'THEIRS'): Promise<void> {
    const all = await this.store.load();
    const o = all.find((x) => x.opId === opId);
    if (!o || o.kind !== 'GIG_EDIT' || o.state !== 'CONFLICT') return; // only an edit can clash: a new gig is either added or refused
    const redo: QueuedOp = { ...o, opId: this.newId(), baseVersion: o.currentVersion ?? o.baseVersion, resolution: choice, state: 'PENDING', conflicts: undefined, currentVersion: undefined, queuedAt: this.now().toISOString() };
    await this.store.save(all.map((x) => (x.opId === opId ? redo : x)));
  }

  async discard(opId: string): Promise<void> {
    await this.store.save((await this.store.load()).filter((o) => o.opId !== opId));
  }
}

export class MemoryQueueStore implements QueueStore {
  constructor(private ops: QueuedOp[] = []) {}
  async load(): Promise<QueuedOp[]> { return structuredClone(this.ops); }
  async save(ops: QueuedOp[]): Promise<void> { this.ops = structuredClone(ops); }
}

export function drainMessage(o: DrainOutcome): string | null {
  if (o.offline) return null;
  const parts: string[] = [];
  if (o.synced) parts.push(`Synced ${o.synced} ${o.synced === 1 ? 'change' : 'changes'}`);
  if (o.conflicts) parts.push(`${o.conflicts} ${o.conflicts === 1 ? 'needs' : 'need'} your decision`);
  if (o.rejected) parts.push(`${o.rejected} could not be applied`);
  return parts.length ? parts.join('. ') + '.' : null;
}
