import { describe, expect, it } from 'vitest';
import { advancePrompt, loadSpans, pctChange, weeklyInflow, weekStart } from '../src/insights.js';
import { balanceVoucher, DEFAULT_LEDGERS, tallyXml, trialBalance, voucherTotals, type TallyVoucher } from '../src/tally.js';

describe('home tile helpers', () => {
  it('works out the change against the last 30 days', () => {
    expect(pctChange(385_000, 326_000)).toBe(18.1);
    expect(pctChange(100, 200)).toBe(-50);
    expect(pctChange(0, 0)).toBe(0);
    expect(pctChange(500, 0)).toBeNull();
  });
});

describe('cash-flow troughs', () => {
  it('starts weeks on Monday', () => {
    expect(weekStart('2026-12-02')).toBe('2026-11-30'); // a Wednesday
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // Sunday
  });
  it('marks weeks whose projected inflow is below the threshold', () => {
    const w = weeklyInflow([{ date: '2026-12-02', paise: 5_000_000 }, { date: '2026-12-03', paise: 1_000_000 }, { date: '2026-12-16', paise: 200_000 }], '2026-12-01', 3, 3_000_000);
    expect(w).toEqual([
      { start: '2026-11-30', inflowPaise: 6_000_000, trough: false },
      { start: '2026-12-07', inflowPaise: 0, trough: true },
      { start: '2026-12-14', inflowPaise: 200_000, trough: true },
    ]);
  });
});

describe('schedule load (US-11.05)', () => {
  it('warns only for more than five show days in a row', () => {
    expect(loadSpans(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'])).toEqual([]);
    expect(loadSpans(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])).toEqual([{ from: '2026-12-01', to: '2026-12-06', days: 6 }]);
  });
  it('a rest day breaks the run, and repeated days count once', () => {
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-10'];
    expect(loadSpans(days)).toEqual([{ from: '2026-12-05', to: '2026-12-10', days: 6 }]);
  });
});

describe('advance prompt (US-11.04)', () => {
  it('speaks only when the client pays slower than the threshold', () => {
    expect(advancePrompt(52).text).toContain('usually pays in 52 days');
    expect(advancePrompt(45)).toEqual({ show: false, text: null });
    expect(advancePrompt(null).show).toBe(false);
    expect(advancePrompt(40, 30).show).toBe(true);
  });
});

const sale: TallyVoucher = {
  type: 'Sales', date: '2026-11-30', number: 'INV-2026-27/001', narration: 'Pune Arena Afterparty',
  entries: [
    { ledger: 'Percept Live', paise: 14_750_000, debit: true },
    { ledger: DEFAULT_LEDGERS.sales, paise: 12_500_000, debit: false },
    { ledger: DEFAULT_LEDGERS.outputCgst, paise: 1_125_000, debit: false },
    { ledger: DEFAULT_LEDGERS.outputSgst, paise: 1_125_000, debit: false },
  ],
};

describe('Tally export', () => {
  it('sums debits and credits and balances a rounding gap of up to a rupee', () => {
    expect(voucherTotals(sale)).toEqual({ debit: 14_750_000, credit: 14_750_000 });
    const off = balanceVoucher({ ...sale, entries: [{ ledger: 'Percept Live', paise: 14_750_050, debit: true }, ...sale.entries.slice(1)] }, DEFAULT_LEDGERS.roundOff);
    expect(voucherTotals(off).debit).toBe(voucherTotals(off).credit);
    expect(off.entries.at(-1)).toEqual({ ledger: 'Round Off', paise: 50, debit: false });
    expect(() => balanceVoucher({ ...sale, entries: [{ ledger: 'Percept Live', paise: 14_760_000, debit: true }, ...sale.entries.slice(1)] }, 'Round Off')).toThrow(/out of balance/);
  });
  it('writes Tally’s import XML with debits negative, ledger masters and escaped text', () => {
    const x = tallyXml('The Kaveri Collective LLP', [{ ...sale, narration: 'Rock & Roll <live>' }], DEFAULT_LEDGERS, new Set(['Percept Live']));
    expect(x).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(x).toContain('<SVCURRENTCOMPANY>The Kaveri Collective LLP</SVCURRENTCOMPANY>');
    expect(x).toContain('<LEDGER NAME="Percept Live" ACTION="Create"><NAME>Percept Live</NAME><PARENT>Sundry Debtors</PARENT>');
    expect(x).toContain('<PARENT>Duties &amp; Taxes</PARENT>');
    expect(x).toContain('<DATE>20261130</DATE>');
    expect(x).toContain('<LEDGERNAME>Percept Live</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-147500.00</AMOUNT>');
    expect(x).toContain('<LEDGERNAME>Performance Fees</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>125000.00</AMOUNT>');
    expect(x).toContain('Rock &amp; Roll &lt;live&gt;');
  });
  it('gives a trial balance that agrees', () => {
    const receipt: TallyVoucher = { type: 'Receipt', date: '2026-12-20', number: 'R1', narration: '', entries: [{ ledger: 'Bank Account', paise: 13_000_000, debit: true }, { ledger: 'TDS Receivable', paise: 1_750_000, debit: true }, { ledger: 'Percept Live', paise: 14_750_000, debit: false }] };
    const tb = trialBalance([sale, receipt], 'Round Off');
    expect(tb.find((r) => r.ledger === 'Percept Live')).toEqual({ ledger: 'Percept Live', debit: 14_750_000, credit: 14_750_000 });
    expect(tb.reduce((a, r) => a + r.debit, 0)).toBe(tb.reduce((a, r) => a + r.credit, 0));
  });
});
