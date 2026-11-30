/**
 * Money is always an integer number of paise (₹1 = 100 paise), mirroring the BIGINT paise columns in Postgres.
 * JavaScript numbers are exact for integers up to 2^53, i.e. about ₹90 lakh crore, far beyond any invoice.
 * Never do floating-point arithmetic on rupees: convert at the edge with `rupees()` and keep paise inside.
 */
export type Paise = number;

export function assertPaise(value: number, label = 'amount'): Paise {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer number of paise, got ${value}`);
  }
  return value;
}

/** ₹ amount (may have up to 2 decimals) to paise. */
export function rupees(amount: number): Paise {
  return assertPaise(Math.round(amount * 100), 'rupees');
}

export function toRupees(paise: Paise): number {
  return paise / 100;
}

/**
 * Multiply an amount by a rate expressed in basis points (1% = 100 bp) and round half away from zero
 * to the nearest paisa. This is the single rounding rule for tax, TDS and commission lines
 * (to be confirmed by the CA — see OQ-01/OQ-25 in docs/open-questions.docx).
 */
export function applyBps(amount: Paise, bps: number): Paise {
  assertPaise(amount);
  const raw = (amount * bps) / 10_000;
  return Math.sign(raw) * Math.round(Math.abs(raw));
}

export function sum(values: readonly Paise[]): Paise {
  return values.reduce((a, b) => a + b, 0);
}

/** Round paise to the nearest whole rupee (half away from zero), returned in paise. */
export function roundToRupee(amount: Paise): Paise {
  return Math.sign(amount) * Math.round(Math.abs(amount) / 100) * 100;
}

/**
 * Indian digit grouping with the ₹ symbol: 150000_00 → "₹1,50,000"; 17_40_000_00 → "₹17,40,000".
 * Paise are shown only when non-zero, unless `alwaysPaise` is set.
 */
export function formatINR(amount: Paise, opts: { alwaysPaise?: boolean; symbol?: boolean } = {}): string {
  assertPaise(amount);
  const negative = amount < 0;
  const abs = Math.abs(amount);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  const digits = String(whole);
  let grouped: string;
  if (digits.length <= 3) {
    grouped = digits;
  } else {
    const last3 = digits.slice(-3);
    const rest = digits.slice(0, -3);
    grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3;
  }
  const paisePart = fraction > 0 || opts.alwaysPaise ? '.' + String(fraction).padStart(2, '0') : '';
  return `${negative ? '-' : ''}${opts.symbol === false ? '' : '₹'}${grouped}${paisePart}`;
}

/** Percentage (one decimal) of part over whole, e.g. 26.2 for 32,750 / 1,25,000. */
export function percent(part: Paise, whole: Paise, decimals = 1): number {
  if (whole === 0) return 0;
  const f = 10 ** decimals;
  return Math.round((part / whole) * 100 * f) / f;
}
