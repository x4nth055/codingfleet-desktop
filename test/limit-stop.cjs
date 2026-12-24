'use strict';
// A message stopped at the 5-hour limit, and the setting that decides it, in
// the real window: the card's choices, the wait for the limit, a send again
// with the same text and files, and the order in Settings > Usage.
// Run with: npx electron test/limit-stop.cjs [--shots=<folder>]
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-limit-stop-')));
const shots = (process.argv.find((arg) => arg.startsWith('--shots=')) || '').slice(8);

const SETUP = `
  $('settings').hidden = true;
  S.settings.hasKey = true;
  S.sessions.push({ id: 's1', title: 'Cleanup', executor: 'client', created_at: new Date().toISOString(), last_used_at: new Date().toISOString() });
  S.init.state.sessions.s1 = { cwd: 'C:\\\\work' };
  S.transcripts.set('s1', []); S.loaded.add('s1');
  window.sent = { message: 'Clean the test data', model: 'auto', executor: 'client', files: ['f1'] };
  window.begin = () => {
    transcriptOf('s1').push({ type: 'user', text: sent.message, at: new Date().toISOString() });
    S.running.set('s1', { runId: null, started: Date.now(), turnStart: transcriptOf('s1').length, sent });
    renderMain();
  };
  window.refuse = (resetsIn) => {
    onRunEvent({ sessionId: 's1', event: 'client.error', data: { message: 'You reached the 5-hour limit. Nothing was spent.', status: 403, code: 'pool_cap',
      limit_stop: { resets_at: new Date(Date.now() + resetsIn).toISOString(), upgrade: true, options: [
        { use: 'quota', model: 'Sonnet', left: 412 }, { use: 'credits', model: 'Sonnet', left: 1240 }, { use: 'free', model: 'Ling' }] } } });
    onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} });
  };
  window.buttons = () => [...document.querySelectorAll('.limit-stop-actions button')];
  window.wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  window.steps = () => [...document.querySelectorAll('.limit-step')].map((row) => row.querySelector('.limit-step-n').textContent + ' ' + row.querySelector('.set-title').textContent);
  true;
`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1100, height: 900,
    webPreferences: { preload: path.join(__dirname, 'fixtures/limit-stop-preload.js'), backgroundThrottling: false },
  });
  const failures = [];
  let passed = 0;
  const same = (label, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) passed++;
    else failures.push(`${label}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
  };
  const errors = [];
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' && !/Content Security Policy/.test(event.message)) errors.push(event.message);
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => {
    if (!shots) return;
    await win.webContents.capturePage(); // a hidden window gives the frame before
    await js('wait(200)');
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js('new Promise((resolve) => setTimeout(resolve, 300))');
    await js(SETUP);
    await js(`loadCredits().then(() => selectSession('s1'))`);

    // ── The card, and one step for this message only ──
    await js('begin(); refuse(9e6); wait(100)');
    same('the choices the server gave, then the wait', (await js(`buttons().map((b) => b.firstChild.textContent)`)).slice(0, 3),
      ['Use weekly credits', 'Use permanent credits', 'Use a free model']);
    same('no error card', await js(`document.querySelectorAll('.error-card').length`), 0);
    await shot('stop');
    await js('buttons()[1].click(); wait(100)');
    same('the same message goes out again, with that step', await js(`cf.calls('startRun')`),
      [{ sessionId: 's1', message: 'Clean the test data', model: 'auto', executor: 'client', files: ['f1'], limitFallback: ['credits'] }]);
    same('one message, no card', await js(`[document.querySelectorAll('.msg.user').length, document.querySelectorAll('.limit-stop').length]`), [1, 0]);

    // ── The wait: cancelled, then over ──
    await js('refuse(9e6); buttons()[3].click(); wait(50)');
    same('it says when it goes out', await js(`/goes out at .* Keep the app open/.test(document.querySelector('.limit-stop-note').textContent)`), true);
    await shot('waiting');
    await js('buttons()[3].click(); wait(50)');
    same('cancelled', await js(`[limitWaits.size, limitTimer, Boolean(document.querySelector('.limit-stop-note'))]`), [0, 0, false]);
    await js(`buttons()[3].click(); limitWaits.get('s1').sendAt = Date.now() - 1; sendWaiting(); wait(100)`);
    same('at the time it goes out by the account\'s own order', await js(`cf.calls('startRun')[1].limitFallback === undefined && cf.calls('startRun').length`), 2);
    await js('refuse(9e6); wait(50)');
    same('stopped again, it goes on waiting', await js('limitWaits.size'), 1);

    // ── Sent again, and refused for another reason ──
    await js(`window.fail = (status, message, code) => {
      onRunEvent({ sessionId: 's1', event: 'client.error', data: { message, status, code } });
      onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} });
    }; true`);
    const again = `limitWaits.get('s1').sendAt = Date.now() - 1; sendWaiting();`;
    await js(`${again} fail(503, 'The server is busy.', 'overloaded'); wait(50)`);
    same('a busy server: it goes on waiting, with no error', await js(`[limitWaits.size, limitWaits.get('s1').sendAt > Date.now() + 200000, document.querySelectorAll('.error-card').length, document.querySelectorAll('.limit-stop').length]`), [1, true, 0, 1]);
    await js(`S.remoteBusy.add('s1'); limitWaits.get('s1').sendAt = Date.now() - 1; sendWaiting()`);
    same('it does not go out under a turn from elsewhere', await js(`S.running.has('s1')`), false);
    await js(`S.remoteBusy.delete('s1'); reloadTranscript('s1').then(() => wait(50))`);
    same('the transcript read again keeps the message and its card', await js(`[document.querySelectorAll('.msg.user').length, document.querySelectorAll('.limit-stop').length, limitWaits.size]`), [1, 1, 1]);
    await js(`${again} wait(80)`); // after a lost answer it asks the server first
    await js(`fail(403, 'This model is not on your plan.', 'model_not_allowed'); wait(50)`);
    same('refused for good: the reason, and the card without a wait', await js(`[limitWaits.size, document.querySelectorAll('.error-card').length, document.querySelectorAll('.limit-stop').length]`), [0, 1, 1]);
    await js('buttons()[0].click(); wait(80)');
    await js(`refuse(9e6); reloadTranscript('s1').then(() => wait(50))`);
    same('stopped once more, it is still that message', await js(`[...document.querySelectorAll('.msg.user')].map((node) => /Clean the test data/.test(node.textContent))`), [true]);

    // ── A send that fails puts the card back; a new message ends it ──
    await js(`cf.refuse('No connection.'); buttons()[2].click(); wait(100)`);
    same('the card is back', await js(`[document.querySelectorAll('.limit-stop').length, S.running.has('s1')]`), [1, false]);
    await js(`cf.refuse(null); dropLimitStops('s1')`);
    same('a new message ends the stopped one', await js(`[buttons().length, limitWaits.size, document.querySelector('.limit-stop-note').textContent]`),
      [0, 0, 'This message was not sent.']);

    // ── A run of another client, followed while a message waits ──
    const past = (...texts) => JSON.stringify(texts.flatMap((text) => [{ role: 'user', text }, { role: 'assistant', text: `Re: ${text}` }]));
    await js(`S.transcripts.set('s1', []); renderTranscript(); begin(); refuse(9e6); buttons()[3].click();
      cf.setHistory([...${past('Before')}, { role: 'user', text: 'From the phone' }]); startWatch('s1', 'r9'); wait(150)`);
    same('the waiting message stays, above the other one', await js(`[transcriptOf('s1').filter((i) => ['user', 'limit-stop'].includes(i.type)).map((i) => (i.type === 'user' ? i.text : 'card')), watchOf('s1').turnStart === transcriptOf('s1').length, limitWaits.size]`),
      [['Before', 'Clean the test data', 'card', 'From the phone'], true, 1]);
    await js(`dropWatch('s1'); S.watching.clear(); reloadTranscript('s1').then(() => wait(50))`);

    // ── Nothing goes out under a new message, or waits for a session not on screen ──
    const due = `limitWaits.get('s1').sendAt = Date.now() - 1;`;
    const starts = `cf.calls('startRun').length`;
    const before = await js(starts);
    await js(`S.sending = true; ${due} sendWaiting(); buttons()[0].click(); wait(50)`);
    same('not while a new message is on its way', await js(starts), before);
    await js(`S.sending = false; S.remoteBusy.add('s1'); window.cur = S.current; S.current = null; ${due} sendWaiting(); S.current = cur; wait(50)`);
    same('a session not on screen: the server decides', await js(starts), before + 1);

    // ── The answer to a send was lost ──
    await js(`S.remoteBusy.delete('s1'); cf.setHistory(${past('Before')}); fail(null, 'No connection.'); wait(50)`);
    await js(`cf.setOffline(true); ${due} sendWaiting(); wait(50)`);
    same('offline: it is not sent blind, and still waits', await js(`[${starts}, limitWaits.size]`), [before + 1, 1]);
    await js(`cf.setOffline(false); ${due} window.held = limitWaits.get('s1'); sendWaiting(); stopWaiting('s1'); wait(100)`);
    same('cancelled while it asks: it does not go out', await js(`[${starts}, document.querySelectorAll('.limit-stop').length]`), [before + 1, 1]);
    await js(`waitForLimit(held); ${due} sendWaiting(); wait(100)`);
    same('the server does not have it: it goes out', await js(`[${starts}, limitWaits.size]`), [before + 2, 0]);
    await js(`fail(null, 'No connection.'); cf.setHistory(${past('Before', 'Clean the test data')}); ${due} sendWaiting(); wait(100)`);
    same('the server has it: it is not sent again', await js(`[${starts}, limitWaits.size, document.querySelectorAll('.limit-stop').length, document.querySelectorAll('.msg.user').length]`), [before + 2, 0, 0, 2]);
    await js(`cf.setHistory([]); S.transcripts.set('s1', []); renderTranscript(); begin(); refuse(9e6); buttons()[3].click(); ${due} sendWaiting(); fail(null, 'No connection.');
      onRunEvent({ sessionId: 's1', event: 'client.recovering', data: { run_id: 'r5', started_at: new Date().toISOString() } }); wait(50)`);
    same('its run is picked up again: no card, no wait', await js(`[limitWaits.size, transcriptOf('s1').map((i) => i.type), S.running.get('s1').runId]`), [0, ['user'], 'r5']);
    await js(`onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} }); wait(50)`);

    // ── A session packed in memory and opened again: still the same message ──
    await js(`cf.setHistory([]); S.transcripts.set('s1', []); renderTranscript(); begin(); refuse(9e6);
      S.current = null; opened.length = 0; packSession('s1').then(() => { window.wasPacked = isPacked('s1'); return selectSession('s1'); }).then(() => wait(100))`);
    same('packed, then back with its card', await js(`[wasPacked, document.querySelectorAll('.limit-stop').length, stoppedIn('s1') === transcriptOf('s1')[1], stoppedIn('s1').prompt === transcriptOf('s1')[0]]`), [true, 1, true, true]);
    const packedFrom = await js(starts);
    await js(`buttons()[3].click(); ${due} sendWaiting(); wait(50)`);
    await js(`fail(null, 'No connection.'); cf.setHistory(${past('Clean the test data')}); ${due} sendWaiting(); wait(100)`);
    same('its answer was lost, and the server has it: not sent twice', await js(`[${starts}, limitWaits.size, document.querySelectorAll('.limit-stop').length]`), [packedFrom + 1, 0, 0]);

    // ── The app closed and opened again (the window loaded again, signed in) ──
    const kept = `Object.keys(JSON.parse(localStorage.getItem('cf.limitStops') || '{}'))`;
    const session = { id: 's1', title: 'Cleanup', executor: 'client', created_at: new Date().toISOString(), last_used_at: new Date().toISOString() };
    const restart = async (options = {}) => {
      await js(`sessionStorage.setItem('restart', ${JSON.stringify(JSON.stringify({ sessions: [session], ...options }))}); true`);
      const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await loaded;
      await js('new Promise((resolve) => setTimeout(resolve, 400))');
      await js(SETUP.replace(/S\.sessions\.push[^\n]*\n[^\n]*\n[^\n]*\n/, ''));
    };
    const fresh = `cf.setHistory([]); S.transcripts.set('s1', []); renderTranscript(); begin(); refuse(9e6);`;
    const open = `selectSession('s1').then(() => wait(100))`;
    const shown = `[...document.querySelectorAll('.msg.user')].map((node) => /Clean the test data/.test(node.textContent)).concat(document.querySelectorAll('.limit-stop').length)`;

    await js(`${fresh} true`);
    await restart();
    await js(open);
    same('a stopped message is there after a restart, and does not wait', await js(`[${shown}, limitWaits.size, ${starts}]`), [[true, 1], 0, 0]);
    await js('buttons()[3].click(); wait(50)');
    await restart({ history: [{ role: 'user', text: 'Before' }, { role: 'assistant', text: 'Re: Before' }] });
    same('a waiting one still waits', await js(`[limitWaits.size, Boolean(limitTimer), ${starts}]`), [1, true, 0]);
    await js(open);
    same('under the history, and it says so', await js(`[${shown}, /goes out at/.test(document.querySelector('.limit-stop-note').textContent)]`), [[false, true, 1], true]);

    await js(`${due} storeLimitStops()`);
    await restart();
    await js('sendWaiting(); wait(150)');
    same('due while the app was closed: it goes out, in a session not opened', await js(`cf.calls('startRun')`),
      [{ sessionId: 's1', message: 'Clean the test data', model: 'auto', executor: 'client', files: ['f1'] }]);
    same('kept until its run starts', await js(kept), ['s1']);
    const answered = [{ role: 'user', text: 'Clean the test data' }, { role: 'assistant', text: 'Done.' }];
    await restart({ history: answered });
    await js('sendWaiting(); wait(150)');
    same('closed before the answer, and the server has it: not sent again', await js(`[${starts}, limitWaits.size, ${kept}]`), [0, 0, []]);

    await js(`${open}.then(() => { ${fresh} buttons()[3].click(); ${due} sendWaiting(); })`);
    await restart();
    await js(`${due} sendWaiting(); wait(150)`);
    same('closed before the answer, and the server does not have it: it goes out', await js(starts), 1);
    await js(`onRunEvent({ sessionId: 's1', event: 'run.started', data: { run_id: 'r7' } }); true`);
    same('its run started: nothing is kept', await js(kept), []);
    await js(`onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} }); true`);

    await js(`${open}.then(() => { ${fresh} buttons()[3].click(); ${due} storeLimitStops(); })`);
    await restart({ staged: true });
    await js('sendWaiting(); wait(100)');
    same('a staged development start sends nothing, and keeps it', await js(`[${starts}, limitWaits.size, ${kept}]`), [0, 0, ['s1']]);
    await restart({ gone: true });
    await js('sendWaiting(); wait(150)');
    same('its session was deleted: forgotten', await js(`[${starts}, limitWaits.size, ${kept}]`), [0, 0, []]);
    await restart();
    await js(`${open}.then(() => { ${fresh} buttons()[3].click(); resetAccountView(); })`);
    same('another account: nothing is kept', await js(`[limitWaits.size, ${kept}]`), [0, []]);
    await restart();
    await js(`${open}.then(() => loadCredits())`);

    // ── Settings > Usage ──
    await js('openUsage(); wait(300)');
    same('the default order', await js('steps()'), ['1 Weekly credits', '2 Permanent credits', '3 Free models', '4 Stop and ask me']);
    await shot('ladder');
    await js(`document.querySelector('[data-step="credits"] input').click(); wait(50)`);
    await js(`document.querySelector('[data-step="free"] .limit-move.up').click(); wait(50)`);
    same('credits off, free first', await js('steps()'), ['1 Free models', '2 Weekly credits', '– Permanent credits', '3 Stop and ask me']);
    same('each change is saved', await js(`cf.calls('updateSettings').map((c) => c.preferences.limit_fallback)`), [['quota', 'free'], ['free', 'quota']]);
    same('the keyboard stays on the row', await js(`document.activeElement.closest('.limit-step').dataset.step`), 'free');
    await shot('ladder-changed');
    await js(`cf.refuse('Not saved.'); document.querySelector('[data-step="quota"] input').click(); wait(100)`);
    same('a refused change goes back', await js('steps()'), ['1 Free models', '2 Weekly credits', '– Permanent credits', '3 Stop and ask me']);
    same('and says why', await js(`document.querySelector('#usagePane .pane-status').textContent`), 'Not saved.');
    await js(`cf.refuse(null); cf.setOrder(['credits']); showSettingsTab('usage'); wait(100)`);
    same('a change made on the web is read when the tab opens', await js(`[steps()[0], document.querySelector('#usagePane .pane-status').textContent]`), ['1 Permanent credits', '']);
    await js(`cf.setOrder(null); showSettingsTab('usage'); wait(100)`);
    same('null: no setting', await js(`document.querySelectorAll('.limit-step').length`), 0);
    await js(`S.credits.standard_window = null; renderUsagePane(); true`);
    same('no setting on a plan without the limit', await js(`document.querySelectorAll('.limit-ladder, #usageWindow').length`), 0);
    same('no errors in the window', errors, []);
  } catch (err) {
    failures.push(err.stack || String(err));
  }
  if (failures.length) {
    console.error(`FAILED (${passed} passed):\n - ${failures.join('\n - ')}\nwindow errors: ${errors.join(' | ')}`);
    app.exit(1);
  } else {
    console.log(`PASS limit stop: ${passed} checks`);
    app.exit(0);
  }
});
