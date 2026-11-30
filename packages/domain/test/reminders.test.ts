import { describe, expect, it } from 'vitest';
import { planReminders, reminderMessage, reminderTiming } from '../src/index.js';

describe('reminder schedule (US-07.13 AC-1)', () => {
  it('goes out at due −2, due, +7 and +30 days', () => {
    expect(planReminders('2027-01-14', '2026-11-30')).toEqual([
      { step: 'DUE_MINUS_2', scheduledFor: '2027-01-12', past: false },
      { step: 'DUE', scheduledFor: '2027-01-14', past: false },
      { step: 'OVERDUE_7', scheduledFor: '2027-01-21', past: false },
      { step: 'OVERDUE_30', scheduledFor: '2027-02-13', past: false },
    ]);
  });
  it('an invoice issued late never schedules reminders in the past', () => {
    expect(planReminders('2027-01-14', '2027-01-14').map((p) => p.past)).toEqual([true, false, false, false]);
    expect(planReminders('2027-01-14', '2027-03-01').every((p) => p.past)).toBe(true);
  });
  it('a reminder is sent on its day or up to 2 days late, never in a burst after a long pause', () => {
    expect(reminderTiming('2027-01-14', '2027-01-13')).toBe('WAIT');
    expect(reminderTiming('2027-01-14', '2027-01-14')).toBe('SEND');
    expect(reminderTiming('2027-01-14', '2027-01-16')).toBe('SEND');
    expect(reminderTiming('2027-01-14', '2027-01-17')).toBe('MISSED');
  });
});

const ctx = { supplierName: 'The Kaveri Collective LLP', clientName: 'Percept Live', invoiceNumber: 'INV-2026-27/001', outstanding: 16_590_000, dueDate: '2027-01-14', msmeEligible: true };

describe('reminder wording (US-07.13 AC-2)', () => {
  it('before and on the due date it is a friendly Utility reminder', () => {
    const m = reminderMessage({ ...ctx, step: 'DUE_MINUS_2', today: '2027-01-12' });
    expect(m.template).toBe('payment_due_v1');
    expect(m.params).toEqual(['Percept Live', 'INV-2026-27/001', '₹1,65,900', '14 Jan 2027', 'The Kaveri Collective LLP']);
    expect(m.subject).toBe('Payment reminder: invoice INV-2026-27/001 is due on 14 Jan 2027');
    expect(reminderMessage({ ...ctx, step: 'DUE', today: '2027-01-14' }).subject).toMatch(/is due today/);
  });
  it('overdue for an MSME supplier states the law, factually, with the days overdue', () => {
    const m = reminderMessage({ ...ctx, step: 'OVERDUE_30', today: '2027-02-13' });
    expect(m.template).toBe('payment_overdue_msme_v1');
    expect(m.params[3]).toBe('30');
    expect(m.body).toMatch(/section 15 of the MSMED Act, 2006 and section 43B\(h\)/);
    expect(m.body).not.toMatch(/legal action|penalt|court/i);
  });
  it('overdue for anyone else has no statutory paragraph', () => {
    const m = reminderMessage({ ...ctx, msmeEligible: false, step: 'OVERDUE_7', today: '2027-01-21' });
    expect(m.template).toBe('payment_overdue_v1');
    expect(m.body).not.toMatch(/MSMED/);
  });
});
