export interface NoticeState {
  eligible: { ok: true } | { ok: false; reason: string };
  draft: { subject: string; body: string; whatsappText: string } | null;
  channels: { email: string | null; whatsapp: string | null };
  consented: boolean;
  nextAllowedOn: string | null;
  history: { id: string; at: string; channel: 'EMAIL' | 'WHATSAPP'; recipient: string; status: 'SENT' | 'FAILED'; error: string | null; sha256: string }[];
}

export interface EvidenceItem {
  id: string;
  kind: string;
  sourceChannel: string;
  contentType: string | null;
  sizeBytes: number;
  sha256: string;
  receivedAt: string;
  gigTitle: string | null;
}
