export interface Sub { subId: string; name: string; phone: string; roleLabel: string; cityIata: string | null; callRank: number }
export type OfferStatus = 'QUEUED' | 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'CLOSED';
export interface SubOffer { offerId: string; subName: string; step: number; status: OfferStatus; sentAt: string | null; expiresAt: string | null; respondedAt: string | null }
export interface SubEvent { seq: number; at: string; kind: string; subName: string | null; detail: string | null }
export interface SubSlot {
  slotId: string; gigId: string; roleLabel: string; mode: 'AUTO' | 'SHOTGUN'; status: 'OPEN' | 'FILLED' | 'EXHAUSTED' | 'CANCELLED'; timerMinutes: number; payoutPaise: number;
  onboarding: 'ADDED' | 'INVITED' | null; filledBy: string | null; offers: SubOffer[]; events: SubEvent[]; suggestShotgun: boolean;
}
