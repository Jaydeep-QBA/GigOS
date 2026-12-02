export interface RightsItem {
  id: string;
  kind: 'EXPORT' | 'ERASURE' | 'CORRECTION' | 'WITHDRAWAL' | 'NOMINATION' | 'NOMINEE_CLAIM' | 'BREACH_NOTICE';
  status: 'PENDING' | 'DONE' | 'CANCELLED' | 'REFUSED';
  at: string;
  dueAt: string | null;
  detail: Record<string, unknown>;
}

export interface PrivacyState {
  requests: RightsItem[];
  nominee: { name: string; phone: string; relationship: string } | null;
  keptOnErasure: { category: string; why: string }[];
}
