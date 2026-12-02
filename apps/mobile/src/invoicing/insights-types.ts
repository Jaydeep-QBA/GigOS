export interface Snapshot {
  asOf: string;
  money: boolean;
  pipeline?: { count: number; grossPaise: number; netEstimatePaise: number; previousGrossPaise: number; changePercent: number | null; items: { gigId: string; title: string; date: string; feePaise: number }[] };
  holds?: { count: number; valuePaise: number; soonestExpiry: string | null; items: { gigId: string; title: string; date: string; status: string; feePaise: number; expiresAt: string | null }[] };
  unbilled?: { count: number; totalPaise: number };
  overdue?: { count: number; principalPaise: number; interestPaise: number; items: { invoiceId: string; number: string; client: string; daysOverdue: number; principalPaise: number; interestPaise: number }[] };
}

export interface Cashflow {
  asOf: string;
  thresholdPaise: number;
  horizons: { days: number; confirmedPipelinePaise: number; invoicedReceivablesPaise: number; overdueOver15Paise: number; overdueMsmeBreachPaise: number; realizedCashPaise: number }[];
  yieldByCategory: { category: string; gigs: number; grossPaise: number; netPaise: number; netPerGigPaise: number; marginPercent: number }[];
  weeks: { start: string; inflowPaise: number; trough: boolean }[];
}

export interface ClientSpeed {
  thresholdDays: number;
  clients: { clientId: string; name: string; avgDays: number | null; paidInvoices: number }[];
}

export interface LoadSpan {
  from: string;
  to: string;
  days: number;
}
