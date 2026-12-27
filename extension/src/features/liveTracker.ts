/** A confirmed POMP replacement, never a whole-document baseline containing unrelated user edits. Immutable; offsets are UTF-16. */
export interface LiveChange {
  readonly start: number;
  readonly length: number;
  readonly before: string;
  readonly after: string;
  /** Up to 32 characters around the change: an empty `after` alone is no evidence that this is still its place. */
  readonly left: string;
  readonly right: string;
  readonly conflict: boolean;
}
/** `length` characters at `start` become `text`. */
export interface TextEdit { readonly start: number; readonly length: number; readonly text: string }
/** An edit that also knows what it replaced. */
export interface Replacement { readonly start: number; readonly before: string; readonly after: string }
type Span = readonly [start: number, end: number];
type Changes = readonly LiveChange[];
/** The changes per conversation at one version of a file. */
export type Marks = ReadonlyMap<string, Changes>;

const contextLength = 32;
const end = (change: LiveChange) => change.start + change.length;

export function touches([start, end]: Span, [otherStart, otherEnd]: Span) {
  if (start === end || otherStart === otherEnd) return start <= otherEnd && otherStart <= end;
  return start < otherEnd && otherStart < end;
}

export function matches(change: LiveChange, text: string) {
  const { start, length, after, left, right } = change, to = start + length;
  if (change.conflict || length !== after.length || start < 0 || to > text.length || text.slice(start, to) !== after) return false;
  return after.length !== 0 || start >= left.length && text.slice(start - left.length, start) === left && text.slice(to, to + right.length) === right;
}

function withContext(change: LiveChange, text: string): LiveChange {
  const to = end(change);
  return { ...change, left: text.slice(Math.max(0, change.start - contextLength), change.start), right: text.slice(to, to + contextLength) };
}

/** Where an offset is after the edits. Inside replaced text it goes to its start. */
export function moveOffset(offset: number, edits: readonly TextEdit[]) {
  for (const { start, length, text } of edits) {
    if (start >= offset) continue;
    offset = start + length <= offset ? offset + text.length - length : start;
  }
  return offset;
}

/**
 * Unknown/user edits can move marks, but can never create provenance or silently renew a conflicted baseline.
 * The edits apply one after another, as VS Code reports them; `after` is the text they lead to.
 */
export function move(changes: Changes, edits: readonly TextEdit[], after: string): Changes {
  return changes.map(change => {
    let { start, conflict } = change, to = end(change);
    for (const edit of edits) {
      const editEnd = edit.start + edit.length, delta = edit.text.length - edit.length;
      // Insertion immediately before/after a nonempty range is a shift, not an overlapping user edit.
      const overlap = edit.length === 0 && to > start ? edit.start > start && edit.start < to : touches([start, to], [edit.start, editEnd]);
      conflict ||= overlap;
      const from = edit.start > start ? start : editEnd <= start ? start + delta : edit.start + edit.text.length;
      to = Math.max(from, edit.start >= to ? to : editEnd < to ? to + delta : edit.start);
      start = from;
    }
    // Keep the recorded postimage, not the user's replacement, even when its length changed.
    const length = to - start;
    const moved = start === change.start && length === change.length && conflict === change.conflict ? change : { ...change, start, length, conflict };
    return !conflict && !change.after ? withContext(moved, after) : moved;
  });
}

/** The same edits, ordered and disjoint in the text before them, in an order in which they can be applied one after another. */
export function inSequence(edits: readonly Replacement[]): TextEdit[] {
  return edits.map(({ start, before, after }) => ({ start, length: before.length, text: after })).reverse();
}

/** The text before the edits, which are ordered and disjoint in its coordinates. */
export function undoEdits(after: string, edits: readonly Replacement[]) {
  let text = '', cursor = 0, shift = 0;
  for (const edit of edits) {
    const start = edit.start + shift;
    text += after.slice(cursor, start) + edit.before;
    cursor = start + edit.after.length;
    shift += edit.after.length - edit.before.length;
  }
  return text + after.slice(cursor);
}

/**
 * Compose confirmed replacements (ordered, disjoint, in the coordinates of `before`) with earlier POMP-only ranges, preserving the
 * conversation's earliest preimage. Touching ones are one change; one whose text is back to the preimage disappears.
 */
export function record(changes: Changes, before: string, after: string, edits: readonly Replacement[]): Changes {
  const groups: [number, number][] = [];
  for (const { start, before: old } of edits) {
    const last = groups.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], start + old.length);
    else groups.push([start, start + old.length]);
  }
  // Expand through existing ranges and coalesce. A later replacement may bridge two old hunks.
  let expanded: boolean;
  do {
    expanded = false;
    for (let i = 0; i < groups.length; i++) {
      const span = groups[i];
      const absorb = ([start, end]: Span) => {
        if (!touches(span, [start, end]) || start >= span[0] && end <= span[1]) return;
        span[0] = Math.min(span[0], start);
        span[1] = Math.max(span[1], end);
        expanded = true;
      };
      for (const change of changes) absorb([change.start, end(change)]);
      for (let j = groups.length - 1; j > i; j--) {
        if (!touches(span, groups[j])) continue;
        absorb(groups[j]);
        groups.splice(j, 1);
        expanded = true;
      }
    }
  } while (expanded);

  const covers = (group: Span, change: LiveChange) => touches(group, [change.start, end(change)]);
  const result = [...move(changes.filter(change => !groups.some(group => covers(group, change))), inSequence(edits), after)];
  for (const group of groups) {
    let [start, to] = group, conflict = false, old = before.slice(start, to);
    for (const change of changes.filter(change => covers(group, change)).sort((a, b) => b.start - a.start)) {
      if (!matches(change, before)) { conflict = true; continue; }
      const at = change.start - group[0];
      old = old.slice(0, at) + change.before + old.slice(at + change.length);
    }
    for (const edit of edits) {
      const editEnd = edit.start + edit.before.length, delta = edit.after.length - edit.before.length;
      if (edit.start >= group[0] && editEnd <= group[1]) to += delta;
      else if (editEnd <= group[0]) { start += delta; to += delta; }
    }
    const latest = after.slice(start, to);
    if (old === latest && !conflict) continue;
    result.push(withContext({ start, length: to - start, before: old, after: latest, left: '', right: '', conflict }, after));
  }
  return result.sort((a, b) => a.start - b.start);
}

interface Version { readonly print: string; marks: Marks }

/** The marks of one file along its undo stack. `print` identifies the text of a version. */
export class LiveFile {
  private readonly versions: Version[];
  private at = 0;

  constructor(print: string) { this.versions = [{ print, marks: new Map() }]; }

  get print() { return this.versions[this.at].print; }
  get marks() { return this.versions[this.at].marks; }
  /** The marks of the newest version up to now with that text. */
  marksOf(print: string) {
    for (let i = this.at; i >= 0; i--) if (this.versions[i].print === print) return this.versions[i].marks;
    return undefined;
  }
  /** A new version of the text (or other marks for the current one). Only the newest `limit` versions are kept. */
  save(print: string, marks: Marks, limit: number) {
    if (print === this.print) { this.versions[this.at].marks = marks; return; }
    // The editor has dropped its redo steps too.
    this.versions.splice(++this.at, Infinity, { print, marks });
    const excess = this.versions.length - limit;
    if (excess > 0) { this.versions.splice(0, excess); this.at -= excess; }
  }
  /** Undo/Redo returns to a version: exactly its marks. False when it is no longer kept. */
  restore(print: string, undo: boolean) {
    for (let i = this.at + (undo ? -1 : 1); i >= 0 && i < this.versions.length; i += undo ? -1 : 1) {
      if (this.versions[i].print !== print) continue;
      this.at = i;
      return true;
    }
    return false;
  }
  /** Forgets a conversation's marks, also in the older versions so that Undo does not revive them. False when no marks are left. */
  drop(session: string) {
    for (const version of this.versions) if (version.marks.has(session)) {
      const marks = new Map(version.marks);
      marks.delete(session);
      version.marks = marks;
    }
    return this.versions.some(version => version.marks.size > 0);
  }
}
