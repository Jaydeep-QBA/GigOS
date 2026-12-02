/** What the phone company has told us about a WhatsApp message. */
export interface Delivery {
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  deliveredAt: string | null;
  readAt: string | null;
  failure: string | null;
  /** The same message sent by email after WhatsApp could not deliver it. */
  fallback: 'SENT' | 'FAILED' | null;
}

export interface SendNowState {
  available: boolean;
  reason: string | null;
  preview: { channel: 'WHATSAPP' | 'EMAIL'; to: string; text: string; subject: string | null } | null;
  lastManualAt: string | null;
}

export interface PaymentLinkState {
  available: boolean;
  reason: string | null;
  link: { url: string; amountPaise: number; expiresAt: string; status: 'ACTIVE' | 'PAID' | 'CANCELLED' | 'EXPIRED'; stale: boolean } | null;
  fee: { percent: string; feePaise: number; youReceivePaise: number; note: string } | null;
  shareText: string | null;
}

export interface UpiState {
  available: boolean;
  reason: string | null;
  amountPaise: number;
  vpa: string | null;
  uri: string | null;
  qrDataUrl: string | null;
}

export interface GatewayEvent {
  id: string;
  paymentId: string;
  invoiceId: string | null;
  amountPaise: number;
  status: string;
  reason: string | null;
  at: string;
}

export interface NoticeState {
  eligible: { ok: true } | { ok: false; reason: string };
  draft: { subject: string; body: string; whatsappText: string } | null;
  channels: { email: string | null; whatsapp: string | null };
  consented: boolean;
  nextAllowedOn: string | null;
  history: { id: string; at: string; channel: 'EMAIL' | 'WHATSAPP'; recipient: string; status: 'SENT' | 'FAILED'; error: string | null; sha256: string; delivery: Delivery | null }[];
}

export interface EvidenceItem {
  id: string;
  kind: string;
  sourceChannel: string;
  contentType: string | null;
  sizeBytes: number;
  sha256: string;
  receivedAt: string;
  receivedAtIst?: string;
  gigTitle: string | null;
  worm?: boolean;
  lastCheck?: 'MATCH' | 'MISMATCH' | 'UNREADABLE' | null;
}

export interface EvidenceFilter { gigId?: string; clientId?: string; channel?: string; from?: string; to?: string }

export interface EvidenceCheck { result: 'MATCH' | 'MISMATCH' | 'UNREADABLE'; expected: string; actual: string | null; incident: boolean }

export interface Gstr1Summary {
  period: { kind: 'MONTH' | 'QUARTER'; fp: string; from: string; to: string } | null;
  ready: boolean;
  reason: string | null;
  supplier: { legalName: string; gstin: string } | null;
  counts: { invoices: number; creditNotes: number; debitNotes: number; cancelled: number; b2b: number; b2cl: number; b2cs: number; nilRated: number };
  totals: { taxable: number; igst: number; cgst: number; sgst: number };
}
