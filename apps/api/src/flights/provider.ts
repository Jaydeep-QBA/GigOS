import type { FlightState, FlightStatus } from '@stageledger/domain';

export interface FlightStatusProvider {
  /** `date` is the scheduled departure's IST business date. Returns null when the service does not know the flight. */
  status(carrierCode: string, flightNumber: string, date: string): Promise<FlightStatus | null>;
}

type FetchLike = (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;

interface AviationRow {
  flight_status?: string;
  departure?: { scheduled?: string | null; estimated?: string | null; actual?: string | null; delay?: number | null };
  arrival?: { scheduled?: string | null; estimated?: string | null; delay?: number | null };
}

/**
 * Flight status from AviationStack's `flights` endpoint. Written from its public documentation and tested against a recorded-shape
 * sample only: it has NOT been run against the live service. Check the plan allows flight_date lookups before relying on it, and check
 * the time zone of `estimated`: the service has been reported to give airport-local times labelled as UTC, which would shift every delay.
 */
export class AviationStackProvider implements FlightStatusProvider {
  constructor(private readonly key: string, private readonly fetchImpl: FetchLike = (u) => fetch(u) as never, private readonly base = 'https://api.aviationstack.com/v1/flights') {}

  async status(carrierCode: string, flightNumber: string, date: string): Promise<FlightStatus | null> {
    const url = `${this.base}?access_key=${encodeURIComponent(this.key)}&flight_iata=${encodeURIComponent(carrierCode + flightNumber)}&flight_date=${date}`;
    const res = await this.fetchImpl(url);
    if (res.status !== 200) throw new Error(`flight status HTTP ${res.status}`);
    const body = (await res.json()) as { data?: AviationRow[]; error?: unknown };
    if (body.error) throw new Error('flight status provider error');
    const row = body.data?.[0];
    if (!row) return null;
    const state: FlightState = ({ scheduled: 'SCHEDULED', active: 'DEPARTED', landed: 'LANDED', cancelled: 'CANCELLED', diverted: 'DIVERTED', incident: 'SCHEDULED' } as Record<string, FlightState>)[row.flight_status ?? ''] ?? 'SCHEDULED';
    const iso = (s?: string | null) => (s ? new Date(s).toISOString() : undefined);
    const estDep = iso(row.departure?.estimated) ?? iso(row.departure?.actual);
    const estArr = iso(row.arrival?.estimated);
    const delayed = state === 'SCHEDULED' && (row.departure?.delay ?? 0) > 0 ? 'DELAYED' : state;
    return { state: delayed, ...(estDep ? { estDepAt: estDep } : {}), ...(estArr ? { estArrAt: estArr } : {}) };
  }
}
