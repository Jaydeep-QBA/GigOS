import { rupees, type Paise } from './money.js';

/** Musician gear baggage guardrail (US-05.04 – 05.06). Weights are integer grams to avoid float drift. */

export interface CarrierRule {
  carrierCode: string;
  name: string;
  effectiveFrom: string;
  cabinGrams: number;
  checkinGrams: number;
  prepaidPerKg: Paise;
  airportPerKg: Paise;
  instrumentFeeWaiver?: boolean;
  /** Most carriers charge per started kg; the stories' worked example charges pro rata. */
  roundUpToWholeKg: boolean;
}

/** Seed rulebook from the FRD. Ops maintains real values (US-05.05); rates here are the FRD ranges' examples. */
export const DEFAULT_CARRIER_RULES: Record<string, CarrierRule> = {
  '6E': { carrierCode: '6E', name: 'IndiGo', effectiveFrom: '2026-04-01', cabinGrams: 7000, checkinGrams: 15000, prepaidPerKg: rupees(500), airportPerKg: rupees(1000), roundUpToWholeKg: false },
  AI: { carrierCode: 'AI', name: 'Air India', effectiveFrom: '2026-04-01', cabinGrams: 8000, checkinGrams: 15000, prepaidPerKg: rupees(500), airportPerKg: rupees(1000), roundUpToWholeKg: false },
  IX: { carrierCode: 'IX', name: 'Air India Express', effectiveFrom: '2026-04-01', cabinGrams: 7000, checkinGrams: 15000, prepaidPerKg: rupees(500), airportPerKg: rupees(1000), roundUpToWholeKg: false },
  QP: { carrierCode: 'QP', name: 'Akasa Air', effectiveFrom: '2026-04-01', cabinGrams: 7000, checkinGrams: 15000, prepaidPerKg: rupees(500), airportPerKg: rupees(1000), instrumentFeeWaiver: true, roundUpToWholeKg: false },
};

export interface GearItem {
  name: string;
  weightGrams: number;
  /** Carried into the cabin rather than checked. */
  cabin?: boolean;
  lithiumOrPedalboard?: boolean;
}

export type BaggageAlert = 'CHECKIN_EXCESS' | 'CABIN_EXCESS' | 'LITHIUM_ITEM' | 'INSTRUMENT_FEE_WAIVER_AVAILABLE';

export interface BaggageCheck {
  carrier: string;
  checkedGrams: number;
  cabinGrams: number;
  excessGrams: number;
  prepaidCost: Paise;
  airportCost: Paise;
  saving: Paise;
  alerts: BaggageAlert[];
}

export function checkBaggage(carrierCode: string, gear: readonly GearItem[], rules = DEFAULT_CARRIER_RULES): BaggageCheck {
  const rule = rules[carrierCode];
  if (!rule) throw new RangeError(`No baggage rule for carrier ${carrierCode}`);
  const checkedGrams = gear.filter((g) => !g.cabin).reduce((a, g) => a + g.weightGrams, 0);
  const cabinGrams = gear.filter((g) => g.cabin).reduce((a, g) => a + g.weightGrams, 0);
  const excessGrams = Math.max(0, checkedGrams - rule.checkinGrams);
  const billableGrams = rule.roundUpToWholeKg ? Math.ceil(excessGrams / 1000) * 1000 : excessGrams;
  const cost = (perKg: Paise) => Math.round((perKg * billableGrams) / 1000);
  const prepaidCost = cost(rule.prepaidPerKg);
  const airportCost = cost(rule.airportPerKg);
  const alerts: BaggageAlert[] = [];
  if (excessGrams > 0) alerts.push('CHECKIN_EXCESS');
  if (cabinGrams > rule.cabinGrams) alerts.push('CABIN_EXCESS');
  if (gear.some((g) => g.lithiumOrPedalboard)) alerts.push('LITHIUM_ITEM');
  if (rule.instrumentFeeWaiver && excessGrams > 0) alerts.push('INSTRUMENT_FEE_WAIVER_AVAILABLE');
  return { carrier: rule.name, checkedGrams, cabinGrams, excessGrams, prepaidCost, airportCost, saving: airportCost - prepaidCost, alerts };
}

/** The 48-hour pre-flight checklist fires once the departure is within 48 hours (US-05.06 AC-3). */
export function baggageAlertDue(departureIso: string, now: Date): boolean {
  const ms = Date.parse(departureIso) - now.getTime();
  return ms > 0 && ms <= 48 * 3_600_000;
}
