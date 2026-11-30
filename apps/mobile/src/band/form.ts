import { indianMobileDigits } from '../auth/validation';
import type { InvitePayload, InviteRole } from './api';

/** Invite and lineup forms → API payloads, with friendly validation (US-00.04, US-03.12). */

export interface InviteForm {
  phone: string;
  role: InviteRole;
  instrument: string;
  feeRupees: string;
}

export type InviteErrors = Partial<Record<'phone' | 'role' | 'fee', string>>;

/** Rupees typed by a person ("1,25,000", "18000.50") → whole paise, or null if it is not a sensible amount. */
export function rupeesToPaise(input: string): number | null {
  const s = input.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function buildInvite(f: InviteForm, workspaceType: string): { ok: true; payload: InvitePayload } | { ok: false; errors: InviteErrors } {
  const errors: InviteErrors = {};
  const digits = indianMobileDigits(f.phone);
  if (!digits) errors.phone = 'Enter a 10-digit Indian mobile number';
  // A personal workspace can only have an accountant; bandmates belong in a band.
  if (workspaceType === 'SOLO' && f.role !== 'ROLE_CA_READONLY') errors.role = 'Create a band to invite bandmates';
  let fee: number | undefined;
  if (f.feeRupees.trim()) {
    const p = rupeesToPaise(f.feeRupees);
    if (p === null) errors.fee = 'Enter the fee in rupees';
    else fee = p;
  }
  if (Object.keys(errors).length || !digits) return { ok: false, errors };
  return { ok: true, payload: { phone: digits, role: f.role, instrument: f.instrument.trim() || undefined, defaultFeePaise: f.role === 'ROLE_CA_READONLY' ? undefined : fee } };
}

export interface LineupForm {
  memberId: string;
  roleLabel: string;
  payoutRupees: string;
}

export type LineupErrors = Partial<Record<'member' | 'role' | 'payout', string>>;

export function buildLineupEntry(f: LineupForm): { ok: true; payload: { memberId: string; roleLabel: string; payoutPaise?: number } } | { ok: false; errors: LineupErrors } {
  const errors: LineupErrors = {};
  if (!f.memberId) errors.member = 'Choose who is playing';
  if (!f.roleLabel.trim()) errors.role = 'Enter their role, e.g. Drums or FOH';
  let payout: number | undefined;
  if (f.payoutRupees.trim()) {
    const p = rupeesToPaise(f.payoutRupees);
    if (p === null) errors.payout = 'Enter the payout in rupees';
    else payout = p;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, payload: { memberId: f.memberId, roleLabel: f.roleLabel.trim(), payoutPaise: payout } };
}

/** The whole IST day of a business date as a blackout range (used after declining a gig: "block this date everywhere"). */
export function dayRangeIST(date: string): { startsAt: string; endsAt: string } {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { startsAt: `${date}T00:00:00+05:30`, endsAt: `${next}T00:00:00+05:30` };
}
