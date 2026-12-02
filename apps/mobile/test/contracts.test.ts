import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type Contract } from '../src/invoicing/api';
import { contractView } from '../src/invoicing/viewmodel';

const contract = (over: Partial<Contract> = {}): Contract => ({
  id: 'c1', gigId: 'g1', workspaceId: 'w1', version: 1, kind: 'PERFORMANCE', status: 'DRAFT', feePaise: 12_500_000, feeIncludesTravel: false, clientName: 'Percept Live', signerPhone: '+919820001234', signerEmail: null,
  sentAt: null, signedAt: null, signerName: null, declineComment: null, gigNote: null, templateVersion: 'v0', docSha256: null, pdfSha256: null, advanceInvoice: null,
  clauses: { advancePercent: 50, balanceDueDays: 0, cancellation: [{ minDaysBefore: 60, feePercent: 10 }, { minDaysBefore: 30, feePercent: 25 }, { minDaysBefore: 7, feePercent: 50 }, { minDaysBefore: 0, feePercent: 100 }], soundcheckMinutes: 60, subPolicy: 'WITH_CONSENT', recordingForPromotion: false, forceMajeure: true, safeVenue: true },
  ...over,
});

describe('contract wording', () => {
  it('spells out the money and the cancellation steps', () => {
    const v = contractView(contract());
    expect(v.money).toBe('Fee ₹1,25,000. Advance 50% (₹62,500), balance on the day.');
    expect(v.schedule).toEqual(['60 or more days before: 10%', '30 to 59 days before: 25%', '7 to 29 days before: 50%', 'Fewer than 7 days before: 100%']);
    expect(v).toMatchObject({ status: 'Draft', canEdit: true, canSend: true, canCancel: true, canStartAgain: false });
  });
  it('cannot be sent without the client’s mobile number', () => {
    expect(contractView(contract({ signerPhone: null })).canSend).toBe(false);
  });
  it('locks while with the client and says so', () => {
    const v = contractView(contract({ status: 'SENT' }));
    expect(v).toMatchObject({ canEdit: false, canSend: true, status: 'Waiting for the client to sign' });
    expect(v.notes).toEqual(['The wording is locked while it is with the client.']);
  });
  it('shows what the client wants changed and offers a fresh start', () => {
    const v = contractView(contract({ status: 'DECLINED', declineComment: 'Make the advance 25%' }));
    expect(v.notes).toEqual(['Percept Live says: Make the advance 25%']);
    expect(v).toMatchObject({ canStartAgain: true, tone: 'warn' });
  });
  it('after signing, offers the advance invoice and explains a gig that could not be confirmed', () => {
    const v = contractView(contract({ status: 'SIGNED', signerName: 'Asha Menon', signedAt: '2026-12-01T05:00:00.000Z', gigNote: 'Confirm the gig yourself.', advanceInvoice: { percent: 50, amountPaise: 6_250_000 } }));
    expect(v.notes).toEqual(['Signed by Asha Menon on 01 Dec 2026. The gig is confirmed.', 'Confirm the gig yourself.']);
    expect(v.advance).toBe('Make the advance invoice: 50% (₹62,500)');
    expect(v).toMatchObject({ canEdit: false, canCancel: false, tone: 'ok' });
  });
});

describe('contracts API client', () => {
  it('calls the contract endpoints', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: { method?: string }) => {
      calls.push(`${init.method} ${url}`);
      return { status: 200, headers: { get: () => null }, json: async () => ({ contracts: [], contract: {}, doc: {} }), arrayBuffer: async () => new Uint8Array([37]).buffer };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.contracts('g1');
    await api.createContract('g1');
    await api.updateContract('c1', { advancePercent: 30 });
    await api.contractPreview('c1');
    await api.sendContract('c1', 'EMAIL');
    await api.cancelContract('c1');
    await api.contractPdf('c1');
    await api.contractAudit('c1');
    expect(calls).toEqual([
      'GET http://api/gigs/g1/contracts', 'POST http://api/gigs/g1/contracts', 'PUT http://api/contracts/c1', 'GET http://api/contracts/c1/preview', 'POST http://api/contracts/c1/send',
      'POST http://api/contracts/c1/cancel', 'GET http://api/contracts/c1/pdf', 'GET http://api/contracts/c1/audit',
    ]);
  });
});
