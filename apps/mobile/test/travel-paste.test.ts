import { describe, expect, it } from 'vitest';
import { canAdd, detailLines, headline, toPayload, whyNot, type ProposedLeg } from '../src/travel/paste';

const flight: ProposedLeg = { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '2145', pnr: 'QX7K2M', originIata: 'DEL', destIata: 'BOM', depAt: '2027-02-20T09:05:00.000Z', arrAt: '2027-02-20T11:20:00.000Z', missing: [], assumed: [] };

describe('pasted booking confirmations', () => {
  it('shows a flight the way a musician reads it, in IST', () => {
    expect(headline(flight)).toBe('6E 2145  DEL → BOM');
    expect(detailLines(flight)).toEqual(['Departs: 20 Feb 2027 14:35 IST', 'Arrives: 20 Feb 2027 16:50 IST', 'Booking reference: QX7K2M']);
    expect(canAdd(flight)).toBe(true);
    expect(whyNot(flight)).toBeNull();
  });

  it('sends only what the reader found', () => {
    expect(toPayload(flight)).toEqual({ mode: 'FLIGHT', carrierCode: '6E', flightNumber: '2145', pnr: 'QX7K2M', originIata: 'DEL', destIata: 'BOM', depAt: flight.depAt, arrAt: flight.arrAt });
  });

  it('will not add a flight with no route or time, and says what is missing', () => {
    const l: ProposedLeg = { mode: 'FLIGHT', carrierCode: '6E', flightNumber: '2145', missing: ['departure airport', 'departure time'], assumed: [] };
    expect(canAdd(l)).toBe(false);
    expect(whyNot(l)).toBe('Could not find: departure airport, departure time. Use the form below to add it by hand.');
  });

  it('flags a standard hotel time so it gets checked', () => {
    const h: ProposedLeg = { mode: 'HOTEL', hotelName: 'Taj Lands End', depAt: '2027-02-20T08:30:00.000Z', arrAt: '2027-02-22T05:30:00.000Z', missing: [], assumed: ['check-in time 14:00'] };
    expect(canAdd(h)).toBe(true);
    expect(headline(h)).toBe('Taj Lands End');
    expect(detailLines(h)).toContain('We used a standard check-in time 14:00. Check it.');
  });
});

import { flightStatusLine } from '../src/travel/status';

describe('flight status line', () => {
  const s = (state: string, delayMinutes = 0, extra = {}) => ({ state, delayMinutes, checkedAt: '2027-02-20T05:00:00.000Z', ...extra });
  it('says what matters in a few words', () => {
    expect(flightStatusLine(null)).toBeNull();
    expect(flightStatusLine(s('SCHEDULED', 5))).toBe('On time');
    expect(flightStatusLine(s('DELAYED', 45, { estDepAt: '2027-02-20T09:50:00.000Z' }))).toBe('Delayed 45 min, now 15:20 IST');
    expect(flightStatusLine(s('CANCELLED'))).toMatch(/^Cancelled/);
    expect(flightStatusLine(s('DEPARTED', 0, { estArrAt: '2027-02-20T12:05:00.000Z' }))).toBe('In the air. Arrives about 17:35 IST');
    expect(flightStatusLine(s('LANDED'))).toBe('Landed');
  });
});
