import { checkGstin, isStateCode, isValidPan, isValidVpa } from '@stageledger/domain';
import { indianMobileDigits, parseDob } from '../auth/validation';
import { rupeesToPaise } from '../band/form';
import type { ClientPayload, GstStatus, InvoiceKind, InvoiceRequest, TaxProfilePayload } from './api';

/** Invoicing forms → API payloads with friendly validation (US-07.01, 07.05, 07.10). */

export interface ProfileForm {
  legalName: string;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin: string;
  pan: string;
  udyamNumber: string;
  udyamRegDate: string; // DD/MM/YYYY
  upiVpa: string;
  accountName: string;
  accountNumber: string;
  ifsc: string;
}

export const EMPTY_PROFILE: ProfileForm = { legalName: '', address: '', stateCode: '', gstStatus: 'UNREGISTERED', gstin: '', pan: '', udyamNumber: '', udyamRegDate: '', upiVpa: '', accountName: '', accountNumber: '', ifsc: '' };

export type ProfileErrors = Partial<Record<keyof ProfileForm, string>>;

const UDYAM = /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function buildProfile(f: ProfileForm): { ok: true; payload: TaxProfilePayload } | { ok: false; errors: ProfileErrors } {
  const errors: ProfileErrors = {};
  const pan = f.pan.trim().toUpperCase();
  const gstin = f.gstin.trim().toUpperCase();
  const udyam = f.udyamNumber.trim().toUpperCase();
  const vpa = f.upiVpa.trim();
  const ifsc = f.ifsc.trim().toUpperCase();
  const acct = f.accountNumber.replace(/\s/g, '');
  if (!f.legalName.trim()) errors.legalName = 'Enter the name that goes on your invoices';
  if (!f.address.trim()) errors.address = 'Enter your address';
  if (!isValidPan(pan)) errors.pan = 'Enter your 10-character PAN, like ABCDE1234F';
  if (f.gstStatus === 'UNREGISTERED') {
    if (gstin) errors.gstin = 'Leave the GSTIN empty if you are not registered for GST';
  } else if (!checkGstin(gstin).valid) errors.gstin = 'Enter your 15-character GSTIN';
  // The state follows the GSTIN when there is one; otherwise it is typed as the 2-digit GST state code.
  const stateCode = gstin.length === 15 ? gstin.slice(0, 2) : f.stateCode.trim();
  if (!isStateCode(stateCode)) errors.stateCode = 'Enter your 2-digit GST state code, like 29 for Karnataka';
  if (udyam && !UDYAM.test(udyam)) errors.udyamNumber = 'Udyam numbers look like UDYAM-KR-03-0148920';
  let udyamRegDate: string | undefined;
  if (udyam) {
    udyamRegDate = parseDob(f.udyamRegDate) ?? undefined;
    if (!udyamRegDate) errors.udyamRegDate = 'Enter the Udyam registration date as DD/MM/YYYY';
  }
  if (vpa && !isValidVpa(vpa)) errors.upiVpa = 'A UPI ID looks like name@bank';
  const anyBank = f.accountName.trim() || acct || ifsc;
  if (anyBank) {
    if (!f.accountName.trim()) errors.accountName = 'Enter the name on the bank account';
    if (!/^\d{9,18}$/.test(acct)) errors.accountNumber = 'Enter the account number, digits only';
    if (!IFSC.test(ifsc)) errors.ifsc = 'Enter the 11-character IFSC, like HDFC0001204';
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      legalName: f.legalName.trim(),
      address: f.address.trim(),
      stateCode,
      gstStatus: f.gstStatus,
      gstin: gstin || undefined,
      pan,
      udyamNumber: udyam || undefined,
      udyamRegDate,
      upiVpa: vpa || undefined,
      bank: anyBank ? { accountName: f.accountName.trim(), accountNumber: acct, ifsc } : undefined,
    },
  };
}

export interface ClientForm {
  entityName: string;
  phone: string;
  email: string;
  address: string;
  gstin: string;
  tan: string;
}
export type ClientErrors = Partial<Record<keyof ClientForm, string>>;

export function buildClient(f: ClientForm): { ok: true; payload: ClientPayload } | { ok: false; errors: ClientErrors } {
  const errors: ClientErrors = {};
  const gstin = f.gstin.trim().toUpperCase();
  const tan = f.tan.trim().toUpperCase();
  if (!f.entityName.trim()) errors.entityName = 'Enter who you are billing';
  const digits = f.phone.trim() ? indianMobileDigits(f.phone) : null;
  if (f.phone.trim() && !digits) errors.phone = 'Enter a 10-digit Indian mobile number';
  const email = f.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'That email address does not look right';
  if (gstin && !checkGstin(gstin).valid) errors.gstin = 'This GSTIN is not valid — check it against the client’s invoice or email';
  if (tan && !/^[A-Z]{4}\d{5}[A-Z]$/.test(tan)) errors.tan = 'A TAN looks like MUMP12345A';
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, payload: { entityName: f.entityName.trim(), phone: digits ?? undefined, email: email || undefined, address: f.address.trim() || undefined, gstin: gstin || undefined, tan: tan || undefined } };
}

export interface InvoiceForm {
  kind: InvoiceKind;
  advancePercent: string;
  creditDays: string;
}

export function buildInvoiceRequest(f: InvoiceForm, expenseIds: string[] | undefined): { ok: true; request: InvoiceRequest } | { ok: false; errors: Partial<Record<'advancePercent' | 'creditDays', string>> } {
  const errors: Partial<Record<'advancePercent' | 'creditDays', string>> = {};
  let advancePercent: number | undefined;
  if (f.kind === 'ADVANCE') {
    const n = Number(f.advancePercent.trim());
    if (!f.advancePercent.trim() || !Number.isFinite(n) || n <= 0 || n >= 100) errors.advancePercent = 'Enter a percentage between 1 and 99';
    else advancePercent = n;
  }
  let credit: number | null | undefined;
  if (f.creditDays.trim()) {
    const d = Number(f.creditDays.trim());
    if (!Number.isInteger(d) || d < 0 || d > 365) errors.creditDays = 'Enter the agreed credit period in days (0 to 365)';
    else credit = d;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, request: { kind: f.kind, advancePercent, expenseIds, agreedCreditDays: credit } };
}

export interface PaymentForm {
  credit: string;
  tds: string;
  dateInput: string;
  utr: string;
}

export function buildPayment(f: PaymentForm): { ok: true; payload: { creditPaise: number; tdsPaise?: number; receivedOn: string; utr?: string } } | { ok: false; errors: Partial<Record<keyof PaymentForm, string>> } {
  const errors: Partial<Record<keyof PaymentForm, string>> = {};
  const credit = rupeesToPaise(f.credit);
  if (credit === null || credit <= 0) errors.credit = 'Enter the amount that reached your bank';
  let tds: number | undefined;
  if (f.tds.trim()) {
    const t = rupeesToPaise(f.tds);
    if (t === null) errors.tds = 'Enter the TDS in rupees, or leave it empty';
    else tds = t;
  }
  const date = parseDob(f.dateInput);
  if (!date) errors.dateInput = 'Enter the date as DD/MM/YYYY';
  const utr = f.utr.trim();
  if (utr && (utr.length < 6 || utr.length > 30)) errors.utr = 'A UTR / reference number has 6 to 30 characters';
  if (Object.keys(errors).length || credit === null || !date) return { ok: false, errors };
  return { ok: true, payload: { creditPaise: credit, tdsPaise: tds, receivedOn: date, utr: utr || undefined } };
}
