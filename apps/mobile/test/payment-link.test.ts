import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type PaymentLinkState } from '../src/invoicing/api';
import { paymentLinkView } from '../src/invoicing/viewmodel';

const live: PaymentLinkState = { available: true, reason: null, link: { url: 'https://rzp.io/i/a', amountPaise: 14_750_000, expiresAt: '2027-01-14T05:00:00.000Z', status: 'ACTIVE', stale: false }, shareText: 'Pay here https://rzp.io/i/a' };

describe('payment link wording', () => {
  it('offers to make a link when there is none', () => {
    expect(paymentLinkView({ available: true, reason: null, link: null, shareText: null })).toEqual({ action: { kind: 'CREATE', title: 'Get payment link' }, line: null, canCancel: false });
  });
  it('offers to share a live link, with its amount and last day, and to cancel it', () => {
    expect(paymentLinkView(live)).toEqual({ action: { kind: 'SHARE', title: 'Share payment link' }, line: 'Pay-online link for ₹1,47,500, works until 14 Jan 2027.', canCancel: true });
  });
  it('asks for a new link when the old one is out of date, expired or cancelled', () => {
    expect(paymentLinkView({ ...live, link: { ...live.link!, stale: true }, shareText: null })).toMatchObject({ action: { kind: 'CREATE' }, line: expect.stringMatching(/amount owed has changed/), canCancel: true });
    expect(paymentLinkView({ ...live, link: { ...live.link!, status: 'EXPIRED' }, shareText: null })).toMatchObject({ action: { kind: 'CREATE' }, line: 'The old payment link has expired.', canCancel: false });
    expect(paymentLinkView({ ...live, link: { ...live.link!, status: 'CANCELLED' }, shareText: null }).line).toBe('The last payment link was cancelled.');
  });
  it('shows nothing to do once paid or when online payment is off', () => {
    expect(paymentLinkView({ available: false, reason: 'Nothing is owed on this invoice', link: { ...live.link!, status: 'PAID' }, shareText: null })).toEqual({ action: null, line: 'Paid online.', canCancel: false });
    expect(paymentLinkView({ available: false, reason: 'Online payment is not set up on this server yet', link: null, shareText: null })).toEqual({ action: null, line: null, canCancel: false });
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
