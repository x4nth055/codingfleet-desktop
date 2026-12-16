'use strict';
// The main process, by hand, for test/worktree-ui.cjs: folders, sessions and
// their worktrees, and a GitHub pull request in each state the menu handles.
// Every call the window makes is written down for the test to read.
const { contextBridge } = require('electron');

const SHOP = 'C:/workspace/shop';
const WT = 'C:/Users/me/.codingfleet/worktrees/shop-1a2b3c4d/fix-the-cart-0f0f';
const calls = [];
const ok = (data) => ({ ok: true, data });
const fail = (message, code = null) => ({ ok: false, error: { message, code } });

const sessions = {};
let worktreeState = { exists: true, dirty: 0, ahead: 2, behind: 0, folderBranch: 'main', folderDirty: 0 };
let scenario = 'failing';

const summaryFor = (cwd) => ({
  repo: { root: cwd, name: cwd.split('/').pop(), branch: cwd === SHOP ? 'main' : 'codingfleet/fix-the-cart-0f0f', noCommits: false },
  files: [], added: 0, removed: 0, count: 0, truncated: false,
});

const basePr = {
  number: 42, title: 'Fix the cart total', author: 'me', head: 'codingfleet/fix-the-cart-0f0f', base: 'main',
  draft: false, decision: '', url: 'https://github.com/acme/shop/pull/42', updatedAt: new Date().toISOString(),
  additions: 12, deletions: 3, state: 'OPEN', mine: true, askedOfMe: false,
  checks: { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, failing: [], state: 'none' },
  mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewed: 0,
};

const SCENARIOS = {
  // Two checks fail, it conflicts with main, and a reviewer asked for changes.
  failing: {
    ...basePr, decision: 'CHANGES_REQUESTED', reviewed: 1, mergeable: 'CONFLICTING', mergeState: 'DIRTY',
    checks: { total: 4, passed: 1, failed: 2, pending: 1, skipped: 0, failing: ['test (ubuntu)', 'lint'], state: 'fail' },
  },
  // All green, nothing in the way.
  clean: { ...basePr, checks: { total: 3, passed: 3, failed: 0, pending: 0, skipped: 0, failing: [], state: 'pass' } },
  // Still a draft.
  draft: { ...basePr, draft: true, checks: { total: 2, passed: 1, failed: 0, pending: 1, skipped: 0, failing: [], state: 'pending' } },
  // Merged on GitHub (squashed).
  merged: { ...basePr, state: 'MERGED' },
};

contextBridge.exposeInMainWorld('cf', {
  init: async () => ok({
    platform: 'win32', version: 'test',
    // No key at boot, as test/layout.cjs: nothing is loaded from the API. The test then says there is one.
    settings: { hasKey: false, apiBase: 'https://codingfleet.com/v1' },
    state: { sessions, permissionMode: 'auto', lastCwd: SHOP },
  }),
  onRunEvent: () => {}, onOpenSession: () => {}, onGitChanged: () => {},
  setState: async () => ok(true),
  openFolder: async (dir) => { calls.push(['openFolder', dir]); return ok(true); },
  gitStatus: async ({ sessionId, cwd } = {}) => ok(summaryFor((sessionId && sessions[sessionId] && sessions[sessionId].cwd) || cwd)),
  createSession: async (arg) => {
    calls.push(['createSession', arg]);
    const id = `S${Object.keys(sessions).length + 1}`;
    sessions[id] = arg.worktree
      ? { cwd: WT, folder: arg.cwd, label: arg.label, worktree: { root: SHOP, path: WT, branch: 'codingfleet/fix-the-cart-0f0f', base: 'main', baseCommit: 'abc123' } }
      : { cwd: arg.cwd, label: arg.label };
    return ok({ id, title: '', executor: 'client', created_at: new Date().toISOString(), local: sessions[id] });
  },
  startRun: async (arg) => { calls.push(['startRun', arg]); return ok(true); },
  worktreeStatus: async (id) => { calls.push(['worktreeStatus', id]); return ok({ ...worktreeState, branch: 'codingfleet/fix-the-cart-0f0f', base: 'main', path: WT, root: SHOP }); },
  worktreeMerge: async (id) => {
    calls.push(['worktreeMerge', id]);
    const commits = worktreeState.ahead;
    worktreeState = { ...worktreeState, ahead: 0 };
    return ok({ merged: true, commits, status: worktreeState });
  },
  worktreeRemove: async ({ sessionId, force }) => {
    calls.push(['worktreeRemove', { sessionId, force }]);
    const local = sessions[sessionId];
    local.cwd = local.folder;
    delete local.folder;
    delete local.worktree;
    return ok(local);
  },
  deleteSession: async (id) => {
    calls.push(['deleteSession', id]);
    const wt = sessions[id] && sessions[id].worktree;
    delete sessions[id];
    return ok(wt ? { deleted: true, worktreeKept: { path: wt.path, branch: wt.branch, reason: 'unmerged' } } : { deleted: true });
  },
  githubStatus: async () => ok({ installed: true, version: '2.101.0', signedIn: true, user: 'me',
    repo: { owner: 'acme', name: 'shop', slug: 'acme/shop', remote: 'origin', url: 'https://github.com/acme/shop' } }),
  githubPulls: async () => {
    const current = SCENARIOS[scenario];
    return ok({
      repo: { owner: 'acme', name: 'shop', slug: 'acme/shop', remote: 'origin', url: 'https://github.com/acme/shop' },
      user: 'me', branch: current.head, base: 'main', ahead: 2, current, prs: [current],
      methods: current.state === 'OPEN' ? ['squash', 'merge'] : [],
    });
  },
  githubMerge: async (arg) => { calls.push(['githubMerge', arg]); scenario = 'merged'; return ok({ merged: true, method: arg.method }); },
  githubReady: async (arg) => { calls.push(['githubReady', arg]); scenario = 'clean'; return ok({ ready: true }); },

  // For the test.
  testCalls: async () => JSON.parse(JSON.stringify(calls)),
  testScenario: async (name) => { scenario = name; return true; },
  testWorktree: async (patch) => { worktreeState = { ...worktreeState, ...patch }; return true; },
});
