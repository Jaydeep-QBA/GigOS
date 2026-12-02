export interface ContractClauses {
  advancePercent: number;
  balanceDueDays: number;
  cancellation: { minDaysBefore: number; feePercent: number }[];
  soundcheckMinutes: number;
  subPolicy: 'WITH_CONSENT' | 'NOT_ALLOWED';
  recordingForPromotion: boolean;
  forceMajeure: boolean;
  safeVenue: boolean;
}

export interface Contract {
  id: string;
  gigId: string;
  workspaceId: string;
  version: number;
  kind: 'PERFORMANCE' | 'STUDIO_SESSION';
  status: 'DRAFT' | 'SENT' | 'SIGNED' | 'DECLINED' | 'CANCELLED';
  clauses: ContractClauses;
  feePaise: number;
  feeIncludesTravel: boolean;
  clientName: string | null;
  signerPhone: string | null;
  signerEmail: string | null;
  sentAt: string | null;
  signedAt: string | null;
  signerName: string | null;
  declineComment: string | null;
  gigNote: string | null;
  templateVersion: string;
  docSha256: string | null;
  pdfSha256: string | null;
  advanceInvoice: { percent: number; amountPaise: number } | null;
}

export interface ContractDoc {
  title: string;
  version: string;
  vetted: boolean;
  intro: string[];
  sections: { heading: string; paragraphs: string[] }[];
  footer: string;
}
