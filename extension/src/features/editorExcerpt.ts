import type * as vscode from 'vscode';

export interface EditorContextLimits {
  windowLines: number; largeFileWindowLines: number; largeFileThreshold: number;
  selectedChars: number; lineChars: number; windowChars: number;
}

/** Short selections in full first; the rest of the budget is shared among the longer ones. */
function selectionQuota(lengths: number[], budget: number) {
  lengths.sort((a, b) => a - b);
  for (let i = 0; i < lengths.length; i++) {
    const count = lengths.length - i, share = Math.floor(budget / count);
    if (lengths[i] > share) return { limit: share, extra: budget % count };
    budget -= lengths[i];
  }
  return { limit: Infinity, extra: 0 };
}

const splitsPair = (text: string, at: number) => /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(at - 1, at + 1));

/** The code that goes with a question about an unsaved document or an empty place: the selections, else the numbered lines around the caret. */
export function editorExcerpt(doc: vscode.TextDocument, caret: vscode.Position, ranges: readonly vscode.Range[], limits: EditorContextLimits) {
  if (ranges.length) {
    const texts = ranges.map(range => doc.getText(range));
    let limit = limits.selectedChars, extra = 0;
    if (texts.length > 1) ({ limit, extra } = selectionQuota(texts.map(text => text.length), limit));
    return ranges.map(({ start, end }, i) => {
      const text = texts[i];
      let take = Math.min(text.length, limit);
      if (extra > 0 && take < text.length) { take++; extra--; }
      if (take > 0 && splitsPair(text, take)) { take--; extra++; }
      return `selection: ${start.line + 1}:${start.character + 1}-${end.line + 1}:${end.character + 1}\n${text.slice(0, take)}` +
        (take === text.length ? '' : '\n[selection truncated]');
    }).join('\n');
  }
  const radius = doc.lineCount >= limits.largeFileThreshold ? limits.largeFileWindowLines : limits.windowLines;
  const last = Math.min(doc.lineCount - 1, caret.line + radius);
  let excerpt = '';
  for (let i = Math.max(0, caret.line - radius); i <= last && excerpt.length < limits.windowChars; i++) {
    const { text } = doc.lineAt(i);
    let take = Math.min(text.length, limits.lineChars, limits.windowChars - excerpt.length);
    if (take > 0 && splitsPair(text, take)) take--;
    excerpt += `${i + 1}: ${text.slice(0, take)}${take < text.length ? '...' : ''}\n`;
  }
  return excerpt;
}
