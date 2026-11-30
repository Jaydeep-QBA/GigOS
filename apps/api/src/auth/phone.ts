/**
 * Normalise user input to E.164 (US-00.01 AC-1). Indian mobiles (6–9 followed by 9 digits) accept
 * "98200 01234", "09820001234", "+91-98200-01234", "919820001234". Other countries need an explicit +/00 prefix.
 */
export function normalizePhone(input: string): string | null {
  let s = input.trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+')) {
    const d = s.slice(1);
    if (!/^[1-9]\d{7,14}$/.test(d)) return null;
    if (d.startsWith('91')) return /^91[6-9]\d{9}$/.test(d) ? '+' + d : null;
    return '+' + d;
  }
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith('0')) s = s.slice(1);
  if (/^91[6-9]\d{9}$/.test(s)) return '+' + s;
  if (/^[6-9]\d{9}$/.test(s)) return '+91' + s;
  return null;
}
