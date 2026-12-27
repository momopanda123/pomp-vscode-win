import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { contentHash } from '../../src/adapters/contentHash';
import { EditRequest, LiveDocument, planLineEdits, validateEdit } from '../../src/adapters/editPlan';

const change = (startLine: number, endLine: number, ...newLines: string[]) => ({ startLine, endLine, newLines });

describe('Buffer adapter line planner', () => {
  it('replaces hashline lines after Unicode separators and a CRLF pair', () => {
    const source = 'A\u0085B\r\nC\u2028D\u2029E';
    assert.equal(planLineEdits(source, [change(3, 4, 'new')], '\r\n').proposedText, 'A\u0085B\r\nnew\r\nE');
  });
  it('applies disjoint edits in original coordinates and preserves unrelated Unicode breaks', () => {
    const source = 'first\r\nsecond\u2028third\r\nfourth';
    const plan = planLineEdits(source, [change(1, 1, 'one','two'), change(3, 2, 'insert'), change(3,3,'three')], '\r\n');
    assert.equal(plan.proposedText, 'one\r\ntwo\r\nsecond\u2028insert\r\nthree\r\nfourth');
    let applied = source;
    for (const operation of plan.replacements.reverse()) {
      applied = applied.slice(0, operation.start) + operation.text + applied.slice(operation.end);
    }
    assert.equal(applied, plan.proposedText);
  });
  it('handles empty, terminated and unterminated EOF insertions and deletions', () => {
    assert.equal(planLineEdits('', [change(1,0,'first')], '\n').proposedText, 'first\n');
    assert.equal(planLineEdits('one', [change(2,1,'two')], '\n').proposedText, 'one\ntwo');
    assert.equal(planLineEdits('one\n', [change(2,1,'two')], '\n').proposedText, 'one\ntwo\n');
    assert.equal(planLineEdits('a\r\nb', [change(2,2)], '\r\n').proposedText, 'a');
    assert.equal(planLineEdits('a\r\nb\r\n', [change(2,2)], '\r\n').proposedText, 'a\r\n');
    assert.equal(planLineEdits('a\nb', [change(1,1,'x'), change(2,2)], '\n').proposedText, 'x\n');
  });
  it('rejects overlaps, duplicate insertion slots, bad bounds and hidden line breaks', () => {
    for (const edits of [[change(1, 2), change(2,2)], [change(2,1,'A'), change(2,1,'B')],
      [change(0,0)], [change(3,3)], [change(2,2,'x\u2029z')], [change(2,2,'b\r\nc')]]) {
      assert.throws(() => planLineEdits('x\ny\n', edits, '\n'));
    }
  });
});

describe('Buffer adapter approval pins', () => {
  const path = resolve('repo', 'main.ts');
  const live: LiveDocument = { path, uri: pathToFileURL(path).href, documentVersion: 7, editorEpoch: 4,
    documentId: 'original', rootGeneration: 12, workspaceRoot: resolve('repo'), text: '현재\r\n', lineEnding: '\r\n' };
  const request: EditRequest = { path, uri: live.uri, expectedDocumentVersion: 7, expectedEditorEpoch: 4,
    expectedDocumentId: 'original', expectedRootGeneration: 12, expectedWorkspaceRoot: live.workspaceRoot,
    expectedContentHash: contentHash('현재\n'), expectedResultContentHash: contentHash('다음\n'), edits: [change(1,1,'다음')] };
  it('keeps the original EOL when applying the exact preview', () => {
    assert.equal(validateEdit(request, live).proposedText, '다음\r\n');
  });
  for (const [name, changed] of Object.entries({
    'different file': { path: resolve('repo','other.ts') }, 'URI mismatch': { uri: live.uri + '?v=2' },
    'edit then undo': { documentVersion: 9 }, 'tab switch': { editorEpoch: 6 }, 'reopened document': { documentId: 'new' },
    'another root': { workspaceRoot: resolve('other') }, 'return to same root': { rootGeneration: 14 },
    'concurrent unsaved edit': { text: '다름\r\n' }
  })) it(`rejects ${name}`, () => assert.throws(() => validateEdit(request, { ...live, ...changed })));
  it('rejects edits that do not produce the approved hash', () => {
    assert.throws(() => validateEdit({ ...request, edits: [change(1,1,'else')] }, live), /preview/);
  });
});
