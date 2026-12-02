import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import type { OfferStatus, SubEvent, SubSlot } from './types';

const STATUS_WORD: Record<OfferStatus, string> = { QUEUED: 'Waiting their turn', PENDING: 'Asked, waiting for an answer', ACCEPTED: 'Said yes', DECLINED: 'Said no', EXPIRED: 'No answer in time', CLOSED: 'Not needed' };
export const offerWord = (s: OfferStatus): string => STATUS_WORD[s];

export function slotHeadline(s: SubSlot): { title: string; detail: string[]; tone: 'ok' | 'warn' | 'bad' | 'info' } {
  if (s.status === 'FILLED') {
    const d = [s.onboarding === 'ADDED' ? `${s.filledBy} is on the gig as crew, with the agreed pay.` : `${s.filledBy} said yes but is not on StageLedger yet. They have been invited; add them to the lineup once they join.`];
    return { title: `${s.roleLabel} filled by ${s.filledBy}`, detail: d, tone: 'ok' };
  }
  if (s.status === 'EXHAUSTED') return { title: `Nobody said yes for ${s.roleLabel}`, detail: s.suggestShotgun ? ['Try Shotgun to ask everyone at once.'] : [], tone: 'bad' };
  if (s.status === 'CANCELLED') return { title: `${s.roleLabel} call cancelled`, detail: [], tone: 'warn' };
  const waiting = s.offers.filter((o) => o.status === 'PENDING');
  const next = waiting.map((o) => o.expiresAt).filter((x): x is string => !!x).sort()[0];
  return { title: s.mode === 'AUTO' ? `Asking ${waiting[0]?.subName ?? 'the next sub'} for ${s.roleLabel}` : `Asked ${waiting.length} subs for ${s.roleLabel} at once`, detail: next ? [`Answer due by ${formatTimeIST(next)}.`] : [], tone: 'info' };
}

const KIND: Record<string, string> = { START: 'Started', OFFER: 'Asked', DECLINED: 'Said no', TIMEOUT: 'No answer', ACCEPTED: 'Said yes', LATE_ACCEPT: 'Too late', EXHAUSTED: 'Ran out of subs', CANCELLED: 'Cancelled', ONBOARDED: 'Added to the gig', SEND_FAILED: 'Message not sent', LINK: 'Link made' };
export function eventLine(e: SubEvent): string {
  return `${formatDateIN(e.at)} ${formatTimeIST(e.at)}  ${KIND[e.kind] ?? e.kind}${e.subName ? `: ${e.subName}` : ''}${e.detail ? `. ${e.detail}` : ''}`;
}

export const TIMER_CHOICES = [{ value: '30', label: '30 min' }, { value: '60', label: '1 h' }, { value: '120', label: '2 h' }, { value: '240', label: '4 h' }] as const;
