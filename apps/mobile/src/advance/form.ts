import type { InputChannel } from './types';

/** "Kick | Beta 52 | Short boom" per line; the channel number is the line number. */
export function parseInputList(text: string): { list: InputChannel[]; error: string | null } {
  const list: InputChannel[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const [source, mic = '', stand = ''] = line.split('|').map((p) => p.trim());
    if (!source) return { list: [], error: `Line ${i + 1}: write the source first (for example Kick | Beta 52 | Short boom).` };
    list.push({ channel: i + 1, source, mic, stand });
  }
  if (list.length > 128) return { list: [], error: 'An input list can have up to 128 channels.' };
  return { list, error: null };
}

export const parseRequirements = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
export const inputListText = (l: InputChannel[]): string => l.map((c) => [c.source, c.mic, c.stand].join(' | ').replace(/( \| )+$/, '')).join('\n');
