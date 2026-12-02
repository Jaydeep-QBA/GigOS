import { ApiError, createHttp, type FetchLike } from '../auth/api';
import type { Delivery, EvidenceCheck, EvidenceFilter, EvidenceItem, GatewayEvent, Gstr1Summary, NoticeState, PaymentLinkState, SendNowState, UpiState } from './notice-types';
import type { TdsImportResult, TdsLedger } from './tds-types';

export type * from './tds-types';
import type { BandMember, BandRule, CommissionRule, CommissionRuleInput, GigCommission, GigPayouts, MyPayout, PayoutLine, SplitMode } from './econ-types';
import type { Cashflow, ClientSpeed, LoadSpan, Snapshot } from './insights-types';
import type { Sub, SubSlot } from '../subs/types';
import type { DelayKind, DriftState, EmergencyNumber, Incident, IncidentKind, SafetyContact } from '../showday/types';
import type { Advance, GigRider, InboxItem, Rider, RiderVersion, VersionInput } from '../advance/types';
import type { Act as AgencyAct, AgencyReport as AgencyReportData, Festival as AgencyFestival, FestivalView as AgencyFestivalView, HoldResult as AgencyHoldResult, Roster as AgencyRoster, RouteCheck as AgencyRouteCheck, SlotIn as AgencySlotIn, StopIn as AgencyStopIn, Tour as AgencyTour, TourSummary as AgencyTourSummary } from '../agency/types';
import type { Contract, ContractClauses, ContractDoc } from './contracts-types';
import type { CreditSheet, CreditSheetInput, DiscographyItem } from './credits-types';
import type { PrivacyState } from './privacy-types';
export type * from './notice-types';
export type * from './privacy-types';
export type * from './credits-types';
export type * from './contracts-types';
export type * from './insights-types';
export type * from './econ-types';

export type GstStatus = 'UNREGISTERED' | 'REGULAR' | 'COMPOSITION';

export interface TaxProfile {
  legalName: string;
  tradeName: string | null;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin: string | null;
  panMasked: string;
  udyamNumber: string | null;
  udyamRegDate: string | null;
  upiVpa: string | null;
  bank: { last4: string; ifsc: string } | null;
}

export interface TaxProfilePayload {
  legalName: string;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin?: string;
  pan: string;
  udyamNumber?: string;
  udyamRegDate?: string;
  upiVpa?: string;
  bank?: { accountName: string; accountNumber: string; ifsc: string };
}

export interface Client {
  id: string;
  entityName: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstin: string | null;
  registeredStateCode: string | null;
  isRegisteredB2b: boolean;
  tan: string | null;
  remindersPaused: boolean;
}

export interface ClientPayload {
  entityName: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string;
  tan?: string;
}

export type InvoiceKind = 'FULL' | 'ADVANCE' | 'BALANCE';

export interface InvoiceRequest {
  kind: InvoiceKind;
  advancePercent?: number;
  expenseIds?: string[];
  invoiceDate?: string;
  agreedCreditDays?: number | null;
}

export interface PreviewExpense {
  id: string;
  description: string;
  amountPaise: number;
  claimed: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
  treatment: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
  problems: string[];
  hasAuthorization: boolean;
}

export interface InvoicePreview {
  invoice: {
    documentTitle: string;
    supplyType: 'INTRA_STATE' | 'INTER_STATE';
    placeOfSupply: { stateCode: string };
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    pureAgentTotal: number;
    grossTotal: number;
    netReceivable: number;
    dueDate: string;
    tds: { applies: boolean; amount: number; rateBps?: number; reason?: string };
    msme: { eligible: boolean; reason?: string };
    payment: { primary: string; showQr: boolean };
    notes: string[];
  };
  supplier: { name: string; gstStatus: string; stateCode: string };
  client: { id: string; name: string; gstin: string | null };
  gig: { id: string; title: string; eventDate: string };
  invoiceDate: string;
  expenses: PreviewExpense[];
  unbilledNotIncluded: number;
  warnings: string[];
}

export interface Invoice {
  id: string;
  number: string;
  kind: string;
  status: string;
  title: string;
  date: string;
  dueDate: string;
  gigId: string | null;
  gigTitle: string | null;
  client: { id: string; name: string };
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  pureAgentPaise: number;
  grossPaise: number;
  expectedTdsPaise: number;
  netReceivablePaise: number;
  settledPaise: number;
  outstandingPaise: number;
  msmeEligible: boolean;
  overdue: { state: 'NOT_DUE' | 'OVERDUE' | 'MSME_BREACH'; daysOverdue: number; interestPaise: number } | null;
  originalInvoiceId: string | null;
  reason: string | null;
}

export interface InvoiceDetail {
  invoice: Invoice;
  payments: { id: string; creditPaise: number; tdsPaise: number; receivedOn: string; utr: string | null; method: string; tdsCheck: string | null }[];
}

export interface PaymentResult {
  status: 'PARTIALLY_PAID' | 'PAID';
  settledPaise: number;
  outstandingPaise: number;
  tdsPaise: number;
  tdsCheck: { status: string; message: string; differencePaise: number } | null;
}

export interface ReminderItem {
  step: 'DUE_MINUS_2' | 'DUE' | 'OVERDUE_7' | 'OVERDUE_30' | 'MANUAL';
  label: string;
  scheduledFor: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED' | 'CANCELLED';
  channel: 'WHATSAPP' | 'EMAIL' | null;
  sentAt: string | null;
  delivery: Delivery | null;
  note: string | null;
}

export interface ReminderState {
  enabled: boolean;
  clientPaused: boolean;
  consented: boolean;
  reachable: boolean;
  timeline: ReminderItem[];
}

export interface OdrPreview {
  eligibility: { ok: true } | { ok: false; reason: string };
  figures: { asOf: string; principalPaise: number; interestPaise: number; totalPaise: number; daysOverdue: number; annualRateBps: number } | null;
  notice: { to: string; subject: string; cover: string; details: string[] } | null;
  files: { path: string; what: string }[];
  exports: { at: string; sha256: string; sizeBytes: number; asOf: string }[];
}

export interface Register {
  invoices: Invoice[];
  totals: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; pureAgentPaise: number; grossPaise: number; outstandingPaise: number };
}

export interface TaxStatus {
  fyCode: string;
  turnoverPaise: number;
  thresholdPaise: number;
  percent: number;
  level: string;
  gstStatus: string;
}

/** The server's own words for a refusal ("Complete your tax profile before invoicing"), else a fallback. */
export function serverMessage(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.code === 'NETWORK') return 'No internet connection.';
    const m = (e.details as { message?: string } | null | undefined)?.message;
    if (m && e.code !== 'UNKNOWN') return m;
  }
  return fallback;
}

/** Where an authorisation screenshot or PDF comes from. Injected so upload logic is testable without a phone. */
export interface FileReader {
  read(uri: string): Promise<{ body: unknown; contentType: string }>;
}

export function createInvoicingApi(baseUrl: string, getToken: () => Promise<string | null>, fetchImpl?: FetchLike, reader?: FileReader) {
  const call = createHttp(baseUrl, fetchImpl, getToken);
  const f = fetchImpl ?? (fetch as unknown as FetchLike);
  const qs = (r: { from?: string; to?: string }) => {
    const p = [r.from ? `from=${r.from}` : '', r.to ? `to=${r.to}` : ''].filter(Boolean).join('&');
    return p ? `?${p}` : '';
  };

  /** The signed PDF as raw bytes, fetched with the sign-in token (it is not a public link). */
  async function pdf(id: string): Promise<Uint8Array> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/invoices/${id}/pdf`, { method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) throw new ApiError('UNKNOWN');
    return new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer());
  }

  /** The client's written authorisation for an expense (Rule 33): sent as raw bytes. */
  async function uploadAuthorization(expenseId: string, uri: string): Promise<void> {
    if (!reader) throw new ApiError('UNKNOWN');
    const file = await reader.read(uri);
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/expenses/${expenseId}/authorization`, { method: 'PUT', headers: { 'content-type': file.contentType, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: file.body as string });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status >= 200 && res.status < 300) return;
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
  }

  /** The ODR pack ZIP and its SHA-256 (from the response header). */
  async function exportOdr(invoiceId: string, coverText?: string): Promise<{ bytes: Uint8Array; sha256: string; name: string }> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/invoices/${invoiceId}/odr`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(coverText ? { coverText } : {}) });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
    }
    const h = (n: string) => res.headers.get(n) ?? '';
    return { bytes: new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), sha256: h('x-pack-sha256'), name: /filename="([^"]+)"/.exec(h('content-disposition'))?.[1] ?? 'ODR_Pack.zip' };
  }

  /** The Udyam certificate PDF, sent as raw bytes. */
  async function uploadUdyam(ws: string, uri: string): Promise<void> {
    if (!reader) throw new ApiError('UNKNOWN');
    const file = await reader.read(uri);
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/workspaces/${ws}/udyam-certificate`, { method: 'PUT', headers: { 'content-type': 'application/pdf', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: file.body as string });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status >= 200 && res.status < 300) return;
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
  }

  /** The ledger as a CSV file for the CA. */
  async function tdsCsv(ws: string, fy?: string): Promise<{ bytes: Uint8Array; name: string }> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/workspaces/${ws}/tds-ledger.csv${fy ? `?fy=${fy}` : ''}`, { method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
    }
    return { bytes: new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), name: /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? '')?.[1] ?? "TDS-ledger.csv" };
  }

  /** Any file the server sends back, fetched with the sign-in token. */
  async function download(path: string, fallbackName: string): Promise<{ bytes: Uint8Array; name: string }> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}${path}`, { method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
    }
    return { bytes: new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), name: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName };
  }
  const myData = () => download('/me/data-export', 'my-data.zip');

  /** GSTR-1 for one month or quarter: a ZIP of the papers and the portal file, or just the portal JSON. */
  async function gstr1File(ws: string, from: string, to: string, format: 'zip' | 'json'): Promise<{ bytes: Uint8Array; name: string }> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/workspaces/${ws}/gstr1/export?from=${from}&to=${to}&format=${format}`, { method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
    }
    return { bytes: new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), name: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `GSTR1.${format}` };
  }

  /** A Form 26AS / AIS file the person picked, sent as-is. It is read on the server and not kept; no portal login is involved. */
  async function importTds(ws: string, uri: string, fy?: string): Promise<TdsImportResult> {
    if (!reader) throw new ApiError('UNKNOWN');
    const file = await reader.read(uri);
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/workspaces/${ws}/tds-imports${fy ? `?fy=${fy}` : ''}`, { method: 'POST', headers: { "content-type": "application/octet-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: file.body as string });
    } catch {
      throw new ApiError('NETWORK');
    }
    const json = (await res.json().catch(() => null)) as (TdsImportResult & { error?: string }) | null;
    if (res.status >= 200 && res.status < 300 && json) return json;
    throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
  }

  /** A rider PDF or stage plot the person picked, attached to a saved rider version (once). */
  async function uploadRiderFile(versionId: string, kind: 'pdf' | 'plot', uri: string): Promise<RiderVersion> {
    if (!reader) throw new ApiError('UNKNOWN');
    const file = await reader.read(uri);
    const token = await getToken();
    const contentType = kind === 'pdf' ? 'application/pdf' : /^image\/(png|jpeg|webp)$/.test(file.contentType) ? file.contentType : 'image/png';
    let res;
    try {
      res = await f(`${baseUrl}/rider-versions/${versionId}/${kind}`, { method: 'PUT', headers: { 'content-type': contentType, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: file.body as string });
    } catch {
      throw new ApiError('NETWORK');
    }
    const json = (await res.json().catch(() => null)) as { version?: RiderVersion; error?: string } | null;
    if (res.status >= 200 && res.status < 300 && json?.version) return json.version;
    throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
  }

  /** The s.63(4)(c) bundle ZIP and its SHA-256 (from the response header). */
  async function bsaBundle(ws: string, artifactIds: string[]): Promise<{ bytes: Uint8Array; sha256: string; name: string }> {
    const token = await getToken();
    let res;
    try {
      res = await f(`${baseUrl}/workspaces/${ws}/bsa-bundle`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ artifactIds }) });
    } catch {
      throw new ApiError('NETWORK');
    }
    if (res.status < 200 || res.status >= 300) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError((json?.error ?? 'UNKNOWN') as never, undefined, json);
    }
    const h = (n: string) => res.headers.get(n) ?? '';
    return { bytes: new Uint8Array(await (res as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), sha256: h('x-bundle-sha256'), name: /filename="([^"]+)"/.exec(h('content-disposition'))?.[1] ?? 'BSA_Bundle.zip' };
  }

  return {
    bsaBundle,
    notice: (invoiceId: string) => call<NoticeState>('GET', `/invoices/${invoiceId}/notice`),
    sendNotice: (invoiceId: string, p: { channel: 'EMAIL' | 'WHATSAPP'; subject?: string; body?: string }) => call<{ status: 'SENT'; sha256: string }>('POST', `/invoices/${invoiceId}/notice`, { ...p, confirm: true }),
    evidence: (ws: string, filter: EvidenceFilter = {}) => {
      const q = Object.entries(filter).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
      return call<{ items: EvidenceItem[] }>('GET', `/workspaces/${ws}/evidence${q ? `?${q}` : ''}`).then((r) => r.items);
    },
    verifyEvidence: (ws: string, id: string) => call<EvidenceCheck>('POST', `/workspaces/${ws}/evidence/${id}/verify`, {}),
    tdsCsv,
    myData,
    snapshot: (ws: string) => call<Snapshot>('GET', `/workspaces/${ws}/snapshot`),
    cashflow: (ws: string, threshold?: number) => call<Cashflow>('GET', `/workspaces/${ws}/cashflow${threshold != null ? `?threshold=${threshold}` : ''}`),
    clientSpeed: (ws: string) => call<ClientSpeed>('GET', `/workspaces/${ws}/client-speed`),
    advancePrompt: (gigId: string) => call<{ show: boolean; text: string | null; avgDays: number | null }>('GET', `/gigs/${gigId}/advance-prompt`),
    loadWarning: (gigId: string) => call<{ warning: LoadSpan | null }>('GET', `/gigs/${gigId}/load-warning`).then((r) => r.warning),
    scheduleLoad: (from: string, to: string) => call<{ spans: LoadSpan[] }>('GET', `/me/schedule-load?from=${from}&to=${to}`).then((r) => r.spans),
    tallyXml: (ws: string, from: string, to: string) => download(`/workspaces/${ws}/tally.xml?from=${from}&to=${to}`, 'tally.xml'),
    daySheetPdf: (gigId: string) => download(`/gigs/${gigId}/daysheet.pdf`, 'DaySheet.pdf'),
    commissionRules: (ws: string, gigId?: string) => call<{ rules: CommissionRule[] }>('GET', `/workspaces/${ws}/commission-rules${gigId ? `?gigId=${gigId}` : ''}`).then((r) => r.rules),
    addCommissionRule: (ws: string, r: CommissionRuleInput) => call<{ rule: CommissionRule }>('POST', `/workspaces/${ws}/commission-rules`, r).then((x) => x.rule),
    removeCommissionRule: (ws: string, id: string) => call<{ ok: boolean }>('DELETE', `/workspaces/${ws}/commission-rules/${id}`),
    gigCommission: (gigId: string) => call<GigCommission>('GET', `/gigs/${gigId}/commission`),
    recalcCommission: (gigId: string) => call<{ lines: unknown[] }>('POST', `/gigs/${gigId}/commission/recalculate`),
    commissionStatement: (ws: string, from: string, to: string, kind: 'csv' | 'pdf') => download(`/workspaces/${ws}/commission-statement.${kind}?from=${from}&to=${to}`, `commission.${kind}`),
    bandRule: (ws: string, gigId?: string) => call<{ rule: BandRule }>('GET', `/workspaces/${ws}/band-rule${gigId ? `?gigId=${gigId}` : ''}`).then((r) => r.rule),
    saveBandRule: (ws: string, mode: SplitMode, fundBps: number, gigId?: string) => call<{ rule: BandRule }>('PUT', `/workspaces/${ws}/band-rule`, { mode, fundBps, ...(gigId ? { gigId } : {}) }).then((r) => r.rule),
    bandMembers: (ws: string) => call<{ members: BandMember[] }>('GET', `/workspaces/${ws}/band-members`).then((r) => r.members),
    saveBandMember: (ws: string, userId: string, p: { shareBps?: number; upiVpa?: string | null }) => call<{ members: BandMember[] }>('PUT', `/workspaces/${ws}/band-members/${userId}`, p).then((r) => r.members),
    bandPayouts: (gigId: string) => call<GigPayouts>('GET', `/gigs/${gigId}/band-payouts`),
    payBandLine: (lineId: string, p: { amountPaise?: number; utr: string; paidOn: string }) => call<{ line: PayoutLine }>('POST', `/band-payout-lines/${lineId}/pay`, p).then((r) => r.line),
    myBandPayouts: () => call<{ payouts: MyPayout[] }>('GET', '/me/band-payouts').then((r) => r.payouts),
    riders: (ws: string) => call<{ riders: Rider[] }>('GET', `/workspaces/${ws}/riders`).then((r) => r.riders),
    createRider: (ws: string, name: string, makeDefault?: boolean) => call<{ rider: { riderId: string } }>('POST', `/workspaces/${ws}/riders`, { name, ...(makeDefault ? { makeDefault } : {}) }).then((r) => r.rider),
    setDefaultRider: (ws: string, riderId: string) => call<{ ok: boolean }>('PUT', `/workspaces/${ws}/riders/${riderId}/default`, {}),
    addRiderVersion: (ws: string, riderId: string, v: VersionInput) => call<{ version: RiderVersion }>('POST', `/workspaces/${ws}/riders/${riderId}/versions`, v).then((r) => r.version),
    uploadRiderFile,
    gigRider: (gigId: string) => call<{ rider: GigRider | null }>('GET', `/gigs/${gigId}/rider`).then((r) => r.rider),
    setGigRider: (gigId: string, versionId: string | null) => call<{ rider: GigRider | null }>('PUT', `/gigs/${gigId}/rider`, { versionId }).then((r) => r.rider),
    gigRiderFile: (gigId: string, kind: 'pdf' | 'plot') => download(`/gigs/${gigId}/rider/${kind}`, kind === 'pdf' ? 'rider.pdf' : 'stage-plot.png'),
    advances: (gigId: string) => call<{ advances: Advance[] }>('GET', `/gigs/${gigId}/advance`).then((r) => r.advances),
    createAdvance: (gigId: string, phone?: string) => call<{ advanceId: string; link: string; expiresAt: string }>('POST', `/gigs/${gigId}/advance`, phone ? { phone } : {}),
    revokeAdvance: (id: string) => call<{ ok: boolean }>('DELETE', `/advances/${id}`),
    advanceAddendum: (id: string) => download(`/advances/${id}/addendum`, 'Advance-addendum.pdf'),
    reviewInbox: (ws: string) => call<{ items: InboxItem[] }>('GET', `/workspaces/${ws}/review-inbox`).then((r) => r.items),
    whatsappInbox: (ws: string) => call<{ proposals: import('../ingest/types').Proposal[] }>('GET', `/workspaces/${ws}/ingest`).then((r) => r.proposals),
    approveEnquiry: (ws: string, id: string, edits: Record<string, unknown> = {}) => call<{ gigId: string }>('POST', `/workspaces/${ws}/ingest/${id}/approve-enquiry`, edits),
    approveBooking: (ws: string, id: string, gigId: string) => call<{ added: number; skipped: number }>('POST', `/workspaces/${ws}/ingest/${id}/approve-travel`, { gigId }),
    dismissProposal: (ws: string, id: string) => call<{ ok: boolean }>('POST', `/workspaces/${ws}/ingest/${id}/dismiss`),
    decideInbox: (ws: string, artifactId: string, decision: 'APPROVED' | 'ARCHIVED') => call<{ ok: boolean }>('POST', `/workspaces/${ws}/review-inbox/${artifactId}`, { decision }),
    inboxFile: (ws: string, artifactId: string) => download(`/workspaces/${ws}/review-inbox/${artifactId}/file`, 'file'),
    acts: (ws: string) => call<{ acts: AgencyAct[] }>('GET', `/workspaces/${ws}/acts`).then((r) => r.acts),
    addAct: (ws: string, name: string, homeCityIata?: string) => call<{ act: AgencyAct }>('POST', `/workspaces/${ws}/acts`, { name, ...(homeCityIata ? { homeCityIata } : {}) }).then((r) => r.act),
    archiveAct: (ws: string, actId: string) => call<{ ok: boolean }>('DELETE', `/workspaces/${ws}/acts/${actId}`),
    roster: (ws: string, from: string, to: string) => call<AgencyRoster>('GET', `/workspaces/${ws}/roster?from=${from}&to=${to}`),
    checkTour: (ws: string, actId: string, stops: AgencyStopIn[]) => call<{ check: AgencyRouteCheck }>('POST', `/workspaces/${ws}/tours/check`, { actId, stops }).then((r) => r.check),
    tours: (ws: string) => call<{ tours: AgencyTourSummary[] }>('GET', `/workspaces/${ws}/tours`).then((r) => r.tours),
    createTour: (ws: string, actId: string, name: string, stops: AgencyStopIn[]) => call<{ tour: AgencyTour }>('POST', `/workspaces/${ws}/tours`, { actId, name, stops }).then((r) => r.tour),
    tour: (id: string) => call<{ tour: AgencyTour }>('GET', `/tours/${id}`).then((r) => r.tour),
    holdTour: (id: string) => call<AgencyHoldResult>('POST', `/tours/${id}/holds`),
    festivals: (ws: string) => call<{ festivals: AgencyFestival[] }>('GET', `/workspaces/${ws}/festivals`).then((r) => r.festivals),
    createFestival: (ws: string, p: { name: string; eventDate: string; curfewAt: string; changeoverMinutes?: number; actTravelMinutes?: number }) => call<{ festival: AgencyFestival }>('POST', `/workspaces/${ws}/festivals`, p).then((r) => r.festival),
    festival: (id: string) => call<AgencyFestivalView>('GET', `/festivals/${id}`),
    setFestivalSlots: (id: string, slots: AgencySlotIn[]) => call<AgencyFestivalView>('PUT', `/festivals/${id}/slots`, { slots }),
    festivalSlip: (id: string, slotId: string, minutes: number) => call<AgencyFestivalView>('POST', `/festivals/${id}/slip`, { slotId, minutes }),
    agencyReport: (ws: string, from: string, to: string) => call<AgencyReportData>('GET', `/workspaces/${ws}/agency-report?from=${from}&to=${to}`),
    agencyReportCsv: (ws: string, from: string, to: string) => download(`/workspaces/${ws}/agency-report.csv?from=${from}&to=${to}`, 'agency-report.csv'),
    subs: (ws: string) => call<{ subs: Sub[] }>('GET', `/workspaces/${ws}/subs`).then((r) => r.subs),
    addSub: (ws: string, p: { name: string; phone: string; roleLabel: string; cityIata?: string; callRank?: number }) => call<{ sub: Sub }>('POST', `/workspaces/${ws}/subs`, p).then((r) => r.sub),
    removeSub: (ws: string, id: string) => call<{ ok: boolean }>('DELETE', `/workspaces/${ws}/subs/${id}`),
    subSlots: (gigId: string) => call<{ slots: SubSlot[] }>('GET', `/gigs/${gigId}/sub-slots`).then((r) => r.slots),
    startSubCall: (gigId: string, p: { mode: 'AUTO' | 'SHOTGUN'; roleLabel?: string; timerMinutes?: number; payoutPaise?: number; replacesSplitId?: string }) => call<{ slot: SubSlot }>('POST', `/gigs/${gigId}/sub-slots`, p).then((r) => r.slot),
    cancelSubCall: (slotId: string) => call<{ ok: boolean }>('DELETE', `/sub-slots/${slotId}`),
    subLink: (slotId: string, offerId: string) => call<{ link: string }>('POST', `/sub-slots/${slotId}/offers/${offerId}/link`).then((r) => r.link),
    drift: (gigId: string) => call<DriftState>('GET', `/gigs/${gigId}/drift`),
    recordDelay: (gigId: string, p: { kind: DelayKind; minutes?: number; actualAt?: string; note?: string }) => call<DriftState>('POST', `/gigs/${gigId}/delays`, p),
    applyDrift: (gigId: string, option: 'KEEP_LENGTH' | 'SHORTEN') => call<DriftState>('POST', `/gigs/${gigId}/drift/apply`, { option }),
    emergency: () => call<{ numbers: EmergencyNumber[]; note: string }>('GET', '/safety/emergency'),
    safetyContact: () => call<{ contact: SafetyContact | null }>('GET', '/me/safety-contact').then((r) => r.contact),
    setSafetyContact: (name: string, phone: string) => call<{ contact: SafetyContact }>('PUT', '/me/safety-contact', { name, phone }).then((r) => r.contact),
    clearSafetyContact: () => call<{ ok: boolean }>('DELETE', '/me/safety-contact'),
    addIncident: (p: { kind: IncidentKind; gigId?: string | null; nonceB64: string; cipherB64: string; plainSha256: string; capturedAt?: string }) => call<{ incident: Incident }>('POST', '/me/incidents', p).then((r) => r.incident),
    incidents: () => call<{ incidents: Incident[] }>('GET', '/me/incidents').then((r) => r.incidents),
    incident: (id: string) => call<{ incident: Incident; cipherB64: string }>('GET', `/me/incidents/${id}`),
    deleteIncident: (id: string) => call<{ ok: boolean }>('DELETE', `/me/incidents/${id}`),
    contracts: (gigId: string) => call<{ contracts: Contract[] }>('GET', `/gigs/${gigId}/contracts`).then((r) => r.contracts),
    createContract: (gigId: string, c: Partial<ContractClauses> = {}) => call<{ contract: Contract }>('POST', `/gigs/${gigId}/contracts`, c).then((r) => r.contract),
    updateContract: (id: string, c: Partial<ContractClauses>) => call<{ contract: Contract }>('PUT', `/contracts/${id}`, c).then((r) => r.contract),
    contractPreview: (id: string) => call<{ doc: ContractDoc }>('GET', `/contracts/${id}/preview`).then((r) => r.doc),
    sendContract: (id: string, channel: 'WHATSAPP' | 'EMAIL') => call<{ status: string; expiresAt: string }>('POST', `/contracts/${id}/send`, { channel }),
    cancelContract: (id: string) => call<{ contract: Contract }>('POST', `/contracts/${id}/cancel`, {}).then((r) => r.contract),
    contractPdf: (id: string) => download(`/contracts/${id}/pdf`, 'agreement.pdf'),
    contractAudit: (id: string) => download(`/contracts/${id}/audit`, 'agreement-audit.json'),
    creditSheets: (gigId: string) => call<{ sheets: CreditSheet[] }>('GET', `/gigs/${gigId}/credit-sheets`).then((r) => r.sheets),
    addCreditTrack: (gigId: string, b: CreditSheetInput) => call<{ sheet: CreditSheet }>('POST', `/gigs/${gigId}/credit-sheets`, b).then((r) => r.sheet),
    saveCreditSheet: (id: string, b: CreditSheetInput) => call<{ sheet: CreditSheet }>('PUT', `/credit-sheets/${id}`, b).then((r) => r.sheet),
    newCreditVersion: (id: string) => call<{ sheet: CreditSheet }>('POST', `/credit-sheets/${id}/new-version`, {}).then((r) => r.sheet),
    requestCosign: (id: string, channel: 'WHATSAPP' | 'EMAIL') => call<{ status: string; expiresAt: string }>('POST', `/credit-sheets/${id}/request-cosign`, { channel }),
    creditPdf: (id: string) => download(`/credit-sheets/${id}/pdf`, 'credits.pdf'),
    discography: () => call<{ items: DiscographyItem[] }>('GET', '/me/discography').then((r) => r.items),
    discographyCsv: () => download('/me/discography.csv', 'discography.csv'),
    privacy: () => call<PrivacyState>('GET', '/me/privacy'),
    setNominee: (n: { name: string; phone: string; relationship: string }) => call<void>('PUT', '/me/nominee', n),
    removeNominee: () => call<void>('DELETE', '/me/nominee'),
    requestErasure: () => call<{ dueAt: string }>('POST', '/me/erasure', {}),
    cancelErasure: () => call<void>('DELETE', '/me/erasure'),
    gstr1File,
    gstr1Summary: (ws: string, from: string, to: string) => call<Gstr1Summary>('GET', `/workspaces/${ws}/gstr1/summary?from=${from}&to=${to}`),
    importTds,
    tdsLedger: (ws: string, fy?: string) => call<TdsLedger>('GET', `/workspaces/${ws}/tds-ledger${fy ? `?fy=${fy}` : ''}`),
    uploadAuthorization,
    exportOdr,
    uploadUdyam,
    odr: (invoiceId: string) => call<OdrPreview>('GET', `/invoices/${invoiceId}/odr`),
    odrPreview: (invoiceId: string, coverText: string) => call<OdrPreview>('POST', `/invoices/${invoiceId}/odr/preview`, { coverText }),
    taxProfile: (ws: string) => call<{ profile: TaxProfile | null }>('GET', `/workspaces/${ws}/tax-profile`).then((r) => r.profile),
    saveTaxProfile: (ws: string, p: TaxProfilePayload) => call<void>('PUT', `/workspaces/${ws}/tax-profile`, p),
    taxStatus: (ws: string) => call<TaxStatus>('GET', `/workspaces/${ws}/tax-status`),
    clients: (ws: string) => call<{ clients: Client[] }>('GET', `/workspaces/${ws}/clients`).then((r) => r.clients),
    addClient: (ws: string, c: ClientPayload) => call<{ client: Client }>('POST', `/workspaces/${ws}/clients`, c).then((r) => r.client),
    assignClient: (gigId: string, clientId: string) => call<void>('PUT', `/gigs/${gigId}/client`, { clientId }),
    preview: (gigId: string, r: InvoiceRequest) => call<InvoicePreview>('POST', `/gigs/${gigId}/invoices/preview`, r),
    issue: (gigId: string, r: InvoiceRequest) => call<{ invoice: Invoice }>('POST', `/gigs/${gigId}/invoices`, r).then((x) => x.invoice),
    invoice: (id: string) => call<InvoiceDetail>('GET', `/invoices/${id}`),
    pdf,
    recordPayment: (id: string, p: { creditPaise: number; tdsPaise?: number; receivedOn: string; utr?: string; method?: string }) => call<PaymentResult>('POST', `/invoices/${id}/payments`, p),
    creditNote: (id: string, p: { reason: string; creditTaxablePaise?: number }) => call<{ invoice: Invoice }>('POST', `/invoices/${id}/credit-note`, p).then((x) => x.invoice),
    reminders: (invoiceId: string) => call<ReminderState>('GET', `/invoices/${invoiceId}/reminders`),
    sendNowState: (invoiceId: string) => call<SendNowState>('GET', `/invoices/${invoiceId}/reminders/send-now`),
    sendNow: (invoiceId: string) => call<{ channel: 'WHATSAPP' | 'EMAIL' }>('POST', `/invoices/${invoiceId}/reminders/send-now`, { confirm: true }),
    upi: (invoiceId: string) => call<UpiState>('GET', `/invoices/${invoiceId}/upi`),
    paymentLink: (invoiceId: string) => call<PaymentLinkState>('GET', `/invoices/${invoiceId}/payment-link`),
    createPaymentLink: (invoiceId: string) => call<PaymentLinkState & { reused: boolean }>('POST', `/invoices/${invoiceId}/payment-link`, {}),
    cancelPaymentLink: (invoiceId: string) => call<PaymentLinkState>('POST', `/invoices/${invoiceId}/payment-link/cancel`, {}),
    gatewayEvents: (ws: string) => call<{ events: GatewayEvent[] }>('GET', `/workspaces/${ws}/gateway-events`),
    setReminders: (invoiceId: string, enabled: boolean) => call<void>('PUT', `/invoices/${invoiceId}/reminders`, { enabled }),
    setClientReminders: (ws: string, clientId: string, paused: boolean) => call<void>('PUT', `/workspaces/${ws}/clients/${clientId}/reminders`, { paused }),
    /** DPDP: whether the artist has allowed messages to their clients (purpose CLIENT_PAYMENT_REMINDERS). */
    reminderConsent: () => call<{ purposes: Record<string, { granted: boolean }> }>('GET', '/me/consents').then((r) => r.purposes['CLIENT_PAYMENT_REMINDERS']?.granted === true),
    setReminderConsent: (granted: boolean) => call<unknown>('PUT', '/me/consents/CLIENT_PAYMENT_REMINDERS', { granted }),
    register: (ws: string, range: { from?: string; to?: string } = {}) => call<Register>('GET', `/workspaces/${ws}/invoices${qs(range)}`),
  };
}

export type InvoicingApi = ReturnType<typeof createInvoicingApi>;
