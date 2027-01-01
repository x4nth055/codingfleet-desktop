'use strict';
// Settings > Preferences > Economy mode, the model a new session starts on, and
// the estimate as the composer asks for it. The window is never shown.
// Run with: npx electron test/economy-prefs.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-economy-')));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 820,
    webPreferences: { preload: path.join(__dirname, 'fixtures/economy-preload.js'), backgroundThrottling: false } });
  const js = (code) => win.webContents.executeJavaScript(code);
  const economy = () => js(`(() => {
    const select = document.querySelector('#prefsPane select[aria-label="Economy mode"]');
    const row = select.closest('.set-row');
    return { value: select.value, options: [...select.options].map((o) => o.textContent),
      text: row.querySelector('.set-desc').textContent, overflow: row.scrollWidth > row.clientWidth + 1 };
  })()`);
  const wait = (ms) => js(`new Promise((r) => setTimeout(r, ${ms}))`);
  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js(`
      S.settings.hasKey = true;
      S.credits = { plan: { name: 'Elite', unlimited_models: true }, weekly_total: 1200, weekly_remaining: 300, credits: 20,
        quota_remaining: 320, key: { client: 'desktop' }, account: { username: 'ada' } };
      const m = (id, name, price, score, extra) => ({ id, name, credits_per_20k_tokens: price, intelligence_index: score,
        supports_vision: true, context_window: 1000000, ...extra });
      S.models = [m('opus', 'Claude Opus 5.6 High', 14, 61), m('kimi-low', 'Kimi K3.2 Flash Low', 0.3, 44, { unlimited: true })];
      loadAccountSettings();
    `);
    await wait(80);
    // Economy mode is on, so a new session starts on the included model, not on the default.
    assert.equal(await js('S.model'), 'kimi-low');
    await js(`openSettings(false, 'preferences'); showPrefsTab('sessions')`);
    await wait(80);
    let now = await economy();
    assert.equal(now.value, 'auto');
    assert.deepEqual(now.options, ['Automatic (on now)', 'Always on', 'Always off']);
    assert.match(now.text, /New sessions start on a model that your plan includes/);
    assert.equal(now.overflow, false);
    assert.match(await js(`$('prefsPane').textContent`), /new sessions start on Kimi K3\.2 Flash/);

    await js(`(() => { const s = document.querySelector('#prefsPane select[aria-label="Economy mode"]');
      s.value = 'off'; s.dispatchEvent(new Event('change')); })()`);
    await wait(80);
    assert.deepEqual(await js('cf.saved()'), [{ preferences: { economy: 'off' } }]);
    now = await economy();
    assert.equal(now.value, 'off');
    assert.deepEqual(now.options, ['Automatic (off now)', 'Always on', 'Always off']);
    assert.equal(await js('S.model'), 'opus', 'the default model is back');

    // A plan without included models has nothing automatic.
    await js(`S.credits.plan.unlimited_models = false; showPrefsTab('sessions')`);
    await wait(80);
    now = await economy();
    assert.deepEqual(now.options, ['Always on', 'Off']);
    assert.doesNotMatch(now.text, /Automatic|plan includes/);
    await js(`S.credits.plan.unlimited_models = true; $('settings').hidden = true`);

    // The composer asks once the person stops typing, and shows the range.
    await js(`$('prompt').value = 'Fix the tests'; updateCostHint()`);
    assert.equal(await js(`$('costPill').hidden`), true, 'no number before the server answers');
    await wait(900);
    assert.equal(await js(`$('costPill').textContent`), '≈ 42–350 cr');
    const asked = await js('cf.asked()');
    assert.deepEqual(asked, [{ session: '', model: 'opus', promptChars: 13 }]);
    await js(`updateCostHint()`);
    await wait(800);
    assert.equal((await js('cf.asked()')).length, 1, 'the same question is not asked twice');
    // A server that fails, or an older one without the address, stops nothing.
    await js(`cf.failEstimate(true)`);
    assert.equal(await js(`clearedToSpend(null, 'x'.repeat(5000))`), true);
    assert.equal(await js(`document.querySelector('.cost-modal')`), null);
    // Auto has no price before the first run.
    await js(`S.model = 'auto'; updateCostHint()`);
    assert.equal(await js(`$('costPill').hidden`), true);
    console.log('economy preferences: ok');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
