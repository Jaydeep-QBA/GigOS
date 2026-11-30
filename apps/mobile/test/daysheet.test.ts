import { describe, expect, it } from 'vitest';
import type { DaySheet, Gig } from '../src/calendar/gigs-api';
import { buildEditPatch, formFromGig } from '../src/daysheet/edit';
import { ackSummary, curfewView, describeChange, formatChangeValue, rows, subtitle, upcomingConfirmed, windowLabel } from '../src/daysheet/viewmodel';

const gig: Gig = {
  id: 'g1', workspaceId: 'w', workspaceName: 'Kaveri', workspaceType: 'BAND', title: 'Pune Arena Afterparty', category: 'OTHER', status: 'CONFIRMED', holdExpiresAt: null,
  eventDate: '2026-12-14', venueName: 'Mahalaxmi Lawns', cityIata: 'PNQ', stateCode: '27', loadInAt: '2026-12-14T10:00:00.000Z', soundcheckAt: '2026-12-14T10:45:00.000Z',
  setStartAt: '2026-12-14T15:00:00.000Z', setEndAt: '2026-12-14T16:15:00.000Z', curfewAt: '2026-12-14T16:30:00.000Z', dealStructure: null, grossFeePaise: null,
};
const sheet: DaySheet = {
  gig, viewerId: 'u-me', travel: [], canManage: false, version: 2,
  timeline: [
    { at: '2026-12-14T04:45:00.000Z', label: '6E-6142 BLR → PNQ', detail: 'PNR K8M4QP', kind: 'TRAVEL' },
    { at: '2026-12-14T10:45:00.000Z', label: 'Soundcheck', kind: 'LOGISTICS', field: 'SOUNDCHECK' },
    { at: '2026-12-14T16:30:00.000Z', label: 'Hard curfew', kind: 'CURFEW', field: 'CURFEW' },
  ],
  curfew: { curfewAt: '2026-12-14T16:30:00.000Z', setWindowMinutes: 90, wrapUpCueAt: '2026-12-14T16:00:00.000Z', overruns: false },
  changes: [],
  pending: [{ field: 'SOUNDCHECK', label: 'Soundcheck', was: '2026-12-14T11:30:00.000Z', now: '2026-12-14T10:45:00.000Z' }],
  ack: { lastAckedVersion: 0, needsAck: true },
};

describe('Day Sheet view-model (US-04.01, 04.04, 04.05)', () => {
  it('lists rows in IST and marks only the changed one, showing what it was', () => {
    const r = rows(sheet);
    expect(r.map((x) => x.time)).toEqual(['10:15', '16:15', '22:00']);
    expect(r.filter((x) => x.was).map((x) => [x.label, x.was])).toEqual([['Soundcheck', '17:00']]);
  });
  it('words a change the way it is spoken', () => {
    expect(describeChange(sheet.pending[0]!)).toBe('Soundcheck 17:00 → 16:15');
    expect(formatChangeValue('DATE', '2026-12-14')).toBe('14 Dec 2026');
    expect(formatChangeValue('STATUS', 'CANCELLED')).toBe('Cancelled');
    expect(formatChangeValue('VENUE', null)).toBe('—');
  });
  it('shows the curfew meter and a warning if the set overruns', () => {
    expect(curfewView(sheet)).toEqual({ time: '22:00 IST', window: '01h 30m', wrapUp: '21:30 IST', warning: null });
    expect(curfewView({ ...sheet, curfew: { ...sheet.curfew, overruns: true } }).warning).toMatch(/past the curfew/);
    expect(windowLabel(-15)).toBe('-00h 15m');
  });
  it('summarises who still has to acknowledge', () => {
    const crew = [{ userId: '1', name: 'Arjun', role: 'Lead', acknowledged: true }, { userId: '2', name: 'Dev', role: 'Bass', acknowledged: false }, { userId: '3', name: null, role: 'FOH', acknowledged: false }];
    expect(ackSummary(crew)).toEqual({ done: 1, total: 3, label: '1 / 3 acknowledged', waiting: ['Dev', 'Unknown'] });
  });
  it('offers upcoming confirmed gigs, soonest first, and keeps yesterday', () => {
    const g = (id: string, d: string, status: Gig['status'] = 'CONFIRMED') => ({ ...gig, id, eventDate: d, status });
    expect(upcomingConfirmed([g('a', '2026-12-20'), g('b', '2026-11-29'), g('c', '2026-11-30'), g('d', '2026-12-02', 'FIRST_HOLD'), g('e', '2026-12-05')], '2026-12-01').map((x) => x.id)).toEqual(['c', 'e', 'a']);
  });
  it('subtitle', () => expect(subtitle(gig)).toBe('14 Dec 2026 · Mahalaxmi Lawns'));
});

describe('edit-times form (US-04.05)', () => {
  it('prefills IST times from the gig', () => {
    expect(formFromGig(gig)).toMatchObject({ loadIn: '15:30', soundcheck: '16:15', setStart: '20:30', setEnd: '21:45', curfew: '22:00' });
  });
  it('sends only what changed, as IST instants', () => {
    const f = { ...formFromGig(gig), soundcheck: '15:45', dressCode: 'All black' };
    const r = buildEditPatch(gig, f);
    expect(r).toEqual({ ok: true, patch: { soundcheckAt: '2026-12-14T15:45:00+05:30', dressCode: 'All black' } });
  });
  it('sends nothing when nothing changed', () => {
    expect(buildEditPatch(gig, formFromGig(gig))).toEqual({ ok: true, patch: {} });
  });
  it('rejects bad times and phone numbers, reporting all at once', () => {
    const r = buildEditPatch(gig, { ...formFromGig(gig), soundcheck: '25:00', curfew: 'late', pocPhone: 'abc' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['curfew', 'pocPhone', 'soundcheck']);
  });
  it('does not clear a time by leaving the field empty', () => {
    expect(buildEditPatch(gig, { ...formFromGig(gig), setEnd: '' })).toEqual({ ok: true, patch: {} });
  });
});
