import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type * as vscode from 'vscode';
import { checkWorkTargets, logicalPosition, workRange } from '../../src/adapters/workTargets';
import { contentHash } from '../../src/adapters/contentHash';

const position = (line: number, character: number) => ({ line, character } as vscode.Position);

describe('Work scope snapshots', () => {
  it('keeps original CRLF, counts UTF-16 and maps NEL/LS/PS without retaining old offsets', () => {
    let text = 'A\u0085한𠀀\u2028B\u2029C\r\nD';
    const offsetAt = (p: vscode.Position) => (p.line ? text.indexOf('\n') + 1 : 0) + p.character;
    const source = { version: 1, offsetAt, getText: (range?: vscode.Range) => range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text };
    const doc = source as vscode.TextDocument;
    const span = { start: position(0, 2), end: position(1, 0) } as vscode.Range;
    const selected = '한𠀀\u2028B\u2029C\r\n';
    const fingerprint = createHash('sha256').update(selected).digest('hex');
    assert.notEqual(fingerprint, contentHash(selected));
    assert.deepEqual(workRange(doc, span, 'M'), { startLine: 1, startColumn: 0, endLine: 4, endColumn: 0, label: 'M', fingerprint });
    assert.deepEqual(logicalPosition(doc, position(0, 5)), { line: 1, column: 3 });
    assert.throws(() => workRange(doc, { ...span, end: position(0, 4) } as vscode.Range, 'split'));
    text = 'B한𠀀\r\nD'; source.version++;
    assert.deepEqual(logicalPosition(doc, position(1, 1)), { line: 1, column: 1 });
  });
  it('rejects the whole mixed request instead of dropping a malformed range or outside descriptor', () => {
    const root = mkdtempSync(join(tmpdir(), 'pomp-scope-'));
    try {
      const path = join(root, 'a.cs'); writeFileSync(path, 'm');
      const range = { startLine: 0, startColumn: 0, endLine: 0, endColumn: 1, label: 'M', fingerprint: contentHash('m') };
      const item = { path, kind: 'range', range };
      const targets = [{path}, item];
      checkWorkTargets(root, targets);
      assert.equal(targets[1], item);
      for (const patch of [{range: undefined}, {kind: 'future'}, {strict: 1}, {range: {...range, endColumn: 0}},
        {range: {...range, fingerprint: undefined}}, {range: {...range, unknownField: 'do not expand'}},
        {projectPath: join(root, '..', 'outside.csproj')}, {path: join(root, '..', 'external.cs')}]) {
        assert.throws(() => checkWorkTargets(root, [{path}, {...item, ...patch}]));
      }
      const outside = join(root, '..', 'note.txt'), chosen = (value: string) => value === outside;
      checkWorkTargets(root, [{path: outside}, {path: outside, kind: 'folder'}], chosen);
      assert.throws(() => checkWorkTargets(root, [{...item, path: outside}], chosen), 'a code range outside');
      assert.throws(() => checkWorkTargets(root, Array(501).fill(item)));
    } finally { rmSync(root, {recursive: true, force: true}); }
  });
});
