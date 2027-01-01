'use strict';
// The account settings and the cost estimate, as the main process answers them
// (test/economy-prefs.cjs).
const { contextBridge } = require('electron');

const preferences = { default_model: 'opus', show_legacy_models: false, credit_cap_per_message: 0,
  economy_mode: true, economy: 'auto', economy_start_model: 'kimi-low', limit_fallback: null };
const settings = () => ({ ok: true, data: { privacy: { private_sessions: false }, preferences: { ...preferences } } });
const saved = [];
const asked = [];
let failing = false;

contextBridge.exposeInMainWorld('cf', {
  init: async () => ({ ok: true, data: {
    platform: 'win32', version: 'test', settings: { hasKey: false, apiBase: 'https://codingfleet.com/v1' },
    state: { sessions: {}, permissionMode: 'auto' },
  } }),
  onRunEvent: () => {}, onOpenSession: () => {}, onGitChanged: () => {},
  setState: async () => ({ ok: true }),
  getSettings: async () => settings(),
  updateSettings: async (change) => {
    saved.push(change);
    const value = change.preferences.economy;
    if (value) {
      preferences.economy = value;
      if (value !== 'auto') preferences.economy_mode = value === 'on';
      preferences.economy_start_model = preferences.economy_mode ? 'kimi-low' : null;
    }
    return settings();
  },
  saved: async () => [...saved],
  costEstimate: async (about) => {
    asked.push(about);
    if (failing) return { ok: false, error: { message: 'Not found', status: 404 } };
    return { ok: true, data: { billed_tokens: { low: 60000, typical: 150000, high: 500000 },
      based_on: { messages: 60, in_this_chat: 0 }, weekly_total: 1200, weekly_remaining: 300, credits: 20 } };
  },
  asked: async () => [...asked],
  failEstimate: async (on) => { failing = on; },
});
