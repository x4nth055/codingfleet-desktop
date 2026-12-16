'use strict';
// A session's own git worktree: a branch and a folder of its own, so two
// sessions on one repository never edit the same files. Optional (the folder
// menu's "Work in a git worktree"); a session without one works in the folder
// itself, as always.
//
// The worktree is made from what is committed in the folder (its HEAD), on a
// new branch `codingfleet/<name>`, in a folder outside the repository
// (~/.codingfleet/worktrees/<repo>-<id>/<name>): inside it, the folder's own
// sessions would find a second copy of every file when they search.
//
// Files git does not track (.env, local settings) are not in a new worktree.
// A `.worktreeinclude` file in the folder lists the ones to copy, in
// .gitignore's syntax; only files git ignores are copied.
//
// No Electron in here: the tests run it against real repositories.
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TIMEOUT_MS = 60_000;
const BRANCH_PREFIX = 'codingfleet/';
const INCLUDE_FILE = '.worktreeinclude';
// What .worktreeinclude may copy at most: past this it is a mistake (node_modules).
const MAX_INCLUDED_FILES = 2000;
const MAX_INCLUDED_BYTES = 200 * 1024 * 1024;

function git(args, cwd, { timeout = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile('git', ['--no-optional-locks', ...args], {
      cwd, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout, stderr) => resolve({
      ok: !err, out: String(stdout || ''), err: String(stderr || '').trim(),
    }));
  });
}

class WorktreeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// git's last line is the one that says why.
const gitSaid = (res, fallback) => (res.err || res.out).trim().split('\n').filter(Boolean).pop() || fallback;

/** A branch name's part from the session's first words: "fix the login page" → "fix-the-login-page". */
function slug(text, max = 32) {
  const words = String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  let cut = words;
  if (cut.length > max) {
    cut = cut.slice(0, max);
    // Not half a word: back to the last whole one, when there is one.
    const dash = cut.lastIndexOf('-');
    if (dash >= 8) cut = cut.slice(0, dash);
  }
  return cut.replace(/-+$/, '') || 'session';
}

/** Where a repository's worktrees go: one folder per repository, outside it. */
function homeFor(root, home = os.homedir()) {
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root);
  const id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
  const name = path.basename(path.resolve(root)).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40) || 'repo';
  return path.join(home, '.codingfleet', 'worktrees', `${name}-${id}`);
}

/** The repository the folder is in, and what is checked out there. */
async function repoOf(folder) {
  const top = await git(['rev-parse', '--show-toplevel'], folder);
  if (!top.ok) throw new WorktreeError('A worktree needs a git repository: this folder is not one.', 'not_a_repo');
  const root = path.resolve(top.out.trim());
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], root);
  if (!head.ok || !head.out.trim()) {
    throw new WorktreeError('A worktree starts from a commit, and this repository has none yet. Commit once first.', 'no_commit');
  }
  const [branch, prefix] = await Promise.all([
    git(['symbolic-ref', '-q', '--short', 'HEAD'], root),
    // Where the folder is inside the repository ("pkg/"), empty at its top.
    git(['rev-parse', '--show-prefix'], folder),
  ]);
  return {
    root, commit: head.out.trim(), branch: branch.ok ? branch.out.trim() : '',
    prefix: prefix.ok ? prefix.out.trim().replace(/\/+$/, '') : '',
  };
}

// The files .worktreeinclude names, among those git ignores: relative paths.
async function includedFiles(root) {
  const list = path.join(root, INCLUDE_FILE);
  if (!fs.existsSync(list)) return [];
  const res = await git(['ls-files', '-z', '--others', '--ignored', `--exclude-from=${list}`], root);
  if (!res.ok) return [];
  const ignoredByRepo = await git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], root);
  const ignored = new Set(ignoredByRepo.ok ? ignoredByRepo.out.split('\0').filter(Boolean) : []);
  return res.out.split('\0').filter((file) => file && ignored.has(file));
}

async function copyIncluded(root, dest, log) {
  const files = await includedFiles(root);
  let bytes = 0;
  let copied = 0;
  for (const file of files) {
    if (copied >= MAX_INCLUDED_FILES) {
      if (log) log(`worktree: ${INCLUDE_FILE} names more than ${MAX_INCLUDED_FILES} files; the rest were not copied`);
      break;
    }
    const from = path.join(root, file);
    let stat;
    try { stat = fs.statSync(from); } catch { continue; }
    if (!stat.isFile()) continue;
    if (bytes + stat.size > MAX_INCLUDED_BYTES) {
      if (log) log(`worktree: ${INCLUDE_FILE} names more than ${MAX_INCLUDED_BYTES / 1024 / 1024} MB; the rest were not copied`);
      break;
    }
    const to = path.join(dest, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    bytes += stat.size;
    copied += 1;
  }
  return copied;
}

/**
 * A new worktree for a session in `folder`.
 * @returns {Promise<{ root: string, path: string, dir: string, branch: string, base: string, baseCommit: string,
 *   copied: number }>} `base` is the branch the folder had checked out (empty when its HEAD was
 *   detached). `dir` is where the session works: the worktree's copy of `folder`, which may be a
 *   subfolder of the repository.
 */
async function create({ folder, label = '', home = os.homedir(), log = null } = {}) {
  const repo = await repoOf(folder);
  const parent = homeFor(repo.root, home);
  fs.mkdirSync(parent, { recursive: true });
  const stem = slug(label);
  let name = '';
  let dest = '';
  let branch = '';
  for (let i = 0; i < 20; i += 1) {
    name = `${stem}-${crypto.randomBytes(2).toString('hex')}`;
    dest = path.join(parent, name);
    branch = `${BRANCH_PREFIX}${name}`;
    const taken = fs.existsSync(dest) || (await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], repo.root)).ok;
    if (!taken) break;
  }
  const res = await git(['worktree', 'add', '-q', '-b', branch, dest, repo.commit], repo.root);
  if (!res.ok) throw new WorktreeError(`The worktree could not be made: ${gitSaid(res, 'git worktree add failed')}`, 'add_failed');
  let copied = 0;
  try {
    copied = await copyIncluded(repo.root, dest, log);
  } catch (err) {
    if (log) log(`worktree: copying the files of ${INCLUDE_FILE} failed: ${err.message}`);
  }
  const dir = repo.prefix ? path.join(dest, ...repo.prefix.split('/')) : dest;
  return { root: repo.root, path: dest, dir, branch, base: repo.branch, baseCommit: repo.commit, copied };
}

// What the branch has that the base does not: the base branch when the folder
// had one, else the commit the worktree started from.
const baseRef = (wt) => (wt.base ? `refs/heads/${wt.base}` : wt.baseCommit);

/**
 * Where a session's worktree stands.
 * @returns {Promise<{ exists: boolean, branch: string, base: string, path: string, root: string,
 *   dirty: number, ahead: number, behind: number, folderBranch: string, folderDirty: number }>}
 */
async function status(wt) {
  const out = {
    exists: Boolean(wt && wt.path && fs.existsSync(wt.path)),
    branch: wt.branch, base: wt.base || '', path: wt.path, root: wt.root,
    dirty: 0, ahead: 0, behind: 0, folderBranch: '', folderDirty: 0,
  };
  const [changes, counts, folderHead, folderChanges] = await Promise.all([
    out.exists ? git(['status', '--porcelain'], wt.path) : { ok: false },
    git(['rev-list', '--left-right', '--count', `${baseRef(wt)}...refs/heads/${wt.branch}`], wt.root),
    git(['symbolic-ref', '-q', '--short', 'HEAD'], wt.root),
    git(['status', '--porcelain', '--untracked-files=no'], wt.root),
  ]);
  if (changes.ok) out.dirty = changes.out.split('\n').filter(Boolean).length;
  if (counts.ok) {
    const [behind, ahead] = counts.out.trim().split(/\s+/).map(Number);
    out.behind = behind || 0;
    out.ahead = ahead || 0;
  }
  if (folderHead.ok) out.folderBranch = folderHead.out.trim();
  if (folderChanges.ok) out.folderDirty = folderChanges.out.split('\n').filter(Boolean).length;
  return out;
}

/**
 * Merges the worktree's branch into the base branch, in the folder itself.
 * The folder must have the base branch checked out; what is uncommitted in the
 * worktree is not merged, so that is refused too.
 */
async function merge(wt) {
  if (!wt.base) throw new WorktreeError('This worktree started from a commit, not a branch: there is no branch to merge into.', 'no_base');
  const now = await status(wt);
  if (now.dirty) {
    throw new WorktreeError(`The worktree has ${now.dirty} uncommitted change${now.dirty === 1 ? '' : 's'}: commit them first.`, 'dirty');
  }
  if (now.folderBranch !== wt.base) {
    throw new WorktreeError(`The folder has ${now.folderBranch || 'a detached HEAD'} checked out, not ${wt.base}: check out ${wt.base} there first.`, 'wrong_branch');
  }
  if (!now.ahead) return { merged: true, commits: 0 };
  const res = await git(['merge', '--no-edit', wt.branch], wt.root);
  if (!res.ok) {
    // A conflict leaves the folder mid-merge: put it back as it was.
    if ((await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], wt.root)).ok) await git(['merge', '--abort'], wt.root);
    throw new WorktreeError(`The merge did not go through, and nothing was changed: ${gitSaid(res, 'git merge failed')}`, 'merge_failed');
  }
  return { merged: true, commits: now.ahead };
}

/**
 * Removes the worktree and its branch. Without `force`, only when nothing
 * would be lost: no uncommitted change, no commit the base does not have.
 */
async function remove(wt, { force = false } = {}) {
  const now = await status(wt);
  if (!force && now.dirty) {
    throw new WorktreeError(`The worktree has ${now.dirty} uncommitted change${now.dirty === 1 ? '' : 's'}.`, 'dirty');
  }
  if (!force && now.ahead) {
    throw new WorktreeError(`The branch ${wt.branch} has ${now.ahead} commit${now.ahead === 1 ? '' : 's'} that ${wt.base || 'the folder'} does not have.`, 'unmerged');
  }
  if (now.exists) {
    const res = await git(['worktree', 'remove', ...(force ? ['--force'] : []), wt.path], wt.root);
    if (!res.ok) throw new WorktreeError(`The worktree could not be removed: ${gitSaid(res, 'git worktree remove failed')}`, 'remove_failed');
  } else {
    await git(['worktree', 'prune'], wt.root);
  }
  // Only a branch this app made: never one the user named.
  if (String(wt.branch || '').startsWith(BRANCH_PREFIX)) {
    await git(['branch', force ? '-D' : '-d', wt.branch], wt.root);
  }
  // The repository's folder of worktrees, once it is empty.
  try { fs.rmdirSync(path.dirname(wt.path)); } catch { /* others remain */ }
  return { removed: true };
}

/** A session's stored worktree, checked: what main.js keeps in state.json. */
function clean(wt) {
  if (!wt || typeof wt !== 'object') return null;
  const ok = (value) => typeof value === 'string' && value.length < 4096;
  if (!ok(wt.root) || !ok(wt.path) || !ok(wt.branch) || !path.isAbsolute(wt.root) || !path.isAbsolute(wt.path)) return null;
  return {
    root: wt.root, path: wt.path, branch: wt.branch,
    base: ok(wt.base) ? wt.base : '', baseCommit: ok(wt.baseCommit) ? wt.baseCommit : '',
  };
}

module.exports = {
  create, status, merge, remove, clean, slug, homeFor, repoOf, WorktreeError, BRANCH_PREFIX, INCLUDE_FILE,
};
