'use strict';
// The main process and real git: a session made with a worktree works in it
// and belongs to its folder; one made without (the default) works in the
// folder; the branch merges back; removing and deleting keep what is not
// merged. Throwaway profile and home folder, fake API, hidden window.
// Run with: npx electron test/worktree-main.cjs
const { app, ipcMain, BrowserWindow, Notification } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

for (const method of ['show', 'showInactive', 'focus', 'maximize', 'restore', 'flashFrame', 'moveTop']) {
  BrowserWindow.prototype[method] = function hidden() {};
}
Notification.prototype.show = function hidden() {};

const APP = path.join(__dirname, '..');
const tmp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const userData = tmp('cf-wt-main-');
app.setPath('userData', userData);
// Worktrees go under the home folder: a throwaway one, not the user's.
const home = tmp('cf-wt-home-');
process.env.USERPROFILE = home;
process.env.HOME = home;
const memory = require(path.join(APP, 'src/core/project-memory.js'));

const repo = tmp('cf-wt-shop-');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 'test@example.com');
git(repo, 'config', 'user.name', 'Test');
git(repo, 'config', 'core.autocrlf', 'false');
git(repo, 'config', 'commit.gpgsign', 'false');
fs.writeFileSync(path.join(repo, 'cart.js'), 'total = 1\n');
fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'Run the tests with npm test.\n');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'first');
const plain = tmp('cf-wt-plain-');

const posted = [];
const deleted = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url.endsWith('/sessions')) {
      const parsed = JSON.parse(body);
      posted.push(parsed);
      // The server says no: the worktree made for it must go.
      if (/refuse me/.test(parsed.system_message || '') || process.env.CF_REFUSE === '1') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'The server is down.' } }));
        return;
      }
      res.statusCode = 201;
      res.end(JSON.stringify({ id: `s${posted.length}`, executor: 'client', title: '', created_at: new Date().toISOString() }));
    } else if (req.method === 'POST' && /\/duplicate$/.test(req.url)) {
      res.statusCode = 201;
      res.end(JSON.stringify({ id: `copy${posted.length}`, executor: 'client', title: 'Copy', created_at: new Date().toISOString() }));
    } else if (req.method === 'DELETE') {
      deleted.push(req.url);
      res.end(JSON.stringify({ deleted: true }));
    } else res.end('{}');
  });
});

server.listen(0, '127.0.0.1', () => {
  process.env.CODINGFLEET_API_BASE = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.CODINGFLEET_API_KEY = 'cf_sk_test';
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
    // A copy, as IPC hands the window one: not the main process's own object.
    return result.data === undefined ? undefined : JSON.parse(JSON.stringify(result.data));
  };
  const stateFile = () => JSON.parse(fs.readFileSync(path.join(userData, 'state.json'), 'utf8'));
  const worktreesHome = path.join(home, '.codingfleet', 'worktrees');
  const branches = () => git(repo, 'branch', '--list', 'codingfleet/*').split('\n').map((b) => b.replace(/^[*+ ]+/, '').trim()).filter(Boolean);
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  require(path.join(APP, 'src/main/main.js'));

  app.whenReady().then(async () => {
    let failed = false;
    let checks = 0;
    const check = (cond, message) => { assert.ok(cond, message); checks++; };
    try {
      await new Promise((r) => setTimeout(r, 4000));

      // 1. Without asking: the folder itself, as always.
      const plainSession = await call('session:create', { cwd: repo, model: 'auto', label: 'Look around' });
      check(same(plainSession.local.cwd, repo) && !plainSession.local.worktree && !plainSession.local.folder,
        `no worktree unless asked: ${JSON.stringify(plainSession.local)}`);
      check(!/git worktree/.test(posted[0].system_message), 'and nothing about one in the system message');
      check(!fs.existsSync(worktreesHome), 'no worktree folder made');

      // 2. Asked: a branch and a folder of its own, outside the repository.
      const made = await call('session:create', { cwd: repo, model: 'auto', label: 'Fix the cart total', worktree: true });
      const local = made.local;
      check(local.worktree && /^codingfleet\/fix-the-cart-total-[0-9a-f]{4}$/.test(local.worktree.branch), `a branch: ${JSON.stringify(local.worktree)}`);
      check(same(local.folder, repo), 'it belongs to the folder');
      check(same(local.cwd, local.worktree.path) && local.cwd.startsWith(worktreesHome), `and works in the worktree: ${local.cwd}`);
      check(fs.readFileSync(path.join(local.cwd, 'cart.js'), 'utf8') === 'total = 1\n', 'which has the committed files');
      const system = posted[1].system_message;
      check(system.includes(`Working directory: ${local.cwd}`), 'the agent is told to work in the worktree');
      check(system.includes(`on the branch ${local.worktree.branch}, made from the branch main of ${repo}`), `and why: ${system.slice(0, 400)}`);
      check(/Run the tests with npm test\./.test(system), 'the project\'s own instructions still come along');
      check(made.agentsFile === 'AGENTS.md', 'and the window is told so');
      const saved = stateFile();
      check(same(saved.lastCwd, repo), 'the last folder is the folder, never a worktree');
      check(same(saved.sessions[made.id].folder, repo) && saved.sessions[made.id].worktree.branch === local.worktree.branch, 'kept in state.json');
      // Memory: the folder's, not a worktree's of its own.
      check(saved.sessions[made.id].memoryDir === saved.sessions[plainSession.id].memoryDir,
        `the same project memory as the folder: ${saved.sessions[made.id].memoryDir}`);
      check(memory && typeof memory.memoryDir === 'function', 'project memory module loaded');

      // 3. Git in the window: the session's changes are the worktree's.
      fs.writeFileSync(path.join(local.cwd, 'cart.js'), 'total = 2\n');
      const summary = await call('git:status', { sessionId: made.id });
      check(summary.repo.branch === local.worktree.branch && summary.count === 1, `the changes pill counts the worktree: ${JSON.stringify(summary.repo)}`);
      const folderSummary = await call('git:status', { sessionId: plainSession.id });
      check(folderSummary.count === 0 && folderSummary.repo.branch === 'main', 'and the folder\'s session sees none of it');

      // 4. Merge: refused while uncommitted, then into main.
      await assert.rejects(call('worktree:merge', made.id), /uncommitted/);
      git(local.cwd, 'commit', '-q', '-am', 'total is 2');
      let status = await call('worktree:status', made.id);
      check(status.ahead === 1 && status.dirty === 0 && status.folderBranch === 'main', `status: ${JSON.stringify(status)}`);
      const merged = await call('worktree:merge', made.id);
      check(merged.commits === 1 && merged.status.ahead === 0, `merged: ${JSON.stringify(merged)}`);
      check(fs.readFileSync(path.join(repo, 'cart.js'), 'utf8') === 'total = 2\n', 'the folder has the work');

      // 5. A copy works in the same worktree, and removing it moves both out.
      const copy = await call('api:duplicateSession', made.id);
      check(same(stateFile().sessions[copy.id].cwd, local.cwd) && !stateFile().sessions[copy.id].worktree, 'the copy works there, without owning it');
      await assert.rejects(call('worktree:remove', { sessionId: copy.id }), /does not work in a worktree/);
      const after = await call('worktree:remove', { sessionId: made.id });
      check(same(after.cwd, repo) && !after.worktree && !after.folder, `the session is back in the folder: ${JSON.stringify(after)}`);
      check(same(stateFile().sessions[copy.id].cwd, repo) && !stateFile().sessions[copy.id].folder, 'and so is its copy');
      check(!fs.existsSync(local.worktree.path) && !branches().includes(local.worktree.branch), 'the folder and branch are gone');

      // 6. Unmerged work: removal refused without force; a delete keeps it.
      const second = await call('session:create', { cwd: repo, model: 'auto', label: 'Second', worktree: true });
      fs.writeFileSync(path.join(second.local.cwd, 'new.js'), 'x\n');
      git(second.local.cwd, 'add', '.');
      git(second.local.cwd, 'commit', '-q', '-m', 'new file');
      await assert.rejects(call('worktree:remove', { sessionId: second.id }), (err) => err.code === 'unmerged');
      const kept = await call('api:deleteSession', second.id);
      check(kept.worktreeKept && kept.worktreeKept.reason === 'unmerged' && same(kept.worktreeKept.path, second.local.worktree.path),
        `a delete keeps unmerged work: ${JSON.stringify(kept)}`);
      check(fs.existsSync(second.local.cwd) && branches().includes(second.local.worktree.branch), 'still on disk');
      check(!stateFile().sessions[second.id], 'the session itself is gone');

      // 7. A clean one goes with its session.
      const third = await call('session:create', { cwd: repo, model: 'auto', label: 'Third', worktree: true });
      const gone = await call('api:deleteSession', third.id);
      check(gone.worktreeRemoved && gone.worktreeRemoved.branch === third.local.worktree.branch, `removed with its session: ${JSON.stringify(gone)}`);
      check(!fs.existsSync(third.local.cwd) && !branches().includes(third.local.worktree.branch), 'folder and branch gone');

      // 8. Forced removal throws the work away when told to.
      const fourth = await call('session:create', { cwd: repo, model: 'auto', label: 'Fourth', worktree: true });
      fs.writeFileSync(path.join(fourth.local.cwd, 'scratch.txt'), 'draft\n');
      await assert.rejects(call('worktree:remove', { sessionId: fourth.id }), (err) => err.code === 'dirty');
      await call('worktree:remove', { sessionId: fourth.id, force: true });
      check(!fs.existsSync(fourth.local.cwd) && !branches().includes(fourth.local.worktree.branch), 'forced: gone');

      // 9. A folder that is not a repository: no session, and the reason.
      const before = posted.length;
      await assert.rejects(call('session:create', { cwd: plain, model: 'auto', label: 'x', worktree: true }), /not one/);
      check(posted.length === before, 'nothing was made on the server');

      // 10. The server refuses the session: its worktree is not left behind.
      process.env.CF_REFUSE = '1';
      const branchesBefore = branches().length;
      await assert.rejects(call('session:create', { cwd: repo, model: 'auto', label: 'Refused', worktree: true }));
      process.env.CF_REFUSE = '0';
      await new Promise((r) => setTimeout(r, 1500));
      check(branches().length === branchesBefore, `no branch left behind: ${branches().join(', ')}`);
      const leftovers = fs.readdirSync(path.dirname(second.local.worktree.path));
      check(leftovers.length === 1, `only the kept worktree remains: ${leftovers.join(', ')}`);

      // 11. A session moved to another folder leaves its worktree behind.
      const fifth = await call('session:create', { cwd: repo, model: 'auto', label: 'Fifth', worktree: true });
      await call('session:setFolder', { sessionId: fifth.id, cwd: plain });
      const moved = stateFile().sessions[fifth.id];
      check(same(moved.cwd, plain) && !moved.worktree && !moved.folder, `moved out: ${JSON.stringify(moved)}`);

      console.log(`PASS worktree main: ${checks} checks`);
    } catch (err) {
      failed = true;
      console.error(`FAILED after ${checks} checks:`, err.stack || err.message);
    }
    server.close();
    for (const dir of [repo, plain, userData, home]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left */ } }
    app.exit(failed ? 1 : 0);
  });
});
