import { ApiError, createHttp, type ApiErrorCode, type FetchLike } from '../auth/api';

export type Category = 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB_TOLL' | 'EXCESS_BAGGAGE' | 'MEALS' | 'BACKLINE' | 'OTHER';
export type Classification = 'LANDED_COST' | 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';

export interface Expense {
  id: string;
  gigId: string;
  paidBy: { userId: string; name: string | null };
  category: Category;
  merchant: string | null;
  date: string | null;
  amountPaise: number;
  gstPaise: number;
  classification: Classification;
  approvalStatus: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  hasReceipt: boolean;
  billed: boolean;
}

export interface NewExpensePayload {
  category: Category;
  merchant?: string;
  date?: string;
  amountPaise: number;
  gstPaise?: number;
  classification: Classification;
  clientGstinOnBill?: string;
  clientOpId?: string;
}

export interface GearItem {
  id: string;
  name: string;
  weightGrams: number;
  cabin: boolean;
  lithium: boolean;
}

export interface BaggageCheck {
  carrier: string;
  checkedGrams: number;
  cabinGrams: number;
  excessGrams: number;
  prepaidCost: number;
  airportCost: number;
  saving: number;
  alerts: ('CHECKIN_EXCESS' | 'CABIN_EXCESS' | 'LITHIUM_ITEM' | 'INSTRUMENT_FEE_WAIVER_AVAILABLE')[];
}

export interface BaggageReport {
  gear: { count: number; totalGrams: number };
  flights: { legId: string; label: string; departAt: string | null; check: BaggageCheck | null; alertDue: boolean; note?: string }[];
}

export interface Pnl {
  structure: 'LANDED' | 'PLUS_TRAVEL';
  grossFeePaise: number;
  travelStayPaise: number;
  baggageCabPaise: number;
  otherCostsPaise: number;
  reimbursedByClientPaise: number;
  crewPayoutsPaise: number;
  pendingApprovalPaise: number;
  unbilledReimbursablePaise: number;
  commissionBps: number;
  commissionBase: 'GROSS_FEE' | 'NET_AFTER_AGREED_EXPENSES';
  result: {
    travelCost: number;
    commission: number;
    net: number;
    marginPercent: number;
    travelPercent: number;
    band: 'GREEN' | 'AMBER' | 'RED';
    warning?: { travelPercent: number; thresholdPercent: number; counterOfferFee: number };
  };
}

export type LegMode = 'FLIGHT' | 'TRAIN' | 'HOTEL' | 'CAB';
export interface NewLegPayload {
  mode: LegMode;
  carrierCode?: string;
  flightNumber?: string;
  pnr?: string;
  originIata?: string;
  destIata?: string;
  depAt?: string;
  arrAt?: string;
  hotelName?: string;
  confirmationNo?: string;
  bookedBy?: 'PROMOTER' | 'ARTIST_OOP';
}

export interface FinancialsPatch {
  grossFeePaise?: number;
  dealStructure?: 'LANDED' | 'PLUS_TRAVEL';
  commissionBps?: number;
  commissionBase?: 'GROSS_FEE' | 'NET_AFTER_AGREED_EXPENSES';
}

/** Where a receipt photo comes from. Injected so upload logic is testable without a phone. */
export interface FileReader {
  read(uri: string): Promise<{ body: unknown; contentType: string }>;
}

export function createFinanceApi(baseUrl: string, getToken: () => Promise<string | null>, fetchImpl?: FetchLike, reader?: FileReader) {
  const call = createHttp(baseUrl, fetchImpl, getToken);
  const f = fetchImpl ?? (fetch as unknown as FetchLike);

  /** Upload the receipt photo as raw bytes straight from the camera roll. */
  async function uploadReceipt(expenseId: string, uri: string): Promise<void> {
    if (!reader) throw new ApiError('UNKNOWN');
    const file = await reader.read(uri);
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/expenses/${expenseId}/receipt`, {
        method: 'PUT',
        headers: { 'content-type': file.contentType, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: file.body as string,
      });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status >= 200 && res.status < 300) return;
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status === 413 ? 'INVALID_REQUEST' : ((json?.error ?? 'UNKNOWN') as ApiErrorCode), undefined, json);
  }

  return {
    createExpense: (gigId: string, e: NewExpensePayload) => call<{ expense: Expense; created: boolean }>('POST', `/gigs/${gigId}/expenses`, e),
    expenses: (gigId: string) => call<{ expenses: Expense[]; approvedPaise: number; pendingPaise: number }>('GET', `/gigs/${gigId}/expenses`),
    review: (id: string, decision: 'APPROVED' | 'REJECTED') => call<void>('POST', `/expenses/${id}/review`, { decision }),
    deleteExpense: (id: string) => call<void>('DELETE', `/expenses/${id}`),
    uploadReceipt,
    gear: () => call<{ gear: GearItem[] }>('GET', '/me/gear').then((r) => r.gear),
    addGear: (g: { name: string; weightGrams: number; cabin?: boolean; lithium?: boolean }) => call<{ id: string }>('POST', '/me/gear', g),
    removeGear: (id: string) => call<void>('DELETE', `/me/gear/${id}`),
    baggage: (gigId: string) => call<BaggageReport>('GET', `/gigs/${gigId}/baggage`),
    addTravel: (gigId: string, leg: NewLegPayload) => call<{ leg: { id: string } }>('POST', `/gigs/${gigId}/travel`, leg),
    parseTravel: (gigId: string, text: string) => call<{ legs: import('../travel/paste').ProposedLeg[] }>('POST', `/gigs/${gigId}/travel/parse`, { text }).then((r) => r.legs),
    removeTravel: (gigId: string, legId: string) => call<void>('DELETE', `/gigs/${gigId}/travel/${legId}`),
    pnl: (gigId: string) => call<Pnl>('GET', `/gigs/${gigId}/pnl`),
    updateFinancials: (gigId: string, p: FinancialsPatch) => call<void>('PATCH', `/gigs/${gigId}/financials`, p),
    unbilled: () => call<{ totalPaise: number; count: number }>('GET', '/finance/unbilled'),
  };
}

export type FinanceApi = ReturnType<typeof createFinanceApi>;
