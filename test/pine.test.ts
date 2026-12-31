import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_INDICATOR, NEW_STRATEGY, complete, declaration, errorLine, highlight, tokens } from '../shared/pine.ts';

test('colouring never changes or loses a character', () => {
  const odd = `${NEW_STRATEGY}\nx = "a \\" // no comment" // "b"\ny = 'open\nz = #ff00aa + 1.5e3 <= .5 ? č : na\n`;
  assert.equal([...tokens(odd)].map(([, t]) => t).join(''), odd);
  const kind = (source: string, text: string) => [...tokens(source)].find(([, t]) => t === text)?.[0];
  assert.equal(kind(odd, '"a \\" // no comment"'), 'string');
  assert.equal(kind(odd, '#ff00aa'), 'color');
  assert.equal(kind('plot(ta.ema(close, 20))', 'ta.ema'), 'builtin');
  assert.equal(highlight('a < b & "<b>"').includes('<b>'), false, 'a script cannot put HTML in the page');
});

test('suggestions: own names first, none inside comments', () => {
  const source = 'emaLength = 20\nplot(em';
  assert.equal(complete(source, source.length).list[0], 'emaLength');
  assert.ok(complete(source, source.length).list.includes('ta.ema'));
  assert.deepEqual(complete('// plo', 6).list, []);
});

test('an error points at its line', () => {
  assert.equal(errorLine('Unexpected token at 3:4', 'a\nb\nc'), 3);
  assert.equal(errorLine('Undeclared identifier "nope"', '//@version=6\n// nope\nindicator("x")\nplot(nope)'), 4);
  assert.equal(errorLine('Something else', 'a'), null);
});

test('title and kind come from the declaration', () => {
  assert.deepEqual(declaration(NEW_INDICATOR), { kind: 'indicator', title: 'My indicator' });
  assert.equal(declaration(NEW_STRATEGY).kind, 'strategy');
  assert.deepEqual(declaration("//@version=5\nlibrary(title = 'Tools')"), { kind: 'library', title: 'Tools' });
  assert.deepEqual(declaration('plot(close)'), { kind: null, title: '' });
});
