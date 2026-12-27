import type * as vscode from 'vscode';

/** The part of a VS Code document the pure editor features read. */
export class TextDocumentModel {
  private starts: number[] = [];

  constructor(public text: string) { this.index(); }
  private index() { this.starts = [0, ...Array.from(this.text.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)]; }

  get lineCount() { return this.starts.length; }
  lineAt(at: number | vscode.Position) {
    const line = typeof at === 'number' ? at : at.line;
    const text = this.text.slice(this.starts[line], this.starts[line + 1]).replace(/[\r\n]+$/, '');
    return { text, range: { start: { line, character: 0 }, end: { line, character: text.length } } } as vscode.TextLine;
  }
  offsetAt({ line, character }: vscode.Position) { return this.starts[line] + character; }
  positionAt(offset: number) {
    const line = this.starts.filter(start => start <= offset).length - 1;
    return { line, character: Math.min(offset - this.starts[line], this.lineAt(line).text.length) } as vscode.Position;
  }

  /** Edits the first occurrence and returns the change as VS Code reports it. */
  replace(from: string, text: string) {
    const rangeOffset = this.text.indexOf(from);
    if (rangeOffset < 0) throw new Error(`Not in the document: ${from}`);
    this.text = this.text.slice(0, rangeOffset) + text + this.text.slice(rangeOffset + from.length);
    this.index();
    return [{ rangeOffset, rangeLength: from.length, text }];
  }
}
