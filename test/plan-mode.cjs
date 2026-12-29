'use strict';
// Plan mode in the real window: the switch, the model each mode keeps, the
// message that goes out, and the button that carries the plan out.
// Run with: npx electron test/plan-mode.cjs [--shots=<folder>]
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withPlan, BUILD } = require('../src/core/plan-mode');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-plan-mode-')));
const shots = (process.argv.find((arg) => arg.startsWith('--shots=')) || '').slice(8);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1100, height: 760,
    webPreferences: { preload: path.join(__dirname, 'fixtures/plan-mode-preload.js'), backgroundThrottling: false },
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
  // The switch, the model on screen, and the bar's button when it shows.
  const view = () => js(`[$('permButton').textContent, S.model, $('planBar').hidden ? null : $('planBuild').textContent]`);
  const answer = (text) => js(`
    onRunEvent({ sessionId: 's1', event: 'run.started', data: { run_id: 'r' } });
    onRunEvent({ sessionId: 's1', event: 'text.delta', data: { text: ${JSON.stringify(text)} } });
    onRunEvent({ sessionId: 's1', event: 'run.ended', data: { reason: 'completed' } });
    onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} }); wait(50)`);
  const send = (text) => js(`$('prompt').value = ${JSON.stringify(text)}; sendMessage().then(() => wait(50))`);
  const altP = `document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', altKey: true, bubbles: true }))`;

  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js(`window.wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); wait(400)`);
    same('off at first', await view(), ['Auto-approve', 'cheap', null]);

    // ── A new session ──
    await js(`window.list = S.models; S.models = []; S.init.state.planModel = 'strong'; setPlan(true); true`);
    same('before the models are loaded, the kept one is still used', await js('S.model'), 'strong');
    await js(`setPlan(false); S.models = list; S.init.state.planModel = 'gone'; setPlan(true); true`);
    same('one no longer offered is not', await js('S.model'), 'cheap');
    await js(`setPlan(false); S.init.state.planModel = null; true`);
    await js(`$('permButton').click(); $('permList').querySelector('[data-mode=plan]').click(); true`);
    same('no model picked for planning yet: it stays', await view(), ['Plan', 'cheap', null]);
    await js(`chooseModel('strong'); applySessionModel(); applyDefaultModel(); true`);
    same('the planning model is remembered, and a refresh keeps it', [await view(), await js(`cf.calls('setState').at(-1)`)],
      [['Plan', 'strong', null], { planModel: 'strong' }]);
    await js(`${altP}; true`);
    same('off by key: back to the other model', await view(), ['Auto-approve', 'cheap', null]);
    await js(`${altP}; true`);
    same('on again: the planning model comes back', await view(), ['Plan', 'strong', null]);
    await send('Add a cache');
    same('the note goes with the message, and the run is a planning one', await js(`cf.calls('startRun')`),
      [{ sessionId: 's1', message: withPlan('Add a cache'), model: 'strong', executor: 'client', files: [], plan: true }]);
    same('the choice is now the session\'s own', await js(`[cf.calls('setSessionPlan'), S.draftPlan]`),
      [[{ sessionId: 's1', plan: true, model: 'strong', buildModel: 'cheap' }], false]);
    same('the bubble shows the words only, and says Plan', await js(`[document.querySelector('.msg.user .bubble').textContent, /· Plan$/.test(document.querySelector('.msg.user .user-wrap').firstChild.textContent)]`), ['Add a cache', true]);
    same('nothing to build while it works', await view(), ['Plan', 'strong', null]);

    // ── The plan ──
    await answer('1. Add `cache.js`.\n2. Use it in `api.js`.');
    same('the plan can be built, with the other model', await view(), ['Plan', 'strong', 'Build with Cheap']);
    await shot('plan-ready');
    await js(`local('s1').buildModel = 'ember-high'; renderComposer(); true`);
    same('the button says which effort', (await view())[2], 'Build with Ember High');
    await js(`local('s1').buildModel = 'cheap'; renderComposer(); true`);
    await send('Use Redis');
    same('a reply changes the plan: still planning', await js(`[cf.calls('startRun')[1].plan, cf.calls('startRun')[1].model]`), [true, 'strong']);
    await js(`onRunEvent({ sessionId: 's1', event: 'run.started', data: { run_id: 'r' } });
      onRunEvent({ sessionId: 's1', event: 'text.delta', data: { text: 'Half' } });
      onRunEvent({ sessionId: 's1', event: 'run.ended', data: { reason: 'cancelled' } });
      onRunEvent({ sessionId: 's1', event: 'client.finished', data: {} }); wait(50)`);
    same('a plan that was stopped is not offered', await view(), ['Plan', 'strong', null]);

    // ── Read again from the server, as after a restart ──
    await js(`cf.setHistory([{ role: 'user', text: ${JSON.stringify(withPlan('Use Redis'))} }, { role: 'assistant', text: 'The plan.' }]);
      ownTurns.clear(); reloadTranscript('s1').then(() => { renderComposer(); return wait(50); })`);
    same('the note is taken off, and the plan is offered', await js(`[document.querySelector('.msg.user .bubble').textContent, $('planBuild') && $('planBuild').textContent]`), ['Use Redis', 'Build with Cheap']);

    // ── Build, with something typed ──
    await js(`$('prompt').value = 'Skip the docs.'; $('planBuild').click(); wait(100)`);
    same('building is an ordinary run on the other model', await js(`cf.calls('startRun')[2]`),
      { sessionId: 's1', message: `${BUILD}\n\nSkip the docs.`, model: 'cheap', executor: 'client', files: [] });
    same('plan mode is off, for the session too', [await view(), await js(`[cf.calls('setSessionPlan').at(-1).plan, 'plan' in local('s1'), 'buildModel' in local('s1')]`)],
      [['Auto-approve', 'cheap', null], [false, false, false]]);
    await answer('Done.');
    same('nothing left to build', await view(), ['Auto-approve', 'cheap', null]);

    // ── The picker ──
    const picker = `($('permButton').click(), [...$('permList').children].map((row) => row.dataset.mode + (row.classList.contains('selected') ? '*' : '')))`;
    const pick = (mode) => js(`$('permList').querySelector('[data-mode=${mode}]').click(); [$('permMenu').hidden, S.permission, planOf()]`);
    same('one picker, with Plan in it', await js(picker), ['ask', 'auto*', 'plan']);
    await shot('picker');
    same('Plan keeps the approval choice under it', await pick('plan'), [true, 'auto', true]);
    same('and is the one marked', await js(picker), ['ask', 'auto', 'plan*']);
    await shot('picker-plan');
    same('another mode ends it', await pick('ask'), [true, 'ask', false]);
    same('its model goes with it', await view(), ['Ask before changes', 'cheap', null]);
    await js(picker);
    await pick('auto');

    // ── Another new session starts without it ──
    await js(`newSession(); togglePlan(); newSession(); true`);
    same('a new session starts without plan mode', await view(), ['Auto-approve', 'cheap', null]);
    await js(`document.documentElement.dataset.theme = 'light'; togglePlan(); wait(50)`);
    win.setContentSize(940, 700);
    await js('wait(150)');
    same('a narrow window: the composer does not overflow', await js(`document.querySelector('.composer-bar').scrollWidth <= document.querySelector('.composer-bar').clientWidth`), true);
    await shot('narrow');
    same('no errors in the window', errors, []);
  } catch (err) {
    failures.push(err.stack || String(err));
  }
  if (failures.length) {
    console.error(`FAILED (${passed} passed):\n - ${failures.join('\n - ')}\nwindow errors: ${errors.join(' | ')}`);
    app.exit(1);
  } else {
    console.log(`PASS plan mode: ${passed} checks`);
    app.exit(0);
  }
});
