'use strict';
// Render the actual app with an isolated profile and no API access.
// Run with: npx electron test/layout.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-layout-')));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1320, height: 900,
    webPreferences: { preload: path.join(__dirname, 'fixtures/layout-preload.js'), backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await win.webContents.executeJavaScript(`
      $('settings').hidden = true;
      S.settings.hasKey = true;
      S.credits = { plan: { name: 'Ultimate Max' }, weekly_total: 100, weekly_remaining: 0, credits: 10774, quota_remaining: 10774,
        standard_window: { window_hours: 5, percent_used: 78, limit_reached: false, back_under_limit_at: null,
          clears_at: new Date(Date.now() + 4 * 3600000).toISOString() },
        account: { username: 'a-rather-long-username-for-the-sidebar', email: 'someone@example.com' } };
      S.current = 'layout';
      S.sessions = [{ id: 'layout', title: 'Long agent task', executor: 'client', created_at: new Date().toISOString(), context: { tokens: 279100, limit: 800000 } }];
      S.loaded.add('layout');
      S.init.state.sessions.layout = { cwd: 'C:/workspace/a-long-project-folder-name' };
      S.model = 'DeepSeek V4.1 Flash';
      renderSidebar(); renderAccount(); renderMain();
    `);
    let checks = 0;
    for (const width of [940, 1100, 1320, 1600]) {
      win.setContentSize(width, 850);
      await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      for (const theme of ['dark', 'light', 'hacker']) {
        for (const panel of [false, true]) {
          let idle;
          for (const running of [false, true]) {
            const result = await win.webContents.executeJavaScript(`(() => {
              document.documentElement.dataset.theme = ${JSON.stringify(theme)};
              document.querySelector('.app').classList.toggle('with-panel', ${panel});
              $('agentsPanel').hidden = ${!panel};
              S.running.clear();
              if (${running}) S.running.set('layout', { started: Date.now() });
              renderComposer();
              // Include all optional controls, as on a reasoning model.
              $('effortButton').hidden = false;
              $('effortButton').replaceChildren(icon('gauge'), el('span', null, 'High'), icon('caret', 'icon caret'));
              $('costPill').hidden = false; $('costPill').textContent = '0 cr';
              const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
              const composer = box($('composer'));
              const sidebar = box(document.querySelector('.sidebar'));
              const items = [...document.querySelectorAll('.composer-bar > button, .composer-bar > .cost-pill')].filter(n => !n.hidden);
              const errors = [];
              for (const n of items) {
                const r = box(n);
                if (r.x < composer.x || r.right > composer.right + 1 || r.bottom > composer.bottom + 1) errors.push(n.id + ' overflows composer');
              }
              for (const n of document.querySelectorAll('.quota-card, .context-row, .account-foot')) {
                const r = box(n);
                if (r.right > sidebar.right - 4 || n.scrollWidth > n.clientWidth + 1) errors.push(n.className + ' overflows sidebar');
              }
              return { errors, composer, send: box($('send')), hint: box($('hint')), feedback: box($('feedbackLink')) };
            })()`);
            assert.deepEqual(result.errors, [], `${width}/${theme}/panel=${panel}/running=${running}`);
            assert.ok(result.hint.y >= result.composer.bottom - 1, `hint stays below composer: ${JSON.stringify(result)}`);
            assert.ok(result.feedback.y >= result.composer.bottom - 1 && result.feedback.right <= result.composer.right + 1
              && result.feedback.width > 0, `the feedback link sits under the composer, inside its width: ${JSON.stringify(result)}`);
            if (!running) idle = result;
            else {
              assert.deepEqual(result.composer, idle.composer, 'starting a run does not resize composer');
              assert.deepEqual(result.send, idle.send, 'starting a run does not move send/stop');
            }
            checks++;
          }
        }
      }
    }
    // The quota tooltip, in the state that matters: the weekly allowance is
    // spent and credits are not. The card used to shout a red "0%"; now it says
    // so calmly, every row of the tooltip stays on one line, the numbers never
    // break in two, and the three actions fit in two even rows.
    for (const width of [940, 1100, 1320, 1600]) {
      win.setContentSize(width, 850);
      await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      for (const theme of ['dark', 'light', 'hacker']) {
        const result = await win.webContents.executeJavaScript(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(theme)};
          quotaOpen = true;
          renderAccount();
          const rect = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, right: r.right, width: r.width }; };
          const errors = [];
          const pop = document.querySelector('.quota-pop');
          const card = document.querySelector('.quota-card');
          // Nothing left to spend: the track is drawn empty, with no stub on it.
          if (card.querySelector('.quota-fill')) errors.push('a spent allowance still draws a fill');
          for (const row of pop.querySelectorAll('.qp-row')) {
            if (row.getClientRects().length !== 1) errors.push(row.textContent + ' wraps');
            if (row.scrollWidth > row.clientWidth + 1) errors.push(row.textContent + ' is cut off');
            const value = row.querySelector('strong');
            if (value.getClientRects().length !== 1) errors.push(value.textContent + ' breaks in two');
          }
          // The 5-hour limit, on one line (Hacker's wide font takes two), over a bar filled to the share in use.
          const limit = pop.querySelector('.qp-limit');
          if (!limit) errors.push('the 5-hour limit is missing');
          else {
            const row = limit.querySelector('.qp-row');
            if (row.textContent !== '5-hour standard limit78% used') errors.push('the 5-hour limit says ' + row.textContent);
            if (${theme !== 'hacker'} && row.getBoundingClientRect().height > 24) errors.push('the 5-hour limit wraps');
            const bar = limit.querySelector('.usage-quiet-bar');
            const share = rect(bar.firstChild).width / rect(bar).width;
            if (!bar.classList.contains('warn') || Math.abs(share - .78) > .02) errors.push('the 5-hour bar is ' + share);
            if (!/^Clears by /.test(limit.querySelector('.qp-when').textContent)) errors.push('no time for the 5-hour limit');
          }
          const buttons = [...pop.querySelectorAll('.account-actions .btn')];
          const actions = rect(pop.querySelector('.account-actions'));
          // One action takes the whole row, the other two split the next evenly:
          // the shape that fits this 272px sidebar at every window width.
          const [first, ...rest] = buttons;
          if (Math.abs(rect(first).width - actions.width) > 1) errors.push('the first action does not span the tooltip');
          if (new Set(rest.map((b) => Math.round(b.getBoundingClientRect().top))).size !== 1) errors.push('the last two actions are not on one row');
          if (Math.abs(rect(rest[0]).width - rect(rest[1]).width) > 1) errors.push('the last two actions are not equal');
          for (const b of buttons) {
            if (b.scrollWidth > b.clientWidth + 1) errors.push(b.textContent + ' is cut off');
            const r = rect(b);
            if (r.x < rect(pop).x || r.right > rect(pop).right + 1) errors.push(b.textContent + ' leaves the tooltip');
            if (rect(b).width < 40) errors.push(b.textContent + ' is too narrow to read');
          }
          const sidebar = rect(document.querySelector('.sidebar'));
          if (rect(pop).right > sidebar.right - 4) errors.push('the tooltip leaves the sidebar');
          return { errors, status: card.querySelector('.quota-pct').textContent,
            actions: buttons.map((b) => b.textContent) };
        })()`);
        assert.deepEqual(result.errors, [], `${width}/${theme}/quota`);
        assert.equal(result.status, 'On credits', `${width}/${theme}: a spent allowance still reads as 0%`);
        assert.deepEqual(result.actions, ['Plans', 'Buy credits', 'Billing'], `${width}/${theme}: actions`);
        checks++;
      }
    }
    // Uncommitted changes above the prompt: the pill says "+531 −12", and the
    // list it opens stays inside the window, above the composer it belongs to.
    for (const width of [940, 1100, 1320, 1600]) {
      win.setContentSize(width, 850);
      await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      for (const theme of ['dark', 'light', 'hacker']) {
        const result = await win.webContents.executeJavaScript(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(theme)};
          S.gitOpen.clear();
          S.gitDiffs.clear();
          S.git = { repo: { root: 'C:/workspace/a-long-project-folder-name', name: 'a-long-project-folder-name', branch: 'feature/a-fairly-long-branch-name' },
            files: [
              { path: 'src/renderer/app.js', added: 480, removed: 12, status: 'modified', binary: false },
              { path: 'src/main/git.js', added: 51, removed: 0, status: 'untracked', binary: false },
              { path: 'assets/logo-final-final.png', added: 0, removed: 0, status: 'modified', binary: true },
            ], added: 531, removed: 12, count: 3, truncated: false, stamp: 1 };
          S.gitFor = gitTag(gitTarget());
          renderComposer();
          const errors = [];
          const rect = (n) => n.getBoundingClientRect();
          const composer = rect($('composer'));
          const pill = $('changesPill');
          if ($('changes').hidden) errors.push('the changes pill is hidden while the repository has changes');
          const said = [...pill.children].map((n) => n.textContent.trim()).filter(Boolean).join(' ');
          if (said !== 'feature/a-fairly-long-branch-name 3 files +531 −12') {
            errors.push('the pill reads "' + said + '"');
          }
          const p = rect(pill);
          if (p.x < composer.x - 1 || p.right > composer.right + 1) errors.push('the pill leaves the composer');
          if (p.bottom > rect($('prompt')).top + 1) errors.push('the pill is not above the prompt');
          openChangesMenu();
          const menu = rect($('changesMenu'));
          const rows = [...document.querySelectorAll('#changesList .file-row')];
          if (rows.length !== 3) errors.push(rows.length + ' file rows');
          for (const text of ['+531', '−12']) {
            if (!$('changesHead').textContent.includes(text)) errors.push('the header does not say ' + text);
          }
          if (menu.left < 0 || menu.right > window.innerWidth + 1) errors.push('the list leaves the window');
          if (menu.top < 0) errors.push('the list is cut off at the top');
          if (menu.bottom > composer.bottom + 1) errors.push('the list is not above the composer');
          if (rows[0].scrollWidth > rows[0].clientWidth + 1) errors.push('a file row is cut off');
          const shot = { menu: { top: menu.top, height: menu.height }, rows: rows.length };
          rows[0].click();
          return { errors, shot, open: S.gitOpen.size, note: document.querySelector('#changesList .diff-note') ? document.querySelector('#changesList .diff-note').textContent : '' };
        })()`);
        assert.deepEqual(result.errors, [], `${width}/${theme}/changes`);
        assert.equal(result.shot.rows, 3, `${width}/${theme}: one row per changed file`);
        await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 60))');
        const unfolded = await win.webContents.executeJavaScript(`(() => {
          const box = document.querySelector('#changesList .file-diff .diff');
          return { diff: Boolean(box), lines: box ? box.querySelectorAll('.dl').length : 0,
            added: box ? box.querySelectorAll('.dl.add').length : 0 };
        })()`);
        assert.ok(unfolded.diff && unfolded.lines === 4 && unfolded.added === 2,
          `${width}/${theme}: a clicked file unfolds its diff: ${JSON.stringify(unfolded)}`);
        checks++;
      }
    }
    // Asked for on its own when a session is shown, and never asked for in a
    // session that runs in the cloud: there is no folder here to look at.
    const asked = await win.webContents.executeJavaScript(`(async () => {
      S.current = 'layout';
      S.init.state.sessions.layout = { cwd: 'C:/workspace/a-long-project-folder-name' };
      S.sessions[0].executor = 'client';
      S.git = null; S.gitFor = ''; S.gitOpen.clear(); S.gitDiffs.clear();
      renderComposer();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const here = { hidden: $('changes').hidden, said: [...$('changesPill').children].map((n) => n.textContent.trim()).filter(Boolean).join(' ') };
      S.sessions[0].executor = 'sandbox';
      S.git = null; S.gitFor = ''; S.gitOpen.clear(); S.gitDiffs.clear();
      renderComposer();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const cloud = $('changes').hidden;
      S.sessions[0].executor = 'client';
      return { here, cloud };
    })()`);
    assert.deepEqual(asked.here, { hidden: false, said: 'feature/a-fairly-long-branch-name 3 files +531 −12' }, 'a folder session shows its changes');
    assert.equal(asked.cloud, true, 'a cloud sandbox shows none');
    checks++;
    // The sidebar at its narrowest, its usual width and its widest: everything
    // in it stays inside it, the quota tooltip keeps its shape, and the
    // conversation keeps its room.
    win.setContentSize(1320, 850);
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 150))');
    for (const sidebar of [220, 272, 480]) {
      for (const theme of ['dark', 'light', 'hacker']) {
        await win.webContents.executeJavaScript(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(theme)};
          document.querySelector('.app').classList.remove('with-panel'); $('agentsPanel').hidden = true;
          setSidebarWidth(${sidebar}); // as a drag or the arrow keys leave it
          quotaOpen = true;
          S.sessions = [{ id: 'layout', title: 'A session with a title long enough to need cutting short', executor: 'client',
            created_at: new Date().toISOString(), context: { tokens: 279100, limit: 800000 } }];
          renderSidebar(); renderAccount();
        })()`);
        await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const result = await win.webContents.executeJavaScript(`(() => {
          const rect = (n) => n.getBoundingClientRect();
          const side = rect(document.querySelector('.sidebar'));
          const errors = [];
          if (Math.round(side.width) !== ${sidebar}) errors.push('sidebar is ' + side.width + ' wide');
          // The search box's own words fit: "Search sessions" is never cut short.
          const search = $('sessionSearch');
          const words = document.createElement('span');
          words.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(search).font;
          words.textContent = search.placeholder;
          document.body.append(words);
          if (words.getBoundingClientRect().width > search.clientWidth) errors.push('the search box cuts its words: ' + search.clientWidth);
          words.remove();
          for (const n of document.querySelectorAll('.new-session, .session-search, .group-head, .session, .quota-card, .context-row, .account-foot, .quota-pop')) {
            const r = rect(n);
            if (r.right > side.right - 4 || r.x < side.x) errors.push(n.className + ' leaves the sidebar');
            if (n.scrollWidth > n.clientWidth + 1 && !n.classList.contains('session')) errors.push(n.className + ' overflows');
          }
          for (const row of document.querySelectorAll('.quota-pop .qp-row')) {
            if (row.getClientRects().length !== 1 || row.scrollWidth > row.clientWidth + 1) errors.push(row.textContent + ' does not fit');
          }
          for (const b of document.querySelectorAll('.quota-pop .account-actions .btn')) {
            if (b.scrollWidth > b.clientWidth + 1) errors.push(b.textContent + ' is cut off');
          }
          if (rect($('composer')).width < 400) errors.push('the composer is squeezed to ' + rect($('composer')).width);
          return errors;
        })()`);
        assert.deepEqual(result, [], `sidebar ${sidebar}/${theme}`);
        checks++;
      }
    }
    // Settings > Phones: the QR code is black on a white card in every theme
    // and loads under the page's CSP; the code, then the phone to confirm,
    // then the list, all stay inside the pane.
    const { qrSvg } = require('../src/core/qr-svg');
    const qr = qrSvg(`codingfleet://link/${'k'.repeat(32)}`);
    for (const width of [940, 1320]) {
      win.setContentSize(width, 850);
      for (const theme of ['dark', 'light', 'hacker']) {
        for (const phase of ['code', 'claimed']) {
          const result = await win.webContents.executeJavaScript(`(async () => {
            document.documentElement.dataset.theme = ${JSON.stringify(theme)};
            S.permission = 'auto';
            openSettings(false, 'phones');
            await new Promise((resolve) => setTimeout(resolve, 60));
            stopPhoneLink();
            phoneLink = { phase: ${JSON.stringify(phase)}, id: 'link', qr: ${JSON.stringify(qr)}, expiresAt: Date.now() + 161000, every: 2000,
              known: new Set(), misses: 0, device: { name: "Someone's Pixel 9 Pro XL with a long name", platform: 'android' }, code: '4827' };
            drawPhones();
            const picture = document.querySelector('.phone-qr img');
            if (picture) await picture.decode().catch(() => {});
            const pane = $('phonesPane');
            const box = (n) => n.getBoundingClientRect();
            const errors = [];
            if (pane.scrollWidth > pane.clientWidth + 1) errors.push('the pane scrolls sideways');
            for (const n of pane.querySelectorAll('.btn, .phone-qr, .phone-code, .set-row, .phone-link, .pill, .switch')) {
              const r = box(n);
              if (r.width && (r.x < box(pane).x - 1 || r.right > box(pane).right + 1)) errors.push(n.className + ' leaves the pane');
            }
            for (const n of pane.querySelectorAll('.btn')) if (n.scrollWidth > n.clientWidth + 1) errors.push(n.textContent + ' is cut off');
            const card = document.querySelector('.phone-qr');
            if (card) {
              if (getComputedStyle(card).backgroundColor !== 'rgb(255, 255, 255)') errors.push('the code is not on white');
              if (Math.abs(box(card).width - box(card).height) > 1 || box(card).width < 160) errors.push('the code is not a readable square');
              if (!picture.naturalWidth) errors.push('the code did not load');
            }
            const out = {
              errors, code: Boolean(card), countdown: (pane.querySelector('.phone-countdown') || {}).textContent || '',
              digits: (pane.querySelector('.phone-code') || {}).textContent || '',
              buttons: [...pane.querySelectorAll('#phoneLinkBox .btn')].map((b) => b.textContent),
              rows: pane.querySelectorAll('.phone-row').length, warn: pane.querySelectorAll('.set-row.warn').length,
              remove: [...pane.querySelectorAll('.phone-row .btn')].map((b) => b.textContent),
              tab: document.querySelector('#settingsTabs .active').textContent,
            };
            stopPhoneLink();
            $('settings').hidden = true;
            return out;
          })()`);
          assert.deepEqual(result.errors, [], `phones ${width}/${theme}/${phase}`);
          assert.equal(result.tab, 'Phones');
          assert.equal(result.code, phase === 'code', `${phase}: the code shows only until a phone scanned it`);
          assert.match(result.countdown, phase === 'code' ? /^This code works for 2:4\d more\.$/ : /^Answer within 2:4\d\.$/);
          assert.equal(result.digits, phase === 'claimed' ? '4827' : '');
          assert.deepEqual(result.buttons, phase === 'code' ? ['Cancel'] : ['Deny', 'Link this phone']);
          // One phone with its Remove button, two computers without; Auto-approve is said.
          assert.equal(result.rows, 3);
          assert.deepEqual(result.remove, ['Remove']);
          assert.equal(result.warn, 1);
          checks++;
        }
      }
    }
    // A window too small for the width chosen takes the sidebar down, not the conversation.
    win.setContentSize(940, 850);
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 100))');
    const squeezed = await win.webContents.executeJavaScript(`(() => { setSidebarWidth(480);
      return Math.round(document.querySelector('.sidebar').getBoundingClientRect().width); })()`);
    assert.equal(squeezed, 380, `a 940px window keeps a ${squeezed}px sidebar`);
    await win.webContents.executeJavaScript(`resetSidebarWidth(); quotaOpen = false; renderAccount();`);
    checks++;
    // Each session is one row, as in Claude Code: its name, then how long ago
    // it was used. The time gives way to the menu button on the row that is
    // pointed at, focused, open or selected; a long name is cut short before
    // it; renaming keeps the row's height.
    win.setContentSize(1320, 850);
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 100))');
    const measureRows = `(() => {
      const box = (n) => n.getBoundingClientRect();
      const shown = (n) => Boolean(n) && getComputedStyle(n).display !== 'none' && box(n).width > 0;
      const middle = (n) => (box(n).top + box(n).bottom) / 2;
      return [...document.querySelectorAll('#sessionList .session')].map((row) => {
        const title = row.querySelector('.session-title, .session-rename');
        const time = row.querySelector('.session-time');
        const more = row.querySelector('.session-more');
        const dot = row.querySelector('.dot.running');
        const side = row.querySelector('.session-side');
        return {
          id: row.dataset.id, height: Math.round(box(row).height),
          oneLine: title.getClientRects().length === 1 && box(title).height < 27,
          cut: title.scrollWidth > title.clientWidth,
          time: shown(time) ? time.textContent : null,
          more: shown(more),
          level: [time, more, dot].filter(shown).every((n) => Math.abs(middle(n) - middle(title)) < 3),
          fits: !side || (box(side).right <= box(row).right + 0.5 && box(side).left >= box(title).right - 0.5),
          dotFirst: !dot || !shown(time) || box(dot).right <= box(time).left,
          tooltip: row.title.split('\\n').length,
        };
      });
    })()`;
    for (const sidebar of [220, 272, 480]) {
      for (const theme of ['dark', 'light', 'hacker']) {
        const at = `${sidebar}/${theme}`;
        const rows = await win.webContents.executeJavaScript(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(theme)};
          setSidebarWidth(${sidebar});
          const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
          S.sessions = [
            { id: 'layout', title: 'Long agent task', executor: 'client', created_at: ago(5), last_used_at: ago(5),
              context: { tokens: 279100, limit: 800000 } },
            { id: 'long', title: 'A session with a title long enough to need cutting short in the widest sidebar there is',
              executor: 'client', created_at: ago(90), last_used_at: ago(90) },
            { id: 'busy', title: 'Running', executor: 'client', created_at: ago(3000), last_used_at: ago(3000) },
            { id: 'old', title: 'Old', executor: 'client', created_at: ago(60000), last_used_at: ago(60000) },
          ];
          S.running.clear();
          S.running.set('busy', { started: Date.now() });
          renderSidebar();
          return ${measureRows};
        })()`);
        assert.equal(rows.length, 4, at);
        for (const row of rows) {
          assert.ok(row.height >= 28 && row.height <= 32, `${at}: ${row.id} is one 30px row, not ${row.height}px`);
          assert.ok(row.oneLine && row.level && row.fits && row.dotFirst, `${at}: ${row.id} on one line ${JSON.stringify(row)}`);
          assert.equal(row.tooltip, 2, `${at}: ${row.id}'s tooltip has its name and exact time`);
        }
        const by = Object.fromEntries(rows.map((row) => [row.id, row]));
        assert.deepEqual([by.layout.time, by.layout.more], [null, true], `${at}: the selected row shows its menu button`);
        assert.deepEqual([by.long.time, by.long.more, by.long.cut], ['1h', false, true], `${at}: a long name is cut short before the time`);
        assert.deepEqual([by.busy.time, by.busy.more], ['2d', false], `${at}: a running row keeps its time after the dot`);
        assert.ok(by.old.time && !by.old.more, `${at}: an old row shows its date`);

        // Pointed at, focused, or with its menu open: the button replaces the time.
        const pointAt = await win.webContents.executeJavaScript(`(() => {
          const r = document.querySelector('#sessionList .session[data-id="old"]').getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);
        win.webContents.sendInputEvent({ type: 'mouseMove', x: pointAt.x, y: pointAt.y });
        await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const states = await win.webContents.executeJavaScript(`(() => {
          const measure = () => Object.fromEntries(${measureRows}.map((row) => [row.id, row]));
          const row = (id) => document.querySelector('#sessionList .session[data-id="' + id + '"]');
          const hovered = measure().old;
          row('long').classList.add('menu-open');
          const open = measure().long;
          row('long').classList.remove('menu-open');
          row('busy').focus();
          const focused = measure().busy;
          row('busy').blur();
          return { hovered, open, focused };
        })()`);
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 1000, y: 400 });
        for (const [state, row] of Object.entries(states)) {
          assert.deepEqual([row.time, row.more, row.height], [null, true, by[row.id].height], `${at}: ${state} row ${JSON.stringify(row)}`);
          assert.ok(row.level && row.fits, `${at}: the ${state} row's button stays on its line`);
        }

        // Renaming: the box takes the row's place at the row's height.
        const renaming = await win.webContents.executeJavaScript(`new Promise((resolve) => {
          startRename('long');
          requestAnimationFrame(() => {
            const row = ${measureRows}.find((r) => r.id === 'long');
            finishRename('long', '', false);
            resolve(row);
          });
        })`);
        assert.equal(renaming.height, by.long.height, `${at}: renaming keeps the row ${by.long.height}px high`);
        checks++;

        // The list is drawn again every minute and whenever a session moves:
        // not under a name being typed.
        const typed = await win.webContents.executeJavaScript(`new Promise((resolve) => {
          startRename('long');
          requestAnimationFrame(() => {
            const input = document.querySelector('.session-rename');
            input.value = 'typed so far';
            renderSidebar();
            const after = document.querySelector('.session-rename');
            const kept = { same: after === input, value: after && after.value };
            finishRename('long', '', false);
            resolve({ ...kept, closed: !document.querySelector('.session-rename') });
          });
        })`);
        assert.deepEqual(typed, { same: true, value: 'typed so far', closed: true }, `${at}: a redraw leaves a name being typed alone`);
        checks++;
      }
    }
    await win.webContents.executeJavaScript(`(() => {
      resetSidebarWidth();
      S.running.clear();
      S.sessions = [{ id: 'layout', title: 'Long agent task', executor: 'client', created_at: new Date().toISOString(),
        context: { tokens: 279100, limit: 800000 } }];
      renderSidebar();
    })()`);
    const replay = await win.webContents.executeJavaScript(`(() => {
      S.running.set('layout', { started: Date.now(), turnStart: 0 });
      S.transcripts.set('layout', []);
      const emit = (event, data = {}) => onRunEvent({ sessionId: 'layout', event, data });
      const call = { id: 'approval', name: 'run_command', executor: 'client', arguments: { command: 'build' } };
      emit('tool.call', call);
      updateTool('layout', call.id, { status: 'waiting', reason: 'Command approval' });
      emit('subagent.started', { agent_id: 'A', role: 'Worker' });
      emit('subagent.text', { agent_id: 'A', text: 'one copy' });
      for (let i = 0; i < 3; i++) {
        emit('client.reconnecting');
        emit('tool.call', call);
        emit('subagent.started', { agent_id: 'A', role: 'Worker' });
        emit('subagent.text', { agent_id: 'A', text: 'one copy' });
      }
      const tool = findTool('layout', call.id);
      return { status: tool.status, reason: tool.reason,
        text: agentsOf('layout').get('A').items.filter(i => i.type === 'assistant').map(i => i.text).join('') };
    })()`);
    assert.deepEqual(replay, { status: 'waiting', reason: 'Command approval', text: 'one copy' });
    win.setContentSize(1100, 850);
    await win.webContents.executeJavaScript(`document.querySelector('.app').classList.remove('with-panel'); $('agentsPanel').hidden = true;`);
    const shot = path.join(os.tmpdir(), 'codingfleet-hacker-layout-fixed.png');
    fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    console.log(`PASS ${checks} rendered layouts; screenshot: ${shot}`);
  } finally { win.destroy(); }
}).then(() => app.exit(0)).catch((err) => { console.error(err); app.exit(1); });
