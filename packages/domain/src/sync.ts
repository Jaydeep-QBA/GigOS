/**
 * Offline edits and conflicts (US-00.08). Notes merge on their own. Times, venue and date are never overwritten silently:
 * when someone else changed the same field since the phone last looked, the person sees Before, Theirs and Mine and chooses.
 */

export interface MergedText { text: string | null; merged: boolean }

/**
 * Three-way merge of a free-text field. If only one side changed it, that side wins. If both changed it, neither is lost:
 * the two versions are put together, without repeating a line that both already have.
 */
export function mergeNotes(base: string | null, mine: string | null, theirs: string | null): MergedText {
  const b = base ?? '';
  const m = mine ?? '';
  const t = theirs ?? '';
  if (m === t) return { text: mine, merged: false };
  if (m === b) return { text: theirs, merged: false };
  if (t === b) return { text: mine, merged: false };
  if (t.includes(m)) return { text: theirs, merged: true };
  if (m.includes(t)) return { text: mine, merged: true };
  const have = new Set(t.split('\n').map((l) => l.trim()).filter(Boolean));
  const extra = m.split('\n').filter((l) => l.trim() && !have.has(l.trim()));
  return { text: [t, ...extra].filter(Boolean).join('\n'), merged: true };
}

export interface LoggedChange { version: number; field: string; oldValue: string | null; newValue: string | null }

/** What a field held at the version the phone last saw: the old value of the first change made after it, else the current value. */
export function valueAtVersion(changes: readonly LoggedChange[], field: string, current: string | null, baseVersion: number): string | null {
  const later = changes.filter((c) => c.field === field && c.version > baseVersion).sort((a, b) => a.version - b.version);
  return later.length ? later[0]!.oldValue : current;
}

export interface EditConflict { field: string; before: string | null; theirs: string | null; mine: string | null }

/**
 * The fields in a queued edit that someone else has also changed since `baseVersion`, to a different value.
 * `mine` is what the phone wants, `current` what the server holds now, keyed by the change-log field code.
 */
export function findConflicts(mine: Record<string, string | null>, current: Record<string, string | null>, changes: readonly LoggedChange[], baseVersion: number): EditConflict[] {
  const out: EditConflict[] = [];
  for (const [field, want] of Object.entries(mine)) {
    const now = current[field] ?? null;
    if (want === now) continue; // both ended in the same place
    const touched = changes.some((c) => c.field === field && c.version > baseVersion);
    if (!touched) continue; // nobody else touched it: the edit applies cleanly
    out.push({ field, before: valueAtVersion(changes, field, now, baseVersion), theirs: now, mine: want });
  }
  return out;
}

