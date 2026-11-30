import { applyBps, rupees, sum, type Paise } from './money.js';
import { checkGstin } from './india.js';

/**
 * GST engine: place of supply (IGST s.12(7)), CGST+SGST vs IGST split, SAC defaults, folk/classical exemption,
 * and Rule 33 pure-agent separation. Pure function — no I/O — so it runs identically on the phone (offline
 * invoice preview) and on the server (authoritative invoice). Stories: US-07.02, 07.04, 07.05, 07.06.
 *
 * ⚠ The rule values below are the FRD's. They must be signed off by a practicing CA before invoice templates
 * are locked (implementation plan gate G6). Keep them as data: pass a different `rules` object rather than
 * editing call sites.
 */

export type GstStatus = 'UNREGISTERED' | 'REGULAR' | 'COMPOSITION';
export type DocumentTitle = 'INVOICE' | 'TAX_INVOICE' | 'BILL_OF_SUPPLY';
export type ReimbursementTreatment = 'PURE_AGENT_RULE33' | 'INCIDENTAL_TAXABLE';

export interface GstRules {
  effectiveFrom: string;
  standardRateBps: number;
  /** Folk/classical performance fee cap for Nil GST (Notification 12/2017-CT(R)). */
  folkClassicalCap: Paise;
  /** OQ-01: whether a registered supplier whose every line is exempt issues a Bill of Supply. FRD default: no. */
  billOfSupplyWhenFullyExempt: boolean;
}

export const DEFAULT_GST_RULES: GstRules = {
  effectiveFrom: '2026-04-01',
  standardRateBps: 1800,
  folkClassicalCap: rupees(150_000),
  billOfSupplyWhenFullyExempt: false,
};

export const SAC = {
  LIVE_PERFORMANCE: '999631',
  COMPOSITION_ORIGINAL: '999632',
  COMPOSITION_OTHER: '999633',
  TEACHING: '999293',
} as const;

export type GigCategory = 'LIVE' | 'STUDIO_SESSION' | 'COMPOSITION' | 'TEACHING';

export function defaultSac(category: GigCategory): string {
  switch (category) {
    case 'LIVE':
    case 'STUDIO_SESSION':
      return SAC.LIVE_PERFORMANCE;
    case 'COMPOSITION':
      return SAC.COMPOSITION_ORIGINAL;
    case 'TEACHING':
      return SAC.TEACHING;
  }
}

export interface Supplier {
  stateCode: string;
  gstStatus: GstStatus;
}

export interface Recipient {
  /** A valid GSTIN makes this a B2B supply. */
  gstin?: string | null;
}

export interface ServiceLineInput {
  description: string;
  sac: string;
  amount: Paise;
  folkClassical?: boolean;
  /** Must be explicitly true for the folk/classical exemption to apply. */
  notBrandAmbassador?: boolean;
}

export interface ReimbursementInput {
  description: string;
  amount: Paise;
  treatment: ReimbursementTreatment;
}

export interface InvoiceTaxInput {
  supplier: Supplier;
  recipient: Recipient;
  venueStateCode: string;
  lines: ServiceLineInput[];
  reimbursements?: ReimbursementInput[];
  rules?: GstRules;
}

export interface TaxedLine {
  kind: 'SERVICE' | 'INCIDENTAL_REIMBURSEMENT';
  description: string;
  sac: string;
  taxableValue: Paise;
  rateBps: number;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  exemptionNote?: string;
}

export interface InvoiceTaxResult {
  documentTitle: DocumentTitle;
  isB2B: boolean;
  placeOfSupply: { stateCode: string; basis: 'B2B_RECIPIENT_STATE' | 'B2C_VENUE_STATE' };
  supplyType: 'INTRA_STATE' | 'INTER_STATE';
  lines: TaxedLine[];
  pureAgentLines: { description: string; amount: Paise }[];
  taxableValue: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  totalTax: Paise;
  pureAgentTotal: Paise;
  /** Taxable value + GST + pure-agent reimbursements. */
  grossTotal: Paise;
  notes: string[];
}

function folkExemption(line: ServiceLineInput, rules: GstRules): { exempt: boolean; note?: string } {
  if (!line.folkClassical) return { exempt: false };
  if (line.notBrandAmbassador !== true) {
    return { exempt: false, note: '18% GST — brand-ambassador engagement (folk/classical exemption not available)' };
  }
  if (line.amount > rules.folkClassicalCap) {
    return { exempt: false, note: '18% GST — classical/folk fee exceeds ₹1,50,000 cap' };
  }
  return { exempt: true, note: 'NIL GST — folk/classical performance ≤ ₹1,50,000 (Notification 12/2017-CT(R))' };
}

export function computeInvoiceTax(input: InvoiceTaxInput): InvoiceTaxResult {
  const rules = input.rules ?? DEFAULT_GST_RULES;
  const { supplier } = input;
  const notes: string[] = [];

  const gstin = input.recipient.gstin?.trim();
  const gstinCheck = gstin ? checkGstin(gstin) : undefined;
  if (gstin && !gstinCheck?.valid) notes.push(`Recipient GSTIN ${gstin} is invalid — treated as unregistered (B2C)`);
  const isB2B = !!gstinCheck?.valid;
  const posState = isB2B ? (gstinCheck!.stateCode as string) : input.venueStateCode;
  const placeOfSupply = {
    stateCode: posState,
    basis: isB2B ? ('B2B_RECIPIENT_STATE' as const) : ('B2C_VENUE_STATE' as const),
  };
  const supplyType = posState === supplier.stateCode ? 'INTRA_STATE' : 'INTER_STATE';
  const chargesGst = supplier.gstStatus === 'REGULAR';

  const tax = (taxable: Paise, rateBps: number) => {
    if (!chargesGst || rateBps === 0) return { cgst: 0, sgst: 0, igst: 0 };
    if (supplyType === 'INTRA_STATE') {
      const half = applyBps(taxable, rateBps / 2);
      return { cgst: half, sgst: half, igst: 0 };
    }
    return { cgst: 0, sgst: 0, igst: applyBps(taxable, rateBps) };
  };

  const lines: TaxedLine[] = input.lines.map((line) => {
    const ex = folkExemption(line, rules);
    const rateBps = chargesGst && !ex.exempt ? rules.standardRateBps : 0;
    const t = tax(line.amount, rateBps);
    const exemptionNote = !chargesGst
      ? supplier.gstStatus === 'UNREGISTERED'
        ? 'Zero GST — unregistered supplier'
        : 'No GST — composition supplier'
      : (ex.note ?? 'Standard commercial supply (18% GST)');
    return { kind: 'SERVICE', description: line.description, sac: line.sac, taxableValue: line.amount, rateBps, ...t, exemptionNote };
  });

  // Incidental (non-pure-agent) reimbursements form part of the value of supply (s.15(2)(c)) and follow the
  // taxability of the principal supply — the first service line.
  const principal = lines[0];
  const pureAgentLines: { description: string; amount: Paise }[] = [];
  for (const r of input.reimbursements ?? []) {
    if (r.treatment === 'PURE_AGENT_RULE33') {
      pureAgentLines.push({ description: r.description, amount: r.amount });
      continue;
    }
    const rateBps = principal?.rateBps ?? (chargesGst ? rules.standardRateBps : 0);
    lines.push({
      kind: 'INCIDENTAL_REIMBURSEMENT',
      description: r.description,
      sac: principal?.sac ?? SAC.LIVE_PERFORMANCE,
      taxableValue: r.amount,
      rateBps,
      ...tax(r.amount, rateBps),
      exemptionNote: 'Incidental expense recovered — included in taxable value (s.15(2)(c))',
    });
  }

  const allExempt = lines.every((l) => l.rateBps === 0);
  let documentTitle: DocumentTitle;
  if (supplier.gstStatus === 'UNREGISTERED') documentTitle = 'INVOICE';
  else if (supplier.gstStatus === 'COMPOSITION') documentTitle = 'BILL_OF_SUPPLY';
  else documentTitle = allExempt && rules.billOfSupplyWhenFullyExempt ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';

  const taxableValue = sum(lines.map((l) => l.taxableValue));
  const cgst = sum(lines.map((l) => l.cgst));
  const sgst = sum(lines.map((l) => l.sgst));
  const igst = sum(lines.map((l) => l.igst));
  const totalTax = cgst + sgst + igst;
  const pureAgentTotal = sum(pureAgentLines.map((l) => l.amount));

  return {
    documentTitle,
    isB2B,
    placeOfSupply,
    supplyType,
    lines,
    pureAgentLines,
    taxableValue,
    cgst,
    sgst,
    igst,
    totalTax,
    pureAgentTotal,
    grossTotal: taxableValue + totalTax + pureAgentTotal,
    notes,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Rule 33 pure-agent wizard (US-07.06)
// ---------------------------------------------------------------------------------------------------------

export interface PureAgentChecks {
  /** Evidence-vault artifact holding the client's prior written authorisation (email, WhatsApp, contract). */
  priorAuthorizationEvidenceId?: string | null;
  /** Third-party bill issued in the client's legal name and GSTIN. */
  billInClientNameAndGstin: boolean;
  /** GSTIN printed on the third-party bill (from OCR), compared with the client's GSTIN when both are known. */
  billGstin?: string | null;
  clientGstin?: string | null;
  /** Exact cost recovered with zero markup. */
  zeroMarkup: boolean;
}

export type PureAgentFailure = 'NO_PRIOR_AUTHORIZATION' | 'BILL_NOT_IN_CLIENT_NAME' | 'BILL_GSTIN_MISMATCH' | 'MARKUP_CHARGED';

export function classifyReimbursement(checks: PureAgentChecks): {
  treatment: ReimbursementTreatment;
  failures: PureAgentFailure[];
} {
  const failures: PureAgentFailure[] = [];
  if (!checks.priorAuthorizationEvidenceId) failures.push('NO_PRIOR_AUTHORIZATION');
  if (!checks.billInClientNameAndGstin) failures.push('BILL_NOT_IN_CLIENT_NAME');
  if (
    checks.billGstin &&
    checks.clientGstin &&
    checks.billGstin.trim().toUpperCase() !== checks.clientGstin.trim().toUpperCase()
  ) {
    failures.push('BILL_GSTIN_MISMATCH');
  }
  if (!checks.zeroMarkup) failures.push('MARKUP_CHARGED');
  return { treatment: failures.length === 0 ? 'PURE_AGENT_RULE33' : 'INCIDENTAL_TAXABLE', failures };
}

// ---------------------------------------------------------------------------------------------------------
// Registration threshold guardian (US-07.02)
// ---------------------------------------------------------------------------------------------------------

/** Manipur, Mizoram, Nagaland and Tripura have the ₹10 lakh threshold. */
export const LOWER_THRESHOLD_STATES = new Set(['13', '14', '15', '16']);

export function gstRegistrationThreshold(homeStateCode: string): Paise {
  return LOWER_THRESHOLD_STATES.has(homeStateCode) ? rupees(10_00_000) : rupees(20_00_000);
}

export type ThresholdLevel = 'OK' | 'WARN_80' | 'WARN_95' | 'EXCEEDED';

export function thresholdStatus(
  fyAggregateTurnover: Paise,
  homeStateCode: string,
): { threshold: Paise; percent: number; level: ThresholdLevel } {
  const threshold = gstRegistrationThreshold(homeStateCode);
  const pct = (fyAggregateTurnover / threshold) * 100;
  const level: ThresholdLevel = pct > 100 ? 'EXCEEDED' : pct >= 95 ? 'WARN_95' : pct >= 80 ? 'WARN_80' : 'OK';
  return { threshold, percent: Math.floor(pct), level };
}
