'use strict';
// The file a project keeps its instructions for coding agents in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { projectInstructions, isAgentsFile } = require('../src/core/project-instructions');

function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-instructions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const found = (t, files) => projectInstructions(project(t, files));

test('a project with no instructions has none', (t) => {
  assert.equal(found(t, { 'README.md': 'Hello' }), null);
  assert.equal(projectInstructions(path.join(os.tmpdir(), 'cf-no-such-folder')), null);
});

test('each agent\'s file is read when it is the only one', (t) => {
  for (const name of ['AGENTS.md', 'AGENT.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md',
    '.github/copilot-instructions.md', '.cursorrules', '.windsurfrules', '.clinerules']) {
    assert.deepEqual(found(t, { [name]: 'Run the tests.' }), { name, text: 'Run the tests.' });
  }
});

test('AGENTS.md comes first, and only one file is used', (t) => {
  assert.deepEqual(found(t, { 'CLAUDE.md': 'claude', 'GEMINI.md': 'gemini', 'AGENTS.md': 'agents' }), { name: 'AGENTS.md', text: 'agents' });
  assert.deepEqual(found(t, { 'CLAUDE.md': 'claude', '.cursorrules': 'cursor' }), { name: 'CLAUDE.md', text: 'claude' });
});

test('an empty file does not hide the next one', (t) => {
  assert.equal(found(t, { 'AGENTS.md': ' \n', 'CLAUDE.md': 'claude' }).name, 'CLAUDE.md');
});

test('Cursor rules: the ones that always apply, without their header', (t) => {
  assert.deepEqual(found(t, {
    '.cursor/rules/b.mdc': '---\r\ndescription: x\r\nalwaysApply: true\r\n---\r\nSecond.\r\n',
    '.cursor/rules/a.mdc': '---\nalwaysApply: true\n---\nFirst.\n',
    '.cursor/rules/some.mdc': '---\nglobs: *.ts\nalwaysApply: false\n---\nOnly for TypeScript.\n',
    '.cursor/rules/bare.mdc': 'No header.',
  }), { name: '.cursor/rules', text: 'First.\n\nSecond.' });
  assert.equal(found(t, { '.cursor/rules/some.mdc': '---\nalwaysApply: false\n---\nNo.', '.cursorrules': 'old' }).name, '.cursorrules');
});

test('.clinerules can be a folder', (t) => {
  assert.deepEqual(found(t, { '.clinerules/1.md': 'One.', '.clinerules/2.md': 'Two.', '.clinerules/x.txt': 'no' }),
    { name: '.clinerules', text: 'One.\n\nTwo.' });
});

test('a long file is cut, and says so', (t) => {
  const { text } = found(t, { 'CLAUDE.md': 'x'.repeat(40000) });
  assert.ok(text.length < 33000);
  assert.match(text, /CLAUDE\.md is longer than 32k characters: cut here/);
});

test('the shared convention is told from one agent\'s own file', () => {
  assert.deepEqual(['AGENTS.md', '.agents.md', 'AGENT.md', 'CLAUDE.md', '.cursorrules', undefined].map(isAgentsFile),
    [true, true, true, false, false, false]);
});
