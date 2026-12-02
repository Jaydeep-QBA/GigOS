import { formatDateIN, formatTimeIST } from '@stageledger/domain';
import type { ConflictView, QueuedOp } from './queue';

export function badgeText(pending: number, attention: number): string | null {
  if (!pending && !attention) return null;
  const p = pending ? `${pending} waiting to sync` : '';
  const a = attention ? `${attention} need${attention === 1 ? 's' : ''} you` : '';
  return [p, a].filter(Boolean).join(', ');
}

const show = (field: string, v: string | null): string => {
  if (!v) return 'not set';
  if (field === 'VENUE') return v;
  if (field === 'DATE') return formatDateIN(v);
  return `${formatDateIN(v)} ${formatTimeIST(v)}`;
};

/** One line each for Before, Theirs and Mine. */
export function conflictLines(c: ConflictView): { before: string; theirs: string; mine: string } {
  return { before: show(c.field, c.before), theirs: show(c.field, c.theirs), mine: show(c.field, c.mine) };
}

export function opSummary(o: QueuedOp): string {
  if (o.kind === 'GIG_CREATE') return `New gig: ${o.gig.title}, ${formatDateIN(o.gig.eventDate)}`;
  if (o.kind === 'ACK') return `Confirmed you saw the Day Sheet${o.title ? ` for ${o.title}` : ''}`;
  const keys = Object.keys(o.patch);
  return `${o.title ?? 'A gig'}: changed ${keys.length === 1 ? 'one detail' : `${keys.length} details`}`;
}
