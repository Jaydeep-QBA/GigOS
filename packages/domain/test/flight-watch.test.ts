import { describe, expect, it } from 'vitest';
import { assessFlight, type Alerted, type WatchedLeg } from '../src/flight-watch.js';

const leg: WatchedLeg = { carrierCode: '6E', flightNumber: '2145', originIata: 'DEL', destIata: 'BOM', depAt: '2027-02-20T09:05:00.000Z', arrAt: '2027-02-20T11:20:00.000Z' }; // 14:35 -> 16:50 IST
const at = (iso: string) => iso;

describe('flight delay alerts (US-05.09)', () => {
  it('stays quiet for a small delay', () => {
    const a = assessFlight(leg, { state: 'SCHEDULED', estDepAt: at('2027-02-20T09:15:00.000Z') }, null);
    expect(a.alert).toBeNull();
    expect(a.delayMinutes).toBe(10);
  });

  it('tells people once for a real delay, in IST, with the old and new time', () => {
    const a = assessFlight(leg, { state: 'DELAYED', estDepAt: at('2027-02-20T09:50:00.000Z'), estArrAt: at('2027-02-20T12:05:00.000Z') }, null);
    expect(a.alert).toMatchObject({ kind: 'DELAYED', title: 'Flight delayed 45 min: 6E 2145 DEL → BOM' });
    expect(a.alert!.body).toBe('6E 2145 DEL → BOM is delayed 45 min. New departure 15:20 IST (was 14:35 IST).');
    expect(a.alerted).toEqual({ state: 'DELAYED', delayMinutes: 45 });
  });

  it('does not repeat itself, but speaks again when it gets 15 minutes worse', () => {
    const last: Alerted = { state: 'DELAYED', delayMinutes: 45 };
    expect(assessFlight(leg, { state: 'DELAYED', estDepAt: at('2027-02-20T09:55:00.000Z') }, last).alert).toBeNull(); // 50 min
    const worse = assessFlight(leg, { state: 'DELAYED', estDepAt: at('2027-02-20T10:15:00.000Z') }, last); // 70 min
    expect(worse.alert?.title).toBe('Flight delayed 1 h 10 min: 6E 2145 DEL → BOM');
    expect(worse.alerted.delayMinutes).toBe(70);
  });

  it('warns when the landing is too close to the first call', () => {
    const call = '2027-02-20T12:30:00.000Z'; // 18:00 IST
    const a = assessFlight(leg, { state: 'DELAYED', estDepAt: at('2027-02-20T10:05:00.000Z'), estArrAt: at('2027-02-20T12:20:00.000Z') }, null, call);
    expect(a.alert!.tight).toBe(true);
    expect(a.alert!.body).toContain('You land about 17:50 IST and the first call is 18:00 IST');
    const fine = assessFlight(leg, { state: 'DELAYED', estDepAt: at('2027-02-20T09:50:00.000Z'), estArrAt: at('2027-02-20T12:05:00.000Z') }, null, '2027-02-20T16:00:00.000Z');
    expect(fine.alert!.tight).toBe(false);
  });

  it('flags a cancellation once, and a diversion once', () => {
    const c = assessFlight(leg, { state: 'CANCELLED' }, null);
    expect(c.alert).toMatchObject({ kind: 'CANCELLED', tight: true });
    expect(assessFlight(leg, { state: 'CANCELLED' }, c.alerted).alert).toBeNull();
    const d = assessFlight(leg, { state: 'DIVERTED' }, null);
    expect(d.alert?.kind).toBe('DIVERTED');
    expect(assessFlight(leg, { state: 'DIVERTED' }, d.alerted).alert).toBeNull();
  });

  it('says so when a late flight is back on time', () => {
    const r = assessFlight(leg, { state: 'SCHEDULED', estDepAt: leg.depAt }, { state: 'DELAYED', delayMinutes: 45 });
    expect(r.alert).toMatchObject({ kind: 'RECOVERED', title: 'Flight back on time: 6E 2145 DEL → BOM' });
    expect(r.alerted.state).toBe('SCHEDULED');
    expect(assessFlight(leg, { state: 'SCHEDULED', estDepAt: leg.depAt }, r.alerted).alert).toBeNull();
  });

  it('says nothing once the flight has left or landed', () => {
    expect(assessFlight(leg, { state: 'LANDED', estDepAt: at('2027-02-20T10:00:00.000Z') }, null).alert).toBeNull();
    expect(assessFlight(leg, { state: 'DEPARTED', estDepAt: at('2027-02-20T10:00:00.000Z') }, null).alert).toBeNull();
  });
});
