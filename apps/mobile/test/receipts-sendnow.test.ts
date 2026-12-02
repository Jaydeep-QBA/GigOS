import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type Delivery, type ReminderState, type SendNowState } from '../src/invoicing/api';
import { deliveryWords, reminderView, sendNowView } from '../src/invoicing/viewmodel';

const d = (status: Delivery['status']): Delivery => ({ status, deliveredAt: null, readAt: null, failure: null, fallback: null });

describe('delivery receipts wording', () => {
  it('says what the phone company told us, in plain words', () => {
    expect(deliveryWords(null)).toBeNull();
    expect(deliveryWords(d('SENT'))).toBe('Waiting for delivery');
    expect(deliveryWords(d('DELIVERED'))).toBe('Delivered');
    expect(deliveryWords(d('READ'))).toBe('Read');
    expect(deliveryWords(d('FAILED'))).toBe('Not delivered to their phone');
  });
  it('shows the receipt and the manual reminder on the timeline', () => {
    const r: ReminderState = {
      enabled: true, clientPaused: false, consented: true, reachable: true,
      timeline: [
        { step: 'DUE', label: 'On the due date', scheduledFor: '2027-01-14', status: 'SENT', channel: 'WHATSAPP', sentAt: '2027-01-14T05:00:00Z', delivery: d('READ'), note: null },
        { step: 'MANUAL', label: 'Sent by you', scheduledFor: '2027-01-25', status: 'SENT', channel: 'EMAIL', sentAt: '2027-01-26T05:00:00Z', delivery: null, note: null },
      ],
    };
    const rows = reminderView(r, true).rows;
    expect(rows[0]).toMatchObject({ status: 'Sent by WhatsApp', delivery: 'Read' });
    expect(rows[1]).toMatchObject({ label: 'Sent by you', when: '26 Jan 2027', status: 'Sent by email', delivery: null });
  });
});

describe('send reminder now', () => {
  const ok: SendNowState = { available: true, reason: null, preview: { channel: 'WHATSAPP', to: '+919820001234', text: 'Hello, payment is due today.', subject: null }, lastManualAt: null };
  it('asks for confirmation showing who gets what, or explains why not', () => {
    expect(sendNowView(ok)).toMatchObject({ canSend: true, reason: null, confirm: { heading: 'This goes to +919820001234 by WhatsApp', text: 'Hello, payment is due today.', button: 'Send now' } });
    const no = sendNowView({ available: false, reason: 'You sent a reminder just now.', preview: null, lastManualAt: '2027-01-25T05:00:00.000Z' });
    expect(no).toMatchObject({ canSend: false, reason: 'You sent a reminder just now.', confirm: null });
  });
  it('calls the preview and then the confirmed send', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; body?: unknown }) => {
      calls.push({ url, method: init.method, body: init.body });
      return { status: 200, headers: { get: () => null }, json: async () => (init.method === 'POST' ? { channel: 'WHATSAPP' } : ok) };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    expect((await api.sendNowState('i1')).available).toBe(true);
    expect(await api.sendNow('i1')).toEqual({ channel: 'WHATSAPP' });
    await api.gatewayEvents('w1');
    expect(calls).toEqual([
      { url: 'http://api/invoices/i1/reminders/send-now', method: 'GET', body: undefined },
      { url: 'http://api/invoices/i1/reminders/send-now', method: 'POST', body: '{"confirm":true}' },
      { url: 'http://api/workspaces/w1/gateway-events', method: 'GET', body: undefined },
    ]);
  });
});
