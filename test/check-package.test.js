'use strict';
// The build's own check that the packed app has every file it loads
// (scripts/check-package.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { missingFiles, loadedByCode, PAGES } = require('../scripts/check-package.cjs');

const root = path.join(__dirname, '..');
const read = (file) => {
  try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch { return null; }
};

test('everything the pages load is in the source tree', () => {
  assert.deepEqual(missingFiles(read, PAGES), []);
});

test('a script, a font or a theme left out of the package is found', () => {
  const without = (name) => missingFiles((file) => (file.endsWith(name) ? null : read(file)), PAGES);
  assert.deepEqual(without('languages/nix.min.js'), ['node_modules/@highlightjs/cdn-assets/languages/nix.min.js']);
  assert.deepEqual(without('inter-greek-wght-normal.woff2'),
    ['node_modules/@fontsource-variable/inter/files/inter-greek-wght-normal.woff2']);
  // Named only by the theme switch (theme-boot.js).
  assert.deepEqual(without('green-screen.min.css'),
    ['node_modules/@highlightjs/cdn-assets/styles/base16/green-screen.min.css']);
});

test('the terminal scripts it looks for are the ones the window loads', () => {
  const terminal = read('src/renderer/app/12-terminal.js');
  const listed = /XTERM_SCRIPTS = \[([^\]]+)\]/.exec(terminal)[1].match(/[\w./-]+\.js/g)
    .map((file) => `node_modules/@xterm/${file}`);
  const checked = loadedByCode('win32', 'x64').filter((file) => file.includes('@xterm'));
  assert.deepEqual(checked, listed);
  assert.deepEqual(missingFiles(read, listed), []);
});
