import { formatINR } from '@stageledger/domain';
import type { LineupEntry, Member, MemberRole, MyInvitation, PendingInvite } from './api';

/** Plain-language labels for the Band screens. */

export const ROLE_TEXT: Record<MemberRole, string> = { ROLE_SOLO: 'Owner', ROLE_ADMIN: 'Admin', ROLE_CREW: 'Crew', ROLE_CA_READONLY: 'Accountant' };

export function memberLine(m: Member): string {
  return [m.isMe ? `${m.name ?? 'You'} (you)` : (m.name ?? 'Unknown'), m.instrument].filter(Boolean).join(' · ');
}

/** Admins first, then crew, then the accountant; alphabetical within each. */
export function sortMembers(members: Member[]): Member[] {
  const rank: Record<MemberRole, number> = { ROLE_SOLO: 0, ROLE_ADMIN: 0, ROLE_CREW: 1, ROLE_CA_READONLY: 2 };
  return [...members].sort((a, b) => rank[a.role] - rank[b.role] || (a.name ?? '').localeCompare(b.name ?? ''));
}

export function inviteDeliveryText(d: PendingInvite['delivery']): { text: string; tone: 'ok' | 'wait' | 'bad' } {
  if (d.status === 'SENT') return { text: d.channel === 'SMS' ? 'Sent by SMS' : 'Sent on WhatsApp', tone: 'ok' };
  if (d.status === 'FAILED') return { text: 'Could not be sent — ask them to sign in with this number', tone: 'bad' };
  return { text: d.channel === 'SMS' ? 'Sending by SMS…' : 'Sending…', tone: 'wait' };
}

export function maskPhone(phone: string): string {
  return phone.length > 6 ? `${phone.slice(0, 3)} ••••• ${phone.slice(-4)}` : phone;
}

export function invitationText(i: MyInvitation): string {
  const who = i.inviter ?? 'Someone';
  return `${who} invited you to join ${i.workspaceName} as ${i.roleLabel}${i.instrument ? ` (${i.instrument})` : ''}`;
}

/** The managers' own workspaces where bandmates can be invited (bands and agencies, not personal workspaces). */
export function bandWorkspaces<T extends { type: string; role: string }>(ws: T[]): T[] {
  return ws.filter((w) => (w.type === 'BAND' || w.type === 'AGENCY') && (w.role === 'ROLE_ADMIN' || w.role === 'ROLE_SOLO'));
}

export const OFFER_TEXT = { PENDING: 'Awaiting your reply', ACCEPTED: 'You accepted', DECLINED: 'You declined', SUB_CASCADED: 'Offered to a sub' } as const;

export function offerLine(offer: keyof typeof OFFER_TEXT | null | undefined, payoutPaise: number | null | undefined): string | null {
  if (!offer) return null;
  return payoutPaise ? `${OFFER_TEXT[offer]} · your payout ${formatINR(payoutPaise)}` : OFFER_TEXT[offer];
}

export function lineupLine(e: LineupEntry): string {
  const state = { PENDING: 'waiting for reply', ACCEPTED: 'accepted', DECLINED: 'declined', SUB_CASCADED: 'offered to a sub' }[e.offerStatus];
  return `${e.name ?? 'Unknown'} · ${e.roleLabel} · ${state}${e.payoutPaise ? ` · ${formatINR(e.payoutPaise)}` : ''}`;
}

/** Members who can still be added to a gig: everyone except the accountant and people already in that exact role. */
export function addableMembers(members: Member[], lineup: LineupEntry[]): Member[] {
  const onGig = new Set(lineup.map((l) => l.userId));
  return members.filter((m) => m.role !== 'ROLE_CA_READONLY' && !onGig.has(m.userId));
}
