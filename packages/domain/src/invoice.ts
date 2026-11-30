import { addDays } from './dates.js';
import {
  classifyReimbursement,
  computeInvoiceTax,
  defaultSac,
  type DocumentTitle,
  type GigCategory,
  type GstRules,
  type GstStatus,
  type PureAgentChecks,
  type PureAgentFailure,
  type ReimbursementTreatment,
  type TaxedLine,
} from './gst.js';
import { checkGstin } from './india.js';
import { msmeDueDate, msmeEligibility } from './msme.js';
import { applyBps, type Paise } from './money.js';
import { expectedTds, type ExpectedTds, type TdsNature, type TdsRules } from './tds.js';
import { buildUpiUri, planPaymentMethods, type PaymentMethodPlan } from './upi.js';

/**
 * The invoice engine (US-07.05 – 07.11, US-08.01). One pure function builds every number on an invoice — taxable
 * value, GST split, Rule 33 decisions, expected TDS, MSME due date, payment method — so the phone previews exactly what
 * the server issues. Tax rules are passed in as data; they are pending CA sign-off (plan gate G6).
 */

export interface InvoiceSupplier {
  name: string;
  address: string;
  stateCode: string;
  gstStatus: GstStatus;
  gstin?: string | null;
  pan?: string | null;
  udyamNumber?: string | null;
  udyamRegDate?: string | null;
  upiVpa?: string | null;
}

export interface InvoiceClient {
  name: string;
  address?: string | null;
  gstin?: string | null;
  tan?: string | null;
  /** Country other than India disables the MSME protection (US-08.05). */
  country?: string;
}

export type InvoiceKind = 'FULL' | 'ADVANCE' | 'BALANCE';

export interface InvoiceExpense {
  id: string;
  description: string;
  amount: Paise;
  /** What the person chose when logging the expense. A pure-agent claim is re-checked here. */
  classification: 'INCIDENTAL_TAXABLE' | 'PURE_AGENT_RULE33';
  /** Evidence for the pure-agent wizard (US-07.06). */
  priorAuthorizationEvidenceId?: string | null;
  billGstin?: string | null;
}

export interface BuildInvoiceInput {
  supplier: InvoiceSupplier;
  client: InvoiceClient;
  venueStateCode: string;
  gigTitle: string;
  eventDate: string;
  category: GigCategory;
  /** Total contract fee for the gig, before GST. */
  feePaise: Paise;
  folkClassical?: boolean;
  notBrandAmbassador?: boolean;
  kind: InvoiceKind;
  /** ADVANCE: share of the fee in basis points (5000 = 50%). */
  advanceBps?: number;
  /** BALANCE: the fee already invoiced as advance(s). */
  advanceAlreadyInvoicedPaise?: Paise;
  /** Expenses to bill back. Ignored on ADVANCE invoices. */
  expenses?: InvoiceExpense[];
  invoiceDate: string;
  invoiceNumber?: string;
  agreedCreditDays?: number | null;
  /** Date of the contract, for the Udyam "registered before the contract" test. Defaults to the invoice date. */
  contractDate?: string;
  tds: { nature: TdsNature | 'NONE'; priorFyBilledToClient: Paise };
  gstRules?: GstRules;
  tdsRules?: TdsRules;
  /** UPI cap in paise; above it NEFT/RTGS is the main method (OQ-10). */
  upiCap?: Paise;
}

export interface WizardResult {
  expenseId: string;
  treatment: ReimbursementTreatment;
  failures: PureAgentFailure[];
}

export interface BuiltInvoice {
  kind: InvoiceKind;
  documentTitle: DocumentTitle;
  isB2B: boolean;
  placeOfSupply: { stateCode: string; basis: 'B2B_RECIPIENT_STATE' | 'B2C_VENUE_STATE' };
  supplyType: 'INTRA_STATE' | 'INTER_STATE';
  /** The fee portion this invoice bills (the TDS base). */
  feeBasePaise: Paise;
  lines: TaxedLine[];
  pureAgentLines: { description: string; amount: Paise }[];
  wizard: WizardResult[];
  taxableValue: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  totalTax: Paise;
  pureAgentTotal: Paise;
  grossTotal: Paise;
  tds: ExpectedTds;
  netReceivable: Paise;
  dueDate: string;
  msme: { eligible: boolean; reason?: string };
  payment: PaymentMethodPlan & { upiUri: string | null };
  amountInWords: string;
  notes: string[];
}

export class InvoiceError extends Error {
  constructor(
    readonly code: 'NO_FEE' | 'NO_SERVICE_AMOUNT' | 'INVALID_ADVANCE',
    message: string,
  ) {
    super(message);
  }
}

export function buildInvoice(i: BuildInvoiceInput): BuiltInvoice {
  let fee: Paise;
  if (i.kind === 'FULL') fee = i.feePaise;
  else if (i.kind === 'ADVANCE') {
    if (!i.advanceBps || i.advanceBps <= 0 || i.advanceBps >= 10_000) throw new InvoiceError('INVALID_ADVANCE', 'An advance must be between 1% and 99% of the fee');
    fee = applyBps(i.feePaise, i.advanceBps);
  } else fee = i.feePaise - (i.advanceAlreadyInvoicedPaise ?? 0);
  if (i.feePaise <= 0) throw new InvoiceError('NO_FEE', 'Set the gig fee before invoicing');
  if (fee <= 0) throw new InvoiceError('NO_SERVICE_AMOUNT', 'Nothing left to invoice — the fee has already been billed');

  const expenses = i.kind === 'ADVANCE' ? [] : (i.expenses ?? []);
  const clientGstin = i.client.gstin?.trim() || null;
  const clientIsB2B = !!clientGstin && checkGstin(clientGstin).valid;

  const wizard: WizardResult[] = expenses.map((e) => {
    if (e.classification !== 'PURE_AGENT_RULE33') return { expenseId: e.id, treatment: 'INCIDENTAL_TAXABLE' as const, failures: [] };
    const checks: PureAgentChecks = {
      priorAuthorizationEvidenceId: e.priorAuthorizationEvidenceId ?? null,
      // Rule 33 needs the bill in the CLIENT's name and GSTIN, so an unregistered client can never qualify.
      billInClientNameAndGstin: clientIsB2B && !!e.billGstin,
      billGstin: e.billGstin ?? null,
      clientGstin,
      zeroMarkup: true, // we bill back exactly the logged amount, with no markup
    };
    return { expenseId: e.id, ...classifyReimbursement(checks) };
  });

  const tax = computeInvoiceTax({
    supplier: { stateCode: i.supplier.stateCode, gstStatus: i.supplier.gstStatus },
    recipient: { gstin: clientGstin },
    venueStateCode: i.venueStateCode,
    lines: [
      {
        description: i.kind === 'ADVANCE' ? `Advance for ${i.gigTitle}` : i.gigTitle,
        sac: defaultSac(i.category),
        amount: fee,
        folkClassical: i.folkClassical,
        notBrandAmbassador: i.notBrandAmbassador,
      },
    ],
    reimbursements: expenses.map((e, k) => ({ description: e.description, amount: e.amount, treatment: wizard[k]!.treatment })),
    rules: i.gstRules,
  });

  // TDS is on the pre-GST fee only (CBDT Circular 23/2017). Reimbursements are excluded by default — OQ-03.
  const tds = expectedTds({ nature: i.tds.nature, clientHasTan: !!i.client.tan, base: fee, priorFyBilledToClient: i.tds.priorFyBilledToClient, rules: i.tdsRules });
  const netReceivable = tax.grossTotal - tds.amount;

  const msme = msmeEligibility({ udyamRegistrationDate: i.supplier.udyamRegDate ?? null, contractOrInvoiceDate: i.contractDate ?? i.invoiceDate, buyerCountry: i.client.country ?? 'IN' });
  const dueDate = msme.eligible ? msmeDueDate(i.invoiceDate, i.agreedCreditDays ?? null) : addDays(i.invoiceDate, i.agreedCreditDays ?? 30);

  const plan = planPaymentMethods(netReceivable, { upiCap: i.upiCap });
  let upiUri: string | null = null;
  if (plan.showQr && i.supplier.upiVpa && netReceivable > 0) {
    upiUri = buildUpiUri({ vpa: i.supplier.upiVpa, payeeName: i.supplier.name.slice(0, 40), amount: netReceivable, note: i.invoiceNumber ?? 'INVOICE' });
  }

  const notes = [...tax.notes];
  for (const w of wizard) if (w.treatment === 'INCIDENTAL_TAXABLE' && w.failures.length) notes.push(`Expense ${w.expenseId.slice(0, 8)} billed with GST: ${w.failures.map(failureText).join('; ')}`);

  return {
    kind: i.kind,
    documentTitle: tax.documentTitle,
    isB2B: tax.isB2B,
    placeOfSupply: tax.placeOfSupply,
    supplyType: tax.supplyType,
    feeBasePaise: fee,
    lines: tax.lines,
    pureAgentLines: tax.pureAgentLines,
    wizard,
    taxableValue: tax.taxableValue,
    cgst: tax.cgst,
    sgst: tax.sgst,
    igst: tax.igst,
    totalTax: tax.totalTax,
    pureAgentTotal: tax.pureAgentTotal,
    grossTotal: tax.grossTotal,
    tds,
    netReceivable,
    dueDate,
    msme,
    payment: { ...plan, upiUri },
    amountInWords: amountInWords(tax.grossTotal),
    notes,
  };
}

export function failureText(f: PureAgentFailure): string {
  switch (f) {
    case 'NO_PRIOR_AUTHORIZATION': return 'no written authorisation from the client on file';
    case 'BILL_NOT_IN_CLIENT_NAME': return 'bill is not in the client’s name and GSTIN';
    case 'BILL_GSTIN_MISMATCH': return 'GSTIN on the bill does not match the client';
    case 'MARKUP_CHARGED': return 'amount recovered is not the exact cost';
  }
}

// ---------------------------------------------------------------------------------------------------------
// Credit notes (US-07.15)
// ---------------------------------------------------------------------------------------------------------

export interface CreditableInvoice {
  taxableValue: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  lines: TaxedLine[];
}

export interface CreditNoteAmounts {
  taxableValue: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  totalTax: Paise;
  total: Paise;
  lines: TaxedLine[];
}

/**
 * A credit note reverses `creditTaxable` of an invoice's taxable value, with tax scaled in proportion (each rounded to
 * the paisa). Pass the full taxable value to reverse the whole invoice exactly.
 */
export function buildCreditNote(orig: CreditableInvoice, creditTaxable: Paise): CreditNoteAmounts {
  if (creditTaxable <= 0 || creditTaxable > orig.taxableValue) throw new RangeError('Credit must be between ₹0 and the invoice’s taxable value');
  const full = creditTaxable === orig.taxableValue;
  const scale = (v: Paise) => (full ? v : Math.round((v * creditTaxable) / orig.taxableValue));
  const lines = orig.lines.map((l) => ({ ...l, taxableValue: scale(l.taxableValue), cgst: scale(l.cgst), sgst: scale(l.sgst), igst: scale(l.igst) }));
  const cgst = scale(orig.cgst);
  const sgst = scale(orig.sgst);
  const igst = scale(orig.igst);
  return { taxableValue: creditTaxable, cgst, sgst, igst, totalTax: cgst + sgst + igst, total: creditTaxable + cgst + sgst + igst, lines };
}

// ---------------------------------------------------------------------------------------------------------
// Amount in words, Indian system (invoice requirement)
// ---------------------------------------------------------------------------------------------------------

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below1000(n: number): string {
  const out: string[] = [];
  if (n >= 100) {
    out.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) out.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ''));
  else if (n > 0) out.push(ONES[n] as string);
  return out.join(' ');
}

/** 16_590_000 paise → "Rupees One Lakh Sixty-Five Thousand Nine Hundred Only". */
export function amountInWords(paise: Paise): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('amountInWords needs non-negative integer paise');
  const rupees = Math.floor(paise / 100);
  const ps = paise % 100;
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 10_000_000); n %= 10_000_000;
  const lakh = Math.floor(n / 100_000); n %= 100_000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below1000(lakh)} Lakh`);
  if (thousand) parts.push(`${below1000(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  const rupeeWords = parts.length ? parts.join(' ') : 'Zero';
  return ps ? `Rupees ${rupeeWords} and ${below1000(ps)} Paise Only` : `Rupees ${rupeeWords} Only`;
}
