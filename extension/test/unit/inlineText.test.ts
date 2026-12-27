import { strict as assert } from 'node:assert';
import { fitSuggestion, InlineTyping, isSingleLineConfig, suppressedBySuffix, typingDelay } from '../../src/features/inlineText';

// The cases of the Visual Studio extension (tests/InlineEditor/Program.cs).
describe('Inline completion text', () => {
  it('is suppressed when code follows the caret, not by closing characters', () => {
    for (const suffix of ['5', ' 15', 'bar)', '.5', ' ; comment', ' + 1;']) assert.ok(suppressedBySuffix(suffix), suffix);
    for (const suffix of ['', ')', ');', '"),', '   ', ' ) ; ']) assert.ok(!suppressedBySuffix(suffix), suffix);
  });

  it('strips repeated line text and following lines', () => {
    const next = ['width=2.0', 'offset=1.0'];
    assert.equal(fitSuggestion('ksize=15\r\nwidth=2.0\r\noffset=1.0', 'ksize=1', '', next, '\r\n', true), '5');
    assert.equal(fitSuggestion('5\nwidth=2.0\noffset=1.0', 'ksize=1', '', next, '\r\n', false), '5');
    assert.equal(fitSuggestion('    int x = 1;', '    ', '', [], '\r\n', false), 'int x = 1;');
    assert.equal(fitSuggestion('x);\nnext();', 'foo(', ');', [], '\r\n', false), 'x');
    assert.equal(fitSuggestion('\nwidth=2.0', 'ksize=15', '', ['width=2.0'], '\r\n', false), '');
    assert.equal(fitSuggestion('a\r\nb\rc\nd', '', '', [], '\r\n', false), 'a\r\nb\r\nc\r\nd');
  });

  it('keeps pairs opened in the suggestion', () => {
    const insert = (prefix: string, proposal: string, suffix: string, ...following: string[]) =>
      prefix + fitSuggestion(proposal, prefix, suffix, following, '\r\n', false) + suffix;
    const cases: [string, string, string, string][] = [
      ['foo(', 'bar()', ');', 'foo(bar());'], ['foo(', 'bar()', ')', 'foo(bar())'],
      ['foo(', 'check(a<b)', ');', 'foo(check(a<b));'], ['foo(', 'check(/* ) */ x)', ');', 'foo(check(/* ) */ x));'],
      ['foo(', 'bar());', ');', 'foo(bar());'], ['foo(', 'bar();', ');', 'foo(bar());'],
      ['foo(', 'x);', ' ) ; ', 'foo(x ) ; '], ['foo(', 'bar(")")', ')', 'foo(bar(")"))'],
      ['a[', 'map[key]', '];', 'a[map[key]];'], ['List<', 'List<int>', '>', 'List<int>'],
      ['Map<', 'List<int>', '>', 'Map<List<int>>'], ['call("', 'value");', '");', 'call("value");'],
      ['/', '/ hello', '', '// hello'], ['+', '+n', '', '++n'], ['x = ', '42;\ny = 1;', '  ', 'x = 42;  ']];
    for (const [prefix, proposal, suffix, expected] of cases) assert.equal(insert(prefix, proposal, suffix), expected);
    const nested = 'if (x) {\r\n  log();\r\n}';
    assert.equal(insert('', nested, '', '}'), nested);
    assert.equal(insert('', nested + '\nfinish();\n}', '', '}'), nested + '\r\nfinish();');
    assert.equal(insert('', 'a();\nb();\nc();', '', 'b();', 'other();'), 'a();\r\nb();\r\nc();');
    assert.equal(insert('', 'a();\n\nb();\nc();\n', '', '', '  b();', 'c();'), 'a();');
  });

  it('stops at 2000 characters without splitting one, and knows the one-line files', () => {
    assert.equal(fitSuggestion('x'.repeat(3000), '', '', [], '\n', false).length, 2000);
    assert.equal(fitSuggestion('x'.repeat(1999) + '😀', '', '', [], '\n', false).length, 1999);
    assert.ok(isSingleLineConfig('C:\\repo\\.editorconfig', 'plaintext') && isSingleLineConfig('app.INI', 'x') && isSingleLineConfig('a', 'properties'));
    assert.ok(!isSingleLineConfig('app.ts', 'typescript'));
  });
});

describe('Inline completion typing', () => {
  const doc = {}, other = {};
  const insert = (rangeOffset: number, text: string, rangeLength = 0) => [{ rangeOffset, rangeLength, text }];

  it('asks only after typing 1 to 16 characters', () => {
    const typing = new InlineTyping();
    typing.change(doc, 2, insert(0, 'a'), false, 1000);
    assert.equal(typing.delay(doc, 2, false, 1100), typingDelay - 100);
    assert.equal(typing.delay(doc, 3, false, 1100), undefined);
    assert.equal(typing.delay(other, 2, false, 1100), undefined);
    for (const [changes, undo] of [[insert(0, '', 1), false], [insert(0, 'x'.repeat(17)), false], [insert(0, 'a'), true]] as const) {
      typing.change(doc, 3, changes, undo, 1000);
      assert.equal(typing.delay(doc, 3, false, 1000), undefined);
    }
  });

  it('gives up when the completion list was open at the time of the request', () => {
    const typing = new InlineTyping();
    typing.change(doc, 2, insert(0, 'a'), false, 1000);
    assert.equal(typing.delay(doc, 2, true, 1050), undefined);
    assert.equal(typing.delay(doc, 2, false, 1100), typingDelay - 100);
    assert.equal(typing.delay(doc, 2, false, 5000), undefined);
  });

  it('shows the rest while the suggestion is typed along and asks nothing at its end', () => {
    const typing = new InlineTyping();
    typing.show(doc, 5, 'foo();');
    typing.change(doc, 3, insert(5, 'fo'), false, 0);
    assert.equal(typing.remaining(doc, 7), 'o();');
    assert.equal(typing.remaining(doc, 5), undefined);
    assert.equal(typing.delay(doc, 3, false, 0), undefined);
    typing.change(doc, 4, insert(7, 'o();'), false, 0);
    assert.equal(typing.remaining(doc, 11), undefined);
    assert.equal(typing.delay(doc, 4, false, 0), undefined);
  });

  it('forgets the suggestion on other text, an undo or a caret move', () => {
    const typing = new InlineTyping();
    typing.show(doc, 5, 'foo');
    typing.change(doc, 3, insert(5, 'x'), false, 0);
    assert.equal(typing.remaining(doc, 6), undefined);
    assert.equal(typing.delay(doc, 3, false, 0), typingDelay);
    typing.show(doc, 5, 'foo');
    typing.change(doc, 4, insert(5, 'f'), true, 0);
    assert.equal(typing.remaining(doc, 6), undefined);
    typing.show(doc, 5, 'foo');
    typing.caret(doc, 5);
    assert.equal(typing.remaining(doc, 5), 'foo');
    typing.caret(doc, 9);
    assert.equal(typing.remaining(doc, 5), undefined);
  });
});
