import { strict as assert } from 'node:assert';
import { captionTargets, moveTargets, supplement, targetAt, type Declaration } from '../../src/features/captionTargets';
import { TextDocumentModel } from './textDocumentModel';

function declare(doc: TextDocumentModel, text: string, isType = false): Declaration {
  const start = doc.text.indexOf(text);
  return { name: text, isType, start, end: start + text.length, line: doc.positionAt(start).line };
}

describe('Code caption targets', () => {
  const source = 'class A {\r\n  int X => 1;\r\n  void Run() { }\r\n}\r\n';
  function open() {
    const doc = new TextDocumentModel(source);
    const type = declare(doc, source.trimEnd(), true), property = declare(doc, 'int X => 1;'), method = declare(doc, 'void Run() { }');
    const targets = captionTargets([method, property, type], [], doc);
    return { doc, targets };
  }

  it('puts one caption on every declaration line, nested and one-line ones included', () => {
    const { doc, targets } = open();
    assert.deepEqual(targets.map(target => target.line), [0, 1, 2]);
    const twice = captionTargets([declare(doc, 'int X => 1;'), declare(doc, 'X => 1;')], [], doc);
    assert.equal(twice.length, 1);
    assert.equal(targetAt(targets, source.indexOf('Run'))?.line, 2);
    assert.equal(targetAt(targets, source.indexOf('}\r\n', source.indexOf('{ }') + 3))?.line, 0);
  });

  it('keeps a summary with its declaration while other lines change', () => {
    const { doc, targets } = open();
    targets[2].summary = { text: 'Runs it.', line: '  void Run() { }' };
    const next = moveTargets(targets, doc.replace('int X => 1;', 'int X => 1;\r\n  int Y => 2;'), doc);
    assert.ok(next.moved);
    assert.deepEqual(next.targets.map(target => target.line), [0, 1, 3]);
    assert.equal(next.targets[2].summary?.text, 'Runs it.');
    // The refreshed declarations keep the target object, so a request that is still running lands on it.
    const refreshed = captionTargets([declare(doc, 'void Run() { }'), declare(doc, 'int Y => 2;')], next.targets, doc);
    assert.equal(refreshed.at(-1), targets[2]);
    assert.equal(refreshed.at(-1)?.summary?.text, 'Runs it.');
  });

  it('drops the summary when its line changes and the caption when the declaration is deleted', () => {
    const { doc, targets } = open();
    targets[2].summary = { text: 'Runs it.', line: '  void Run() { }' };
    const edited = moveTargets(targets, doc.replace('Run()', 'Go()'), doc);
    assert.equal(edited.targets[2].summary, undefined);
    assert.ok(edited.moved);
    const deleted = moveTargets(edited.targets, doc.replace('  void Go() { }\r\n', ''), doc);
    assert.deepEqual(deleted.targets.map(target => target.line), [0, 1]);
  });

  it('fills gaps of the language service without repeating its declarations', () => {
    const found = [{ name: 'service', isType: false, start: 10, end: 50, line: 2 }];
    const scanned = [
      { name: 'same end', isType: false, start: 4, end: 50, line: 1 },
      { name: 'same start', isType: false, start: 10, end: 48, line: 2 },
      { name: 'missing', isType: false, start: 60, end: 70, line: 5 },
      { name: 'type', isType: true, start: 10, end: 90, line: 2 }];
    assert.deepEqual(supplement(found, scanned).map(item => item.name), ['service', 'missing', 'type']);
  });
});
