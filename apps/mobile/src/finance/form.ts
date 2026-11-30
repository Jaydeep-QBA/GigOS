import { checkGstin } from '@stageledger/domain';
import { parseDob } from '../auth/validation';
import { istInstant } from '../calendar/form';
import { rupeesToPaise } from '../band/form';
import type { Category, Classification, FinancialsPatch, NewExpensePayload, NewLegPayload, LegMode } from './api';

/** Finance forms → API payloads with friendly validation (FR-04.1, 04.4, 05.1). */

/** A random v4 UUID for the offline queue's idempotency key (not security-sensitive). */
export function newOpId(rand: () => number = Math.random): string {
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  return `${h(8)}-${h(4)}-4${h(3)}-${'89ab'[Math.floor(rand() * 4)]}${h(3)}-${h(12)}`;
}

export interface ExpenseForm {
  category: Category;
  merchant: string;
  dateInput: string;
  amount: string;
  gst: string;
  classification: Classification;
  clientGstin: string;
}

export type ExpenseErrors = Partial<Record<'amount' | 'gst' | 'date' | 'gstin', string>>;

export function buildExpense(f: ExpenseForm, opId: string): { ok: true; payload: NewExpensePayload } | { ok: false; errors: ExpenseErrors } {
  const errors: ExpenseErrors = {};
  const amount = rupeesToPaise(f.amount);
  if (amount === null || amount <= 0) errors.amount = 'Enter the amount in rupees';
  let gst = 0;
  if (f.gst.trim()) {
    const g = rupeesToPaise(f.gst);
    if (g === null) errors.gst = 'Enter the GST in rupees';
    else if (amount !== null && g > amount) errors.gst = 'GST cannot be more than the amount';
    else gst = g;
  }
  let date: string | undefined;
  if (f.dateInput.trim()) {
    date = parseDob(f.dateInput) ?? undefined;
    if (!date) errors.date = 'Enter the date as DD/MM/YYYY';
  }
  const gstin = f.clientGstin.trim().toUpperCase();
  if (f.classification === 'PURE_AGENT_RULE33' && !checkGstin(gstin).valid) errors.gstin = 'Enter the client’s GSTIN exactly as printed on the bill';
  if (Object.keys(errors).length || amount === null) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      category: f.category,
      merchant: f.merchant.trim() || undefined,
      date,
      amountPaise: amount,
      gstPaise: gst || undefined,
      classification: f.classification,
      clientGstinOnBill: f.classification === 'PURE_AGENT_RULE33' ? gstin : undefined,
      clientOpId: opId,
    },
  };
}

export interface LegForm {
  mode: LegMode;
  carrier: string;
  flightNumber: string;
  pnr: string;
  from: string;
  to: string;
  dateInput: string;
  depTime: string;
  arrTime: string;
  hotelName: string;
  confirmation: string;
}

export type LegErrors = Partial<Record<'carrier' | 'flightNumber' | 'from' | 'to' | 'date' | 'depTime' | 'arrTime' | 'hotelName', string>>;

export function buildLeg(f: LegForm): { ok: true; payload: NewLegPayload } | { ok: false; errors: LegErrors } {
  const errors: LegErrors = {};
  const date = parseDob(f.dateInput);
  if (!date) errors.date = 'Enter the date as DD/MM/YYYY';
  const dep = date ? istInstant(date, f.depTime) : null;
  if (date && !dep) errors.depTime = 'Use HH:MM, e.g. 10:15';
  let arr: string | null | undefined;
  if (f.arrTime.trim()) {
    arr = date ? istInstant(date, f.arrTime) : null;
    if (date && !arr) errors.arrTime = 'Use HH:MM, e.g. 11:45';
  }
  if (f.mode === 'FLIGHT') {
    if (!/^[A-Za-z0-9]{2}$/.test(f.carrier.trim())) errors.carrier = 'Airline code, e.g. 6E, AI, QP';
    if (!f.flightNumber.trim()) errors.flightNumber = 'Enter the flight number';
    if (f.from.trim() && !/^[A-Za-z]{3}$/.test(f.from.trim())) errors.from = '3-letter airport code';
    if (f.to.trim() && !/^[A-Za-z]{3}$/.test(f.to.trim())) errors.to = '3-letter airport code';
  }
  if (f.mode === 'HOTEL' && !f.hotelName.trim()) errors.hotelName = 'Enter the hotel name';
  if (Object.keys(errors).length || !dep) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      mode: f.mode,
      carrierCode: f.mode === 'FLIGHT' ? f.carrier.trim().toUpperCase() : undefined,
      flightNumber: f.mode === 'FLIGHT' ? f.flightNumber.trim() : undefined,
      pnr: f.pnr.trim() ? f.pnr.trim().toUpperCase() : undefined,
      originIata: f.from.trim() ? f.from.trim().toUpperCase() : undefined,
      destIata: f.to.trim() ? f.to.trim().toUpperCase() : undefined,
      depAt: dep,
      arrAt: arr ?? undefined,
      hotelName: f.mode === 'HOTEL' ? f.hotelName.trim() : undefined,
      confirmationNo: f.confirmation.trim() || undefined,
      bookedBy: 'ARTIST_OOP',
    },
  };
}

/** "11.5" or "11,5" or "11500 g" → grams. Weights are whole grams to avoid floating-point drift. */
export function kgToGrams(input: string): number | null {
  const s = input.trim().toLowerCase().replace(',', '.');
  const g = s.match(/^(\d+)\s*g$/);
  if (g) return Number(g[1]);
  const kg = s.replace(/\s*kg$/, '');
  if (!/^\d+(\.\d{1,3})?$/.test(kg)) return null;
  const grams = Math.round(Number(kg) * 1000);
  return grams > 0 && grams <= 100_000 ? grams : null;
}

export interface GearForm {
  name: string;
  weight: string;
  cabin: boolean;
  lithium: boolean;
}

export function buildGear(f: GearForm): { ok: true; payload: { name: string; weightGrams: number; cabin: boolean; lithium: boolean } } | { ok: false; errors: Partial<Record<'name' | 'weight', string>> } {
  const errors: Partial<Record<'name' | 'weight', string>> = {};
  if (!f.name.trim()) errors.name = 'Enter a name, e.g. Strat in hard case';
  const grams = kgToGrams(f.weight);
  if (grams === null) errors.weight = 'Enter the weight in kg, e.g. 11.5';
  if (Object.keys(errors).length || grams === null) return { ok: false, errors };
  return { ok: true, payload: { name: f.name.trim(), weightGrams: grams, cabin: f.cabin, lithium: f.lithium } };
}

export interface DealForm {
  fee: string;
  landed: boolean;
  commissionPercent: string;
  commissionOnNet: boolean;
}

export function buildDeal(f: DealForm): { ok: true; patch: FinancialsPatch } | { ok: false; errors: Partial<Record<'fee' | 'commission', string>> } {
  const errors: Partial<Record<'fee' | 'commission', string>> = {};
  const fee = rupeesToPaise(f.fee);
  if (fee === null) errors.fee = 'Enter the fee in rupees';
  const pct = f.commissionPercent.trim() === '' ? 0 : Number(f.commissionPercent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 50) errors.commission = 'Enter a percentage between 0 and 50';
  if (Object.keys(errors).length || fee === null) return { ok: false, errors };
  return { ok: true, patch: { grossFeePaise: fee, dealStructure: f.landed ? 'LANDED' : 'PLUS_TRAVEL', commissionBps: Math.round(pct * 100), commissionBase: f.commissionOnNet ? 'NET_AFTER_AGREED_EXPENSES' : 'GROSS_FEE' } };
}
