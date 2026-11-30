/** GST state and union-territory codes (first two digits of a GSTIN). */
export const GST_STATES: Readonly<Record<string, string>> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

export type StateCode = keyof typeof GST_STATES & string;

export function isStateCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(GST_STATES, code);
}

export function stateName(code: string): string {
  const name = GST_STATES[code];
  if (!name) throw new RangeError(`Unknown GST state code ${code}`);
  return name;
}

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function isValidPan(pan: string): boolean {
  return PAN_RE.test(pan);
}

/** GSTIN check digit (15th character), using the published mod-36 algorithm. */
export function gstinCheckDigit(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARSET.indexOf(first14[i] ?? '');
    if (value < 0) throw new RangeError('Invalid GSTIN character');
    const product = value * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(product / 36) + (product % 36);
  }
  const check = (36 - (total % 36)) % 36;
  return GSTIN_CHARSET[check] as string;
}

export interface GstinCheck {
  valid: boolean;
  reason?: 'FORMAT' | 'STATE_CODE' | 'CHECK_DIGIT';
  stateCode?: string;
  pan?: string;
}

export function checkGstin(gstin: string): GstinCheck {
  const g = gstin.trim().toUpperCase();
  if (!GSTIN_RE.test(g)) return { valid: false, reason: 'FORMAT' };
  const stateCode = g.slice(0, 2);
  if (!isStateCode(stateCode)) return { valid: false, reason: 'STATE_CODE' };
  if (gstinCheckDigit(g.slice(0, 14)) !== g[14]) return { valid: false, reason: 'CHECK_DIGIT' };
  return { valid: true, stateCode, pan: g.slice(2, 12) };
}

/**
 * Validation for the artist's own GSTIN (US-07.01 AC-2): valid, issued in the home state, and embedding the PAN.
 */
export function checkOwnGstin(
  gstin: string,
  homeStateCode: string,
  pan: string,
): { ok: true } | { ok: false; reason: string } {
  const c = checkGstin(gstin);
  if (!c.valid) return { ok: false, reason: `GSTIN invalid (${c.reason})` };
  if (c.stateCode !== homeStateCode) return { ok: false, reason: 'GSTIN state code does not match home state' };
  if (c.pan !== pan.toUpperCase()) return { ok: false, reason: 'GSTIN does not contain this PAN' };
  return { ok: true };
}
