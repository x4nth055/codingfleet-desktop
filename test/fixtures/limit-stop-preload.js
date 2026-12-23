'use strict';
const { contextBridge } = require('electron');

// The window as test/limit-stop.cjs runs it: the calls it makes are kept, and
// the test plays the events of a run itself.
const calls = { startRun: [], updateSettings: [] };
let refusal = null;
const ok = (data = null) => Promise.resolve({ ok: true, data });
const record = (name) => (arg) => {
  calls[name].push(JSON.parse(JSON.stringify(arg)));
  return refusal ? Promise.resolve({ ok: false, error: { message: refusal } }) : ok();
};

contextBridge.exposeInMainWorld('cf', {
  init: () => ok({
    platform: 'win32', version: 'test',
    settings: { hasKey: false, apiBase: 'https://codingfleet.com/v1' },
    state: { sessions: {}, permissionMode: 'auto' },
  }),
  onRunEvent: () => {}, onOpenSession: () => {}, onGitChanged: () => {},
  setState: () => ok(),
  messages: () => ok({ compactions: [], messages: [] }),
  session: (id) => ok({ id, busy: false }),
  sessions: () => ok([]),
  models: () => ok([]),
  gitStatus: async () => ({ ok: false, error: { message: 'Not a git repository.' } }),
  credits: () => ok({
    account: { email: 'test@example.com' }, weekly_total: 600, weekly_remaining: 412, credits: 1240, plan: { name: 'Unlimited', urls: {} },
    standard_window: { window_hours: 5, percent_used: 100, limit_reached: true,
      back_under_limit_at: new Date(Date.now() + 9e6).toISOString(), clears_at: null },
  }),
  getSettings: () => ok({ privacy: { private_sessions: false },
    preferences: { default_model: null, limit_fallback: ['quota', 'credits', 'free'] } }),
  startRun: record('startRun'),
  updateSettings: record('updateSettings'),
  calls: (name) => calls[name],
  refuse: (message) => { refusal = message; },
});
