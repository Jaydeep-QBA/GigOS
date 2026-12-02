import { describe, expect, it } from 'vitest';
import { drainMessage, MemoryQueueStore, SyncQueue, toWire, type QueuedOp, type ServerResult } from '../src/sync/queue';
import { badgeText, conflictLines, opSummary } from '../src/sync/viewmodel';

let n = 0;
const make = () => new SyncQueue(new MemoryQueueStore(), () => `op-${++n}`, () => new Date('2027-02-10T08:00:00Z'));
const edit = { kind: 'GIG_EDIT' as const, gigId: 'g1', baseVersion: 1, patch: { soundcheckAt: '2027-02-20T12:30:00.000Z' } };

describe('offline queue (US-00.07)', () => {
  it('keeps writes in order with an id made on the phone, and counts them for the badge', async () => {
    const q = make();
    const a = await q.enqueue(edit, 'Pune Arena');
    await q.enqueue({ kind: 'ACK', gigId: 'g1' });
    expect(a.opId).toMatch(/^op-/);
    expect(await q.pendingCount()).toBe(2);
    expect((await q.list()).map((o) => o.kind)).toEqual(['GIG_EDIT', 'ACK']);
  });

  it('empties the queue as the server applies each write, and says how many', async () => {
    const q = make();
    await q.enqueue(edit);
    await q.enqueue({ kind: 'ACK', gigId: 'g1' });
    const out = await q.drain(async (ops) => ops.map((o): ServerResult => ({ opId: o.opId, status: 'APPLIED' })));
    expect(out).toEqual({ synced: 2, conflicts: 0, rejected: 0, offline: false });
    expect(await q.pendingCount()).toBe(0);
    expect(drainMessage(out)).toBe('Synced 2 changes.');
  });

  it('loses nothing when there is still no signal, and sends the same ids again later', async () => {
    const q = make();
    await q.enqueue(edit);
    const sent: string[][] = [];
    const down = await q.drain(async (ops) => { sent.push(ops.map((o) => o.opId)); throw new Error('network'); });
    expect(down).toMatchObject({ offline: true, synced: 0 });
    expect(drainMessage(down)).toBeNull();
    expect(await q.pendingCount()).toBe(1);
    await q.drain(async (ops) => { sent.push(ops.map((o) => o.opId)); return ops.map((o): ServerResult => ({ opId: o.opId, status: 'APPLIED', duplicate: true })); });
    expect(sent[0]).toEqual(sent[1]); // the server uses the id to recognise a replay
  });

  it('holds a conflict and a refusal for the person instead of dropping them', async () => {
    const q = make();
    const a = await q.enqueue(edit, 'Pune Arena');
    const b = await q.enqueue({ kind: 'GIG_EDIT', gigId: 'g2', baseVersion: 1, patch: { title: 'x' } });
    const out = await q.drain(async () => [
      { opId: a.opId, status: 'CONFLICT', currentVersion: 2, conflicts: [{ field: 'SOUNDCHECK', label: 'Soundcheck', before: '2027-02-20T12:00:00.000Z', theirs: '2027-02-20T13:30:00.000Z', mine: '2027-02-20T12:30:00.000Z' }] },
      { opId: b.opId, status: 'REJECTED', message: 'You can no longer change that.' },
    ]);
    expect(out).toMatchObject({ synced: 0, conflicts: 1, rejected: 1 });
    expect(drainMessage(out)).toBe('1 needs your decision. 1 could not be applied.');
    const left = await q.list();
    expect(left.map((o) => o.state)).toEqual(['CONFLICT', 'REJECTED']);
    expect(await q.pendingCount()).toBe(0);
    expect(await q.attentionCount()).toBe(2);
    expect(badgeText(0, 2)).toBe('2 need you');
  });

  it('turns a choice into a new write against the version the person just saw', async () => {
    const q = make();
    const a = await q.enqueue(edit);
    await q.drain(async () => [{ opId: a.opId, status: 'CONFLICT', currentVersion: 2, conflicts: [] }]);
    await q.resolve(a.opId, 'MINE');
    const [r] = (await q.list()) as Extract<QueuedOp, { kind: 'GIG_EDIT' }>[];
    expect(r).toMatchObject({ state: 'PENDING', baseVersion: 2, resolution: 'MINE' });
    expect(r!.opId).not.toBe(a.opId);
    await q.resolve(r!.opId, 'THEIRS'); // only a conflict can be resolved
    expect((await q.list())[0]).toMatchObject({ resolution: 'MINE' });
    await q.discard(r!.opId);
    expect(await q.list()).toEqual([]);
  });

  it('does not send twice at once', async () => {
    const q = make();
    await q.enqueue(edit);
    let calls = 0;
    const slow = (ops: QueuedOp[]) => new Promise<ServerResult[]>((res) => { calls++; setTimeout(() => res(ops.map((o): ServerResult => ({ opId: o.opId, status: 'APPLIED' }))), 20); });
    const [a, b] = await Promise.all([q.drain(slow), q.drain(slow)]);
    expect(calls).toBe(1);
    expect([a.synced, b.synced].sort()).toEqual([0, 1]);
  });
});

describe('sync wording', () => {
  it('shows Before, Theirs and Mine', () => {
    const l = conflictLines({ field: 'SOUNDCHECK', label: 'Soundcheck', before: '2027-02-20T12:00:00.000Z', theirs: '2027-02-20T13:30:00.000Z', mine: null });
    expect(l.before).toContain('17:30');
    expect(l.theirs).toContain('19:00');
    expect(l.mine).toBe('not set');
    expect(conflictLines({ field: 'VENUE', label: 'Venue', before: 'A', theirs: 'B', mine: 'C' })).toEqual({ before: 'A', theirs: 'B', mine: 'C' });
  });
  it('summarises a queued write and the badge', () => {
    expect(opSummary({ ...edit, opId: 'x', queuedAt: '', state: 'PENDING', title: 'Pune Arena' })).toBe('Pune Arena: changed one detail');
    expect(opSummary({ kind: 'ACK', gigId: 'g', opId: 'x', queuedAt: '', state: 'PENDING' })).toBe('Confirmed you saw the Day Sheet');
    expect(badgeText(3, 0)).toBe('3 waiting to sync');
    expect(badgeText(1, 1)).toBe('1 waiting to sync, 1 needs you');
    expect(badgeText(0, 0)).toBeNull();
  });
});

describe('adding a gig offline', () => {
  const gig = { kind: 'GIG_CREATE' as const, gig: { workspaceId: 'w1', title: 'Hyderabad Club Night', status: 'INQUIRY' as const, eventDate: '2027-03-05' } };
  it('queues a new gig, sends it as it is, and keeps it out of the conflict flow', async () => {
    const q = make();
    const a = await q.enqueue(gig, 'Hyderabad Club Night');
    expect(toWire(a)).toEqual({ kind: 'GIG_CREATE', opId: a.opId, gig: gig.gig });
    expect(opSummary(a)).toBe('New gig: Hyderabad Club Night, 05 Mar 2027');
    await q.drain(async () => [{ opId: a.opId, status: 'REJECTED', message: 'The Free plan allows 5 gigs a month and you have added 5.' }]);
    expect((await q.list())[0]).toMatchObject({ state: 'REJECTED', message: expect.stringContaining('allows 5 gigs') });
    await q.resolve(a.opId, 'MINE'); // nothing to choose between: the refusal stays until dismissed
    expect((await q.list())[0]).toMatchObject({ state: 'REJECTED' });
    await q.discard(a.opId);
    expect(await q.list()).toEqual([]);
  });
});
