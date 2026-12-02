import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import type { NewLegPayload } from '../finance/api';

/** What the server's reader proposes from a pasted booking confirmation. Nothing is saved until the person adds it. */
export interface ProposedLeg {
  mode: 'FLIGHT' | 'TRAIN' | 'HOTEL';
  carrierCode?: string; flightNumber?: string; pnr?: string; originIata?: string; destIata?: string;
  depAt?: string; arrAt?: string; hotelName?: string; confirmationNo?: string;
  missing: string[]; assumed: string[];
}

const when = (iso?: string) => (iso ? `${formatDateIN(iso)} ${formatTimeIST(iso)}` : 'not found');

export function headline(l: ProposedLeg): string {
  if (l.mode === 'HOTEL') return l.hotelName ?? 'Hotel';
  if (l.mode === 'TRAIN') return `Train ${l.flightNumber ?? ''}`.trim();
  return `${l.carrierCode ?? ''} ${l.flightNumber ?? ''}${l.originIata && l.destIata ? `  ${l.originIata} → ${l.destIata}` : ''}`.trim();
}

export function detailLines(l: ProposedLeg): string[] {
  const out: string[] = [];
  out.push(l.mode === 'HOTEL' ? `Check-in: ${when(l.depAt)}` : `Departs: ${when(l.depAt)}`);
  out.push(l.mode === 'HOTEL' ? `Check-out: ${when(l.arrAt)}` : `Arrives: ${when(l.arrAt)}`);
  if (l.pnr) out.push(`Booking reference: ${l.pnr}`);
  if (l.confirmationNo) out.push(`Confirmation: ${l.confirmationNo}`);
  for (const a of l.assumed) out.push(`We used a standard ${a}. Check it.`);
  return out;
}

/** A leg can be added when it has what the Day Sheet needs: a start time, and for a flight the route. */
export function canAdd(l: ProposedLeg): boolean {
  if (!l.depAt) return false;
  if (l.mode === 'FLIGHT') return !!(l.carrierCode && l.flightNumber && l.originIata && l.destIata);
  if (l.mode === 'HOTEL') return !!l.hotelName;
  return !!l.flightNumber;
}

export function toPayload(l: ProposedLeg): NewLegPayload {
  const p: NewLegPayload = { mode: l.mode };
  if (l.carrierCode) p.carrierCode = l.carrierCode;
  if (l.flightNumber) p.flightNumber = l.flightNumber;
  if (l.pnr) p.pnr = l.pnr;
  if (l.originIata) p.originIata = l.originIata;
  if (l.destIata) p.destIata = l.destIata;
  if (l.depAt) p.depAt = l.depAt;
  if (l.arrAt) p.arrAt = l.arrAt;
  if (l.hotelName) p.hotelName = l.hotelName;
  if (l.confirmationNo) p.confirmationNo = l.confirmationNo;
  return p;
}

export function whyNot(l: ProposedLeg): string | null {
  if (canAdd(l)) return null;
  return `Could not find: ${l.missing.join(', ') || 'a start time'}. Use the form below to add it by hand.`;
}
