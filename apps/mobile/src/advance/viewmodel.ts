import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import type { Advance, GigRider, InboxItem } from './types';

export function riderSummary(r: GigRider): string[] {
  const out = [`${r.riderName}, version ${r.version} (${r.label})${r.source === 'GIG' ? ', chosen for this gig' : ''}`];
  if (r.requirements.length) out.push(`${r.requirements.length} thing${r.requirements.length === 1 ? '' : 's'} the venue provides`);
  if (r.inputList.length) out.push(`${r.inputList.length} input channel${r.inputList.length === 1 ? '' : 's'}`);
  return out;
}
export const inputLine = (c: GigRider['inputList'][number]): string => `${c.channel}. ${[c.source, c.mic, c.stand].filter(Boolean).join(', ')}`;

const when = (iso: string | null) => (iso ? `${formatDateIN(iso)} ${formatTimeIST(iso)}` : 'not set');

/** What the artist sees about a promoter's link: where it stands and what the promoter has answered so far. */
export function advanceLines(a: Advance, riderItems: number): { status: string; lines: string[]; warn: string[] } {
  const status = a.status === 'CONFIRMED' ? `Locked by ${a.promoterName ?? 'the promoter'} on ${when(a.confirmedAt)}`
    : a.status === 'REVOKED' ? 'Link cancelled'
    : a.expired ? 'Link expired' : `Link open until ${when(a.expiresAt)}`;
  const lines: string[] = [];
  const venue = a.marks.filter((m) => m.mark === 'VENUE').length;
  if (a.rider) lines.push(`Rider ${a.rider.label}: ${a.marks.length} of ${riderItems} answered, ${venue} provided by the venue`);
  for (const t of a.times) lines.push(`${t.label}: promoter says ${when(t.proposed)}${t.current && t.current !== t.proposed ? ` (now ${when(t.current)})` : ''}`);
  if (a.uploads.length) lines.push(`${a.uploads.length} file${a.uploads.length === 1 ? '' : 's'} sent, waiting in your review inbox`);
  const warn = a.marks.filter((m) => m.mark === 'GAP').map((m) => `Gap: ${m.text}${m.comment ? ` (${m.comment})` : ''}`);
  return { status, lines, warn };
}

export function inboxRow(i: InboxItem): { title: string; sub: string } {
  return { title: i.name || 'File', sub: `${i.kind}${i.gigTitle ? ` for ${i.gigTitle}` : ''}. ${Math.max(1, Math.round(i.sizeBytes / 1024))} KB, received ${when(i.receivedAt)}` };
}
