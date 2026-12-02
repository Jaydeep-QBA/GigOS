import type { Paise } from './money.js';

/**
 * Tally Prime import (US-11.06). Vouchers go out as the XML Tally's "Import Data" accepts. Every voucher must balance to the
 * paisa; a small round-off (up to ₹1) goes to a Round Off ledger so the books still agree with the invoice total.
 */

export type TallyVoucherType = 'Sales' | 'Credit Note' | 'Receipt' | 'Payment';

export interface TallyEntry {
  ledger: string;
  paise: Paise;
  /** True for a debit. */
  debit: boolean;
}
export interface TallyVoucher {
  type: TallyVoucherType;
  /** YYYY-MM-DD */
  date: string;
  number: string;
  narration: string;
  entries: TallyEntry[];
}

/** Ledger names the books use, changeable by the artist or the CA to match their Tally company. */
export interface LedgerMap {
  sales: string;
  salesReturns: string;
  pureAgent: string;
  outputCgst: string;
  outputSgst: string;
  outputIgst: string;
  bank: string;
  tdsReceivable: string;
  roundOff: string;
  cash: string;
  /** Expense ledger by category. */
  expense: Record<string, string>;
  expenseDefault: string;
}

export const DEFAULT_LEDGERS: LedgerMap = {
  sales: 'Performance Fees',
  salesReturns: 'Performance Fees Returns',
  pureAgent: 'Reimbursements Received (Pure Agent)',
  outputCgst: 'Output CGST',
  outputSgst: 'Output SGST',
  outputIgst: 'Output IGST',
  bank: 'Bank Account',
  tdsReceivable: 'TDS Receivable',
  roundOff: 'Round Off',
  cash: 'Cash',
  expense: { FLIGHT: 'Travel Expenses', TRAIN: 'Travel Expenses', HOTEL: 'Stay Expenses', CAB_TOLL: 'Local Conveyance', EXCESS_BAGGAGE: 'Excess Baggage', MEALS: 'Meals', BACKLINE: 'Backline Rental' },
  expenseDefault: 'Other Expenses',
};

/** Which Tally group each kind of ledger lives under. */
const PARENT: Record<string, string> = {};
export const ledgerParent = (name: string, m: LedgerMap, partyNames: ReadonlySet<string>): string => {
  if (partyNames.has(name)) return 'Sundry Debtors';
  if (name === m.sales || name === m.pureAgent) return 'Sales Accounts';
  if (name === m.salesReturns) return 'Sales Accounts';
  if (name === m.outputCgst || name === m.outputSgst || name === m.outputIgst) return 'Duties & Taxes';
  if (name === m.bank) return 'Bank Accounts';
  if (name === m.cash) return 'Cash-in-Hand';
  if (name === m.tdsReceivable) return 'Current Assets';
  if (name === m.roundOff) return 'Indirect Expenses';
  return PARENT[name] ?? 'Indirect Expenses';
};

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const ymd = (d: string) => d.replace(/-/g, '');
const money = (paise: Paise) => (paise / 100).toFixed(2);

/** Debits and credits of a voucher, in paise. */
export function voucherTotals(v: Pick<TallyVoucher, 'entries'>): { debit: Paise; credit: Paise } {
  let debit = 0;
  let credit = 0;
  for (const e of v.entries) {
    if (e.debit) debit += e.paise;
    else credit += e.paise;
  }
  return { debit, credit };
}

/** Add a round-off entry when the voucher is out by up to ₹1; refuse anything bigger. */
export function balanceVoucher(v: TallyVoucher, roundOffLedger: string): TallyVoucher {
  const { debit, credit } = voucherTotals(v);
  const diff = debit - credit;
  if (diff === 0) return v;
  if (Math.abs(diff) > 100) throw new Error(`Voucher ${v.number} is out of balance by ${money(Math.abs(diff))}`);
  return { ...v, entries: [...v.entries, { ledger: roundOffLedger, paise: Math.abs(diff), debit: diff < 0 }] };
}

export function tallyXml(company: string, vouchers: readonly TallyVoucher[], ledgers: LedgerMap, partyNames: ReadonlySet<string>): string {
  const names = new Set<string>();
  for (const v of vouchers) for (const e of v.entries) names.add(e.ledger);
  const masters = [...names].sort().map((n) => `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xml(n)}" ACTION="Create"><NAME>${xml(n)}</NAME><PARENT>${xml(ledgerParent(n, ledgers, partyNames))}</PARENT></LEDGER></TALLYMESSAGE>`);
  const body = vouchers.map((raw) => {
    const v = balanceVoucher(raw, ledgers.roundOff);
    const lines = v.entries
      .map((e) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${e.debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${e.debit ? '-' : ''}${money(e.paise)}</AMOUNT></ALLLEDGERENTRIES.LIST>`)
      .join('');
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${xml(v.type)}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${ymd(v.date)}</DATE><VOUCHERTYPENAME>${xml(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${xml(v.number)}</VOUCHERNUMBER><NARRATION>${xml(v.narration)}</NARRATION>${lines}</VOUCHER></TALLYMESSAGE>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${masters.join('')}${body.join('')}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n`;
}

export interface TrialBalanceRow {
  ledger: string;
  debit: Paise;
  credit: Paise;
}

/** Trial balance of a set of vouchers: the figure a reference import into a clean Tally company must reproduce. */
export function trialBalance(vouchers: readonly TallyVoucher[], roundOffLedger: string): TrialBalanceRow[] {
  const m = new Map<string, TrialBalanceRow>();
  for (const raw of vouchers) {
    for (const e of balanceVoucher(raw, roundOffLedger).entries) {
      const r = m.get(e.ledger) ?? { ledger: e.ledger, debit: 0, credit: 0 };
      if (e.debit) r.debit += e.paise;
      else r.credit += e.paise;
      m.set(e.ledger, r);
    }
  }
  return [...m.values()].sort((a, b) => a.ledger.localeCompare(b.ledger));
}
