import { describe, expect, it } from 'vitest';
import {
  deductorEmail, detectFormat, dominantFy, entriesFromRecords, parse26asText, parseAisJson, parseAmountPaise, parseCsvRecords, parseDateLoose,
  reconcile, tdsLedgerCsv, type TdsLedgerRow, type TdsEntry,
} from '../src/index.js';

// Anonymised samples: invented deductors and TANs, the same three deductions in each format.
const AIS_JSON = JSON.stringify({
  AIS: { tdsTcsInformation: [{ informationSource: 'TDS', details: [
    { deductorName: 'ACME EVENTS PVT LTD', deductorTAN: 'MUMA00001A', section: '194J', transactionDate: '12/06/2026', amountPaidCredited: '125000.00', taxDeducted: '12500.00', taxDeposited: '12500.00' },
    { deductorName: 'SAMPLE CORP', deductorTAN: 'DELA00002B', section: '194J', transactionDate: '20/08/2026', amountPaidCredited: '50000.00', taxDeducted: '5000.00', taxDeposited: '5000.00' },
    { deductorName: 'DEMO MEDIA', deductorTAN: 'BLRX00003C', section: '194C', transactionDate: '05/11/2026', amountPaidCredited: '100000.00', taxDeducted: '2000.00', taxDeposited: '2000.00' },
  ] }] },
});

const CSV = `Name of Deductor,TAN of Deductor,Section,Transaction Date,Amount Paid / Credited (Rs.),Tax Deducted (Rs.),TDS Deposited (Rs.)
ACME EVENTS PVT LTD,MUMA00001A,194J,12-Jun-2026,"1,25,000.00","12,500.00","12,500.00"
"SAMPLE CORP",DELA00002B,194J,20-Aug-2026,"50,000.00","5,000.00","5,000.00"
DEMO MEDIA,BLRX00003C,194C,05-Nov-2026,"1,00,000.00","2,000.00","2,000.00"
`;

const TEXT_26AS = [
  'Annual Tax Statement (Form 26AS) - ANONYMISED SAMPLE',
  'PART-I - Details of Tax Deducted at Source',
  'Sr. No.^Name of Deductor^TAN of Deductor^Total Amount Paid/Credited^Total Tax Deducted^Total TDS Deposited',
  '1^ACME EVENTS PVT LTD^MUMA00001A^125000.00^12500.00^12500.00',
  '^^^Section^Transaction Date^Status of Booking^Date of Booking^Remarks^Amount Paid/Credited^Tax Deducted^TDS Deposited',
  '^^^194J^12-Jun-2026^F^15-Jul-2026^-^125000.00^12500.00^12500.00',
  '2^SAMPLE CORP^DELA00002B^50000.00^5000.00^5000.00',
  '^^^194J^20-Aug-2026^F^15-Oct-2026^-^50000.00^5000.00^5000.00',
  '3^DEMO MEDIA^BLRX00003C^100000.00^2000.00^2000.00',
  '^^^194C^05-Nov-2026^F^15-Jan-2027^-^100000.00^2000.00^2000.00',
].join('\n');

const WANT: TdsEntry[] = [
  { deductorTan: 'MUMA00001A', deductorName: 'ACME EVENTS PVT LTD', section: '194J', date: '2026-06-12', grossPaise: 12500000, tdsPaise: 1250000, depositedPaise: 1250000 },
  { deductorTan: 'DELA00002B', deductorName: 'SAMPLE CORP', section: '194J', date: '2026-08-20', grossPaise: 5000000, tdsPaise: 500000, depositedPaise: 500000 },
  { deductorTan: 'BLRX00003C', deductorName: 'DEMO MEDIA', section: '194C', date: '2026-11-05', grossPaise: 10000000, tdsPaise: 200000, depositedPaise: 200000 },
];

describe('parsing 26AS / AIS files (US-08.04 AC-1, AC-5)', () => {
  it('reads AIS JSON wherever the entries sit in the document', () => {
    const r = parseAisJson(AIS_JSON);
    expect(r.skipped).toEqual([]);
    expect(r.entries).toEqual(WANT.map((e) => ({ ...e, deductorName: e.deductorName })));
  });
  it('reads CSV with quoted, Indian-grouped amounts and either date style', () => {
    const r = entriesFromRecords(parseCsvRecords(CSV));
    expect(r.skipped).toEqual([]);
    expect(r.entries).toEqual(WANT);
  });
  it('reads the "^"-separated Form 26AS text file', () => {
    const r = parse26asText(TEXT_26AS);
    expect(r.skipped).toEqual([]);
    expect(r.entries).toEqual(WANT);
  });
  it('reads rows that came out of an Excel sheet (serial dates, numeric cells)', () => {
    const r = entriesFromRecords([{ 'Deductor TAN': 'MUMA00001A', 'Transaction Date': 46185, 'Amount Paid': 125000, 'Tax Deducted': 12500 }]);
    expect(r.entries[0]).toMatchObject({ date: '2026-06-12', grossPaise: 12500000, tdsPaise: 1250000, depositedPaise: 1250000 });
  });
  it('recognises the format from the bytes', () => {
    const b = (s: string) => new TextEncoder().encode(s);
    expect(detectFormat(b(AIS_JSON))).toBe('AIS_JSON');
    expect(detectFormat(b(CSV))).toBe('CSV');
    expect(detectFormat(b(TEXT_26AS))).toBe('26AS_TEXT');
    expect(detectFormat(Uint8Array.from([0x50, 0x4b, 3, 4]))).toBe('EXCEL');
    expect(detectFormat(b('hello'))).toBeNull();
  });
  it('reports rows it cannot use instead of dropping them', () => {
    const r = entriesFromRecords(parseCsvRecords('TAN,Date,Amount Paid,Tax Deducted\nBADTAN,12-Jun-2026,100,10\nMUMA00001A,not a date,100,10\nMUMA00001A,12-Jun-2026,100,10\n'));
    expect(r.entries).toHaveLength(1);
    expect(r.skipped).toEqual([{ row: 1, reason: 'No valid deductor TAN' }, { row: 2, reason: 'No readable transaction date' }]);
    expect(parseAisJson('{oops').skipped[0]!.reason).toMatch(/not valid JSON/);
  });
  it('parses dates and amounts strictly', () => {
    expect(parseDateLoose('31-02-2026')).toBeNull();
    expect(parseDateLoose('2026-04-01')).toBe('2026-04-01');
    expect(parseAmountPaise('₹ 1,25,000.50')).toBe(12500050);
    expect(parseAmountPaise('n/a')).toBeNull();
  });
});

const row = (o: Partial<TdsLedgerRow> & { id: string }): TdsLedgerRow => ({
  fy: '2026-27', quarter: 'Q1', tan: 'MUMA00001A', section: '393_1', expectedPaise: 1250000, deductedPaise: 1250000, grossPaise: 12500000, invoiceTotalPaise: 14750000, ...o,
});

describe('reconciling against the ledger (US-08.04 AC-2..4)', () => {
  it('matches by TAN, quarter, gross and TDS deposited, treating 194J and 393(1) alike', () => {
    const r = reconcile([row({ id: 'a' })], WANT, '2026-27');
    expect(r.rows).toEqual([{ id: 'a', status: 'MATCHED', in26asPaise: 1250000, note: null, entry: WANT[0] }]);
    expect(r.unclaimed).toEqual([WANT[1], WANT[2]]);
  });
  it('accepts the invoice total as the gross when the deductor ignored Circular 23/2017', () => {
    const e = { ...WANT[0]!, grossPaise: 14750000 };
    expect(reconcile([row({ id: 'a' })], [e], '2026-27').rows[0]!.status).toBe('MATCHED');
  });
  it('bucket 1: deducted but missing in 26AS', () => {
    const r = reconcile([row({ id: 'a', tan: 'PUNA00009Z' })], WANT, '2026-27');
    expect(r.rows[0]).toMatchObject({ status: 'MISSING_IN_26AS', in26asPaise: null });
    expect(r.counts.MISSING_IN_26AS).toBe(1);
  });
  it('bucket 2: amount, section or quarter differs', () => {
    const lower = [{ ...WANT[0]!, depositedPaise: 1000000, tdsPaise: 1000000 }];
    const a = reconcile([row({ id: 'a' })], lower, '2026-27').rows[0]!;
    expect(a.status).toBe('MISMATCH');
    expect(a.note).toMatch(/TDS deposited is ₹10,000 in 26AS against ₹12,500/);
    expect(a.in26asPaise).toBe(1000000);
    const sec = reconcile([row({ id: 'b', tan: 'BLRX00003C', quarter: 'Q3', expectedPaise: 200000, deductedPaise: 200000, grossPaise: 10000000 })], WANT, '2026-27').rows[0]!;
    expect(sec.status).toBe('MISMATCH');
    expect(sec.note).toMatch(/section is 194C in 26AS against 393\(1\) \[194J\]/);
    const q = reconcile([row({ id: 'c', quarter: 'Q2' })], WANT, '2026-27').rows[0]!;
    expect(q.status).toBe('MISMATCH');
    expect(q.note).toMatch(/falls in Q1, your ledger has Q2/);
  });
  it('bucket 3: invoiced in one FY, deducted in the next', () => {
    const lag = { ...WANT[0]!, date: '2027-04-10' };
    const r = reconcile([row({ id: 'a', fy: '2026-27', quarter: 'Q4' })], [lag], '2027-28');
    expect(r.rows[0]).toMatchObject({ id: 'a', status: 'TIMING_LAG', in26asPaise: 1250000 });
    expect(r.rows[0]!.note).toMatch(/Invoiced in FY 2026-27; the deduction is in FY 2027-28/);
  });
  it('one entry settles one row; a second identical row is then missing', () => {
    const r = reconcile([row({ id: 'a' }), row({ id: 'b' })], WANT, '2026-27');
    expect(r.rows.map((x) => x.status).sort()).toEqual(['MATCHED', 'MISSING_IN_26AS']);
  });
  it('leaves a row with nothing deducted pending, and ignores other years', () => {
    const r = reconcile([row({ id: 'a', deductedPaise: 0, tan: 'PUNA00009Z' }), row({ id: 'z', fy: '2025-26', deductedPaise: 0 })], WANT, '2026-27');
    expect(r.rows).toEqual([{ id: 'a', status: 'PENDING', in26asPaise: null, note: null, entry: null }]);
  });
  it('matches on the expected TDS when the payment is not logged yet', () => {
    expect(reconcile([row({ id: 'a', deductedPaise: 0 })], WANT, '2026-27').rows[0]!.status).toBe('MATCHED');
  });
  it('names the year a file covers', () => {
    expect(dominantFy(WANT)).toBe('2026-27');
    expect(dominantFy([])).toBeNull();
  });
});

describe('deductor email and ledger CSV', () => {
  it('drafts a polite request for a missing deduction', () => {
    const d = deductorEmail({ deductorName: 'ACME EVENTS PVT LTD', tan: 'MUMA00001A', fy: '2026-27', quarter: 'Q1', invoiceNumber: 'SL/26-27/0001', invoiceDate: '12 Jun 2026', grossPaise: 12500000, tdsPaise: 1250000, artistName: 'Asha Rao' });
    expect(d.subject).toContain('₹12,500');
    expect(d.body).toContain('Form 16A');
    expect(d.body).toContain('MUMA00001A');
    expect(d.body.endsWith('Asha Rao')).toBe(true);
  });
  it('exports the ledger as CSV and keeps client names from running as formulas', () => {
    const csv = tdsLedgerCsv([{ fy: '2026-27', quarter: 'Q1', tan: 'MUMA00001A', client: '=HYPERLINK("x")', invoiceNumber: 'A/1', section: '393_1', expectedPaise: 1250000, deductedPaise: 1250000, in26asPaise: null, status: 'PENDING' }]);
    const [head, line] = csv.trim().split('\n');
    expect(head).toBe('FY,Quarter,Deductor TAN,Client,Invoice,Section,Expected TDS (INR),Deducted TDS (INR),In 26AS (INR),Status');
    expect(line).toBe('2026-27,Q1,MUMA00001A,"\'=HYPERLINK(""x"")",A/1,393_1,12500.00,12500.00,,Not yet checked');
  });
});
