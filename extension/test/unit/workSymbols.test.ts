import { strict as assert } from 'node:assert';
import { declarationIdentity, findDeclarationNameSpan, innermostMember, type Declaration } from '../../src/adapters/symbolIdentity';

interface Decl extends Declaration { start: number; end: number; member?: boolean; fingerprint: string; parent?: Decl }
const make = (name: string, start: number, end: number, member = false, parent?: Decl, fingerprint = name): Decl =>
  ({ name, kind: member ? 5 : 4, start, end, member, parent, fingerprint, exact: true });
const identity = (nodes: Decl[], node: Decl) => declarationIdentity(nodes, node, item => item.fingerprint);
const member = (nodes: Decl[], at: number) => innermostMember(nodes, node => !!node.member,
  node => node.start <= at && at < node.end, (outer, inner) => outer.start <= inner.start && outer.end >= inner.end);

describe('Work declaration boundaries', () => {
  it('locates the name in TypeScript function, generic and method overload headers', () => {
    assert.deepEqual(findDeclarationNameSpan('function choose(a: string): string;', 'choose'), { start: 9, end: 15 });
    assert.deepEqual(findDeclarationNameSpan('export function choose<T>(a: T): T;', 'choose'), { start: 16, end: 22 });
    assert.deepEqual(findDeclarationNameSpan('public static choose(a: number): number;', 'choose'), { start: 14, end: 20 });
    assert.deepEqual(findDeclarationNameSpan('static static(a: string): string;', 'static'), { start: 7, end: 13 });
    assert.deepEqual(findDeclarationNameSpan('choose(a: number) { return choose(a); }', 'choose'), { start: 0, end: 6 });
    assert.deepEqual(findDeclarationNameSpan('/* choose */\r\n$선택<T>(a: T): T;', '$선택'), { start: 14, end: 17 });
  });

  it('rejects name-only spans, identifier fragments and names outside the declaration header', () => {
    for (const text of ['choose', 'function chooseMore() {}', 'function $choose() {}', 'function choose한() {}',
      'function other(choose: string);', 'other<choose>();', 'other() { return choose(); }',
      'class Other { choose(): void; }', 'other; choose();', '/* choose */ other();']) {
      assert.equal(findDeclarationNameSpan(text, 'choose'), undefined, text);
    }
  });

  it('selects the nested callable instead of a class or variable, and excludes the exclusive end', () => {
    const type = make('Service', 0, 100);
    const method = make('Run', 10, 80, true, type);
    const local = make('Retry', 40, 60, true, method);
    const variable = make('count', 44, 50, false, local);
    const nodes = [type, method, local, variable];
    assert.equal(member(nodes, 46), local);
    assert.equal(member(nodes, 60), method);
    assert.equal(member(nodes, 87), undefined);
  });

  it('does not choose between intersecting or equally bounded member claims', () => {
    const left = make('Run', 10, 30, true);
    assert.equal(member([left, make('Run', 25, 45, true)], 28), undefined);
    assert.equal(member([left, make('Other', 10, 30, true)], 25), undefined);
  });

  it('distinguishes overloads and is stable when the unchanged declaration moves', () => {
    const type = make('Service', 0, 100);
    const a = make('Run', 10, 20, true, type, 'Run(int)');
    const b = make('Run', 30, 40, true, type, 'Run(string)');
    const moved = { ...a, start: 50, end: 60 };
    const original = identity([type, a, b], a);
    assert.ok(original);
    assert.equal(original, identity([type, moved, b], moved));
    assert.notEqual(original, identity([type, a, b], b));
    const changed = { ...a, fingerprint: 'different body' };
    const changedId = identity([type, changed, b], changed);
    assert.ok(changedId);
    assert.notEqual(original, changedId);
  });

  it('refuses identical lookalikes, ambiguous partial owners and name-only declarations', () => {
    const type = make('Partial', 0, 100);
    const a = make('Run', 10, 20, true, type);
    const twin = make('Run', 30, 40, true, type);
    assert.equal(identity([type, a, twin], a), undefined);
    assert.equal(identity([type, a, make('Partial', 200, 300)], a), undefined);
    const flat = { ...a, exact: false };
    assert.equal(identity([type, flat], flat), undefined);
  });

  it('does not rebind identical declarations in differently named owners', () => {
    const a = make('Primary', 0, 100);
    const b = make('Secondary', 100, 200);
    const x = make('Run', 10, 20, true, a);
    const y = make('Run', 110, 120, true, b);
    assert.notEqual(identity([a, b, x, y], x), identity([a, b, x, y], y));
  });
});
