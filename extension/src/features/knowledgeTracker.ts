import type * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { track, type TextChange } from './textTracking';

/** Lines as the knowledge store last saw them, 1-based and inclusive. */
export interface KnowledgeMark { color: string; startLine: number; endLine: number; text: string; hash?: string }
/** 0-based, inclusive. */
export interface LineRange { first: number; last: number }
type Lines = Pick<vscode.TextDocument, 'lineCount' | 'lineAt' | 'offsetAt' | 'positionAt'>;
/** `start === end`: the lines are not in the document now. */
interface Entry { mark: KnowledgeMark; start: number; end: number }

export const maxKnowledgeText = 500_000;
const maxMarks = 500, maxRangeLines = 2000;

function normalize(text: string) {
  return text.split(/\r\n?|\n/).map(line => line.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
}
function hashOf(text: string) {
  return createHash('sha256').update(normalize(text)).digest('hex');
}

/**
 * The lines of a saved text: where it was last seen when that text still has the saved hash, else its one exact match in the document.
 * Nothing when the text is gone or sits in several places. `trimmed` keeps the document's lines between calls.
 */
function find(doc: Lines, mark: KnowledgeMark, trimmed: string[]): LineRange | undefined {
  const wanted = normalize(mark.text);
  if (!wanted) return;
  let first = mark.startLine - 1, last = mark.endLine - 1;
  if (first >= 0 && last >= first && last < doc.lineCount && last - first < maxRangeLines) {
    const seen: string[] = [];
    for (let line = first; line <= last; line++) seen.push(doc.lineAt(line).text);
    if (hashOf(seen.join('\n')) === (mark.hash?.toLowerCase() || hashOf(mark.text))) {
      while (first <= last && !doc.lineAt(first).text.trim()) first++;
      while (last >= first && !doc.lineAt(last).text.trim()) last--;
      return first > last ? undefined : { first, last };
    }
  }
  if (!trimmed.length) for (let line = 0; line < doc.lineCount; line++) trimmed.push(doc.lineAt(line).text.trimEnd());
  const lines = wanted.split('\n');
  let found: number | undefined;
  for (let start = trimmed.indexOf(lines[0]); start >= 0; start = trimmed.indexOf(lines[0], start + 1)) {
    if (!lines.every((line, index) => trimmed[start + index] === line)) continue;
    if (found !== undefined) return;
    found = start;
  }
  return found === undefined ? undefined : { first: found, last: found + lines.length - 1 };
}

/** The knowledge pieces of one open document. Found lines are followed through edits; only lines that are gone are looked for again. */
export class KnowledgeTracker {
  private readonly entries: Entry[] = [];

  constructor(private readonly doc: Lines, marks: readonly KnowledgeMark[]) {
    for (const mark of marks) {
      if (this.entries.length === maxMarks) break;
      if (/^#[0-9a-f]{6}$/i.test(mark.color)) this.entries.push({ mark, start: 0, end: 0 });
    }
    this.relocate();
  }

  get empty() { return !this.entries.length; }

  /** Follows one document event. True when a range is gone or ends otherwise than an editor decoration would. */
  change(changes: readonly TextChange[]) {
    let repaint = false;
    for (const entry of this.entries) {
      if (entry.start === entry.end) continue;
      const { start, end } = track(entry.start, entry.end, changes, false);
      if (end - start !== entry.end - entry.start && (start === end || this.doc.positionAt(end).character === 0)) repaint = true;
      entry.start = start;
      entry.end = end;
    }
    return repaint;
  }

  /** Looks for the lines that are not in the document; true when some were found. */
  relocate() {
    const trimmed: string[] = [];
    let changed = false;
    for (const entry of this.entries) {
      if (entry.start !== entry.end) continue;
      const lines = find(this.doc, entry.mark, trimmed);
      if (!lines) continue;
      entry.start = this.doc.offsetAt(this.doc.lineAt(lines.first).range.start);
      entry.end = this.doc.offsetAt(this.doc.lineAt(lines.last).range.end);
      changed = true;
    }
    return changed;
  }

  clear() { this.entries.length = 0; }

  /** Where every piece is now, by color. */
  ranges() {
    const result = new Map<string, LineRange[]>();
    for (const { mark, start, end } of this.entries) {
      if (start === end) continue;
      const first = this.doc.positionAt(start).line, to = this.doc.positionAt(end);
      // The last line was deleted together with its line break: the next line is not part of the piece.
      const last = to.line > first && to.character === 0 ? to.line - 1 : to.line;
      const color = mark.color.toLowerCase();
      const ranges = result.get(color);
      if (ranges) ranges.push({ first, last });
      else result.set(color, [{ first, last }]);
    }
    return result;
  }
}
