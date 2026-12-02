/** Safe-Gig toolkit (US-04.10): emergency numbers and the message for a trusted contact. */

export interface EmergencyNumber { number: string; label: string; scope: 'NATIONAL' }

/** The national numbers. City-specific numbers are kept by the artist for each venue (the gig's venue and contact are on the Day Sheet), because they change and a wrong number in an emergency is worse than none. */
export const NATIONAL_EMERGENCY: readonly EmergencyNumber[] = [
  { number: '112', label: 'All emergencies (police, fire, ambulance)', scope: 'NATIONAL' },
  { number: '100', label: 'Police', scope: 'NATIONAL' },
  { number: '101', label: 'Fire', scope: 'NATIONAL' },
  { number: '102', label: 'Ambulance', scope: 'NATIONAL' },
  { number: '108', label: 'Emergency medical service', scope: 'NATIONAL' },
  { number: '1091', label: 'Women helpline', scope: 'NATIONAL' },
];

export function mapsLink(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export function locationShareText(p: { name: string | null; gigTitle: string | null; venue: string | null; lat: number; lng: number; at: Date }): string {
  const where = [p.gigTitle, p.venue].filter(Boolean).join(' at ');
  const who = p.name ? `${p.name} is sharing their location with you` : 'I am sharing my location with you';
  return `${who}${where ? ` (${where})` : ''}. Right now: ${mapsLink(p.lat, p.lng)}`;
}

export const INCIDENT_KINDS = ['TEXT', 'PHOTO', 'AUDIO'] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
