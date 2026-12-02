import { describe, expect, it } from 'vitest';
import { buildContract, cancellationFee, CONTRACT_TEMPLATE_VERSION, DEFAULT_CLAUSES, validateClauses, type ContractFacts } from '../src/contract.js';

const facts: ContractFacts = {
  kind: 'PERFORMANCE', artist: { name: 'The Kaveri Collective' }, client: { name: 'Percept Live', contact: 'Asha Menon' },
  gig: { title: 'Pune Arena Afterparty', eventDate: '2026-12-14', venue: 'Pune Arena', curfew: '11:00 pm' }, feePaise: 12_500_000, feeIncludesTravel: false,
};

describe('contract clauses', () => {
  it('accepts the defaults', () => {
    expect(validateClauses(DEFAULT_CLAUSES)).toEqual([]);
  });
  it('rejects values that make no sense, in plain words', () => {
    expect(validateClauses({ ...DEFAULT_CLAUSES, advancePercent: 120 })).toContain('The advance must be between 0% and 100%');
    expect(validateClauses({ ...DEFAULT_CLAUSES, cancellation: [{ minDaysBefore: 30, feePercent: 50 }, { minDaysBefore: 0, feePercent: 20 }] })).toContain('A later cancellation can never cost less than an earlier one');
    expect(validateClauses({ ...DEFAULT_CLAUSES, cancellation: [{ minDaysBefore: 7, feePercent: 10 }, { minDaysBefore: 30, feePercent: 50 }, { minDaysBefore: 0, feePercent: 100 }] })).toContain('Cancellation steps must go from the most days before the event down to the last day');
    expect(validateClauses({ ...DEFAULT_CLAUSES, cancellation: [{ minDaysBefore: 30, feePercent: 10 }, { minDaysBefore: 7, feePercent: 50 }] })).toContain('The last cancellation step must cover the days right before the event (0 days)');
    expect(validateClauses({ ...DEFAULT_CLAUSES, cancellation: [{ minDaysBefore: 0, feePercent: 100 }] })).toContain('Give between 2 and 6 cancellation steps');
  });
});

describe('cancellation schedule', () => {
  it('picks the tier by days before the event', () => {
    const fee = 12_500_000;
    expect(cancellationFee(DEFAULT_CLAUSES, 90, fee)).toEqual({ percent: 10, amount: 1_250_000 });
    expect(cancellationFee(DEFAULT_CLAUSES, 60, fee).percent).toBe(10);
    expect(cancellationFee(DEFAULT_CLAUSES, 59, fee).percent).toBe(25);
    expect(cancellationFee(DEFAULT_CLAUSES, 30, fee).percent).toBe(25);
    expect(cancellationFee(DEFAULT_CLAUSES, 29, fee).percent).toBe(50);
    expect(cancellationFee(DEFAULT_CLAUSES, 7, fee).percent).toBe(50);
    expect(cancellationFee(DEFAULT_CLAUSES, 6, fee)).toEqual({ percent: 100, amount: fee });
    expect(cancellationFee(DEFAULT_CLAUSES, 0, fee).percent).toBe(100);
  });
});

describe('contract text', () => {
  const doc = buildContract(facts, DEFAULT_CLAUSES);
  const all = [...doc.intro, ...doc.sections.flatMap((s) => [s.heading, ...s.paragraphs])].join('\n');
  it('fills the parties, event and money from the gig', () => {
    expect(all).toContain('The Kaveri Collective (the Artist) and Percept Live, represented by Asha Menon (the Client), under the Indian Contract Act, 1872');
    expect(all).toContain('"Pune Arena Afterparty" on 14 Dec 2026 at Pune Arena');
    expect(all).toContain('50% (₹62,500) is payable as an advance');
    expect(all).toContain('The balance of ₹62,500 is payable on the day of the event');
    expect(all).toContain('plus travel and stay');
    expect(all).toContain('The venue curfew is 11:00 pm');
  });
  it('spells out each cancellation step with the amount', () => {
    expect(all).toContain('60 or more days before the event: 10% of the fee (₹12,500).');
    expect(all).toContain('30 to 59 days before the event: 25% of the fee (₹31,250).');
    expect(all).toContain('7 to 29 days before the event: 50% of the fee (₹62,500).');
    expect(all).toContain('Fewer than 7 days before the event: 100% of the fee (₹1,25,000).');
  });
  it('always carries the AI-voice restriction and says it is a draft until a lawyer has vetted it', () => {
    expect(all).toMatch(/artificial-intelligence or voice-cloning/);
    expect(doc.vetted).toBe(false);
    expect(doc.footer).toContain(CONTRACT_TEMPLATE_VERSION);
    expect(doc.footer).toMatch(/not yet reviewed by a lawyer/);
  });
  it('follows the chosen values and leaves out clauses that are switched off, renumbering the rest', () => {
    const d = buildContract({ ...facts, kind: 'STUDIO_SESSION', feeIncludesTravel: true }, { ...DEFAULT_CLAUSES, advancePercent: 25, balanceDueDays: 15, forceMajeure: false, safeVenue: false, subPolicy: 'NOT_ALLOWED', recordingForPromotion: true });
    const t = [...d.sections.flatMap((s) => [s.heading, ...s.paragraphs])].join('\n');
    expect(d.title).toBe('Session musician engagement agreement');
    expect(t).toContain('25% (₹31,250) is payable as an advance');
    expect(t).toContain('within 15 days after the event');
    expect(t).toContain(', including travel and stay');
    expect(t).not.toContain('Force majeure');
    expect(t).not.toContain('Safe venue');
    expect(t).toContain('5. Replacement musician');
    expect(t).toContain('6. Recording and use of voice');
    expect(t).toContain('The Artist will perform in person');
    expect(t).toContain('only to promote this event');
  });
});
