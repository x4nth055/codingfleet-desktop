'use strict';
const { contextBridge } = require('electron');

// The window as test/plan-mode.cjs runs it: the calls it makes are kept, and
// the test plays the events of a run itself.
const calls = [];
let history = [];
const ok = (data = null) => Promise.resolve({ ok: true, data });
const record = (name, answer = () => null) => (arg) => {
  calls.push([name, JSON.parse(JSON.stringify(arg))]);
  return ok(answer(arg));
};
const model = (id, name) => ({ id, name, provider: { name: 'Test' }, credits_per_20k_tokens: 1 });
// One model in two efforts, as the server lists them.
const effort = (id, label, rank) => ({
  ...model(id, `Ember ${label}`), family: { id: 'ember', name: 'Ember', default: 'ember-low' }, effort: { label, rank },
});

contextBridge.exposeInMainWorld('cf', {
  init: () => ok({
    platform: 'win32', version: 'test', staged: false,
    settings: { hasKey: true, apiBase: 'https://codingfleet.com/v1' },
    state: { sessions: {}, permissionMode: 'auto', autoUpdate: true, lastCwd: 'C:\\work' },
  }),
  onRunEvent: () => {}, onOpenSession: () => {}, onGitChanged: () => {},
  setState: record('setState'),
  setSessionModel: record('setSessionModel'),
  setSessionPlan: record('setSessionPlan'),
  createSession: record('createSession', () => ({ id: 's1', executor: 'client', local: { cwd: 'C:\\work', label: 'x' } })),
  startRun: record('startRun'),
  messages: () => ok({ compactions: [], messages: history }),
  watchRun: () => ok(true), unwatchRun: () => ok(),
  session: (id) => ok({ id, busy: false }),
  sessions: () => ok({ sessions: [] }),
  recoverRuns: () => ok([]),
  models: () => ok({ models: [model('cheap', 'Cheap'), model('strong', 'Strong'), effort('ember-low', 'Low', 1), effort('ember-high', 'High', 2)] }),
  gitStatus: async () => ({ ok: false, error: { message: 'Not a git repository.' } }),
  credits: () => ok({ account: { email: 'test@example.com' }, weekly_total: 600, weekly_remaining: 412, credits: 1240, plan: { name: 'Test', urls: {} } }),
  getSettings: () => ok({ privacy: { private_sessions: false }, preferences: { default_model: 'cheap' } }),
  calls: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]),
  setHistory: (messages) => { history = messages; },
});
