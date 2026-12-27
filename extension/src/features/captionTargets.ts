import type * as vscode from 'vscode';
import { track, type TextChange } from './textTracking';

export interface Declaration { name: string; isType: boolean; start: number; end: number; line: number }
export interface CaptionTarget {
  name: string;
  start: number;
  end: number;
  /** The caption's line: the declaration's name can be some lines below its start (attributes). */
  line: number;
  below: number;
  /** The summary, and the text of the caption's line it was made for. */
  summary?: { text: string; line: string };
}
type Lines = Pick<vscode.TextDocument, 'lineCount' | 'lineAt' | 'positionAt'>;

export const captionFont = 10;
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g;

/** About how many pixels a caption takes in a monospaced editor font; the API cannot measure text. */
export function captionWidth(text: string) {
  return Math.ceil(text.length * captionFont * .6 + (text.match(wide)?.length ?? 0) * captionFont * .4);
}

/** Language services can leave out declarations. Their ranges stay, and the scanner's declarations fill the gaps. */
export function supplement(found: readonly Declaration[], scanned: readonly Declaration[]) {
  const edges = new Set(found.flatMap(item => [`${item.isType}<${item.start}`, `${item.isType}>${item.end}`]));
  return [...found, ...scanned.filter(item => !edges.has(`${item.isType}<${item.start}`) && !edges.has(`${item.isType}>${item.end}`))];
}

/** One target for each line. A declaration that is already known keeps its target, so its summary and a running request stay with it. */
export function captionTargets(declarations: readonly Declaration[], previous: readonly CaptionTarget[], doc: Lines) {
  const known = new Map(previous.map(target => [target.start, target]));
  const lines = new Set<number>();
  const targets: CaptionTarget[] = [];
  for (const { name, start, end, line } of [...declarations].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (lines.has(line)) continue;
    lines.add(line);
    const target = { name, start, end, line, below: line - doc.positionAt(start).line };
    const old = known.get(start);
    targets.push(old ? Object.assign(old, target) : target);
  }
  return targets;
}

/** Follows an edit. A summary whose line changed is dropped; `moved` tells whether the drawn captions no longer fit. */
export function moveTargets(targets: readonly CaptionTarget[], changes: readonly TextChange[], doc: Lines) {
  let moved = false;
  const lines = new Set<number>();
  const kept = targets.filter(target => {
    const { start, end } = track(target.start, target.end, changes, true);
    const line = doc.positionAt(start).line + target.below;
    if (start === end || line < 0 || line >= doc.lineCount || lines.has(line)) return false;
    lines.add(line);
    moved ||= line !== target.line;
    Object.assign(target, { start, end, line });
    if (target.summary && doc.lineAt(line).text !== target.summary.line) {
      target.summary = undefined;
      moved = true;
    }
    return true;
  });
  return { targets: kept, moved: moved || kept.length !== targets.length };
}

/** The innermost declaration around an offset. */
export function targetAt(targets: readonly CaptionTarget[], offset: number) {
  return targets.filter(target => target.start <= offset && offset < target.end).at(-1);
}
