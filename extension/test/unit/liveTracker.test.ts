import { strict as assert } from 'node:assert';
import { inSequence, LiveFile, matches, move, moveOffset, record, undoEdits, type LiveChange, type Replacement, type TextEdit } from '../../src/features/liveTracker';

/** Applies edits one after another, as VS Code reports them. */
const apply = (text: string, edits: readonly TextEdit[]) =>
  edits.reduce((now, { start, length, text }) => now.slice(0, start) + text + now.slice(start + length), text);
/** POMP replaces one occurrence. */
function replace(text: string, before: string, after: string): Replacement[] {
  const start = text.indexOf(before);
  assert.ok(start >= 0, before);
  return [{ start, before, after }];
}
function pomp(changes: readonly LiveChange[], before: string, edits: Replacement[]) {
  const after = apply(before, inSequence(edits));
  assert.equal(undoEdits(after, edits), before);
  return { text: after, changes: record(changes, before, after, edits) };
}
function user(changes: readonly LiveChange[], before: string, ...edits: TextEdit[]) {
  const text = apply(before, edits);
  return { text, changes: move(changes, edits, text) };
}
const revert = (text: string, { start, length, before }: LiveChange) => text.slice(0, start) + before + text.slice(start + length);

describe('Live change tracker', () => {
  const source = 'one\r\ntwo\r\nthree\r\nfour\r\n';

  it('keeps a change revertible after unrelated edits, also directly at its edges', () => {
    const made = pomp([], source, replace(source, 'two\r\n', 'TWO\r\n'));
    // One event with two carets: VS Code lists the last place first.
    const typed = user(made.changes, made.text, { start: made.text.length, length: 0, text: 'end' }, { start: 0, length: 3, text: 'first line' });
    const edges = user(typed.changes, typed.text, { start: typed.text.indexOf('three'), length: 0, text: 'x' }, { start: typed.text.indexOf('TWO'), length: 0, text: '// ' });
    const [change] = edges.changes;
    assert.ok(!change.conflict && matches(change, edges.text));
    assert.equal(revert(edges.text, change), 'first line\r\n// two\r\nxthree\r\nfour\r\nend');
  });

  it('makes only the change a user edits inside of a conflict and follows it', () => {
    const made = pomp([], source, [...replace(source, 'one\r\n', 'ONE\r\n'), ...replace(source, 'four\r\n', 'FOUR\r\n')]);
    const typed = user(made.changes, made.text, { start: 1, length: 1, text: 'abc' });
    assert.deepEqual(typed.changes.map(change => change.conflict), [true, false]);
    assert.ok(!matches(typed.changes[0], typed.text) && matches(typed.changes[1], typed.text));
    // Typing the old text again does not renew the evidence.
    const back = user(typed.changes, typed.text, { start: 1, length: 3, text: 'N' });
    assert.equal(back.text, made.text);
    assert.ok(!matches(back.changes[0], back.text));
  });

  it('merges overlapping edits of a conversation and keeps the earliest text', () => {
    const first = pomp([], source, replace(source, 'two\r\n', 'TWO\r\nextra\r\n'));
    const second = pomp(first.changes, first.text, replace(first.text, 'extra\r\nthree\r\n', 'THREE\r\n'));
    assert.equal(second.changes.length, 1);
    assert.equal(second.changes[0].before, 'two\r\nthree\r\n');
    assert.equal(revert(second.text, second.changes[0]), source);
    // One edit over two earlier changes and the text between them.
    const two = pomp([], source, [...replace(source, 'one\r\n', '1\r\n'), ...replace(source, 'three\r\n', '3\r\n')]);
    assert.equal(two.changes.length, 2);
    const bridge = pomp(two.changes, two.text, [{ start: 0, before: '1\r\ntwo\r\n3\r\n', after: 'all\r\n' }]);
    assert.equal(bridge.changes.length, 1);
    assert.equal(revert(bridge.text, bridge.changes[0]), source);
  });

  it('drops a change whose text is back to the original', () => {
    const made = pomp([], source, replace(source, 'two\r\n', 'TWO\r\n'));
    assert.deepEqual(pomp(made.changes, made.text, replace(made.text, 'TWO\r\n', 'two\r\n')).changes, []);
  });

  it('keeps the unchanged lines between the hunks of a disk edit out of the changes', () => {
    const made = pomp([], source, [...replace(source, 'one\r\n', ''), ...replace(source, 'three\r\n', 'THREE\r\n3\r\n'), { start: source.length, before: '', after: 'five\r\n' }]);
    assert.equal(made.text, 'two\r\nTHREE\r\n3\r\nfour\r\nfive\r\n');
    assert.deepEqual(made.changes.map(({ start, before, after }) => [start, before, after]),
      [[0, 'one\r\n', ''], [5, 'three\r\n', 'THREE\r\n3\r\n'], [21, '', 'five\r\n']]);
    assert.equal(made.changes.slice().reverse().reduce(revert, made.text), source);
  });

  it('knows a deletion by its surroundings, which an edit at its place invalidates', () => {
    const made = pomp([], source, replace(source, 'two\r\n', ''));
    const away = user(made.changes, made.text, { start: 0, length: 0, text: '//\r\n' });
    assert.ok(matches(away.changes[0], away.text));
    assert.equal(revert(away.text, away.changes[0]), '//\r\n' + source);
    const there = user(made.changes, made.text, { start: made.text.indexOf('three'), length: 0, text: 'x' });
    assert.ok(there.changes[0].conflict);
  });

  it('reverts a new file to an empty one', () => {
    const made = pomp([], '', [{ start: 0, before: '', after: 'a\nb\n' }]);
    assert.equal(revert(made.text, made.changes[0]), '');
  });

  it('moves a followed place with the text', () => {
    assert.equal(moveOffset(10, [{ start: 2, length: 3, text: '' }]), 7);
    assert.equal(moveOffset(10, [{ start: 10, length: 0, text: 'abc' }]), 10);
    assert.equal(moveOffset(10, [{ start: 8, length: 5, text: 'abc' }]), 8);
  });
});

describe('Live marks along the undo stack', () => {
  const marks = (text: string) => new Map([['session', record([], '', text, [{ start: 0, before: '', after: text }])]]);
  const afterOf = (file: LiveFile) => file.marks.get('session')?.[0]?.after;

  it('returns to exactly the marks of the version that undo and redo restore', () => {
    const file = new LiveFile('A');
    file.save('B', marks('b'), 10);
    file.save('C', marks('c'), 10);
    // The user typed the text of B again, by then with other marks.
    file.save('B', marks('conflict'), 10);
    assert.ok(file.restore('C', true) && file.restore('B', true));
    assert.equal(afterOf(file), 'b');
    assert.ok(file.restore('A', true));
    assert.equal(file.marks.size, 0);
    assert.ok(file.restore('B', false));
    assert.equal(afterOf(file), 'b');
    // A new edit ends the redo steps: undoing it returns to b, not to the abandoned version with the same text.
    file.save('D', marks('d'), 10);
    assert.ok(!file.restore('C', false) && file.restore('B', true));
    assert.equal(afterOf(file), 'b');
  });

  it('keeps the newest versions within the limit', () => {
    const file = new LiveFile('A');
    for (const print of ['B', 'C', 'D']) file.save(print, marks(print), 3);
    assert.ok(!file.restore('A', true) && file.restore('B', true) && file.restore('D', false));
  });

  it('does not revive cleared marks and keeps those of other conversations', () => {
    const file = new LiveFile('A');
    file.save('B', new Map([...marks('b'), ['other', []]]), 10);
    file.save('C', marks('c'), 10);
    assert.ok(file.drop('session'));
    assert.ok(file.restore('B', true));
    assert.deepEqual([...file.marks.keys()], ['other']);
    assert.ok(!file.drop('other'));
  });
});
