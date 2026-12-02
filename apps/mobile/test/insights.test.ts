import { describe, expect, it } from 'vitest';
import type { Cashflow, ClientSpeed, Snapshot } from '../src/invoicing/api';
import { cashflowRows, snapshotTiles, speedLines } from '../src/invoicing/viewmodel';

const snap: Snapshot = {
  asOf: '2026-12-01', money: true,
  pipeline: { count: 2, grossPaise: 20_000_000, netEstimatePaise: 15_000_000, previousGrossPaise: 0, changePercent: null, items: [] },
  holds: { count: 0, valuePaise: 0, soonestExpiry: null, items: [] },
  unbilled: { count: 1, totalPaise: 500_000 },
  overdue: { count: 0, principalPaise: 0, interestPaise: 0, items: [] },
};

describe('insights view', () => {
  it('shows four tiles for a manager and none for crew', () => {
    expect(snapshotTiles(snap)).toHaveLength(4);
    expect(snapshotTiles({ asOf: '2026-12-01', money: false })).toEqual([]);
  });
  it('labels a first month as new, not a percentage', () => {
    expect(snapshotTiles(snap)[0]!.lines).toContain('New this month');
  });
  it('lists every horizon', () => {
    const c: Cashflow = { asOf: '2026-12-01', thresholdPaise: 0, yieldByCategory: [], weeks: [], horizons: [30, 60, 90].map((days) => ({ days, confirmedPipelinePaise: 0, invoicedReceivablesPaise: 0, overdueOver15Paise: 0, overdueMsmeBreachPaise: 0, realizedCashPaise: 0 })) };
    expect(cashflowRows(c).map((r) => r.days)).toEqual([30, 60, 90]);
  });
  it('speaks plainly about payment speed', () => {
    const s: ClientSpeed = { thresholdDays: 45, clients: [{ clientId: 'c', name: 'Percept', avgDays: 52, paidInvoices: 3 }] };
    expect(speedLines(s).join(' ')).toContain('Percept');
  });
});
