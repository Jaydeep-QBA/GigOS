import { describe, expect, it } from 'vitest';
import { createInvoicingApi, type CreditSheet, type DiscographyItem } from '../src/invoicing/api';
import { creditSheetView, discographyView } from '../src/invoicing/viewmodel';

const sheet = (over: Partial<CreditSheet> = {}): CreditSheet => ({
  id: 's1', gigId: 'g1', workspaceId: 'w1', version: 1, status: 'DRAFT', trackTitle: 'Monsoon Highway', composer: null, producerName: 'Anand Rao', producerPhone: '+919811112222', producerEmail: null, label: 'Indie Waves',
  studio: 'Sound Space', sessionDate: '2026-12-10', cosignedAt: null, signerName: null, disputeComment: null, requestedAt: null,
  lines: [{ musicianUserId: 'u1', legalName: 'Meera Iyer', stageName: 'Meera', role: 'Vocals', ipiId: '', iprsId: 'IPRS-1', isamraId: '', rightsType: 'PERFORMER_ROYALTY_RETAINED', publishingPct: 12.5, feePaise: 500_000 }],
  ...over,
});

describe('credit sheet wording', () => {
  it('lets the artist ask for a co-sign only when the producer and musicians are filled in', () => {
    expect(creditSheetView(sheet())).toMatchObject({ status: 'Draft', canEdit: true, canAsk: true, canRevise: false, missing: [] });
    const v = creditSheetView(sheet({ producerName: null, producerPhone: null, lines: [] }));
    expect(v.canAsk).toBe(false);
    expect(v.missing).toEqual(['the producer’s name', 'the producer’s mobile number', 'at least one musician']);
  });
  it('lists each musician with their rights in plain words', () => {
    expect(creditSheetView(sheet()).people).toEqual(['Meera Iyer: Vocals, Performer royalty retained, 12.5% publishing']);
  });
  it('locks a sheet that is with the producer and offers a new version once it is signed', () => {
    expect(creditSheetView(sheet({ status: 'AWAITING_PRODUCER' }))).toMatchObject({ canEdit: false, canAsk: false, status: 'Waiting for the producer to co-sign' });
    const done = creditSheetView(sheet({ status: 'CO_SIGNED', version: 2, signerName: 'Anand Rao', cosignedAt: '2026-12-01T05:00:00.000Z' }));
    expect(done).toMatchObject({ canEdit: false, canRevise: true, tone: 'ok', title: 'Monsoon Highway (version 2)', note: 'Co-signed by Anand Rao on 01 Dec 2026' });
  });
  it('shows what the producer wants changed', () => {
    const v = creditSheetView(sheet({ status: 'DISPUTED', disputeComment: 'Guitar player is Rohan Dass' }));
    expect(v).toMatchObject({ canEdit: true, tone: 'warn', note: 'Anand Rao says: Guitar player is Rohan Dass' });
  });
});

describe('discography wording', () => {
  it('shows one line per credit with date, producer, label and rights', () => {
    const items: DiscographyItem[] = [{ sheetId: 's1', trackTitle: 'Monsoon Highway', role: 'Guitar', rightsType: 'WORK_FOR_HIRE', publishingPct: null, sessionDate: '2026-12-10', producerName: 'Anand Rao', label: 'Indie Waves', studio: null, workspaceName: 'Kaveri', cosignedAt: '2026-12-11T05:00:00.000Z', ipiId: null, iprsId: null, isamraId: null }];
    expect(discographyView(items)).toEqual([{ id: 's1:Guitar', title: 'Monsoon Highway: Guitar', sub: '10 Dec 2026 · Producer Anand Rao · Indie Waves · Work for hire (credit required)' }]);
  });
});

describe('credits API client', () => {
  it('calls the credit endpoints', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: { method?: string }) => {
      calls.push(`${init.method} ${url}`);
      return { status: 200, headers: { get: () => null }, json: async () => ({ sheets: [], sheet: {}, items: [] }), arrayBuffer: async () => new Uint8Array([37, 80]).buffer };
    }) as never;
    const api = createInvoicingApi('http://api', async () => 't', fetchImpl);
    await api.creditSheets('g1');
    await api.addCreditTrack('g1', { trackTitle: 'T', lines: [] });
    await api.saveCreditSheet('s1', { trackTitle: 'T', lines: [] });
    await api.newCreditVersion('s1');
    await api.requestCosign('s1', 'WHATSAPP');
    expect([...(await api.creditPdf('s1')).bytes]).toEqual([37, 80]);
    await api.discography();
    await api.discographyCsv();
    expect(calls).toEqual([
      'GET http://api/gigs/g1/credit-sheets', 'POST http://api/gigs/g1/credit-sheets', 'PUT http://api/credit-sheets/s1', 'POST http://api/credit-sheets/s1/new-version', 'POST http://api/credit-sheets/s1/request-cosign',
      'GET http://api/credit-sheets/s1/pdf', 'GET http://api/me/discography', 'GET http://api/me/discography.csv',
    ]);
  });
});
