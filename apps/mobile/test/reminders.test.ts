import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type ReminderState } from '../src/invoicing/api';
import { reminderView } from '../src/invoicing/viewmodel';

const state = (over: Partial<ReminderState> = {}): ReminderState => ({
  enabled: true, clientPaused: false, consented: true, reachable: true,
  timeline: [
    { step: 'DUE_MINUS_2', label: '2 days before the due date', scheduledFor: '2027-01-12', status: 'SENT', channel: 'WHATSAPP', sentAt: '2027-01-12T05:00:00Z', delivery: null, note: null },
    { step: 'DUE', label: 'On the due date', scheduledFor: '2027-01-14', status: 'PENDING', channel: null, sentAt: null, delivery: null, note: null },
    { step: 'OVERDUE_7', label: '7 days overdue', scheduledFor: '2027-01-21', status: 'FAILED', channel: 'EMAIL', sentAt: null, delivery: null, note: 'Could not be delivered: mailbox full' },
    { step: 'OVERDUE_30', label: '30 days overdue', scheduledFor: '2027-02-13', status: 'CANCELLED', channel: null, sentAt: null, delivery: null, note: 'Not sent — the invoice was paid' },
  ],
  ...over,
});

describe('reminder timeline wording (US-07.13 AC-4)', () => {
  it('shows each step with its date, outcome and any reason', () => {
    const v = reminderView(state(), true);
    expect(v.banner).toBeNull();
    expect(v.rows).toEqual([
      { label: '2 days before the due date', when: '12 Jan 2027', status: 'Sent by WhatsApp', tone: 'ok', note: null, delivery: null },
      { label: 'On the due date', when: '14 Jan 2027', status: 'Scheduled', tone: 'muted', note: null, delivery: null },
      { label: '7 days overdue', when: '21 Jan 2027', status: 'Not delivered', tone: 'danger', note: 'Could not be delivered: mailbox full', delivery: null },
      { label: '30 days overdue', when: '13 Feb 2027', status: 'Cancelled', tone: 'warn', note: 'Not sent — the invoice was paid', delivery: null },
    ]);
    expect(v.invoiceSwitch).toBe('Pause reminders for this invoice');
  });
  it('explains in order of importance why nothing is going out', () => {
    expect(reminderView(state({ consented: false, reachable: false }), true).banner).toMatchObject({ action: 'ALLOW_MESSAGES' });
    expect(reminderView(state({ reachable: false }), true).banner).toMatchObject({ action: 'ADD_CONTACT', text: expect.stringMatching(/no mobile number or email/) });
    expect(reminderView(state({ clientPaused: true }), true).banner?.text).toBe('Reminders are paused for this client.');
    const off = reminderView(state({ enabled: false }), true);
    expect(off.banner?.text).toBe('Reminders are paused for this invoice.');
    expect(off.invoiceSwitch).toBe('Resume reminders for this invoice');
  });
  it('a paid invoice shows no warnings', () => {
    expect(reminderView(state({ consented: false }), false).banner).toBeNull();
  });
});

describe('reminders API client', () => {
  it('reads the timeline, switches an invoice and a client, and reads consent for client messages', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; body?: unknown }) => {
      calls.push({ url, method: init.method, body: init.body });
      const body = url.endsWith('/me/consents') ? { purposes: { CLIENT_PAYMENT_REMINDERS: { granted: true } } } : {};
      return { status: 200, headers: { get: () => null }, json: async () => body };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.reminders('i1');
    await api.setReminders('i1', false);
    await api.setClientReminders('w1', 'c1', true);
    expect(await api.reminderConsent()).toBe(true);
    await api.setReminderConsent(true);
    expect(calls).toEqual([
      { url: 'http://api/invoices/i1/reminders', method: 'GET', body: undefined },
      { url: 'http://api/invoices/i1/reminders', method: 'PUT', body: '{"enabled":false}' },
      { url: 'http://api/workspaces/w1/clients/c1/reminders', method: 'PUT', body: '{"paused":true}' },
      { url: 'http://api/me/consents', method: 'GET', body: undefined },
      { url: 'http://api/me/consents/CLIENT_PAYMENT_REMINDERS', method: 'PUT', body: '{"granted":true}' },
    ]);
  });
});
