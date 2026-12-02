import { addDays, daysBetween, formatDateIN } from './dates.js';
import { formatINR } from './money.js';
import type { Paise } from './money.js';

/**
 * Payment reminders (US-07.13). Four follow-ups go to the client: two days before the due date, on it, and 7 and 30
 * days after. The wording is factual and non-threatening; overdue messages for an MSME supplier also state the
 * statutory position (MSMED Act s.15, Income-tax Act s.43B(h)) without any demand for more than is owed.
 */
export type ReminderStep = 'DUE_MINUS_2' | 'DUE' | 'OVERDUE_7' | 'OVERDUE_30';

export const REMINDER_STEPS: readonly { step: ReminderStep; offsetDays: number }[] = [
  { step: 'DUE_MINUS_2', offsetDays: -2 },
  { step: 'DUE', offsetDays: 0 },
  { step: 'OVERDUE_7', offsetDays: 7 },
  { step: 'OVERDUE_30', offsetDays: 30 },
];

/** A reminder older than this is not sent late — a paused invoice that is resumed must not release a burst of old messages. */
export const REMINDER_GRACE_DAYS = 2;

export interface PlannedReminder {
  step: ReminderStep;
  scheduledFor: string;
  /** Already in the past when the invoice was planned (issued late, or backdated): never sent. */
  past: boolean;
}

export function planReminders(dueDate: string, today: string): PlannedReminder[] {
  return REMINDER_STEPS.map(({ step, offsetDays }) => {
    const scheduledFor = addDays(dueDate, offsetDays);
    return { step, scheduledFor, past: scheduledFor < today };
  });
}

export type ReminderDecision = 'SEND' | 'WAIT' | 'MISSED';

/** Whether a pending reminder is due now, not yet, or too late to be worth sending. */
export function reminderTiming(scheduledFor: string, today: string): ReminderDecision {
  if (scheduledFor > today) return 'WAIT';
  return daysBetween(scheduledFor, today) > REMINDER_GRACE_DAYS ? 'MISSED' : 'SEND';
}

export type ReminderTemplate = 'payment_due_v1' | 'payment_overdue_v1' | 'payment_overdue_msme_v1';

export interface ReminderContext {
  step: ReminderStep;
  supplierName: string;
  clientName: string;
  invoiceNumber: string;
  outstanding: Paise;
  dueDate: string;
  today: string;
  msmeEligible: boolean;
}

export interface ReminderMessage {
  /** Pre-approved WhatsApp Utility template and its variables, in order. */
  template: ReminderTemplate;
  params: string[];
  subject: string;
  body: string;
}

export function reminderMessage(c: ReminderContext): ReminderMessage {
  const amount = formatINR(c.outstanding);
  const due = formatDateIN(c.dueDate);
  const overdueDays = Math.max(0, daysBetween(c.dueDate, c.today));
  const greeting = `Hello ${c.clientName},`;
  if (c.step === 'DUE_MINUS_2' || c.step === 'DUE') {
    const when = c.step === 'DUE' ? 'is due today' : `is due on ${due}`;
    return {
      template: 'payment_due_v1',
      params: [c.clientName, c.invoiceNumber, amount, due, c.supplierName],
      subject: `Payment reminder: invoice ${c.invoiceNumber} ${when}`,
      body: `${greeting}\n\nThis is a reminder that invoice ${c.invoiceNumber} from ${c.supplierName} for ${amount} ${when}.\n\nIf you have already paid, please ignore this message and thank you.\n\n${c.supplierName}`,
    };
  }
  const msme = c.msmeEligible;
  return {
    template: msme ? 'payment_overdue_msme_v1' : 'payment_overdue_v1',
    params: [c.clientName, c.invoiceNumber, amount, String(overdueDays), c.supplierName],
    subject: `Invoice ${c.invoiceNumber} is ${overdueDays} days past its due date`,
    body:
      `${greeting}\n\nInvoice ${c.invoiceNumber} from ${c.supplierName} for ${amount} was due on ${due} and is now ${overdueDays} days overdue.` +
      (msme
        ? `\n\nFor your records: ${c.supplierName} is registered under Udyam as a micro or small enterprise. Payment to such suppliers is governed by section 15 of the MSMED Act, 2006 and section 43B(h) of the Income-tax Act, 1961.`
        : '') +
      `\n\nIf you have already paid, please share the payment reference so we can match it. Thank you.\n\n${c.supplierName}`,
  };
}

/** What the invoice's reminder timeline says about a step, in plain words. */
export const STEP_WORDS: Record<ReminderStep, string> = {
  DUE_MINUS_2: '2 days before the due date',
  DUE: 'On the due date',
  OVERDUE_7: '7 days overdue',
  OVERDUE_30: '30 days overdue',
};

/** "Send reminder now" has no schedule, so pick the wording that fits today: upcoming, due today, or overdue. */
export function manualReminderStep(dueDate: string, today: string): ReminderStep {
  if (today < dueDate) return 'DUE_MINUS_2';
  return today === dueDate ? 'DUE' : 'OVERDUE_7';
}

/** One manual reminder per invoice in this many hours, so a double tap or a nervous afternoon does not nag the client. */
export const MANUAL_REMINDER_COOLDOWN_HOURS = 24;
