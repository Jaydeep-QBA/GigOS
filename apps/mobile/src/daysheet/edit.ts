import { formatTimeIST } from '@stageledger/domain';
import { istInstant } from '../calendar/form';
import type { EditPatch, Gig } from '../calendar/gigs-api';

/** Edit-times form → PATCH body containing only what actually changed (so unchanged times never create diffs). */

export interface EditForm {
  loadIn: string;
  soundcheck: string;
  setStart: string;
  setEnd: string;
  curfew: string;
  venueName: string;
  pocName: string;
  pocPhone: string;
  dressCode: string;
  hospitalityNotes: string;
}

export type EditErrors = Partial<Record<'loadIn' | 'soundcheck' | 'setStart' | 'setEnd' | 'curfew' | 'pocPhone', string>>;

const hhmm = (iso: string | null) => (iso ? formatTimeIST(iso).replace(' IST', '') : '');

export function formFromGig(g: Gig): EditForm {
  return {
    loadIn: hhmm(g.loadInAt),
    soundcheck: hhmm(g.soundcheckAt),
    setStart: hhmm(g.setStartAt),
    setEnd: hhmm(g.setEndAt),
    curfew: hhmm(g.curfewAt),
    venueName: g.venueName ?? '',
    pocName: g.pocName ?? '',
    pocPhone: g.pocPhone ?? '',
    dressCode: g.dressCode ?? '',
    hospitalityNotes: g.hospitalityNotes ?? '',
  };
}

export function buildEditPatch(g: Gig, f: EditForm): { ok: true; patch: EditPatch } | { ok: false; errors: EditErrors } {
  const original = formFromGig(g);
  const errors: EditErrors = {};
  const patch: EditPatch = {};

  const times: [keyof EditErrors & keyof EditForm, keyof EditPatch][] = [
    ['loadIn', 'loadInAt'],
    ['soundcheck', 'soundcheckAt'],
    ['setStart', 'setStartAt'],
    ['setEnd', 'setEndAt'],
    ['curfew', 'curfewAt'],
  ];
  for (const [formKey, patchKey] of times) {
    const v = f[formKey].trim();
    if (v === original[formKey]) continue; // unchanged
    if (!v) continue; // clearing a time is not supported yet; leave it as it was
    const iso = istInstant(g.eventDate, v);
    if (!iso) errors[formKey] = 'Use HH:MM, e.g. 19:30';
    else (patch as Record<string, string>)[patchKey] = iso;
  }
  if (f.pocPhone.trim() && !/^\+?[0-9 \-()]{6,20}$/.test(f.pocPhone.trim())) errors.pocPhone = 'Enter a phone number';

  const text: [keyof EditForm, keyof EditPatch][] = [
    ['venueName', 'venueName'],
    ['pocName', 'pocName'],
    ['pocPhone', 'pocPhone'],
    ['dressCode', 'dressCode'],
    ['hospitalityNotes', 'hospitalityNotes'],
  ];
  for (const [formKey, patchKey] of text) {
    const v = f[formKey].trim();
    if (v && v !== original[formKey]) (patch as Record<string, string>)[patchKey] = v;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, patch };
}
