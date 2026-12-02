import { describe, expect, it } from 'vitest';
import { proposalCard, type Proposal } from '../src/ingest/types';

const base: Proposal = { id: 'p', kind: 'GIG_ENQUIRY', messageType: 'text', senderName: 'Priya', senderPhone: '+919820000001', body: 'Wedding in Jaipur 14 Feb budget 1.5 lakh', enquiry: null, legs: [], media: null, receivedAt: '2027-01-10T06:30:00.000Z' };

describe('WhatsApp section of the review inbox', () => {
  it('shows an enquiry with what was found and what was not', () => {
    const c = proposalCard({ ...base, enquiry: { looksLikeEnquiry: true, title: 'Wedding JAI', category: 'WEDDING', eventDate: '2027-02-14', cityIata: 'JAI', grossFeePaise: 15_000_000, missing: [] } });
    expect(c.title).toBe('Enquiry from Priya: Wedding JAI');
    expect(c.lines).toEqual(['Date: 14 Feb 2027', 'Where: JAI', 'Fee mentioned: ₹1,50,000', '"Wedding in Jaipur 14 Feb budget 1.5 lakh"']);
    expect(c.canApprove).toBe(true);
    const none = proposalCard({ ...base, body: null, enquiry: { looksLikeEnquiry: true, title: 'Enquiry', category: 'OTHER', missing: ['date'] } });
    expect(none.lines).toEqual(['Date: not found', 'Where: not found', 'Fee: not mentioned']);
    expect(none.canApprove).toBe(false);
  });

  it('lists bookings, and says plainly what cannot be read yet', () => {
    const t = proposalCard({ ...base, kind: 'TRAVEL', body: null, legs: [{ mode: 'FLIGHT', carrierCode: '6E', flightNumber: '2145', originIata: 'DEL', destIata: 'BOM', missing: [], assumed: [] }, { mode: 'HOTEL', hotelName: 'The Orchid', missing: [], assumed: [] }] });
    expect(t.lines).toEqual(['6E 2145 DEL → BOM', 'Hotel The Orchid']);
    expect(t.canApprove).toBe(true);
    const m = proposalCard({ ...base, kind: 'MEDIA', messageType: 'audio', body: null });
    expect(m.title).toBe('Priya sent a voice note');
    expect(m.canApprove).toBe(false);
    expect(proposalCard({ ...base, kind: 'NOTE', senderName: null }).title).toBe('Message from +919820000001');
  });
});
