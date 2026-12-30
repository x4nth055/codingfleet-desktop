'use strict';
/* global cf, marked, DOMPurify, hljs */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. Wiring events, updates, crash reports, and starting the app. Loaded last.

// ── Wiring ─────────────────────────────────────────────────────────────────
function wire() {
  $('brandLogo').innerHTML = LOGO;
  $('plusIcon').innerHTML = ICON.plus;
  $('searchIcon').innerHTML = ICON.search;
  $('settingsClose').innerHTML = ICON.x;
  $('newSession').addEventListener('click', newSession);
  // First: the @ list answers Enter before the composer sends.
  wireMention();
  wireSessionSearch();
  wireSidebarResize();
  wireSidebarToggle();
  wireKeys();
  wireFind();
  wireTerminal();
  wireBrowser();
  wireFiles();

  const prompt = $('prompt');
  prompt.addEventListener('input', () => {
    rememberDraft();
    autosize();
    updateSendButton();
  });
  prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });
  $('send').addEventListener('click', () => ($('send').classList.contains('stop') ? stopRun() : sendMessage()));
  $('folderButton').addEventListener('click', () => ($('folderMenu').hidden ? openFolderMenu() : closeMenus()));
  $('changesPill').addEventListener('click', () => ($('changesMenu').hidden ? openChangesMenu() : closeMenus()));
  $('githubPill').addEventListener('click', () => ($('githubMenu').hidden ? openGithubMenu() : closeMenus()));
  $('attachButton').addEventListener('click', () => ($('attachMenu').hidden ? openAttachMenu() : closeMenus()));
  $('dropIcon').innerHTML = ICON.upload;
  wireDrop();
  $('scrollDown').innerHTML = ICON.caret;
  $('scrollDown').addEventListener('click', scrollToBottom);
  $('transcript').addEventListener('scroll', onTranscriptScroll);
  $('browserSignIn').addEventListener('click', signInWithBrowser);
  $('browserSignInCancel').addEventListener('click', cancelBrowserSignIn);
  $('modelButton').addEventListener('click', () => ($('modelMenu').hidden ? openModelMenu() : closeMenus()));
  $('permButton').addEventListener('click', () => ($('permMenu').hidden ? openPermMenu() : closeMenus()));
  $('effortButton').addEventListener('click', () => ($('effortMenu').hidden ? openEffortMenu() : closeMenus()));
  $('modelSearch').addEventListener('input', (event) => renderModelList(event.target.value));
  $('modelSearch').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = $('modelList').querySelector('.menu-item');
      if (first) first.click();
    }
  });

  $('settingsClose').addEventListener('click', closeSettings);
  for (const button of document.querySelectorAll('#settingsTabs [data-tab]')) {
    button.prepend(icon(button.dataset.icon));
    button.addEventListener('click', () => showSettingsTab(button.dataset.tab));
  }
  wirePrefsMenu();
  $('settingsCancel').addEventListener('click', closeSettings);
  $('settingsSave').addEventListener('click', saveSettings);
  $('keyShow').addEventListener('click', () => {
    const input = $('keyInput');
    input.type = input.type === 'password' ? 'text' : 'password';
    $('keyShow').textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
  $('keyInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveSettings();
  });
  $('settings').addEventListener('mousedown', (event) => {
    if (event.target === $('settings')) closeSettings();
  });

  document.addEventListener('mousedown', (event) => {
    if (!event.target.closest('.menu, .session-more, .group-sort, .pref-toggle, #modelButton, #effortButton, #permButton, #attachButton, #folderButton, #changesPill, #githubPill, .term-shell-toggle')) closeMenus();
  });
  document.addEventListener('click', (event) => {
    const img = event.target.closest('.markdown img, .tool-image');
    if (!img || img.classList.contains('broken')) return;
    openViewer({
      src: img.currentSrc || img.src,
      name: img.dataset.localPath || img.alt,
      full: img.dataset.local ? fullLocalImage(img) : null,
      file: img.dataset.local ? fileTargetOf(img) : null,
    });
  });
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      newSession();
    }
    // The shortcut every screenshot tool has: drag a region into the message.
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      takeScreenshot('region');
    }
    if (event.ctrlKey && event.key === ',') {
      event.preventDefault();
      openSettings(false);
    }
    if (event.key === 'Escape' && document.getElementById('viewer')) {
      closeViewer();
      return;
    }
    if (event.key === 'Escape') {
      if (S.panel.open && $('settings').hidden && document.activeElement !== $('prompt')) closePanel();
      closeMenus();
      if (!$('settings').hidden) closeSettings();
    }
  });
  // Links open in the browser (the main process refuses anything else), and
  // a link to a file on this computer opens the file (12-files.js).
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (/^https?:/i.test(link.href)) window.open(link.href);
    else onFileLinkClick(link, event);
  });

  cf.onRunEvent(onRunEvent);
  if (typeof cf.onWatchEvent === 'function') cf.onWatchEvent(onWatchEvent);
  if (typeof cf.onBackground === 'function') cf.onBackground(onBackgroundChanged);
  if (typeof cf.onUpdate === 'function') cf.onUpdate(onUpdateStatus);
  if (typeof cf.onGitChanged === 'function') cf.onGitChanged(onGitChanged);
  // A message a linked phone sent for this computer (12-phones.js).
  if (typeof cf.onPhoneRun === 'function') cf.onPhoneRun(runFromPhone);
  cf.onOpenSession((sessionId) => {
    if (S.sessions.some((s) => s.id === sessionId)) selectSession(sessionId);
  });
  // The app started again with a folder: a new session there, nothing sent.
  if (typeof cf.onOpenFolder === 'function') {
    cf.onOpenFolder((dir) => {
      if (!dir || !S.settings.hasKey) return;
      newSessionIn(dir);
      flashHint(`New session in ${baseName(dir)}.`);
    });
  }
  $('micButton').addEventListener('click', toggleVoice);
  renderMic();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && voice.state === 'recording') stopVoice(true);
  });
  document.addEventListener('click', (event) => {
    if (quotaOpen && !event.target.closest('.quota')) {
      quotaOpen = false;
      const open = document.querySelector('.quota.open');
      if (open) open.classList.remove('open');
    }
  });
  window.addEventListener('focus', () => scheduleLiveRefresh());
  // A window made smaller than the chosen panel width takes the panel back down.
  window.addEventListener('resize', () => { if (panelWidth != null) applyPanelWidth(panelWidth); });
  // Back online: fill in what a start without a connection could not load.
  window.addEventListener('online', () => {
    if (!S.settings.hasKey) return;
    if (S.current && loadFailures.has(S.current)) retryNow(S.current);
    if (!S.account) loadAccountSettings();
    ensureModels();
    loadCredits({ quiet: true });
    loadSessions({ quiet: true });
    if (sbx.specsError) loadSpecs(true);
    call(cf.recoverRuns).catch(() => {});
  });
  scheduleLiveRefresh();
  setInterval(() => { if (S.settings.hasKey) loadCredits({ quiet: true }); }, CREDITS_REFRESH_MS);
  window.addEventListener('focus', () => {
    if (S.settings.hasKey && Date.now() - creditsLoadedAt > 10_000) loadCredits({ quiet: true });
    // A sleeping preview may have started in another browser meanwhile (08-composer.js).
    if (S.settings.hasKey) askPreview(S.current);
  });
  setInterval(renderSidebar, 60_000); // keeps the "5m" labels honest
  setInterval(tickLoadRetry, 1000);
}

// Errors in this window go to the app's log, where a crash report can show them.
window.addEventListener('error', (event) => {
  if (typeof cf.logError === 'function') {
    cf.logError(event.error && event.error.stack ? event.error.stack : `${event.message} (${event.filename}:${event.lineno})`);
  }
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (typeof cf.logError === 'function') cf.logError(`unhandled rejection: ${(reason && reason.stack) || reason}`);
});

// ── Updates ────────────────────────────────────────────────────────────────
// Downloaded in the background by the main process (updater.js); installed
// only when the user restarts, from this banner or from Preferences.
let updateState = null;
let updateOffered = null;

function updateText(status) {
  if (!status) return '';
  switch (status.state) {
    case 'checking': return 'Checking for updates…';
    case 'current': return 'You have the latest version.';
    case 'available': return status.manual
      ? `Version ${status.version} is out. This Mac app cannot update itself: download it.`
      : `Version ${status.version} is available.`;
    case 'off': return 'Automatic updates are off.';
    case 'downloading': return `Downloading ${status.version || 'the update'}… ${status.percent || 0}%`;
    case 'ready': return `Version ${status.version} is ready. Restart to update.`;
    case 'unavailable': return `This copy does not update itself (${status.reason}).`;
    case 'error': return 'Could not check for updates just now.';
    default: return '';
  }
}

function onUpdateStatus(status) {
  updateState = status;
  // A Mac app without a Developer ID signature cannot install an update itself, so it points to the download.
  if (status.state === 'available' && status.manual && updateOffered !== status.version) {
    updateOffered = status.version;
    showBanner(`CodingFleet ${status.version} is out.`, [
      { label: 'Download', run: () => call(cf.downloadUpdate).catch((err) => showBanner(err.message)) },
    ], { label: 'Later' });
  }
  if (status.state === 'ready' && updateOffered !== status.version) {
    updateOffered = status.version;
    const busy = S.running.size ? ' A run in progress picks up again after the restart.' : '';
    showBanner(`CodingFleet ${status.version} is ready.${busy}`, [
      { label: 'Restart now', run: () => call(cf.installUpdate).catch((err) => showBanner(err.message)) },
    ], { label: 'Later' });
  }
  const line = document.getElementById('updateLine');
  if (line) renderUpdateRow(line.closest('.set-row'));
}

function renderUpdateRow(row) {
  if (!row) return;
  const status = updateState || {};
  const text = row.querySelector('.set-desc');
  text.textContent = `You have CodingFleet ${S.init.version || status.current || ''}. ${updateText(status)}`.trim();
  const button = row.querySelector('button');
  button.disabled = status.state === 'checking' || status.state === 'downloading' || status.state === 'unavailable';
  if (status.state === 'ready') {
    button.textContent = 'Restart to update';
    button.onclick = () => call(cf.installUpdate).catch((err) => showBanner(err.message));
  } else if (status.state === 'available') {
    button.textContent = 'Download';
    button.onclick = () => call(cf.downloadUpdate).then(onUpdateStatus);
  } else {
    button.textContent = 'Check now';
    button.onclick = () => call(cf.checkForUpdate).then(onUpdateStatus);
  }
}

// Said once: the app keeps itself up to date unless told not to, and the way
// out is one click from here. Until one of the two buttons is pressed nothing
// is saved, so a notice another banner replaced comes back at the next start.
async function tellAboutUpdates() {
  if (S.init.state.autoUpdate !== undefined || typeof cf.updateStatus !== 'function') return;
  let status = null;
  try { status = await call(cf.updateStatus); } catch { return; }
  if (!status || status.state === 'unavailable') return;
  const answer = (on) => {
    S.init.state.autoUpdate = on;
    cf.setState({ autoUpdate: on });
    hideBanner();
  };
  // A Mac app without a Developer ID signature only finds out; it cannot install.
  const what = status.manual
    ? 'tells you when one is out'
    : 'downloads them to install when you restart';
  showBanner(`CodingFleet keeps itself up to date: it asks GitHub for new versions every few hours and ${what}. `
    + 'You can change this in Preferences.', [
    { label: 'Turn off', run: () => answer(false) },
  ], { label: 'OK', run: () => answer(true) });
}

// The app stopped unexpectedly since the window last loaded. Nothing is sent
// unless the user says so; the banner says what a report holds.
function offerCrashReport(crash) {
  if (!crash || typeof cf.sendCrashReport !== 'function') return;
  const when = crash.at ? ` (${fmtStamp(crash.at)})` : '';
  const what = crash.kind === 'renderer' ? 'The window stopped unexpectedly'
    : crash.kind === 'unresponsive' ? 'The window froze' : 'CodingFleet stopped unexpectedly';
  showBanner(`${what}${when}. Send a crash report? It holds the error and the app's recent log — `
    + 'never your messages, files or key.', [
    { label: 'Send report', run: async () => {
      // The button goes at once: a second click would send a second report.
      showBanner('Sending the report…');
      try {
        await call(cf.sendCrashReport);
        showBanner('Thank you. The report was sent.');
      } catch (err) {
        showBanner(`The report could not be sent: ${err.message}`);
      }
    } },
    { label: 'Open logs', run: () => call(cf.openLogs).catch((err) => showBanner(err.message)) },
  ], { label: 'Do not send', run: () => cf.dismissCrash() });
}

async function boot() {
  S.init = await call(cf.init);
  document.body.classList.add(`platform-${S.init.platform}`);
  S.settings = S.init.settings;
  S.model = newSessionModel();
  S.permission = S.init.state.permissionMode || 'auto';
  S.draftCwd = S.init.state.lastCwd || null;
  wire();
  restoreDraft();
  restorePanelWidth();
  renderAccount();
  renderPoolCap();
  renderMain();
  if (!S.settings.hasKey) {
    renderSidebar();
    openSettings(true);
    return;
  }
  await loadAll();
  // A staged development start (--shot…) sends nothing by itself.
  if (!S.init.staged) resumeLimitWaits();
  // What to open: a session asked for, a folder named on the command line,
  // or else the session that was open when the app last closed.
  const restore = S.init.restoreSession;
  if (S.init.openSession) await selectSession(S.init.openSession);
  else if (S.init.openFolder) newSessionIn(S.init.openFolder);
  else if (restore && S.sessions.some((s) => s.id === restore)) await selectSession(restore);
  // Shown once the session is open: opening one clears the banner they sit in.
  // A crash report outranks the update notice; the notice waits a start.
  if (S.init.crash) offerCrashReport(S.init.crash);
  else tellAboutUpdates();
  await call(cf.recoverRuns);
  if (S.init.shotScroll === 'top') {
    $('transcript').scrollTop = 0;
    onTranscriptScroll();
  }
  if (S.init.shotModel) {
    S.model = S.init.shotModel; // for this window only; not saved
    renderComposer();
  }
  if (S.init.shotMenu === 'folder') openFolderMenu();
  if (S.init.shotMenu === 'changes') {
    // The pill is drawn by a lookup that has to come back first.
    setTimeout(() => openChangesMenu(), 1500);
    setTimeout(() => { const row = document.querySelector('#changesList .file-row'); if (row) row.click(); }, 2500);
  }
  if (S.init.shotMenu === 'github') setTimeout(() => openGithubMenu(), 2500);
  if (S.init.shotMenu === 'attach') openAttachMenu();
  if (S.init.shotMenu === 'shot') {
    openAttachMenu();
    openScreenshotMenu();
  }
  // Development: start a real session from the composer, as a user would.
  if (S.init.shotCwd) {
    S.draftCwd = S.init.shotCwd;
    renderMain();
  }
  if (typeof S.init.shotAttach === 'string') await attachPaths(S.init.shotAttach.split('|').filter(Boolean));
  if (S.init.shotMenu === 'agents' && S.current) {
    const first = [...agentsOf(S.current).keys()][0];
    if (first) openPanel(first);
  }
  if (S.init.shotMenu === 'quota') {
    quotaOpen = true;
    renderAccount();
  }
  if (S.init.shotMenu === 'poolcap') {
    renderPoolCap(CF_POOL_CAP.capFromNotice({
      code: 'pool_cap',
      upgrade: S.init.shotPoolCap !== 'top',
      resets_at: new Date(Date.now() + 150 * 60000).toISOString(),
      uses: 'quota',
      message: "You reached your Unlimited plan's 5-hour limit on unlimited models, so Claude Haiku 5.5 High "
        + 'continues with your weekly credits.',
    }));
  }
  if (S.init.shotMenu === 'trialcap' || S.init.shotMenu === 'trialcap-confirm') {
    const sample = {
      reached: true, cap_usd: 7, spent_usd: 7.04, plan: 'Unlimited: Monthly', subscription_id: 'sub_sample',
      trial_ends_at: new Date(Date.now() + 5 * 86400000).toISOString(),
      card: { brand: 'visa', last4: '4242' }, can_start_now: true, message: '',
    };
    if (S.init.shotMenu === 'trialcap-confirm') {
      // No server call from a screenshot: a sample price, and no charge.
      trialCapAction = async (method) => {
        if (method !== 'GET') throw new Error('Not charged: this is a preview.');
        return { amount: '$25.00', card: sample.card,
          renews_at: new Date(Date.now() + 30 * 86400000).toISOString() };
      };
    }
    noteTrialCap({ trial_cap: sample });
    if (S.init.shotMenu === 'trialcap-confirm') confirmTrialStart(trialCap);
  }
  if (S.init.shotMenu === 'shortcuts') openShortcuts();
  if (S.init.shotMenu === 'find' && S.current) {
    setTimeout(() => {
      openFind();
      $('findInput').value = 'the';
      FIND.query = 'the';
      runFind();
    }, 1500);
  }
  if (S.init.shotMenu === 'mention') {
    // After --shot-cwd, below, has picked the folder.
    setTimeout(() => {
      $('prompt').value = 'Explain @rend';
      $('prompt').focus();
      $('prompt').setSelectionRange(13, 13);
      updateMention();
    }, 300);
  }
  if (S.init.shotMenu === 'search') {
    $('sessionSearch').value = 'fix';
    sessionQuery = 'fix';
    renderSidebar();
  }
  if (S.init.shotMenu === 'models') openModelMenu();
  if (S.init.shotMenu === 'effort') openEffortMenu();
  if (S.init.shotMenu === 'permissions') openPermMenu();
  if (S.init.shotMenu === 'settings') openSettings(false);
  if (S.init.shotMenu === 'terminal' || S.init.shotMenu === 'terminal-right') {
    TERM.position = S.init.shotMenu === 'terminal-right' ? 'right' : 'bottom';
    openTerminalPanel();
  }
  if (['privacy', 'preferences', 'mcp', 'phones', 'usage'].includes(S.init.shotMenu)) openSettings(false, S.init.shotMenu);
  if (S.init.shotMenu === 'poolwarn' && !S.current && S.sessions.length) await selectSession(S.sessions[0].id);
  if (S.init.shotMenu === 'poolwarn' && S.current) {
    // The notice a run on an Unlimited model ends with from 80% of the 5-hour limit.
    const notice = { code: 'pool_warn', upgrade: true,
      message: '84% of your 5-hour standard limit is used.' };
    setTimeout(() => {
      addItem(S.current, { type: 'notice', text: notice.message, link: CF_USAGE_WINDOW.usageLink(notice) });
      $('transcript').scrollTop = $('transcript').scrollHeight;
    }, 1200);
  }
  if (['limitstop', 'limitstop-wait'].includes(S.init.shotMenu) && !S.current && S.sessions.length) await selectSession(S.sessions[0].id);
  if (['limitstop', 'limitstop-wait'].includes(S.init.shotMenu) && S.current) {
    // Sample data, and no run: the refusal of a run past the 5-hour limit.
    setTimeout(() => {
      const item = {
        type: 'limit-stop', sessionId: S.current, sent: { message: '', files: [] },
        text: "You reached your Unlimited plan's 5-hour limit on unlimited models, so this message is on hold, as you chose "
          + 'in Settings. Nothing was spent. Unlimited models are back in about 2.5 hours.',
        ...CF_LIMIT.stopView({
          resets_at: new Date(Date.now() + 150 * 60000).toISOString(),
          options: [{ use: 'quota', left: 412, model: 'Claude Sonnet 5.6' }, { use: 'credits', left: 1240, model: 'Claude Sonnet 5.6' },
            { use: 'free', model: 'a free model' }],
        }),
      };
      addItem(S.current, item);
      if (S.init.shotMenu === 'limitstop-wait') waitForLimit(item);
      $('transcript').scrollTop = $('transcript').scrollHeight;
    }, 1200);
  }
  if (S.init.shotMenu === 'copy') {
    setTimeout(() => { const button = document.querySelector('.code-copy'); if (button) button.click(); }, 2500);
  }
  if (S.init.shotMenu === 'prefmodel') {
    prefsTab = 'sessions';
    openSettings(false, 'preferences');
    setTimeout(() => { const toggle = document.querySelector('.pref-toggle'); if (toggle) toggle.click(); }, 1500);
  }
  if (S.init.shotMenu === 'delete' && currentSession()) confirmDelete(currentSession());
  if (S.init.shotMenu === 'rename' && S.current) startRename(S.current);
  if (S.init.shotMenu === 'session' && S.sessions.length) {
    const more = document.querySelector('.session.selected .session-more') || document.querySelector('.session-more');
    if (more) more.click();
  }
  if (S.init.shotMenu === 'viewer') {
    setTimeout(() => { const card = document.querySelector('.msg-image'); if (card) card.click(); }, 1500);
  }
  if (S.init.shotPrompt) {
    $('prompt').value = S.init.shotPrompt;
    autosize();
    updateSendButton();
    sendMessage();
  }
  $('prompt').focus();
}

boot().catch((err) => {
  document.body.textContent = `CodingFleet could not start: ${err.message}`;
});
