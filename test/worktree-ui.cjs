'use strict';
// The window's side of worktrees and of the branch's pull request, against a
// main process by hand (fixtures/worktree-preload.js):
//  - "Work in a git worktree" is off until chosen, kept per folder, and sent
//    with the new session; the session then shows its branch, and its folder
//    menu merges the branch back and removes the worktree.
//  - The pull request of the branch says what it needs next (failing checks,
//    conflicts, a review), writes the request for the agent into the prompt,
//    marks a draft ready, and merges after a yes, offering to remove the
//    worktree once merged.
// Run with: npx electron test/worktree-ui.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-worktree-ui-')));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1320, height: 900,
    webPreferences: { preload: path.join(__dirname, 'fixtures/worktree-preload.js'), backgroundThrottling: false } });
  // The window's own errors, so a failure says what broke.
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error(`[window] ${event.message}`);
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const frame = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const settle = async (ms = 250) => { await new Promise((r) => setTimeout(r, ms)); await frame(); };
  const calls = () => js('cf.testCalls()');
  const lastCall = async (name) => (await calls()).filter(([n]) => n === name).pop();
  // A menu row by its name.
  const rowNames = (menu) => js(`[...document.querySelectorAll('#${menu} .menu-item .mi-name')].map((n) => n.textContent)`);
  const clickRow = (menu, name) => js(`(() => {
    const row = [...document.querySelectorAll('#${menu} .menu-item')].find((r) => r.querySelector('.mi-name').textContent === ${JSON.stringify(name)});
    if (!row) throw new Error('no row ' + ${JSON.stringify(name)});
    row.click();
  })()`);
  const clickButton = (scope, label) => js(`(() => {
    const button = [...document.querySelectorAll('${scope} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!button) throw new Error('no button ' + ${JSON.stringify(label)} + ' in ${scope}: ' + [...document.querySelectorAll('${scope} button')].map((b) => b.textContent.trim()).join(' | '));
    button.click();
  })()`);
  const dialog = () => js(`(() => {
    const modal = document.querySelector('.confirm-modal');
    return modal ? { title: modal.querySelector('.confirm-title').textContent, text: modal.querySelector('.confirm-text').textContent,
      confirm: modal.querySelector('.modal-actions button:last-child').textContent } : null;
  })()`);
  const confirm = () => js("document.querySelector('.confirm-modal .modal-actions button:last-child').click()");
  const text = (selector) => js(`(document.querySelector(${JSON.stringify(selector)}) || {}).textContent || ''`);
  let checks = 0;
  const check = (cond, message) => { assert.ok(cond, message); checks++; };
  // CF_SHOTS=<folder>: a picture of each step, to look at.
  const shot = async (name) => {
    if (!process.env.CF_SHOTS) return;
    await frame();
    fs.writeFileSync(path.join(process.env.CF_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };

  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js(`
      if ($('settings')) $('settings').hidden = true;
      S.settings.hasKey = true;
      S.models = [{ id: 'auto', name: 'Auto' }];
      S.model = 'auto';
      S.current = null;
      S.draftSandbox = false;
      S.draftCwd = 'C:/workspace/shop';
      localStorage.removeItem('cf.worktreeFolders');
      renderSidebar(); renderMain();
    `);
    await settle(400);

    // ── A new session: the choice, off until made ─────────────────────────
    check(!(await text('#folderButton')).includes('worktree'), 'no worktree until chosen');
    await js("openFolderMenu()");
    let names = await rowNames('folderMenu');
    check(names.includes('Work in a git worktree'), `the folder menu offers a worktree: ${names.join(' | ')}`);
    await clickRow('folderMenu', 'Work in a git worktree');
    await settle();
    check(/shop\s*worktree/.test(await text('#folderButton')), `the folder button says so: ${await text('#folderButton')}`);
    await js("openFolderMenu()");
    names = await rowNames('folderMenu');
    check(names.includes('Work in a git worktree: on'), 'and the menu shows it on');
    await shot('1-draft-folder-menu');
    await js('closeMenus()');
    check(await js("worktreeWanted('C:/workspace/shop') && !worktreeWanted('C:/workspace/other')"), 'kept for this folder only');

    // Another folder: off there.
    await js("S.draftCwd = 'C:/workspace/other'; renderMain();");
    await settle();
    check(!(await text('#folderButton')).includes('worktree'), 'another folder has its own choice: off');
    await js("S.draftCwd = 'C:/workspace/shop'; renderMain();");
    await settle();

    // Sent: the session is made with a worktree.
    await js("$('prompt').value = 'Fix the cart total'; sendMessage();");
    await settle(600);
    const [, created] = await lastCall('createSession');
    check(created.worktree === true && created.cwd === 'C:/workspace/shop', `createSession asked for a worktree: ${JSON.stringify(created)}`);
    const [, started] = await lastCall('startRun');
    check(started && started.message === 'Fix the cart total', 'and the run started in it');
    await js("S.running.clear(); renderMain();");
    await settle();
    const sessionId = await js('S.current');
    check(/shop\s*fix-the-cart-0f0f/.test(await text('#folderButton')), `the folder button shows the branch: ${await text('#folderButton')}`);
    check((await text('#topbar .wt-chip')).includes('fix-the-cart-0f0f'), 'the top bar shows the branch');
    check((await text('#topbar .chip')).includes('shop'), 'and the folder by its own name, not the worktree\'s');
    check(await js(`sessionGroup(S.sessions.find((s) => s.id === '${sessionId}'))`) === 'shop', 'the sidebar keeps it under shop');
    check(!(await js("recentFolderList({ limit: 10 })")).some((dir) => dir.includes('.codingfleet')), 'a worktree is never a recent folder');

    // ── The session's folder menu ─────────────────────────────────────────
    await js("openFolderMenu()");
    await settle(300);
    names = await rowNames('folderMenu');
    check(names.includes('codingfleet/fix-the-cart-0f0f') && names.includes('Merge into main') && names.includes('Remove worktree'),
      `the session's worktree and what can be done with it: ${names.join(' | ')}`);
    check(!names.includes('Work in a git worktree'), 'the new-session choice is not offered for a session');
    await shot('2-session-folder-menu');
    const sub = await js(`[...document.querySelectorAll('#folderMenu .menu-item')].find((r) => r.querySelector('.mi-name').textContent === 'codingfleet/fix-the-cart-0f0f').querySelector('.mi-sub').textContent`);
    check(/2 commits not in main/.test(sub), `with what waits in it: ${sub}`);
    await clickRow('folderMenu', 'Merge into main');
    await settle(300);
    check((await lastCall('worktreeMerge'))[1] === sessionId, 'merge asked for this session');
    check(/Merged 2 commits of fix-the-cart-0f0f into main/.test(await text('#hint')), `and said what it did: ${await text('#hint')}`);

    // ── The branch's pull request ─────────────────────────────────────────
    await js('reloadGithub()');
    await settle(500);
    const pill = await text('#githubPill');
    check(/#42/.test(pill) && /2 failing/.test(pill), `the pill shows the PR and its failing checks: ${pill}`);
    await js('openGithubMenu()');
    await settle(400);
    let menu = await text('#githubMenu');
    check(/Conflicts with main/.test(menu) && /Failing: test \(ubuntu\), lint/.test(menu), `the menu says what is wrong: ${menu.slice(0, 300)}`);
    await shot('3-pr-failing');
    let buttons = await js("[...document.querySelectorAll('#githubMenu .gh-next button')].map((b) => b.textContent)");
    check(buttons.join('|') === 'Fix checks|Resolve conflicts|Address review', `what can be done: ${buttons.join(' | ')}`);
    await clickButton('#githubMenu .gh-next', 'Fix checks');
    await settle();
    let prompt = await js("$('prompt').value");
    check(/^The checks of my pull request #42 \("Fix the cart total"\) in acme\/shop fail: "test \(ubuntu\)", "lint"/.test(prompt),
      `Fix checks writes the request into the prompt: ${prompt.slice(0, 90)}`);
    check((await calls()).filter(([n]) => n === 'startRun').length === 1, 'and does not send it');
    await js("$('prompt').value = ''");
    await js('openGithubMenu()');
    await settle(200);
    await clickButton('#githubMenu .gh-next', 'Address review');
    prompt = await js("$('prompt').value");
    check(/Do not reply to or resolve anything on GitHub until I say so/.test(prompt), 'Address review writes its request');
    await js("$('prompt').value = ''");
    await js('openGithubMenu()');
    await settle(200);
    await clickButton('#githubMenu .gh-next', 'Resolve conflicts');
    prompt = await js("$('prompt').value");
    check(/git merge origin\/main/.test(prompt), 'Resolve conflicts writes its request');
    await js("$('prompt').value = ''");

    // A draft: ready for review, by the button.
    await js("cf.testScenario('draft')");
    await js('GH.pullsAt = 0; maybeLoadPulls(); openGithubMenu()');
    await settle(500);
    buttons = await js("[...document.querySelectorAll('#githubMenu .gh-next button')].map((b) => b.textContent)");
    check(buttons.includes('Ready for review') && !buttons.some((b) => /merge/i.test(b)), `a draft is made ready, not merged: ${buttons.join(' | ')}`);
    check(/1 check still running/.test(await text('#githubMenu')), 'running checks are mentioned');
    await clickButton('#githubMenu .gh-next', 'Ready for review');
    await settle(400);
    check((await lastCall('githubReady'))[1].number === 42, 'ready asked for #42');

    // All green: merged after a yes, and the worktree offered for removal.
    await js('GH.pullsAt = 0; maybeLoadPulls();');
    await settle(400);
    await js('openGithubMenu()');
    await settle(300);
    buttons = await js("[...document.querySelectorAll('#githubMenu .gh-next button')].map((b) => b.textContent)");
    check(buttons.join('|') === 'Squash and merge', `a clean PR offers the repository's first merge method: ${buttons.join(' | ')}`);
    await clickButton('#githubMenu .gh-next', 'Squash and merge');
    await settle();
    let asked = await dialog();
    await shot('4-merge-confirm');
    check(asked && asked.title === 'Squash and merge #42?' && /goes into main on GitHub/.test(asked.text), `merging asks first: ${JSON.stringify(asked)}`);
    check(!(await lastCall('githubMerge')), 'nothing merged before the yes');
    await confirm();
    await settle(400);
    const [, merged] = await lastCall('githubMerge');
    check(merged.number === 42 && merged.method === 'squash' && merged.sessionId === sessionId, `merged: ${JSON.stringify(merged)}`);
    await shot('5-merged-banner');
    check(/#42 is merged into main\. This session's worktree is no longer needed\./.test(await text('#banner')), `the banner offers removal: ${await text('#banner')}`);

    // Removing it after a squash on GitHub: no talk of losing work.
    await js("cf.testWorktree({ ahead: 2 })");
    await clickButton('#banner', 'Remove worktree');
    await settle(300);
    asked = await dialog();
    check(asked && asked.title === 'Remove the worktree?' && /pull request #42 on GitHub has all of it/.test(asked.text),
      `the merged branch's commits are not "lost": ${JSON.stringify(asked)}`);
    await confirm();
    await settle(400);
    const [, removed] = await lastCall('worktreeRemove');
    check(removed.sessionId === sessionId && removed.force === true, `removed (forced past the squash): ${JSON.stringify(removed)}`);
    check(!(await js(`Boolean(local('${sessionId}').worktree)`)) && (await js(`local('${sessionId}').cwd`)) === 'C:/workspace/shop',
      'the session now works in the folder');
    check(!(await text('#folderButton')).includes('fix-the-cart'), 'and shows no branch');
    check(!(await js("Boolean(document.querySelector('#topbar .wt-chip'))")), 'not in the top bar either');

    // ── Unmerged work: removal warns, and a delete says where it was kept ──
    await js("$('prompt').value = 'Second task'; newSessionIn('C:/workspace/shop');");
    await js("$('prompt').value = 'Second task'; sendMessage();");
    await settle(600);
    await js("S.running.clear(); renderMain();");
    const second = await js('S.current');
    check(Boolean(await js(`local('${second}').worktree`)), 'the choice stood for the next session in the folder');
    await js("cf.testWorktree({ ahead: 3, dirty: 1 })");
    await js("openFolderMenu()");
    await settle(300);
    await clickRow('folderMenu', 'Remove worktree');
    await settle(300);
    asked = await dialog();
    check(asked && asked.title === 'Remove the worktree and its work?' && /1 uncommitted change and 3 commits that main does not have/.test(asked.text)
      && asked.confirm === 'Remove and lose the work', `unmerged work is named before it goes: ${JSON.stringify(asked)}`);
    await js("document.querySelector('.confirm-modal .modal-actions button.btn:not(.danger-solid)').click()");
    await settle(200);
    check((await calls()).filter(([n]) => n === 'worktreeRemove').length === 1, 'cancelled: nothing removed');

    await js(`void confirmDelete(S.sessions.find((s) => s.id === '${second}'))`);
    await settle(200);
    asked = await dialog();
    check(/Its worktree \(codingfleet\/fix-the-cart-0f0f\) is removed too when everything in it is merged into main; otherwise it is kept\./.test(asked.text),
      `the delete dialog speaks of the worktree: ${asked.text}`);
    await confirm();
    await settle(400);
    check(/The worktree on codingfleet\/fix-the-cart-0f0f was kept, because it has work that is not merged\. It is at C:\/Users\/me\/\.codingfleet/.test(await text('#banner')),
      `and says where it was kept: ${await text('#banner')}`);

    // ── Turned off again: the next session works in the folder ────────────
    await js("newSessionIn('C:/workspace/shop')");
    await settle(400);
    await js("openFolderMenu()");
    await clickRow('folderMenu', 'Work in a git worktree: on');
    await settle();
    await js("$('prompt').value = 'Third task'; sendMessage();");
    await settle(600);
    const [, third] = await lastCall('createSession');
    check(third.worktree === false, `off again: ${JSON.stringify(third)}`);

    console.log(`PASS worktree ui: ${checks} checks`);
    app.exit(0);
  } catch (err) {
    console.error(`FAILED after ${checks} checks:`, err.message);
    app.exit(1);
  }
});
