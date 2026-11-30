import { describe, expect, it } from 'vitest';
import { assertTransition, canTransition, checkConfirmation, detectConflicts, type Commitment } from '../src/schedule.js';
import { dealPnl } from '../src/deal.js';
import { baggageAlertDue, checkBaggage } from '../src/travel.js';
import { buildUpiUri, planPaymentMethods } from '../src/upi.js';
import { rupees } from '../src/money.js';

const arjun = 'user-arjun';
const gig = (id: string, start: string, end: string, city: string, status: Commitment['status'] = 'CONFIRMED'): Commitment => ({
  id,
  personId: arjun,
  kind: 'GIG',
  status,
  start,
  end,
  city,
});

describe('hold lifecycle (US-03.03)', () => {
  it('allows the documented transitions only', () => {
    expect(canTransition('INQUIRY', 'FIRST_HOLD')).toBe(true);
    expect(canTransition('SECOND_HOLD', 'FIRST_HOLD')).toBe(true);
    expect(canTransition('FIRST_HOLD', 'SECOND_HOLD')).toBe(false);
    expect(canTransition('CANCELLED', 'CONFIRMED')).toBe(false);
    expect(() => assertTransition('COMPLETED', 'FIRST_HOLD')).toThrow();
  });
});

describe('conflicts (US-03.05 – 03.07)', () => {
  // 20 Dec 2026: Mumbai studio 11:00–17:00 IST; Bengaluru soundcheck 19:30 IST.
  const studio = gig('studio', '2026-12-20T05:30:00Z', '2026-12-20T11:30:00Z', 'BOM');
  const club = gig('club', '2026-12-20T14:00:00Z', '2026-12-20T17:00:00Z', 'BLR');

  it('flags impossible transit BOM → BLR (needs 4h30, has 2h30)', () => {
    const [c] = detectConflicts([studio, club]);
    expect(c).toMatchObject({ type: 'IMPOSSIBLE_TRANSIT', requiredMinutes: 270, gapMinutes: 150, shortfallMinutes: 120, blocking: true });
  });
  it('flags hard overlaps; holds only warn', () => {
    const a = gig('a', '2026-12-12T12:00:00Z', '2026-12-12T18:00:00Z', 'PNQ', 'FIRST_HOLD');
    const b = gig('b', '2026-12-12T10:00:00Z', '2026-12-12T15:00:00Z', 'JAI', 'SECOND_HOLD');
    const [c] = detectConflicts([a, b]);
    expect(c).toMatchObject({ type: 'HARD_OVERLAP', blocking: false });
  });
  it('ignores inquiries and cancelled gigs, and other people', () => {
    const inquiry = gig('i', '2026-12-20T05:30:00Z', '2026-12-20T11:30:00Z', 'BOM', 'INQUIRY');
    const other = { ...club, personId: 'user-meera' };
    expect(detectConflicts([inquiry, club])).toEqual([]);
    expect(detectConflicts([studio, other])).toEqual([]);
  });
  it('blocks confirming over a blackout or confirmed gig unless a reason is given', () => {
    const blackout: Commitment = { id: 'bo', personId: arjun, kind: 'BLACKOUT', start: '2026-12-30T18:30:00Z', end: '2026-12-31T18:29:00Z' };
    const nye = gig('nye', '2026-12-31T12:00:00Z', '2026-12-31T17:00:00Z', 'GOI', 'FIRST_HOLD');
    expect(checkConfirmation(nye, [blackout]).allowed).toBe(false);
    expect(checkConfirmation(nye, [blackout], 'Family agreed to move the function').allowed).toBe(true);
    expect(checkConfirmation(club, [studio]).blocking[0]?.type).toBe('IMPOSSIBLE_TRANSIT');
  });
  it('google busy blocks overlap without needing a city', () => {
    const busy: Commitment = { id: 'g', personId: arjun, kind: 'BUSY', start: '2026-12-20T15:00:00Z', end: '2026-12-20T16:00:00Z' };
    expect(detectConflicts([club, busy])[0]).toMatchObject({ type: 'HARD_OVERLAP', blocking: true });
  });
});

describe('deal P&L (US-06.01 – 06.03 reference example)', () => {
  const pune = {
    structure: 'LANDED' as const,
    grossFee: rupees(125000),
    travelStay: rupees(39000),
    baggageCab: rupees(6500),
    crewPayouts: rupees(28000),
    commissionBps: 1500,
  };
  it('commission on gross → net ₹32,750 (26.2%), travel 36.4% warns, counter-offer ₹1,30,000', () => {
    const r = dealPnl({ ...pune, commissionBase: 'GROSS_FEE' });
    expect(r).toMatchObject({ commission: rupees(18750), net: rupees(32750), marginPercent: 26.2, travelPercent: 36.4, band: 'AMBER' });
    expect(r.warning).toEqual({ travelPercent: 36.4, thresholdPercent: 35, counterOfferFee: rupees(130000) });
  });
  it('commission on net after travel → ₹11,925, net ₹39,575 (31.7%)', () => {
    const r = dealPnl({ ...pune, commissionBase: 'NET_AFTER_AGREED_EXPENSES' });
    expect(r).toMatchObject({ commission: rupees(11925), net: rupees(39575), marginPercent: 31.7 });
  });
  it('no landed-deal warning for plus-travel deals; reimbursed travel is not a cost', () => {
    const r = dealPnl({ ...pune, structure: 'PLUS_TRAVEL', commissionBase: 'GROSS_FEE', travelReimbursedByClient: rupees(39000) });
    expect(r.warning).toBeUndefined();
    expect(r.travelCost).toBe(rupees(6500));
  });
});

describe('baggage guardrail (US-05.06)', () => {
  const gear = [
    { name: 'Fender Stratocaster ATA hardcase', weightGrams: 11500 },
    { name: 'Quad Cortex pedalboard', weightGrams: 8000, lithiumOrPedalboard: true },
  ];
  it('19.5 kg vs 15 kg on IndiGo → 4.5 kg, ₹2,250 prepaid vs ₹4,500 airport', () => {
    const r = checkBaggage('6E', gear);
    expect(r).toMatchObject({ excessGrams: 4500, prepaidCost: rupees(2250), airportCost: rupees(4500), saving: rupees(2250) });
    expect(r.alerts).toEqual(['CHECKIN_EXCESS', 'LITHIUM_ITEM']);
  });
  it('no alert inside the allowance', () => {
    expect(checkBaggage('AI', [{ name: 'Acoustic', weightGrams: 14000 }]).alerts).toEqual([]);
  });
  it('alert window is the 48 hours before departure', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    expect(baggageAlertDue('2026-12-14T04:45:00Z', now)).toBe(true);
    expect(baggageAlertDue('2026-12-15T04:45:00Z', now)).toBe(false);
  });
});

describe('UPI (US-07.09)', () => {
  it('builds an amount-locked UPI link', () => {
    expect(buildUpiUri({ vpa: 'arjunmehta.music@okicici', payeeName: 'Arjun Mehta', amount: rupees(153400), note: 'INV-2026-27/048' })).toBe(
      'upi://pay?pa=arjunmehta.music%40okicici&pn=Arjun%20Mehta&am=153400.00&cu=INR&tn=INV-2026-27%2F048',
    );
  });
  it('switches to NEFT/RTGS above ₹1,00,000 and reports the gateway fee avoided', () => {
    expect(planPaymentMethods(rupees(153400))).toEqual({ primary: 'NEFT_RTGS', showQr: false, gatewayFeeAvoided: rupees(3620.24) });
    expect(planPaymentMethods(rupees(50000))).toEqual({ primary: 'UPI', showQr: true, gatewayFeeAvoided: rupees(1180) });
  });
});

import { gigWindow, holdCountdown } from '../src/schedule.js';
describe('gig window and hold countdown (US-03.01, 03.03)', () => {
  it('spans earliest call to latest end', () => {
    const w = gigWindow({ eventDate: '2026-12-14', loadInAt: '2026-12-14T10:00:00Z', soundcheckAt: '2026-12-14T10:45:00Z', setStartAt: '2026-12-14T15:00:00Z', setEndAt: '2026-12-14T16:15:00Z', curfewAt: '2026-12-14T16:30:00Z' });
    expect(w).toEqual({ start: '2026-12-14T10:00:00.000Z', end: '2026-12-14T16:30:00.000Z' });
  });
  it('assumes noon IST for four hours when no times are known, so date-only holds still clash', () => {
    const w = gigWindow({ eventDate: '2026-12-12' });
    expect(w).toEqual({ start: '2026-12-12T06:30:00.000Z', end: '2026-12-12T10:30:00.000Z' });
  });
  it('never returns an empty or inverted window', () => {
    const w = gigWindow({ eventDate: '2026-12-12', soundcheckAt: '2026-12-12T12:00:00Z', curfewAt: '2026-12-12T09:00:00Z' });
    expect(Date.parse(w.end)).toBeGreaterThan(Date.parse(w.start));
  });
  it('formats hold countdowns', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    expect(holdCountdown('2026-12-11T17:20:00Z', now)).toEqual({ expired: false, label: 'Expires in 1d 17h' });
    expect(holdCountdown('2026-12-10T05:05:00Z', now)).toEqual({ expired: false, label: 'Expires in 5h 05m' });
    expect(holdCountdown('2026-12-09T23:00:00Z', now)).toEqual({ expired: true, label: 'Expired' });
  });
});

import { bucketExpenses, expenseBucket, isReimbursable } from '../src/deal.js';
describe('expenses into the P&L (FR-04.4, FR-05.1)', () => {
  const exp = [
    { category: 'FLIGHT' as const, classification: 'LANDED_COST' as const, amount: rupees(39000) },
    { category: 'EXCESS_BAGGAGE' as const, classification: 'LANDED_COST' as const, amount: rupees(2250) },
    { category: 'CAB_TOLL' as const, classification: 'LANDED_COST' as const, amount: rupees(4250) },
    { category: 'MEALS' as const, classification: 'LANDED_COST' as const, amount: rupees(1000) },
  ];
  it('puts categories in the right bucket', () => {
    expect(expenseBucket('HOTEL')).toBe('TRAVEL_STAY');
    expect(expenseBucket('CAB_TOLL')).toBe('BAGGAGE_CAB');
    expect(expenseBucket('BACKLINE')).toBe('OTHER');
    expect(isReimbursable('PURE_AGENT_RULE33')).toBe(true);
    expect(isReimbursable('LANDED_COST')).toBe(false);
  });
  it('a landed deal bears every expense; the reference example still gives ₹32,750', () => {
    const b = bucketExpenses(exp.slice(0, 3), 'LANDED');
    expect(b).toEqual({ travelStay: rupees(39000), baggageCab: rupees(6500), other: 0, reimbursedByClient: 0 });
    const r = dealPnl({ structure: 'LANDED', grossFee: rupees(125000), travelStay: b.travelStay, baggageCab: b.baggageCab, otherCosts: b.other, crewPayouts: rupees(28000), commissionBps: 1500, commissionBase: 'GROSS_FEE' });
    expect(r.net).toBe(rupees(32750));
  });
  it('other costs reduce the margin', () => {
    const b = bucketExpenses(exp, 'LANDED');
    const r = dealPnl({ structure: 'LANDED', grossFee: rupees(125000), travelStay: b.travelStay, baggageCab: b.baggageCab, otherCosts: b.other, crewPayouts: rupees(28000), commissionBps: 1500, commissionBase: 'GROSS_FEE' });
    expect(r.net).toBe(rupees(31750));
  });
  it('on a plus-travel deal, expenses billed to the client are passed through, but the artist’s own costs still count', () => {
    const mixed = [{ ...exp[0]!, classification: 'PURE_AGENT_RULE33' as const }, { ...exp[1]!, classification: 'INCIDENTAL_TAXABLE' as const }, exp[3]!];
    expect(bucketExpenses(mixed, 'PLUS_TRAVEL')).toEqual({ travelStay: 0, baggageCab: 0, other: rupees(1000), reimbursedByClient: rupees(41250) });
  });
});
