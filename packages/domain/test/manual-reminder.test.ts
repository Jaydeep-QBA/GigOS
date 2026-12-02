import { describe, expect, it } from 'vitest';
import { MANUAL_REMINDER_COOLDOWN_HOURS, manualReminderStep } from '../src/index.js';

describe('send reminder now: which wording', () => {
  it('uses the before-due wording until the due date, the due wording on it, and overdue wording after', () => {
    expect(manualReminderStep('2027-01-14', '2027-01-10')).toBe('DUE_MINUS_2');
    expect(manualReminderStep('2027-01-14', '2027-01-14')).toBe('DUE');
    expect(manualReminderStep('2027-01-14', '2027-01-15')).toBe('OVERDUE_7');
    expect(manualReminderStep('2027-01-14', '2027-03-01')).toBe('OVERDUE_7');
  });
  it('allows one a day', () => expect(MANUAL_REMINDER_COOLDOWN_HOURS).toBe(24));
});
