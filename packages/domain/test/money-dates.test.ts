import { describe, expect, it } from 'vitest';
import { applyBps, formatINR, rupees, percent, roundToRupee } from '../src/money.js';
import { addMonths, fyCode, fyQuarter, formatDateIN, formatTimeIST, todayIST } from '../src/dates.js';
import { checkGstin, checkOwnGstin, isValidPan } from '../src/india.js';
import { gstin } from './helpers.js';

describe('money (US-00.09)', () => {
  it('formats with Indian digit grouping', () => {
    expect(formatINR(rupees(150000))).toBe('₹1,50,000');
    expect(formatINR(rupees(1740000))).toBe('₹17,40,000');
    expect(formatINR(rupees(999))).toBe('₹999');
    expect(formatINR(rupees(1000))).toBe('₹1,000');
    expect(formatINR(rupees(12345678.9))).toBe('₹1,23,45,678.90');
    expect(formatINR(rupees(-2250))).toBe('-₹2,250');
  });
  it('rejects non-integer paise', () => {
    expect(() => formatINR(1.5)).toThrow(RangeError);
  });
  it('rounds basis-point products half away from zero', () => {
    expect(applyBps(rupees(125000), 1800)).toBe(rupees(22500));
    expect(applyBps(5, 1000)).toBe(1); // 0.5 paise → 1
    expect(applyBps(-5, 1000)).toBe(-1);
  });
  it('rounds to rupee and computes percentages', () => {
    expect(roundToRupee(289566)).toBe(289600);
    expect(percent(rupees(32750), rupees(125000))).toBe(26.2);
  });
});

describe('dates', () => {
  it('derives FY and quarter', () => {
    expect(fyCode('2026-11-30')).toBe('2026-27');
    expect(fyCode('2027-03-31')).toBe('2026-27');
    expect(fyCode('2027-04-01')).toBe('2027-28');
    expect(fyQuarter('2026-11-30')).toBe('Q3');
    expect(fyQuarter('2027-02-10')).toBe('Q4');
  });
  it('clamps month addition', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
  });
  it('formats dates and times in IST', () => {
    expect(formatDateIN('2026-12-14')).toBe('14 Dec 2026');
    expect(formatTimeIST('2026-12-14T10:45:00Z')).toBe('16:15 IST');
    expect(todayIST(new Date('2026-11-30T20:00:00Z'))).toBe('2026-12-01');
  });
});

describe('PAN / GSTIN validation (US-07.01, US-07.03)', () => {
  it('validates PAN', () => {
    expect(isValidPan('AABCM4120F')).toBe(true);
    expect(isValidPan('AABC4120F')).toBe(false);
  });
  it('validates GSTIN check digit and state', () => {
    const g = gstin('29');
    expect(checkGstin(g)).toEqual({ valid: true, stateCode: '29', pan: 'AABCM4120F' });
    const wrongCheck = g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
    expect(checkGstin(wrongCheck).reason).toBe('CHECK_DIGIT');
    expect(checkGstin('99AABCM4120F1Z5').valid).toBe(false);
  });
  it('requires own GSTIN to match home state and PAN', () => {
    expect(checkOwnGstin(gstin('29'), '29', 'AABCM4120F')).toEqual({ ok: true });
    expect(checkOwnGstin(gstin('27'), '29', 'AABCM4120F').ok).toBe(false);
    expect(checkOwnGstin(gstin('29'), '29', 'AAAAA1111A').ok).toBe(false);
  });
});

import { isAdult } from '../src/dates.js';
describe('age gate (US-01.02)', () => {
  it('is 18 exactly on the 18th birthday, not a day before', () => {
    expect(isAdult('2008-12-01', '2026-12-01')).toBe(true);
    expect(isAdult('2008-12-02', '2026-12-01')).toBe(false);
    expect(isAdult('2008-02-29', '2026-02-28')).toBe(false);
    expect(isAdult('2008-02-29', '2026-03-01')).toBe(true);
  });
});
