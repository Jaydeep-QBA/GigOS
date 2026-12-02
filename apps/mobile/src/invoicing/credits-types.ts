export type RightsType = 'WORK_FOR_HIRE' | 'PERFORMER_ROYALTY_RETAINED';

export interface CreditLine {
  id?: string;
  musicianUserId: string | null;
  legalName: string;
  stageName: string;
  role: string;
  ipiId: string;
  iprsId: string;
  isamraId: string;
  rightsType: RightsType;
  publishingPct: number | null;
  feePaise: number;
}

export interface CreditSheet {
  id: string;
  gigId: string;
  workspaceId: string;
  version: number;
  status: 'DRAFT' | 'AWAITING_PRODUCER' | 'CO_SIGNED' | 'DISPUTED' | 'SUPERSEDED';
  trackTitle: string;
  composer: string | null;
  producerName: string | null;
  producerPhone: string | null;
  producerEmail: string | null;
  label: string | null;
  studio: string | null;
  sessionDate: string;
  cosignedAt: string | null;
  signerName: string | null;
  disputeComment: string | null;
  requestedAt: string | null;
  lines: CreditLine[];
}

export interface CreditSheetInput {
  trackTitle: string;
  composer?: string | null;
  producerName?: string | null;
  producerPhone?: string | null;
  producerEmail?: string | null;
  label?: string | null;
  studio?: string | null;
  lines: Omit<CreditLine, 'id'>[];
}

export interface DiscographyItem {
  sheetId: string;
  trackTitle: string;
  role: string;
  rightsType: RightsType;
  publishingPct: number | null;
  sessionDate: string;
  producerName: string | null;
  label: string | null;
  studio: string | null;
  workspaceName: string;
  cosignedAt: string;
  ipiId: string | null;
  iprsId: string | null;
  isamraId: string | null;
}
