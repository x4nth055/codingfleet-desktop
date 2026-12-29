'use strict';
// Plan mode: the note on the message, and the calls a planning run refuses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const api = require('../src/core/api');
const plan = require('../src/core/plan-mode');
const { RecoveryStore } = require('../src/core/recovery-store');
const { Run } = require('../src/core/runner');

test('the note goes on at the end of a message, and comes off whole', () => {
  const text = 'Add a cache\n\nto the API';
  const sent = plan.withPlan(text);
  assert.ok(sent.startsWith(text) && sent.includes(plan.NOTE));
  assert.deepEqual(plan.splitPlan(sent), { text, plan: true });
  assert.deepEqual(plan.splitPlan(text), { text, plan: false });
  assert.deepEqual(plan.splitPlan(null), { text: '', plan: false });
});

test('a note worded by another version comes off too, and one quoted in a message stays', () => {
  const old = plan.withPlan('Fix it').replace(plan.NOTE, 'Older words.');
  assert.deepEqual(plan.splitPlan(old), { text: 'Fix it', plan: true });
  const quoted = `${plan.withPlan('Fix it')}\n\nWhat does this mean?`;
  assert.deepEqual(plan.splitPlan(quoted), { text: quoted, plan: false });
  assert.deepEqual(plan.splitPlan(plan.withPlan(quoted)), { text: quoted, plan: true });
});

async function runCalls(t, options, calls) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-plan-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  const before = { toolResult: api.toolResult };
  const results = {};
  const asked = [];
  api.toolResult = async (_run, id, output, isError) => { results[id] = { output: String(output), isError: Boolean(isError) }; };
  try {
    const run = new Run({ sessionId: 's', cwd, onEvent: () => {}, approve: (call) => { asked.push(call.name); return 'allow'; }, ...options });
    run.runId = 'r';
    for (const [id, name, args] of calls) await run.handle({ id, name, arguments: args });
    return { cwd, results, asked, changed: run.fileChanges().map((file) => file.path) };
  } finally { Object.assign(api, before); }
}

const WRITES = [
  ['write', 'fs_write', { path: 'new.txt', content: 'x' }],
  ['edit', 'fs_edit', { path: 'a.txt', old_string: 'one', new_string: 'two' }],
  ['code', 'execute_code', { code: 'x', filename: 'b.js', command: 'echo ran' }],
];

test('a planning run refuses what writes a file, without asking, and still reads', async (t) => {
  const { cwd, results, asked, changed } = await runCalls(t, { plan: true }, [...WRITES, ['read', 'fs_read', { path: 'a.txt' }]]);
  for (const id of ['write', 'edit', 'code']) {
    assert.equal(results[id].isError, true, id);
    assert.match(results[id].output, /not available in plan mode: nothing was written/);
  }
  assert.match(results.read.output, /one/);
  assert.deepEqual(asked, ['fs_read']);
  assert.deepEqual(changed, []);
  assert.deepEqual(fs.readdirSync(cwd), ['a.txt']);
  assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'one\n');
});

test('any other run writes as before', async (t) => {
  const { cwd, results, changed } = await runCalls(t, {}, WRITES.slice(0, 1));
  assert.equal(results.write.isError, false);
  assert.deepEqual(changed, ['new.txt']);
  assert.ok(fs.existsSync(path.join(cwd, 'new.txt')));
});

test('a run picked up after a crash still knows it only plans', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-plan-journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'run-recovery.json');
  const store = new RecoveryStore(file);
  store.start('planning', dir, { plan: true });
  store.start('building', dir);
  const again = new RecoveryStore(file);
  assert.equal(again.active('planning').plan, true);
  assert.equal('plan' in again.active('building'), false);
});
