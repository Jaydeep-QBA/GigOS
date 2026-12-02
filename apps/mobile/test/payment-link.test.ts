import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type PaymentLinkState } from '../src/invoicing/api';
import { gatewayEventsView, paymentLinkView } from '../src/invoicing/viewmodel';

const live: PaymentLinkState = { available: true, reason: null, link: { url: 'https://rzp.io/i/a', amountPaise: 14_750_000, expiresAt: '2027-01-14T05:00:00.000Z', status: 'ACTIVE', stale: false }, fee: null, shareText: 'Pay here https://rzp.io/i/a' };

describe('payment link wording', () => {
  it('offers to make a link when there is none', () => {
    expect(paymentLinkView({ available: true, reason: null, link: null, fee: null, shareText: null })).toEqual({ action: { kind: 'CREATE', title: 'Get payment link' }, line: null, canCancel: false, feeLine: null });
  });
  it('offers to share a live link, with its amount and last day, and to cancel it', () => {
    expect(paymentLinkView(live)).toEqual({ action: { kind: 'SHARE', title: 'Share payment link' }, line: 'Pay-online link for ₹1,47,500, works until 14 Jan 2027.', canCancel: true, feeLine: null });
  });
  it('asks for a new link when the old one is out of date, expired or cancelled', () => {
    expect(paymentLinkView({ ...live, link: { ...live.link!, stale: true }, fee: null, shareText: null })).toMatchObject({ action: { kind: 'CREATE' }, line: expect.stringMatching(/amount owed has changed/), canCancel: true, feeLine: null });
    expect(paymentLinkView({ ...live, link: { ...live.link!, status: 'EXPIRED' }, fee: null, shareText: null })).toMatchObject({ action: { kind: 'CREATE' }, line: 'The old payment link has expired.', canCancel: false, feeLine: null });
    expect(paymentLinkView({ ...live, link: { ...live.link!, status: 'CANCELLED' }, fee: null, shareText: null }).line).toBe('The last payment link was cancelled.');
  });
  it('shows nothing to do once paid or when online payment is off', () => {
    expect(paymentLinkView({ available: false, reason: 'Nothing is owed on this invoice', link: { ...live.link!, status: 'PAID' }, fee: null, shareText: null })).toEqual({ action: null, line: 'Paid online.', canCancel: false, feeLine: null });
    expect(paymentLinkView({ available: false, reason: 'Online payment is not set up on this server yet', link: null, fee: null, shareText: null })).toEqual({ action: null, line: null, canCancel: false, feeLine: null });
  });
});

describe('payment link API client', () => {
  it('reads, makes and cancels the link', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init: { method?: string; body?: unknown }) => {
      calls.push({ url, method: init.method, body: init.body });
      return { status: 200, headers: { get: () => null }, json: async () => live };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.paymentLink('i1');
    await api.createPaymentLink('i1');
    await api.cancelPaymentLink('i1');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET http://api/invoices/i1/payment-link', 'POST http://api/invoices/i1/payment-link', 'POST http://api/invoices/i1/payment-link/cancel']);
  });
});

describe('fee preview and online payments to check', () => {
  it('tells the artist what the gateway would take and that a direct transfer is free', () => {
    const v = paymentLinkView({ available: true, reason: null, link: null, shareText: null, fee: { percent: '2.36', feePaise: 348_100, youReceivePaise: 14_401_900, note: 'A direct UPI or bank transfer costs nothing.' } });
    expect(v.feeLine).toBe('The gateway takes about ₹3,481 (2.36%), so you receive ₹1,44,019. A direct UPI or bank transfer costs nothing.');
  });
  it('explains in plain words what to do with each payment that could not be matched', () => {
    const e = (reason: string | null, status = 'REJECTED') => ({ id: reason ?? 'x', paymentId: 'pay_1', invoiceId: null, amountPaise: 5_000_000, status, reason, at: '2027-01-20T06:00:00.000Z' });
    const v = gatewayEventsView([e('MORE_THAN_OUTSTANDING'), e('NO_INVOICE_IN_NOTES', 'IGNORED'), e('STATUS_AUTHORIZED', 'IGNORED'), e(null)]);
    expect(v.empty).toBeNull();
    expect(v.rows.map((r) => r.why)).toEqual(['The client paid more than was owed. Refund the extra in Razorpay.', 'The payment did not say which invoice it was for. Match it by hand.', 'The payment had not been captured yet.', 'Needs a look.']);
    expect(v.rows[0]).toMatchObject({ line: '20 Jan 2027 · ₹50,000 · pay_1', tone: 'warn' });
    expect(v.rows[1]!.tone).toBe('muted');
    expect(gatewayEventsView([]).empty).toBe('Every online payment has been matched to an invoice.');
  });
});
