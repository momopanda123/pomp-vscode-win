import { strict as assert } from 'node:assert';
import { KnowledgeTracker } from '../../src/features/knowledgeTracker';
import { track } from '../../src/features/textTracking';
import { TextDocumentModel } from './textDocumentModel';

const color = '#12ab34';
const source = 'one\r\ntwo\r\nthree\r\nfour\r\n';

describe('Tracked text ranges', () => {
  it('leaves out or takes in text typed at the edges', () => {
    const at = (rangeOffset: number, rangeLength: number, text: string, grows: boolean) => {
      const { start, end } = track(10, 20, [{ rangeOffset, rangeLength, text }], grows);
      return [start, end];
    };
    assert.deepEqual(at(10, 0, 'ab', false), [12, 22]);
    assert.deepEqual(at(20, 0, 'ab', false), [10, 20]);
    assert.deepEqual(at(10, 0, 'ab', true), [10, 22]);
    assert.deepEqual(at(20, 0, 'ab', true), [10, 22]);
    assert.deepEqual(at(12, 3, 'x', false), [10, 18]);
    assert.deepEqual(at(5, 8, '', false), [5, 12]);
    const [start, end] = at(5, 20, 'all of it', false);
    assert.equal(start, end);
  });

  it('applies the changes of several carets, listed from the last place to the first', () => {
    assert.deepEqual(track(10, 20, [{ rangeOffset: 30, rangeLength: 0, text: 'x' }, { rangeOffset: 15, rangeLength: 0, text: 'x' },
      { rangeOffset: 2, rangeLength: 0, text: 'x' }], false), { start: 11, end: 22 });
  });
});

describe('Knowledge lines', () => {
  const mark = { color, startLine: 2, endLine: 3, text: 'two\nthree' };
  const lines = (tracker: KnowledgeTracker) => tracker.ranges().get(color);

  it('keeps the color on lines that are edited or moved', () => {
    const doc = new TextDocumentModel(source);
    const tracker = new KnowledgeTracker(doc, [mark]);
    assert.deepEqual(lines(tracker), [{ first: 1, last: 2 }]);
    tracker.change(doc.replace('wo', 'wo and more'));
    tracker.change(doc.replace('one\r\n', 'zero\r\none\r\n'));
    assert.equal(tracker.relocate(), false);
    assert.deepEqual(lines(tracker), [{ first: 2, last: 3 }]);
    tracker.change(doc.replace('more', 'more\r\ninserted'));
    assert.deepEqual(lines(tracker), [{ first: 2, last: 4 }]);
  });

  it('drops deleted lines at once and finds them again only when they come back', () => {
    const doc = new TextDocumentModel(source);
    const tracker = new KnowledgeTracker(doc, [mark]);
    assert.equal(tracker.change(doc.replace('two\r\nthree\r\n', '')), true);
    assert.equal(lines(tracker), undefined);
    assert.equal(tracker.relocate(), false);
    tracker.change(doc.replace('four\r\n', 'four\r\n  \r\ntwo\r\nthree  \r\n'));
    assert.equal(tracker.relocate(), true);
    assert.deepEqual(lines(tracker), [{ first: 3, last: 4 }]);
  });

  it('leaves out the next line when the last line is deleted with its line break', () => {
    const doc = new TextDocumentModel(source);
    const tracker = new KnowledgeTracker(doc, [mark]);
    assert.equal(tracker.change(doc.replace('three\r\n', '')), true);
    assert.deepEqual(lines(tracker), [{ first: 1, last: 1 }]);
  });

  it('colors nothing for ambiguous text, unless it is still at the saved place', () => {
    const doc = new TextDocumentModel('same\nx\nsame\n');
    assert.equal(lines(new KnowledgeTracker(doc, [{ color, startLine: 2, endLine: 2, text: 'same' }])), undefined);
    assert.deepEqual(lines(new KnowledgeTracker(doc, [{ color, startLine: 3, endLine: 3, text: 'same' }])), [{ first: 2, last: 2 }]);
  });
});
