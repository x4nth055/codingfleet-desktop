'use strict';
/* global cf */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. A session's own git worktree.

// ── Worktrees ──────────────────────────────────────────────────────────────
// Optional, and off unless chosen: the folder menu's "Work in a git worktree"
// gives a new session a branch and a folder of its own (core/worktrees.js),
// so sessions in one repository never edit the same files. The choice is kept
// per folder. A session in a worktree shows its branch beside the folder, and
// its folder menu merges the branch back, opens the worktree, or removes it.
// A merge: two lines that join.
ICON.merge = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 7.2v9.6M6 7.5c0 3.5 4 4.5 9.8 4.5"/></svg>';

const WT_PREF_KEY = 'cf.worktreeFolders';

function worktreeFolders() {
  try { return JSON.parse(localStorage.getItem(WT_PREF_KEY) || '{}') || {}; } catch { return {}; }
}

/** Whether the user chose a worktree for new sessions in this folder. */
function worktreeWanted(dir) {
  return Boolean(dir && worktreeFolders()[dir]);
}

function setWorktreeWanted(dir, on) {
  const folders = worktreeFolders();
  if (on) folders[dir] = true;
  else delete folders[dir];
  try { localStorage.setItem(WT_PREF_KEY, JSON.stringify(folders)); } catch { /* this run only */ }
}

// A new session can have one: a folder in a git repository with a commit.
function draftWorktreeOffered() {
  if (S.current || S.draftSandbox || !S.draftCwd) return false;
  const repo = S.git && S.gitFor === gitTag({ sessionId: null, cwd: S.draftCwd }) && S.git.repo;
  return Boolean(repo && !repo.noCommits);
}

/** Whether the next session is made in a worktree. */
const draftWorktree = () => draftWorktreeOffered() && worktreeWanted(S.draftCwd);

/** The worktree a session works in, or null. */
const sessionWorktree = (id) => (id && local(id).worktree) || null;

// The branch's name without the app's own prefix: "codingfleet/fix-login-0f0f" → "fix-login-0f0f".
const shortBranch = (branch) => String(branch || '').replace(/^codingfleet\//, '');

/** The tag beside a folder's name: the worktree's branch, or "worktree" for a new session. */
function worktreeTag(id) {
  const wt = sessionWorktree(id);
  if (wt) {
    const tag = el('span', 'wt-tag');
    tag.append(icon('branch'), el('span', null, shortBranch(wt.branch)));
    tag.title = `Works in a git worktree on the branch ${wt.branch}\n${wt.path}`;
    return tag;
  }
  if (!id && draftWorktree()) {
    const tag = el('span', 'wt-tag');
    tag.append(icon('branch'), el('span', null, 'worktree'));
    tag.title = 'The new session gets a git worktree of its own: a branch and a folder, made from what is committed here';
    return tag;
  }
  return null;
}

// ── The folder menu ────────────────────────────────────────────────────────
// For a new session: the choice. `option` is the menu's own row maker.
function worktreeDraftItems(option, list) {
  if (!draftWorktreeOffered()) return;
  const on = worktreeWanted(S.draftCwd);
  const branch = S.git && S.git.repo && S.git.repo.branch;
  list.append(el('div', 'menu-group', 'Isolation'));
  list.append(option('branch', on ? 'Work in a git worktree: on' : 'Work in a git worktree',
    on ? `A branch and a folder of its own, made from ${branch || 'HEAD'}. Uncommitted changes here are not in it.`
      : 'A branch and a folder of its own, so sessions here never edit the same files',
    on, () => {
      setWorktreeWanted(S.draftCwd, !on);
      renderMain();
    }));
}

// For a session in a worktree: where it stands, and what can be done with it.
function worktreeSessionItems(session, option, list) {
  const wt = sessionWorktree(session.id);
  if (!wt) return;
  const sub = el('div', 'mi-sub', `${wt.path}`);
  const row = option('branch', wt.branch, '', true, () => cf.openFolder(local(session.id).cwd || wt.path));
  row.querySelector('.mi-sub').replaceWith(sub);
  row.title = 'Open the worktree in File Explorer';
  list.append(row);
  const into = wt.base || '';
  const merge = option('merge', into ? `Merge into ${into}` : 'Merge', into
    ? `Brings this branch's commits into ${into}, in ${baseName(local(session.id).folder || wt.root)}`
    : 'This worktree started from a commit, not a branch', false, () => mergeWorktree(session.id));
  if (!into) merge.disabled = true;
  list.append(merge);
  list.append(option('trash', 'Remove worktree', 'Deletes its folder and branch; the session goes on in the folder itself',
    false, () => removeWorktree(session.id)));
  // What waits in it, once git says.
  call(cf.worktreeStatus, session.id).then((now) => {
    const bits = [];
    if (!now.exists) bits.push('its folder is gone');
    if (now.dirty) bits.push(`${now.dirty} uncommitted`);
    if (now.ahead) bits.push(`${now.ahead} commit${now.ahead === 1 ? '' : 's'} not in ${into || 'the base'}`);
    if (now.behind) bits.push(`${now.behind} behind`);
    if (!bits.length) bits.push(into ? `nothing that ${into} does not have` : 'no new commits');
    sub.textContent = `Worktree · ${bits.join(' · ')}`;
    sub.title = wt.path;
    if (!now.ahead && into) {
      merge.querySelector('.mi-sub').textContent = `Nothing to merge: ${into} has every commit of this branch`;
    }
  }).catch(() => {});
}

// ── Actions ────────────────────────────────────────────────────────────────
async function mergeWorktree(sessionId) {
  const wt = sessionWorktree(sessionId);
  if (!wt) return;
  let said = '';
  try {
    const done = await call(cf.worktreeMerge, sessionId);
    said = done.commits
      ? `Merged ${done.commits} commit${done.commits === 1 ? '' : 's'} of ${shortBranch(wt.branch)} into ${wt.base}`
      : `${wt.base} already has every commit of ${shortBranch(wt.branch)}`;
  } catch (err) {
    showBanner(err.message);
  }
  S.gitFor = '';
  renderMain();
  // After the redraw, which puts the composer's own hint back.
  if (said) flashHint(said, 6000);
}

// `merged`: the branch's pull request is merged on GitHub. A squash or a
// rebase there leaves the branch's own commits looking unmerged here, but
// nothing of them is lost.
async function removeWorktree(sessionId, { merged = null } = {}) {
  const wt = sessionWorktree(sessionId);
  if (!wt) return;
  const folder = local(sessionId).folder || wt.root;
  let now = null;
  try { now = await call(cf.worktreeStatus, sessionId); } catch { /* asked below without the counts */ }
  const losing = [];
  if (now && now.dirty) losing.push(`${now.dirty} uncommitted change${now.dirty === 1 ? '' : 's'}`);
  if (now && now.ahead && !merged) losing.push(`${now.ahead} commit${now.ahead === 1 ? '' : 's'} that ${wt.base || 'the folder'} does not have`);
  const force = losing.length > 0 || Boolean(merged && now && now.ahead);
  const ok = await confirmDialog(losing.length ? {
    title: 'Remove the worktree and its work?',
    text: `The branch ${wt.branch} has ${losing.join(' and ')}. Removing it deletes them for good. `
      + `Merge it first, or open a pull request, to keep them. The session goes on in ${baseName(folder)}.`,
    confirm: 'Remove and lose the work',
    danger: true,
  } : {
    title: 'Remove the worktree?',
    text: `Its folder and the branch ${wt.branch} are deleted; nothing is lost, `
      + `${merged ? `pull request #${merged} on GitHub` : wt.base || 'the folder'} has all of it. `
      + `The session goes on in ${baseName(folder)}.`,
    confirm: 'Remove',
  });
  if (!ok) return;
  try {
    const kept = await call(cf.worktreeRemove, { sessionId, force });
    // This session and any copy of it now work in the folder.
    for (const [id, entry] of Object.entries(S.init.state.sessions)) {
      if (entry && entry.cwd && sameOrInside(wt.path, entry.cwd)) {
        const moved = id === sessionId && kept ? kept : { ...entry, cwd: entry.folder || folder };
        delete moved.folder;
        delete moved.worktree;
        S.init.state.sessions[id] = moved;
      }
    }
  } catch (err) {
    showBanner(err.message);
    S.gitFor = '';
    renderMain();
    return;
  }
  S.gitFor = '';
  renderMain();
  flashHint(`The worktree on ${shortBranch(wt.branch)} was removed`, 5000);
}

// Whether `target` is `dir` or inside it, written either way on Windows.
function sameOrInside(dir, target) {
  const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '');
  const fold = S.init && S.init.platform === 'win32' ? (p) => norm(p).toLowerCase() : norm;
  const a = fold(dir);
  const b = fold(target);
  return b === a || b.startsWith(`${a}/`);
}

// What the delete dialog says of a session's worktree.
function worktreeDeleteNote(sessionId) {
  const wt = sessionWorktree(sessionId);
  if (!wt) return '';
  return ` Its worktree (${wt.branch}) is removed too when everything in it is merged into ${wt.base || 'the folder'}; otherwise it is kept.`;
}

// After a delete: say where a kept worktree is.
function worktreeAfterDelete(result) {
  const kept = result && result.worktreeKept;
  if (!kept) return;
  const why = kept.reason === 'in_use' ? 'another session works in it'
    : kept.reason === 'dirty' || kept.reason === 'unmerged' ? 'it has work that is not merged'
      : 'it could not be removed';
  showBanner(`The worktree on ${kept.branch} was kept, because ${why}. It is at ${kept.path}.`);
}
