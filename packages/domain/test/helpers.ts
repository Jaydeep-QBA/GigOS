import { gstinCheckDigit } from '../src/india.js';

/** Build a GSTIN with a valid check digit for tests: state code + PAN + entity 1 + Z + check digit. */
export function gstin(stateCode: string, pan = 'AABCM4120F'): string {
  const first14 = `${stateCode}${pan}1Z`;
  return first14 + gstinCheckDigit(first14);
}
