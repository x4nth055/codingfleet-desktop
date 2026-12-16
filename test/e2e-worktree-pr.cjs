'use strict';
// Live end-to-end test of a session in a worktree, through to a merged pull
// request: the real main process, a real model on codingfleet.com, real git
// and a real GitHub repository with CI. It spends credits, and it pushes,
// opens a pull request and merges it in the repository it is given: use a
// throwaway one.
//
// The repository (E2E_REPO_DIR, a clone with an `origin` on GitHub) has a
// cart.js with two bugs, test-quantity.js and test-discount.js, and a CI
// workflow that runs both on pull requests. The agent fixes the first in a
// worktree and opens a pull request (the app's Create PR words); CI fails on
// the second; the app's Fix checks words have it fixed; the app merges the
// pull request and removes the worktree.
//
// It signs in the app's own way, in the browser (approve once), into a
// throwaway profile, and signs out at the end, which revokes that key. The
// installed app's key cannot be used: only the installed app can decrypt it.
// The test does not say which computer this is (the machine id): the server
// keeps one key per computer, and the installed app's would be replaced.
//   E2E_REPO_DIR=... npx electron test/e2e-worktree-pr.cjs
//   E2E_MODEL=deepseek-v4.1-flash-low by default.
const { app, ipcMain, BrowserWindow, Notification } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const method of ['show', 'showInactive', 'focus', 'maximize', 'restore', 'flashFrame', 'moveTop']) {
  BrowserWindow.prototype[method] = function hidden() {};
}
Notification.prototype.show = function hidden() {};

const APP = path.join(__dirname, '..');
const REPO = process.env.E2E_REPO_DIR;
const MODEL = process.env.E2E_MODEL || 'deepseek-v4.1-flash-low';
if (!REPO || !fs.existsSync(path.join(REPO, '.git'))) {
  console.error('Set E2E_REPO_DIR to a clone of a throwaway GitHub repository.');
  process.exit(2);
}

// No machine id for this test (main/device-id.js reads it with reg.exe, ioreg
// or /etc/machine-id): the app then keeps a random one of its own, so signing
// in here never replaces the key of the app installed on this computer.
const childProcess = require('node:child_process');
const realExecFile = childProcess.execFile;
childProcess.execFile = function noMachineId(file, args, ...rest) {
  if (/reg(\.exe)?$/i.test(String(file)) && String(args).includes('MachineGuid')
    || /ioreg$/.test(String(file))) {
    const callback = rest.find((x) => typeof x === 'function');
    if (callback) process.nextTick(() => callback(new Error('no machine id in this test'), '', ''));
    return null;
  }
  return realExecFile.call(this, file, args, ...rest);
};

// A profile of its own: the app's sessions and settings stay as they are.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-e2e-wt-'));
fs.writeFileSync(path.join(userData, 'state.json'), JSON.stringify({ sessions: {}, permissionMode: 'auto' }));
app.setPath('userData', userData);

const { createPrompt, fixChecksPrompt } = require(path.join(APP, 'src/renderer/lib/pr-prompts.js'));

const sh = (cmd, args, cwd = REPO) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const results = [];
const check = (label, ok, detail = '') => {
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  - ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const handlers = new Map();
const original = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => { handlers.set(channel, fn); return original(channel, fn); };
const call = async (channel, arg) => {
  const result = await handlers.get(channel)({}, arg);
  if (!result.ok) {
    const err = new Error(`${channel}: ${result.error.message}`);
    err.code = result.error.code;
    throw err;
  }
  return result.data === undefined ? undefined : JSON.parse(JSON.stringify(result.data));
};

// What the window is told about runs: the test reads it, and answers the
// approvals the window would show (Auto-approve still asks about some).
const listeners = new Set();
function watchWindow() {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return false;
  const send = win.webContents.send.bind(win.webContents);
  win.webContents.send = (channel, payload) => {
    if (channel === 'run:event') for (const listener of listeners) listener(payload);
    return send(channel, payload);
  };
  return true;
}

const asked = [];
async function runTurn(sessionId, message, { timeoutMs = 15 * 60_000 } = {}) {
  const tools = [];
  let text = '';
  const done = new Promise((resolve) => {
    const listener = ({ sessionId: id, event, data }) => {
      if (id !== sessionId) return;
      if (event === 'tool.started' || event === 'client.tool_started') tools.push(data && (data.name || data.tool));
      if (event === 'message.delta' && data && data.text) text += data.text;
      if (event === 'client.approval') {
        asked.push(data.reason);
        console.log(`      (approval asked: ${data.reason}; allowed)`);
        call('tool:decide', { callId: data.id, decision: 'allow' }).catch((err) => console.log(`      decide failed: ${err.message}`));
      }
      if (event === 'client.finished') {
        listeners.delete(listener);
        resolve(data);
      }
    };
    listeners.add(listener);
  });
  const started = Date.now();
  await call('run:start', { sessionId, message, model: MODEL, executor: 'client', files: [] });
  const timer = sleep(timeoutMs).then(() => ({ reason: 'timeout' }));
  const end = await Promise.race([done, timer]);
  console.log(`      run ended: ${end.reason} after ${Math.round((Date.now() - started) / 1000)} s`);
  return { end, tools, text };
}

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

require(path.join(APP, 'src/main/main.js'));

let signedIn = false;
app.whenReady().then(async () => {
  let failed = false;
  try {
    for (let i = 0; i < 50 && !watchWindow(); i += 1) await sleep(200);
    await sleep(3000);
    console.log('Sign in: approve CodingFleet in the browser page that opened…');
    await call('auth:signIn');
    signedIn = true;
    console.log('Signed in.');
    const startHead = sh('git', ['rev-parse', 'HEAD']);
    const slug = sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    console.log(`Repository ${slug}, model ${MODEL}`);
    const models = await call('api:models');
    const ids = (models.data || models.models || models || []).map((m) => m.id);
    check('the model is offered', ids.includes(MODEL), MODEL);

    // ── 1. A session in a worktree, and a fix there ──────────────────────
    const session = await call('session:create', { cwd: REPO, model: MODEL, label: 'Fix the quantity bug', worktree: true });
    const wt = session.local.worktree;
    check('the session has a worktree', wt && /^codingfleet\/fix-the-quantity-bug-/.test(wt.branch), wt && wt.branch);
    check('it works outside the folder', !same(session.local.cwd, REPO) && fs.existsSync(path.join(session.local.cwd, 'cart.js')), session.local.cwd);

    const first = await runTurn(session.id, [
      'cart.js has a bug: total() ignores each item\'s quantity. Fix only that bug.',
      'Check the fix with `node test-quantity.js`. Do not change test files, and do not touch the discount.',
      'Then commit the change with a short message.',
    ].join('\n'));
    check('the run completed', first.end.reason === 'completed', first.end.reason);
    const log = sh('git', ['log', '--oneline', `main..${wt.branch}`]);
    check('the agent committed on the worktree\'s branch', log.split('\n').filter(Boolean).length >= 1, log);
    let quantityOk = true;
    try { sh('node', ['test-quantity.js'], session.local.cwd); } catch { quantityOk = false; }
    check('the quantity test passes in the worktree', quantityOk);
    check('the folder itself is untouched', sh('git', ['rev-parse', 'HEAD']) === startHead && sh('git', ['status', '--porcelain']) === ''
      && sh('git', ['symbolic-ref', '--short', 'HEAD']) === 'main');
    const status = await call('worktree:status', session.id);
    check('the app sees the commit', status.ahead >= 1 && status.dirty === 0, JSON.stringify({ ahead: status.ahead, dirty: status.dirty }));

    // ── 2. The app's Create PR words ─────────────────────────────────────
    let pulls = await call('github:pulls', { sessionId: session.id });
    check('the app reads the repository on GitHub', pulls.repo.slug === slug && pulls.branch === wt.branch, `${pulls.repo.slug} ${pulls.branch}`);
    check('no pull request for the branch yet', !pulls.current);
    const second = await runTurn(session.id, createPrompt(pulls.repo, { base: pulls.base, onBase: false }));
    check('the Create PR run completed', second.end.reason === 'completed', second.end.reason);
    pulls = await call('github:pulls', { sessionId: session.id });
    const pr = pulls.current;
    check('a pull request exists for the worktree\'s branch', pr && pr.state === 'OPEN' && pr.head === wt.branch && pr.base === 'main',
      pr ? `#${pr.number} ${pr.title}` : 'none');
    if (!pr) throw new Error('no pull request to go on with');

    // ── 3. CI: the discount check fails; Fix checks ──────────────────────
    let current = pr;
    for (let i = 0; i < 60; i += 1) {
      current = (await call('github:pulls', { sessionId: session.id })).current;
      if (current.checks.total >= 2 && current.checks.pending === 0) break;
      await sleep(10_000);
    }
    check('the app counts the checks', current.checks.total >= 2, JSON.stringify(current.checks));
    check('the discount check fails, the quantity one passes', current.checks.state === 'fail' && current.checks.failing.some((n) => /discount/.test(n))
      && !current.checks.failing.some((n) => /quantity/.test(n)), current.checks.failing.join(', '));
    const third = await runTurn(session.id, fixChecksPrompt(pulls.repo, current, current.checks.failing));
    check('the Fix checks run completed', third.end.reason === 'completed', third.end.reason);
    for (let i = 0; i < 60; i += 1) {
      await sleep(10_000);
      current = (await call('github:pulls', { sessionId: session.id })).current;
      if (current.checks.total >= 2 && current.checks.pending === 0 && current.checks.state !== 'fail') break;
    }
    check('every check passes now', current.checks.state === 'pass', JSON.stringify(current.checks));
    check('it can be merged', current.mergeable === 'MERGEABLE' && !['DIRTY', 'BLOCKED'].includes(current.mergeState),
      `${current.mergeable} ${current.mergeState}`);
    check('the repository\'s merge methods are known', (pulls.methods || []).length > 0 || (await call('github:pulls', { sessionId: session.id })).methods.length > 0);

    // ── 4. Merge from the app, then remove the worktree ──────────────────
    const merged = await call('github:merge', { sessionId: session.id, number: pr.number, method: 'squash' });
    check('merged on GitHub by the app', merged.merged && merged.method === 'squash');
    const state = sh('gh', ['pr', 'view', String(pr.number), '--json', 'state', '--jq', '.state']);
    check('GitHub says MERGED', state === 'MERGED', state);
    sh('git', ['pull', '-q', 'origin', 'main']);
    let bothOk = true;
    try { sh('node', ['test-quantity.js']); sh('node', ['test-discount.js']); } catch { bothOk = false; }
    check('main has both fixes', bothOk);
    const afterMerge = (await call('github:pulls', { sessionId: session.id })).current;
    check('the app sees it merged', afterMerge && afterMerge.state === 'MERGED');
    const before = await call('worktree:status', session.id);
    check('the squash leaves the branch\'s own commits looking unmerged here', before.ahead >= 1, `ahead ${before.ahead}`);
    const back = await call('worktree:remove', { sessionId: session.id, force: true });
    check('the session is back in the folder', same(back.cwd, REPO) && !back.worktree);
    check('worktree folder and local branch gone', !fs.existsSync(wt.path) && sh('git', ['branch', '--list', wt.branch]) === '');

    // ── 5. The session goes on, in the folder ────────────────────────────
    const fourth = await runTurn(session.id, 'Run `node test-quantity.js` and `node test-discount.js` and tell me if they pass. Change nothing.');
    check('a run after the worktree is gone works in the folder', fourth.end.reason === 'completed', fourth.end.reason);
    check('approvals asked along the way', true, asked.length ? asked.join('; ') : 'none');
  } catch (err) {
    failed = true;
    console.error('FAILED:', err.stack || err.message);
  }
  // Signing out revokes the test's key on the server.
  if (signedIn) {
    try {
      await call('settings:removeKey');
      console.log('Signed out: the test key is revoked.');
    } catch (err) {
      console.error(`Could not sign out: ${err.message}`);
    }
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* left */ }
  app.exit(failed || passed !== results.length ? 1 : 0);
});
