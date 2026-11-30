import { isAdult } from '@stageledger/domain';

/** Mirrors the server's rules so users get instant feedback; the server remains the authority. */

/** Accepts what a person types for an Indian mobile. Returns the 10 digits, or null. */
export function indianMobileDigits(input: string): string | null {
  let s = input.replace(/[\s\-().]/g, '');
  if (s.startsWith('+91')) s = s.slice(3);
  else if (s.startsWith('0091')) s = s.slice(4);
  else if (s.startsWith('91') && s.length === 12) s = s.slice(2);
  else if (s.startsWith('0')) s = s.slice(1);
  return /^[6-9]\d{9}$/.test(s) ? s : null;
}

export function isValidOtp(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** "14/05/1995" or "14-05-1995" (DD/MM/YYYY, the Indian order) → "1995-05-14". Rejects impossible dates. */
export function parseDob(input: string): string | null {
  const m = input.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || mo < 1 || mo > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export type DobCheck = { ok: true; iso: string } | { ok: false; reason: 'FORMAT' | 'UNDER_18' | 'FUTURE' };

export function checkDob(input: string, today: string): DobCheck {
  const iso = parseDob(input);
  if (!iso) return { ok: false, reason: 'FORMAT' };
  if (iso > today) return { ok: false, reason: 'FUTURE' };
  if (!isAdult(iso, today)) return { ok: false, reason: 'UNDER_18' };
  return { ok: true, iso };
}

export interface SignupFormState {
  dobInput: string;
  consents: Record<string, boolean>;
}

/** Core consent is required; everything else is optional and starts off. */
export function canSubmitSignup(form: SignupFormState, today: string, required: string[]): boolean {
  return checkDob(form.dobInput, today).ok && required.every((p) => form.consents[p] === true);
}

/** Seconds left before "Resend" is allowed again. */
export function resendCountdown(sentAtMs: number, nowMs: number, cooldownSeconds = 30): number {
  return Math.max(0, Math.ceil(cooldownSeconds - (nowMs - sentAtMs) / 1000));
}
