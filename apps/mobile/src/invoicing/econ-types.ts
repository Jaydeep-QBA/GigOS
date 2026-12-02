export type CommissionRole = 'BOOKING_AGENT' | 'MANAGER' | 'COMBINED';
export type CommissionBase = 'GROSS_FEE' | 'NET_AFTER_AGREED_EXPENSES';
export type SplitMode = 'EQUAL' | 'FIXED_FEE' | 'PERCENT_AFTER_FUND';
export type PayoutStatus = 'OWED' | 'PARTIALLY_PAID' | 'SETTLED';

export interface CommissionRule {
  ruleId: string; gigId: string | null; payee: string; role: CommissionRole; bps: number; base: CommissionBase;
  categories: string[] | null; termEndsOn: string | null; sunset: { fromMonth: number; percentOfRate: number }[];
}
export interface CommissionRuleInput { gigId?: string | null; payee: string; role: CommissionRole; bps: number; base: CommissionBase; categories?: string[] | null; termEndsOn?: string | null; sunset?: { fromMonth: number; percentOfRate: number }[] }
export interface CommissionLine { payee: string; role: CommissionRole; base: CommissionBase; basePaise: number; rateBps: number; amountPaise: number; tier: string; applies: boolean }
export interface GigCommission { stored: boolean; rulesFrom: string; lines: CommissionLine[]; totalPaise: number }
export interface BandRule { mode: SplitMode; fundBps: number; scope: 'GIG' | 'WORKSPACE' | 'DEFAULT' }
export interface BandMember { userId: string; name: string | null; role: string; shareBps: number; upiVpa: string | null }
export interface PayoutPayment { amountPaise: number; utr: string; paidOn: string }
export interface PayoutLine {
  lineId: string; userId: string; name: string | null; roleLabel: string; amountPaise: number; paidPaise: number; remainingPaise: number; status: PayoutStatus;
  upiLink?: string | null; payments?: PayoutPayment[];
}
export interface GigPayouts { eligible: boolean; reason: string | null; run: { mode: SplitMode; fundBps: number; poolPaise: number; fundPaise: number; shortfallPaise: number } | null; lines: PayoutLine[] }
export interface MyPayout { lineId: string; gigId: string; title: string; date: string; roleLabel: string; amountPaise: number; paidPaise: number; status: PayoutStatus; payments: PayoutPayment[] }
