/**
 * Reliability rules (US-00.12): the availability target and error budget, and when an alert should fire.
 * Pure: the API feeds in what it measured.
 */
export const AVAILABILITY_SLO = 0.999;
/** Minimum volume before a rate means anything, so one bounce out of three emails is not an alarm. */
const MIN_EMAIL_VOLUME = 50;

export interface Budget { availability: number | null; sloMet: boolean; budgetUsedPct: number | null; allowedFailures: number; failures: number }

/** How much of the month's error budget is gone. 100% means the 99.9% target is exactly at the line. */
export function errorBudget(total: number, failures: number, slo = AVAILABILITY_SLO): Budget {
  const allowed = Math.floor(total * (1 - slo));
  if (total <= 0) return { availability: null, sloMet: true, budgetUsedPct: null, allowedFailures: 0, failures };
  const availability = (total - failures) / total;
  const used = allowed === 0 ? (failures > 0 ? 100 : 0) : Math.round((failures / (total * (1 - slo))) * 100);
  return { availability, sloMet: availability >= slo, budgetUsedPct: used, allowedFailures: allowed, failures };
}

export interface AlertInput {
  /** Jobs that ran out of retries and are waiting in the dead-letter queue. */
  deadLetterDepth: number;
  /** Row-level-security violations seen since the last check. */
  rlsViolations: number;
  /** Time the WhatsApp Flow endpoint took, 95th percentile over the window, in milliseconds. */
  flowP95Ms: number | null;
  /** Meta's quality rating for the sending number's templates. */
  templateQuality: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  emailSent: number;
  emailBounced: number;
  emailComplaints: number;
  /** Requests and server errors for the availability budget. */
  requests: number;
  serverErrors: number;
}

export interface Alert { code: string; severity: 'PAGE' | 'WARN'; message: string }

export function evaluateAlerts(i: AlertInput): Alert[] {
  const out: Alert[] = [];
  if (i.deadLetterDepth > 0) out.push({ code: 'DLQ_DEPTH', severity: 'PAGE', message: `${i.deadLetterDepth} job${i.deadLetterDepth === 1 ? '' : 's'} gave up after every retry and need a person.` });
  if (i.rlsViolations > 0) out.push({ code: 'RLS_VIOLATION', severity: 'PAGE', message: `${i.rlsViolations} request${i.rlsViolations === 1 ? ' was' : 's were'} stopped by row-level security. Someone tried to read or change data that is not theirs, or the app has a bug.` });
  if (i.flowP95Ms !== null && i.flowP95Ms > 5000) out.push({ code: 'FLOW_SLOW', severity: 'PAGE', message: `The WhatsApp Flow endpoint is taking ${(i.flowP95Ms / 1000).toFixed(1)} s at the 95th percentile. Meta cuts off at 10 s.` });
  if (i.templateQuality === 'RED' || i.templateQuality === 'YELLOW') out.push({ code: 'TEMPLATE_QUALITY', severity: i.templateQuality === 'RED' ? 'PAGE' : 'WARN', message: `Meta rates the message templates ${i.templateQuality.toLowerCase()}. Sending can be limited.` });
  if (i.emailSent >= MIN_EMAIL_VOLUME) {
    const bounce = i.emailBounced / i.emailSent;
    const complaint = i.emailComplaints / i.emailSent;
    if (bounce > 0.02) out.push({ code: 'EMAIL_BOUNCE', severity: 'PAGE', message: `${(bounce * 100).toFixed(1)}% of email bounced. Above 2% puts the sending account at risk.` });
    if (complaint > 0.001) out.push({ code: 'EMAIL_COMPLAINT', severity: 'PAGE', message: `${(complaint * 100).toFixed(2)}% of email was marked as spam. Above 0.1% puts the sending account at risk.` });
  }
  const b = errorBudget(i.requests, i.serverErrors);
  if (!b.sloMet) out.push({ code: 'SLO_BREACH', severity: 'PAGE', message: `Availability is ${((b.availability ?? 1) * 100).toFixed(2)}%, under the 99.9% target.` });
  else if (b.budgetUsedPct !== null && b.budgetUsedPct >= 80 && b.failures > 0) out.push({ code: 'SLO_BUDGET', severity: 'WARN', message: `${b.budgetUsedPct}% of this month's error budget is used.` });
  return out;
}

/** The 95th percentile of a list of timings, or null when there are none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? null;
}
