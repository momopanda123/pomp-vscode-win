export interface TextChange { readonly rangeOffset: number; readonly rangeLength: number; readonly text: string }

/**
 * Moves a range through the changes of one document event, like a Visual Studio tracking span: text typed at an edge belongs to the range
 * only when it `grows`. The range is empty once its text was deleted or, unless it grows, replaced as a whole.
 */
export function track(start: number, end: number, changes: readonly TextChange[], grows: boolean) {
  // Every change refers to the text left by the ones before it (VS Code lists the last place first).
  for (const { rangeOffset: from, rangeLength, text } of changes) {
    const to = from + rangeLength, shift = text.length - rangeLength;
    const stay = (at: number) => at <= from ? at : at >= to ? at + shift : from;
    const push = (at: number) => at < from ? at : at >= to ? at + shift : from + text.length;
    [start, end] = grows ? [stay(start), push(end)] : [push(start), stay(end)];
  }
  return { start, end: Math.max(start, end) };
}
