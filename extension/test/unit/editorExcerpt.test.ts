import { strict as assert } from 'node:assert';
import type * as vscode from 'vscode';
import { editorExcerpt } from '../../src/features/editorExcerpt';

const limits = { windowLines: 1, largeFileWindowLines: 2, largeFileThreshold: 6, selectedChars: 6, lineChars: 5, windowChars: 100 };
const document = (lines: string[]) => ({
  lineCount: lines.length, lineAt: (i: number) => ({ text: lines[i] }), getText: (range: { text: string }) => range.text,
}) as unknown as vscode.TextDocument;
const range = (text: string) => ({ text, start: { line: 0, character: 0 }, end: { line: 0, character: text.length } }) as unknown as vscode.Range;
const at = (line: number) => ({ line, character: 0 }) as vscode.Position;

describe('Editor excerpt', () => {
  it('numbers the lines around the caret, cuts long ones and widens in a large file', () => {
    assert.equal(editorExcerpt(document(['a', 'b', 'abcdefg', 'c', 'd']), at(1), [], limits), '1: a\n2: b\n3: abcde...\n');
    assert.equal(editorExcerpt(document(['a', 'b', 'c', 'd', 'e', 'f']), at(5), [], limits), '4: d\n5: e\n6: f\n');
  });
  it('keeps short selections whole, shares the rest and never splits a character', () => {
    assert.equal(editorExcerpt(document(['']), at(0), [range('ab'), range('cdefghi')], limits),
      'selection: 1:1-1:3\nab\nselection: 1:1-1:8\ncdef\n[selection truncated]');
    assert.equal(editorExcerpt(document(['']), at(0), [range('12345😀9')], limits), 'selection: 1:1-1:9\n12345\n[selection truncated]');
  });
});
