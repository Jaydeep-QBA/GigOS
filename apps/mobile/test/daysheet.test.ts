import { describe, expect, it } from 'vitest';
import { buildDaySheet, sampleGig } from '../src/daysheet';

describe('Day Sheet view-model (US-04.01, 04.04, 04.05, 05.06)', () => {
  const sheet = buildDaySheet(sampleGig);

  it('lists the timeline chronologically in IST with the curfew last', () => {
    expect(sheet.rows.map((r) => r.time)).toEqual(['10:15 IST', '12:30 IST', '15:30 IST', '16:15 IST', '20:30 IST', '22:00 IST']);
    expect(sheet.rows.at(-1)?.kind).toBe('CURFEW');
  });
  it('flags the changed soundcheck with its previous time', () => {
    const changed = sheet.rows.filter((r) => r.changed);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ label: 'Soundcheck & line check', time: '16:15 IST', was: '17:00 IST' });
  });
  it('computes the curfew set window and wrap-up cue', () => {
    expect(sheet.curfew).toEqual({ time: '22:00 IST', setWindowMinutes: 90, wrapUpCue: '21:30 IST', setOverrunsCurfew: false });
  });
  it('warns when the set would run past curfew', () => {
    const late = buildDaySheet({ ...sampleGig, setEndAt: '2026-12-14T16:45:00.000Z' });
    expect(late.curfew.setOverrunsCurfew).toBe(true);
  });
  it('shows the baggage guardrail from the shared domain package', () => {
    expect(sheet.baggage).toMatchObject({ excessGrams: 4500, prepaidCost: 225_000, airportCost: 450_000, saving: 225_000 });
  });
  it('masks the gross fee for crew (undefined) and formats it for managers', () => {
    expect(sheet.fee).toBeUndefined();
    expect(buildDaySheet({ ...sampleGig, grossFee: 12_500_000 }).fee).toBe('₹1,25,000');
  });
});
