'use strict';
const { contextBridge } = require('electron');

// Uncommitted changes in the folder a session works in: what the composer says
// above the prompt, and the diff a file row unfolds.
const SUMMARY = {
  repo: { root: 'C:/workspace/a-long-project-folder-name', name: 'a-long-project-folder-name', branch: 'feature/a-fairly-long-branch-name' },
  files: [
    { path: 'src/renderer/app.js', added: 480, removed: 12, status: 'modified', binary: false },
    { path: 'src/main/git.js', added: 51, removed: 0, status: 'untracked', binary: false },
    { path: 'assets/logo-final-final.png', added: 0, removed: 0, status: 'modified', binary: true },
  ],
  added: 531,
  removed: 12,
  count: 3,
  truncated: false,
};

// Calls the window asked to move to the background (test/move.cjs).
const moved = [];
// Answers the window gave to approvals (test/subagent-approval.cjs).
const decided = [];

// Project memory, as the main process keeps and answers it
// (test/project-memory-prefs.cjs).
const memory = { enabled: true, location: 'app', customDir: '' };
const memoryCalls = [];
const openedFolders = [];
const memoryView = () => {
  const dir = memory.location === 'project' ? 'C:/workspace/webshop/.codingfleet/memory'
    : memory.location === 'custom' ? `${memory.customDir}/webshop-1a2b3c4d`
      : 'C:/Users/me/AppData/Roaming/CodingFleet/projects/webshop-1a2b3c4d/memory';
  return {
    settings: { ...memory },
    appDir: 'C:\\Users\\a-rather-long-user-name-for-a-windows-account\\AppData\\Roaming\\CodingFleet\\projects',
    current: memory.enabled ? { cwd: 'C:/workspace/webshop', dir, entries: [
      { name: 'deploy', file: 'deploy.md', description: 'How a release is made' },
      { name: 'test-commands', file: 'test-commands.md', description: 'How to run the tests' },
    ] } : null,
    projects: memory.enabled ? [{ cwd: 'C:/workspace/webshop', dir, entries: 2 }] : [],
  };
};

contextBridge.exposeInMainWorld('cf', {
  setSessionModel: async () => ({ ok: true }),
  memory: async () => ({ ok: true, data: memoryView() }),
  setMemory: async (patch) => {
    memoryCalls.push(patch);
    const moved = 'location' in patch && patch.location !== memory.location ? 2 : 0;
    for (const key of ['enabled', 'location', 'customDir']) if (key in patch) memory[key] = patch[key];
    return { ok: true, data: { ...memoryView(), moved } };
  },
  memoryCalls: async () => [...memoryCalls],
  pickMemoryFolder: async () => ({ ok: true, data: 'D:/notes' }),
  openFolder: async (dir) => { openedFolders.push(dir); return { ok: true, data: true }; },
  openedFolders: async () => [...openedFolders],
  moveToBackground: async ({ callId }) => { moved.push(callId); return { ok: true, data: true }; },
  movedCalls: async () => [...moved],
  decide: async ({ callId, decision }) => { decided.push({ callId, decision }); return { ok: true, data: true }; },
  // Settings > Phones: the account's devices, as the main process answers them (test/layout.cjs).
  phones: async () => ({ ok: true, data: {
    remoteControl: true, hosting: true,
    devices: [
      { id: 'pc', name: 'A-RATHER-LONG-COMPUTER-NAME (desktop app)', kind: 'computer', platform: 'windows', current: true,
        online: true, created_at: '2026-09-01T10:00:00Z', last_used_at: new Date().toISOString() },
      { id: 'phone', name: "Someone's Pixel 9 Pro XL with a long name", kind: 'phone', platform: 'android', current: false,
        online: false, created_at: '2026-09-20T10:00:00Z', last_used_at: new Date(Date.now() - 2 * 3600000).toISOString() },
      { id: 'mac', name: 'Studio', kind: 'computer', platform: 'macos', current: false, online: false,
        created_at: '2026-08-01T10:00:00Z', last_used_at: null },
    ],
  } }),
  decisions: async () => [...decided],
  init: async () => ({ ok: true, data: {
    platform: 'win32', version: 'test',
    settings: { hasKey: false, apiBase: 'https://codingfleet.com/v1' },
    state: { sessions: {}, permissionMode: 'auto' },
  } }),
  onRunEvent: () => {}, onOpenSession: () => {}, onGitChanged: () => {},
  setState: async () => ({ ok: true }),
  // A session's saved history, as the app reads it when it opens or refreshes
  // one. Its answer is the one test/transcript.cjs has this window draw itself,
  // so the reload has something to keep instead of the server's flat copy.
  messages: async () => ({ ok: true, data: { compactions: [], messages: [
    { role: 'user', text: 'Rework the sidebar.', created_at: '2026-09-22T10:00:00Z' },
    { role: 'assistant', text: 'Drawing it as it happened.', created_at: '2026-09-22T10:11:55Z', tools: [] },
  ] } }),
  gitStatus: async () => ({ ok: true, data: SUMMARY }),
  gitDiff: async () => ({ ok: true, data: {
    path: 'src/renderer/app.js',
    added: 2,
    removed: 1,
    truncated: false,
    binary: false,
    hunks: [{ lines: [
      { t: ' ', text: 'function renderComposer() {', old: 1, new: 1 },
      { t: '-', text: '  updateSendButton();', old: 2, new: null },
      { t: '+', text: '  updateSendButton();', old: null, new: 2 },
      { t: '+', text: '  ensureGit();', old: null, new: 3 },
    ] }],
  } }),
});
