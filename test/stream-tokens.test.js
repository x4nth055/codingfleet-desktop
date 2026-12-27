'use strict';
// A streamed answer is read again only from its last blocks (streamTokens in
// 01-base.js). Whatever is written, in pieces of any size, the tokens must be
// the ones marked gives for the whole text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const marked = (() => {
  const module = { exports: {} };
  new Function('module', 'exports', read('node_modules/marked/lib/marked.umd.js'))(module, module.exports);
  return module.exports;
})();

const base = read('src/renderer/app/01-base.js');
const source = base.slice(base.indexOf('function streamTokens('), base.indexOf('function streamMarkdown('));

// `read(text)` counts the characters marked was given.
function streamTokensWith(count) {
  const counting = { ...marked, lexer: (text, options) => { count(text.length); return marked.lexer(text, options); } };
  return new Function('marked', `${source}\nreturn streamTokens;`)(counting);
}

const options = () => ({ ...marked.getDefaults(), gfm: true, breaks: false });
const LINES = ['', '', '', '', 'word', 'some **bold** text', 'text `code` here', '# Title', '===', '---', '- a', '* c',
  '1. one', '3) x', '   indented three', '    indented four', '\ttab', '  - nested', '> quote', '> - in a quote', '>',
  '```', '```js', '~~~', '| a | b |', '|---|---|', '| 1 | 2 |', '- [ ] task', '<div>', '</div>', '<!-- c', '-->',
  '[d]: http://e.com', 'see [d] and [x][d]', '![i](a.png)', '**open', '`open', '1986. year', '-', '1.', 'line  ', 'عربي'];

test('text that comes in pieces gives the tokens of the whole text', () => {
  const streamTokens = streamTokensWith(() => {});
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };
  for (let doc = 0; doc < 400; doc++) {
    const newline = random(10) ? '\n' : '\r\n';
    let text = '';
    for (let i = 3 + random(20); i > 0; i--) text += LINES[random(LINES.length)] + newline;
    let before = null;
    for (let at = 0; at < text.length;) {
      at = Math.min(text.length, at + 1 + random(12));
      const part = text.slice(0, at);
      const whole = marked.lexer(part, options());
      before = streamTokens(before, part, options());
      assert.deepEqual([...before.tokens], [...whole], JSON.stringify(part));
      assert.deepEqual({ ...before.links }, { ...whole.links }, JSON.stringify(part));
    }
  }
});

test('a long answer is not read whole for every piece', () => {
  let characters = 0;
  const streamTokens = streamTokensWith((n) => { characters += n; });
  const text = 'A paragraph with some **words** in it.\n\n- one\n- two\n\n'.repeat(200);
  let before = null;
  let pieces = 0;
  for (let at = 20; at <= text.length; at += 20) { before = streamTokens(before, text.slice(0, at), options()); pieces++; }
  assert.ok(characters < pieces * 400, `${characters} characters read for ${pieces} pieces`);
});
