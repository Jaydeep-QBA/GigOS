import { formatDateIN, formatINR, type Paise } from '@stageledger/domain';

import type { ProposedLeg } from '../travel/paste';

export interface Enquiry {
  looksLikeEnquiry: boolean; title: string; category: string; eventDate?: string; cityIata?: string; venueName?: string; grossFeePaise?: number; setMinutes?: number; missing: string[];
}
export interface Proposal {
  id: string;
  kind: 'GIG_ENQUIRY' | 'TRAVEL' | 'MEDIA' | 'NOTE';
  messageType: string;
  senderName: string | null;
  senderPhone: string | null;
  body: string | null;
  enquiry: Enquiry | null;
  legs: ProposedLeg[];
  media: { mediaId: string | null; mimeType: string | null; filename: string | null } | null;
  receivedAt: string;
}

const MEDIA_WORD: Record<string, string> = { audio: 'a voice note', image: 'a photo', document: 'a document', video: 'a video' };

/** The words on a card in the WhatsApp section of the review inbox. */
export function proposalCard(p: Proposal): { title: string; lines: string[]; canApprove: boolean; approveLabel: string } {
  const from = p.senderName ?? p.senderPhone ?? 'Someone';
  if (p.kind === 'GIG_ENQUIRY' && p.enquiry) {
    const e = p.enquiry;
    const lines = [
      e.eventDate ? `Date: ${formatDateIN(e.eventDate)}` : 'Date: not found',
      [e.venueName, e.cityIata].filter(Boolean).join(', ') ? `Where: ${[e.venueName, e.cityIata].filter(Boolean).join(', ')}` : 'Where: not found',
      e.grossFeePaise !== undefined ? `Fee mentioned: ${formatINR(e.grossFeePaise as Paise)}` : 'Fee: not mentioned',
      ...(e.setMinutes ? [`Set length: ${e.setMinutes} min`] : []),
      ...(p.body ? [`"${p.body.length > 160 ? p.body.slice(0, 157) + '…' : p.body}"`] : []),
    ];
    return { title: `Enquiry from ${from}: ${e.title}`, lines, canApprove: !!e.eventDate, approveLabel: 'Add as an enquiry on my calendar' };
  }
  if (p.kind === 'TRAVEL') {
    return { title: `Booking from ${from}`, lines: p.legs.map((l) => (l.mode === 'HOTEL' ? `Hotel ${l.hotelName ?? ''}` : `${l.mode === 'TRAIN' ? 'Train' : `${l.carrierCode ?? ''} ${l.flightNumber ?? ''}`} ${l.originIata && l.destIata ? `${l.originIata} → ${l.destIata}` : ''}`).trim()), canApprove: true, approveLabel: 'Add to a gig' };
  }
  if (p.kind === 'MEDIA') return { title: `${from} sent ${MEDIA_WORD[p.messageType] ?? 'a file'}`, lines: ['We cannot read voice notes, photos or documents yet. Open WhatsApp to see it, then mark it done.'], canApprove: false, approveLabel: '' };
  return { title: `Message from ${from}`, lines: [p.body ? (p.body.length > 200 ? p.body.slice(0, 197) + '…' : p.body) : ''], canApprove: false, approveLabel: '' };
}
