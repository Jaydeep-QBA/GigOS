import { describe, expect, it } from 'vitest';
import { inputListText, parseInputList, parseRequirements } from '../src/advance/form';
import type { Advance, GigRider, InboxItem } from '../src/advance/types';
import { advanceLines, inboxRow, riderSummary } from '../src/advance/viewmodel';

describe('input list entry', () => {
  it('numbers channels by line and keeps source, mic and stand', () => {
    const p = parseInputList('Kick | Beta 52 | Short boom\n\nVocals | SM58\nBass DI');
    expect(p.error).toBeNull();
    expect(p.list).toEqual([
      { channel: 1, source: 'Kick', mic: 'Beta 52', stand: 'Short boom' },
      { channel: 2, source: 'Vocals', mic: 'SM58', stand: '' },
      { channel: 3, source: 'Bass DI', mic: '', stand: '' },
    ]);
    expect(inputListText(p.list)).toBe('Kick | Beta 52 | Short boom\nVocals | SM58\nBass DI');
    expect(parseInputList(' | SM58').error).toContain('Line 1');
    expect(parseRequirements('  A\n\n B ')).toEqual(['A', 'B']);
  });
});

describe('advance wording', () => {
  const adv = (o: Partial<Advance> = {}): Advance => ({
    advanceId: 'a', gigId: 'g', status: 'OPEN', expired: false, expiresAt: '2027-02-22T18:29:59.000Z', confirmedAt: null, promoterName: null, contactPhoneHint: '•••• 1234',
    rider: { label: 'v2.4', version: 1 }, marks: [{ itemIndex: 0, text: 'Drum riser', mark: 'GAP', comment: 'Only 6ft' }, { itemIndex: 1, text: 'Monitors', mark: 'VENUE', comment: null }],
    times: [{ field: 'LOAD_IN', label: 'Load-in', current: '2027-02-20T10:00:00.000Z', proposed: '2027-02-20T09:00:00.000Z' }], uploads: [{ artifactId: 'x', kind: 'FLIGHT', name: 't.pdf', approvalStatus: 'PENDING_REVIEW' }], addendumSha256: null, ...o,
  });
  it('shows progress, proposed times, files waiting and gaps', () => {
    const v = advanceLines(adv(), 3);
    expect(v.status).toContain('Link open until');
    expect(v.lines[0]).toBe('Rider v2.4: 2 of 3 answered, 1 provided by the venue');
    expect(v.lines[1]).toContain('Load-in: promoter says');
    expect(v.lines[2]).toBe('1 file sent, waiting in your review inbox');
    expect(v.warn).toEqual(['Gap: Drum riser (Only 6ft)']);
  });
  it('says when a link is locked, expired or cancelled', () => {
    expect(advanceLines(adv({ status: 'CONFIRMED', promoterName: 'Asha', confirmedAt: '2027-02-10T05:00:00.000Z' }), 2).status).toContain('Locked by Asha');
    expect(advanceLines(adv({ expired: true }), 2).status).toBe('Link expired');
    expect(advanceLines(adv({ status: 'REVOKED' }), 2).status).toBe('Link cancelled');
  });
  it('describes the rider on a gig and a waiting file', () => {
    const r: GigRider = { versionId: 'v', riderId: 'r', riderName: 'Tech Rider', version: 2, label: 'v2.5', inputList: [{ channel: 1, source: 'Kick', mic: '', stand: '' }], requirements: ['DI box'], notes: null, hasPdf: true, hasPlot: false, pdfSha256: null, plotSha256: null, createdAt: '', source: 'GIG' };
    expect(riderSummary(r)).toEqual(['Tech Rider, version 2 (v2.5), chosen for this gig', '1 thing the venue provides', '1 input channel']);
    const i: InboxItem = { artifactId: 'a', gigId: 'g', gigTitle: 'Pune show', channel: 'MAGIC_LINK', kind: 'Promoter upload: FLIGHT', name: 'ticket.pdf', contentType: 'application/pdf', sizeBytes: 20480, sha256: 'x', receivedAt: '2027-02-10T05:00:00.000Z', approvalStatus: 'PENDING_REVIEW' };
    expect(inboxRow(i)).toMatchObject({ title: 'ticket.pdf' });
    expect(inboxRow(i).sub).toContain('20 KB');
  });
});
