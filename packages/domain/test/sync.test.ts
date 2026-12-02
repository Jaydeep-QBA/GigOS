import { describe, expect, it } from 'vitest';
import { findConflicts, mergeNotes, valueAtVersion, type LoggedChange } from '../src/index.js';

describe('notes merge', () => {
  it('takes the side that changed, and loses nothing when both did', () => {
    expect(mergeNotes('Veg meals', 'Veg meals', 'Veg meals, no onion')).toEqual({ text: 'Veg meals, no onion', merged: false });
    expect(mergeNotes('Veg meals', 'Veg meals and water', 'Veg meals')).toEqual({ text: 'Veg meals and water', merged: false });
    expect(mergeNotes('Veg meals', 'Veg meals\nGreen room has a fridge', 'Veg meals\nParking at gate 2')).toEqual({ text: 'Veg meals\nParking at gate 2\nGreen room has a fridge', merged: true });
    expect(mergeNotes(null, 'A', 'A')).toEqual({ text: 'A', merged: false });
  });
  it('does not repeat what the other side already has', () => {
    expect(mergeNotes('a', 'a\nb', 'a\nb\nc')).toEqual({ text: 'a\nb\nc', merged: true });
    expect(mergeNotes('a', 'a\nb\nc', 'a\nb')).toEqual({ text: 'a\nb\nc', merged: true });
  });
});

const changes: LoggedChange[] = [
  { version: 2, field: 'SOUNDCHECK', oldValue: '2027-02-20T12:00:00.000Z', newValue: '2027-02-20T13:00:00.000Z' },
  { version: 3, field: 'SOUNDCHECK', oldValue: '2027-02-20T13:00:00.000Z', newValue: '2027-02-20T13:30:00.000Z' },
  { version: 3, field: 'CURFEW', oldValue: '2027-02-20T17:00:00.000Z', newValue: '2027-02-20T17:30:00.000Z' },
];

describe('what a field held when the phone last looked', () => {
  it('reads it from the change log', () => {
    expect(valueAtVersion(changes, 'SOUNDCHECK', '2027-02-20T13:30:00.000Z', 1)).toBe('2027-02-20T12:00:00.000Z');
    expect(valueAtVersion(changes, 'SOUNDCHECK', '2027-02-20T13:30:00.000Z', 2)).toBe('2027-02-20T13:00:00.000Z');
    expect(valueAtVersion(changes, 'SOUNDCHECK', '2027-02-20T13:30:00.000Z', 3)).toBe('2027-02-20T13:30:00.000Z');
    expect(valueAtVersion(changes, 'LOAD_IN', 'x', 1)).toBe('x');
  });
});

describe('conflicts', () => {
  const current = { SOUNDCHECK: '2027-02-20T13:30:00.000Z', CURFEW: '2027-02-20T17:30:00.000Z', LOAD_IN: '2027-02-20T10:00:00.000Z' };
  it('shows before, theirs and mine for a field someone else changed', () => {
    const c = findConflicts({ SOUNDCHECK: '2027-02-20T12:30:00.000Z' }, current, changes, 1);
    expect(c).toEqual([{ field: 'SOUNDCHECK', before: '2027-02-20T12:00:00.000Z', theirs: '2027-02-20T13:30:00.000Z', mine: '2027-02-20T12:30:00.000Z' }]);
  });
  it('lets an untouched field and a matching result through', () => {
    expect(findConflicts({ LOAD_IN: '2027-02-20T09:00:00.000Z' }, current, changes, 1)).toEqual([]);
    expect(findConflicts({ CURFEW: '2027-02-20T17:30:00.000Z' }, current, changes, 1)).toEqual([]);
    expect(findConflicts({ SOUNDCHECK: '2027-02-20T12:30:00.000Z' }, current, changes, 3)).toEqual([]); // the phone already had version 3
  });
});
