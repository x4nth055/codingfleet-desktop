'use strict';
// A session's own git worktree, against real repositories: made from the
// folder's HEAD on a branch of its own, outside the repository; merged back;
// removed only when nothing would be lost.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const worktrees = require('../src/core/worktrees');

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const tmp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function makeRepo({ commit = true } = {}) {
  const dir = tmp('cf-wt-repo-');
  const run = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'commit.gpgsign', 'false');
  run('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'app.js'), 'one\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\nnode_modules/\n*.log\n');
  if (commit) {
    run('add', '.');
    run('commit', '-q', '-m', 'first');
  }
  return { dir, run };
}

const inWorktree = (wt) => (...args) => execFileSync('git', args, { cwd: wt.path, encoding: 'utf8' }).trim();
const same = (a, b) => assert.equal(path.resolve(a).toLowerCase(), path.resolve(b).toLowerCase());

test('slug: a branch name from the first words', () => {
  assert.equal(worktrees.slug('Fix the login page!'), 'fix-the-login-page');
  assert.equal(worktrees.slug('Ça marche très bien'), 'ca-marche-tres-bien');
  assert.equal(worktrees.slug('   '), 'session');
  assert.equal(worktrees.slug('مرحبا'), 'session');
  const long = worktrees.slug('refactor the payment module so that refunds work again for everyone');
  assert.ok(long.length <= 32 && !long.endsWith('-'), long);
  assert.equal(long, 'refactor-the-payment-module-so');
});

test('homeFor: outside the repository, one folder per repository', () => {
  const home = tmp('cf-wt-home-');
  const a = worktrees.homeFor('/work/app', home);
  assert.ok(a.startsWith(path.join(home, '.codingfleet', 'worktrees')), a);
  assert.notEqual(a, worktrees.homeFor('/other/app', home));
  assert.match(path.basename(a), /^app-[0-9a-f]{8}$/);
});

test('create, status, merge and remove a worktree', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  const home = tmp('cf-wt-home-');
  // Not committed in the folder: not in the worktree.
  fs.writeFileSync(path.join(dir, 'app.js'), 'one\nuncommitted\n');
  const wt = await worktrees.create({ folder: dir, label: 'Add a second line', home });
  same(wt.root, dir);
  assert.equal(wt.base, 'main');
  same(wt.dir, wt.path);
  assert.match(wt.branch, /^codingfleet\/add-a-second-line-[0-9a-f]{4}$/);
  assert.ok(!path.resolve(wt.path).toLowerCase().startsWith(path.resolve(dir).toLowerCase()), 'outside the repository');
  assert.equal(fs.readFileSync(path.join(wt.path, 'app.js'), 'utf8'), 'one\n', 'what is committed, not the folder\'s edits');
  assert.equal(inWorktree(wt)('symbolic-ref', '--short', 'HEAD'), wt.branch);
  fs.writeFileSync(path.join(dir, 'app.js'), 'one\n');

  let now = await worktrees.status(wt);
  assert.deepEqual([now.exists, now.dirty, now.ahead, now.behind, now.folderBranch], [true, 0, 0, 0, 'main']);

  // Work in the worktree: uncommitted first, so the merge is refused.
  fs.writeFileSync(path.join(wt.path, 'app.js'), 'one\ntwo\n');
  now = await worktrees.status(wt);
  assert.equal(now.dirty, 1);
  await assert.rejects(worktrees.merge(wt), (err) => err.code === 'dirty');
  await assert.rejects(worktrees.remove(wt), (err) => err.code === 'dirty');
  inWorktree(wt)('commit', '-q', '-am', 'second line');
  now = await worktrees.status(wt);
  assert.deepEqual([now.dirty, now.ahead], [0, 1]);
  await assert.rejects(worktrees.remove(wt), (err) => err.code === 'unmerged', 'unmerged work is not thrown away');

  // The folder on another branch: no merge.
  run('checkout', '-q', '-b', 'other');
  await assert.rejects(worktrees.merge(wt), (err) => err.code === 'wrong_branch');
  run('checkout', '-q', 'main');

  const merged = await worktrees.merge(wt);
  assert.deepEqual(merged, { merged: true, commits: 1 });
  assert.equal(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'one\ntwo\n', 'the folder has the work');
  now = await worktrees.status(wt);
  assert.equal(now.ahead, 0);

  await worktrees.remove(wt);
  assert.ok(!fs.existsSync(wt.path), 'the folder is gone');
  assert.equal(run('branch', '--list', wt.branch), '', 'and its branch');
  assert.ok(!run('worktree', 'list').includes(wt.path));
});

test('a merge that conflicts leaves the folder as it was', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  const home = tmp('cf-wt-home-');
  const wt = await worktrees.create({ folder: dir, label: 'conflict', home });
  fs.writeFileSync(path.join(wt.path, 'app.js'), 'worktree\n');
  inWorktree(wt)('commit', '-q', '-am', 'theirs');
  fs.writeFileSync(path.join(dir, 'app.js'), 'folder\n');
  run('commit', '-q', '-am', 'ours');
  await assert.rejects(worktrees.merge(wt), (err) => err.code === 'merge_failed' && /nothing was changed/.test(err.message));
  assert.equal(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'folder\n');
  assert.equal(run('status', '--porcelain'), '', 'no merge left half done');
  // Forced, the work goes: the user said so.
  await worktrees.remove(wt, { force: true });
  assert.ok(!fs.existsSync(wt.path));
  assert.equal(run('branch', '--list', wt.branch), '');
});

test('.worktreeinclude copies the ignored files it names, and only those', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  const home = tmp('cf-wt-home-');
  fs.writeFileSync(path.join(dir, '.worktreeinclude'), '.env\nconfig/local.json\n');
  run('add', '.worktreeinclude');
  run('commit', '-q', '-m', 'include list');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(dir, 'debug.log'), 'ignored, not named\n');
  fs.mkdirSync(path.join(dir, 'config'));
  // Named but not ignored by git: an untracked file the user has not decided about.
  fs.writeFileSync(path.join(dir, 'config/local.json'), '{}');
  const wt = await worktrees.create({ folder: dir, label: 'env', home });
  assert.equal(wt.copied, 1);
  assert.equal(fs.readFileSync(path.join(wt.path, '.env'), 'utf8'), 'SECRET=1\n');
  assert.ok(!fs.existsSync(path.join(wt.path, 'debug.log')));
  assert.ok(!fs.existsSync(path.join(wt.path, 'config/local.json')));
  await worktrees.remove(wt, { force: true });
});

test('a folder that is not a repository, or has no commit, says so', { skip: !hasGit }, async () => {
  const plain = tmp('cf-wt-plain-');
  await assert.rejects(worktrees.create({ folder: plain, home: tmp('cf-wt-home-') }), (err) => err.code === 'not_a_repo');
  const { dir } = makeRepo({ commit: false });
  await assert.rejects(worktrees.create({ folder: dir, home: tmp('cf-wt-home-') }), (err) => err.code === 'no_commit');
});

test('a subfolder of a repository makes a worktree of the whole repository', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  fs.mkdirSync(path.join(dir, 'pkg'));
  fs.writeFileSync(path.join(dir, 'pkg/index.js'), 'x\n');
  run('add', '.');
  run('commit', '-q', '-m', 'pkg');
  const wt = await worktrees.create({ folder: path.join(dir, 'pkg'), label: 'sub', home: tmp('cf-wt-home-') });
  same(wt.root, dir);
  assert.ok(fs.existsSync(path.join(wt.path, 'pkg/index.js')));
  same(wt.dir, path.join(wt.path, 'pkg'));
  await worktrees.remove(wt);
});

test('a detached HEAD: the worktree starts from its commit, and there is no branch to merge into', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  run('checkout', '-q', '--detach');
  const wt = await worktrees.create({ folder: dir, label: 'detached', home: tmp('cf-wt-home-') });
  assert.equal(wt.base, '');
  assert.equal(wt.baseCommit, run('rev-parse', 'HEAD'));
  await assert.rejects(worktrees.merge(wt), (err) => err.code === 'no_base');
  fs.writeFileSync(path.join(wt.path, 'new.txt'), 'n\n');
  inWorktree(wt)('add', '.');
  inWorktree(wt)('commit', '-q', '-m', 'n');
  assert.equal((await worktrees.status(wt)).ahead, 1);
  await worktrees.remove(wt, { force: true });
});

test('a worktree deleted by hand is still removed cleanly', { skip: !hasGit }, async () => {
  const { dir, run } = makeRepo();
  const wt = await worktrees.create({ folder: dir, label: 'gone', home: tmp('cf-wt-home-') });
  fs.rmSync(wt.path, { recursive: true, force: true });
  const now = await worktrees.status(wt);
  assert.equal(now.exists, false);
  await worktrees.remove(wt);
  assert.equal(run('branch', '--list', wt.branch), '');
  assert.ok(!run('worktree', 'list').includes(path.basename(wt.path)));
});

test('clean keeps a stored worktree only when its paths are real paths', () => {
  const wt = { root: path.resolve('/r'), path: path.resolve('/w'), branch: 'codingfleet/x', base: 'main', baseCommit: 'abc', extra: 1 };
  assert.deepEqual(worktrees.clean(wt), { root: wt.root, path: wt.path, branch: 'codingfleet/x', base: 'main', baseCommit: 'abc' });
  assert.equal(worktrees.clean({ ...wt, path: 'relative' }), null);
  assert.equal(worktrees.clean(null), null);
  assert.equal(worktrees.clean({ root: wt.root }), null);
});
