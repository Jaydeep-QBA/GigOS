import { describe, expect, it } from 'vitest';
import { buildTimeline, changedFields, curfewMeter, pendingChanges } from '../src/daysheet.js';

const pune = {
  venueName: 'Mahalaxmi Lawns, Pune',
  loadInAt: '2026-12-14T10:00:00Z',
  soundcheckAt: '2026-12-14T10:45:00Z',
  setStartAt: '2026-12-14T15:00:00Z',
  setEndAt: '2026-12-14T16:15:00Z',
  curfewAt: '2026-12-14T16:30:00Z',
};

describe('Day Sheet timeline (US-04.01)', () => {
  it('merges travel legs and show times in chronological order, curfew last', () => {
    const t = buildTimeline(pune, [
      { mode: 'FLIGHT', depAt: '2026-12-14T04:45:00Z', carrierCode: '6E', flightNumber: '6142', originIata: 'BLR', destIata: 'PNQ', pnr: 'K8M4QP' },
      { mode: 'HOTEL', depAt: '2026-12-14T07:30:00Z', arrAt: '2026-12-15T06:30:00Z', hotelName: 'Hyatt Regency Pune', confirmationNo: 'HR99201' },
    ]);
    expect(t.map((e) => e.label)).toEqual(['6E-6142 BLR → PNQ', 'Hotel check-in — Hyatt Regency Pune', 'Load-in', 'Soundcheck', 'Set start', 'Set end', 'Hard curfew', 'Hotel check-out']);
    expect(t[0]).toMatchObject({ detail: 'PNR K8M4QP', kind: 'TRAVEL' });
    expect(t.find((e) => e.label === 'Soundcheck')!.field).toBe('SOUNDCHECK');
  });
  it('only lists what is known', () => {
    expect(buildTimeline({ curfewAt: pune.curfewAt })).toHaveLength(1);
    expect(buildTimeline({})).toEqual([]);
  });
});

describe('curfew meter (US-04.04)', () => {
  it('90-minute window and a wrap-up cue 15 minutes before the set ends', () => {
    expect(curfewMeter(pune)).toEqual({ curfewAt: pune.curfewAt, setWindowMinutes: 90, wrapUpCueAt: '2026-12-14T16:00:00.000Z', overruns: false });
  });
  it('flags a set that runs past curfew', () => {
    expect(curfewMeter({ ...pune, setEndAt: '2026-12-14T16:45:00Z' }).overruns).toBe(true);
  });
  it('copes with missing times', () => {
    expect(curfewMeter({})).toEqual({ curfewAt: null, setWindowMinutes: null, wrapUpCueAt: null, overruns: false });
  });
});

describe('pending changes (US-04.05)', () => {
  const ch = [
    { version: 2, field: 'SOUNDCHECK', oldValue: '17:00', newValue: '16:15' },
    { version: 3, field: 'SOUNDCHECK', oldValue: '16:15', newValue: '15:45' },
    { version: 3, field: 'CURFEW', oldValue: '22:00', newValue: '22:30' },
  ];
  it('only changes after the last acknowledged version are pending', () => {
    expect(pendingChanges(ch, 0)).toHaveLength(3);
    expect(pendingChanges(ch, 2)).toHaveLength(2);
    expect(pendingChanges(ch, 3)).toEqual([]);
  });
  it('shows what the viewer last knew, once per field, even after several edits', () => {
    expect(changedFields(ch)).toEqual(new Map([['SOUNDCHECK', { was: '17:00' }], ['CURFEW', { was: '22:00' }]]));
  });
});
