import type * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { validRequestFile } from '../../../src/Pomp.WebUI/src/workTargets';
import type { WorkRange } from '../../../src/Pomp.WebUI/src/workTargets';
import { workspacePath } from '../workspace/paths';

export type { WorkRange };
export interface WorkTarget {
  path: string;
  kind?: 'range' | 'symbol' | 'project' | 'solution' | 'folder';
  range?: WorkRange;
  projectPath?: string;
  strict?: boolean;
}

// VS Code counts CR/LF rows; Core also treats NEL, LS and PS as line breaks.
// Cache just those extra offsets, not the source, for all symbols of a document version.
const separators = new WeakMap<vscode.TextDocument, { version: number; offsets: number[] }>();
export function logicalPosition(doc: vscode.TextDocument, pos: vscode.Position) {
  let index = separators.get(doc);
  if (index?.version !== doc.version) {
    const offsets: number[] = [];
    for (const match of doc.getText().matchAll(/[\u0085\u2028\u2029]/g)) offsets.push(match.index!);
    index = { version: doc.version, offsets };
    separators.set(doc, index);
  }
  const { offsets } = index;
  if (!offsets.length) return { line: pos.line, column: pos.character };
  const at = doc.offsetAt(pos);
  let lo = 0, hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < at) lo = mid + 1; else hi = mid;
  }
  return { line: pos.line + lo, column: lo ? Math.min(pos.character, at - offsets[lo - 1] - 1) : pos.character };
}

export function workRange(doc: vscode.TextDocument, range: vscode.Range, label: string): WorkRange {
  const start = logicalPosition(doc, range.start), end = logicalPosition(doc, range.end);
  const text = doc.getText(range);
  if (!text || /^[\udc00-\udfff]|[\ud800-\udbff]$/.test(text)) throw new Error('Invalid UTF-16 selection.');
  return { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column,
    label, fingerprint: createHash('sha256').update(text, 'utf8').digest('hex') };
}

const rangeFields = ['startLine', 'startColumn', 'endLine', 'endColumn', 'label', 'fingerprint', 'symbolId',
  'symbolKind', 'nameLine', 'nameColumn', 'nameLength'];
/** `chosen`: a path the user picked. A whole file or folder may then be outside the folder of POMP; a code range may not. */
export function checkWorkTargets(root: string, targets: unknown, chosen: (path: string) => boolean = () => false): asserts targets is WorkTarget[] {
  if (!Array.isArray(targets) || !targets.length || targets.length > 500) throw new Error('Select 1–500 work targets.');
  for (const item of targets) {
    if (!validRequestFile(item) || Object.keys(item).some(key => !['path', 'kind', 'range', 'projectPath', 'strict'].includes(key)) ||
        item.range && (!item.range.fingerprint || Object.keys(item.range).some(key => !rangeFields.includes(key)))) {
      throw new Error('Invalid work target.');
    }
    if (item.range || item.projectPath || !chosen(item.path)) workspacePath(root, item.path, !!item.range);
    if (item.projectPath) workspacePath(root, item.projectPath);
  }
}
