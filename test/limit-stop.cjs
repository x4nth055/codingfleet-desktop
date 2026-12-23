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
    await js(`${again} fail(403, 'This model is not on your plan.', 'model_not_allowed'); wait(50)`);
    same('refused for good: the reason, and the card without a wait', await js(`[limitWaits.size, document.querySelectorAll('.error-card').length, document.querySelectorAll('.limit-stop').length]`), [0, 1, 1]);
    await js(`buttons()[0].click(); refuse(9e6); reloadTranscript('s1').then(() => wait(50))`);
    same('stopped once more, it is still that message', await js(`[...document.querySelectorAll('.msg.user')].map((node) => /Clean the test data/.test(node.textContent))`), [true]);

    // ── A send that fails puts the card back; a new message ends it ──
    await js(`cf.refuse('No connection.'); buttons()[2].click(); wait(100)`);
    same('the card is back', await js(`[document.querySelectorAll('.limit-stop').length, S.running.has('s1')]`), [1, false]);
    await js(`cf.refuse(null); dropLimitStops('s1')`);
    same('a new message ends the stopped one', await js(`[buttons().length, limitWaits.size, document.querySelector('.limit-stop-note').textContent]`),
      [0, 0, 'This message was not sent.']);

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
    await js(`cf.refuse(null); wait(50)`);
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
