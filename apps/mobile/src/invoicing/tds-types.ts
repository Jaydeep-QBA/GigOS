export type ReconStatus = 'PENDING' | 'MATCHED' | 'MISSING_IN_26AS' | 'MISMATCH' | 'TIMING_LAG';
export type Quarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

interface Totals { expectedPaise: number; deductedPaise: number; in26asPaise: number }

export interface TdsLine {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  client: string;
  section: string;
  expectedPaise: number;
  deductedPaise: number;
  in26asPaise: number | null;
  status: ReconStatus;
  note: string | null;
}

export interface TdsLedger {
  fys: { fy: string; totals: Totals; quarters: { quarter: Quarter; totals: Totals; deductors: { tan: string; name: string; totals: Totals; lines: TdsLine[] }[] }[] }[];
  totals: Totals;
  lastImport: { at: string; fy: string; format: string; entries: number } | null;
}

export interface TdsReconItem {
  ledgerId: string;
  invoiceId: string;
  invoiceNumber: string;
  client: string;
  tan: string;
  fy: string;
  quarter: Quarter;
  expectedPaise: number;
  deductedPaise: number;
  in26asPaise: number | null;
  note: string | null;
  draft?: { to: string | null; subject: string; body: string };
}

export interface TdsImportResult {
  importId: string;
  format: string;
  fy: string;
  entriesRead: number;
  skipped: { row: number; reason: string }[];
  counts: Record<ReconStatus, number>;
  missingIn26as: TdsReconItem[];
  mismatched: TdsReconItem[];
  timingLag: TdsReconItem[];
  matched: number;
  unclaimed: { deductorTan: string; deductorName: string; section: string; date: string; grossPaise: number; tdsPaise: number; depositedPaise: number }[];
}
