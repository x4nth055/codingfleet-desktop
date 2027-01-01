'use strict';
// The warning before an expensive run, in the real window with no API access:
// what it says, which button is the main one, and what each answer does.
// Run with: npx electron test/cost-warning.cjs [screenshot.png]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-cost-')));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 820,
    webPreferences: { preload: path.join(__dirname, 'fixtures/layout-preload.js'), backgroundThrottling: false } });
  const run = (code) => win.webContents.executeJavaScript(code);
  try {
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await run(`
      $('settings').hidden = true;
      document.documentElement.dataset.theme = 'light';
      S.settings.hasKey = true;
      S.credits = { plan: { name: 'Elite', unlimited_models: true }, weekly_total: 1200, weekly_remaining: 300, credits: 20,
        quota_remaining: 320, key: { client: 'desktop' }, account: { username: 'ada' } };
      const m = (id, name, price, score, extra) => ({ id, name, credits_per_20k_tokens: price, intelligence_index: score,
        supports_vision: true, context_window: 1000000, ...extra });
      S.models = [m('opus', 'Claude Opus 5.6 High', 14, 61, { family: { id: 'opus', name: 'Claude Opus 5.6' } }), m('carbon', 'Gemini 4 Carbon Low', 4, 50),
        m('kimi', 'Kimi K3.2 Flash High', 0.5, 44, { unlimited: true, family: { id: 'kimi', name: 'Kimi K3.2 Flash' } }), m('deepseek', 'DeepSeek V4.1 Flash Max', 0.6, 40, { unlimited: true })];
      S.current = 'cost';
      S.sessions = [{ id: 'cost', title: 'Checkout tests', executor: 'client', created_at: new Date().toISOString(), context: { tokens: 90000, limit: 400000 } }];
      S.loaded.add('cost');
      S.init.state.sessions.cost = { cwd: 'C:/workspace/shop' };
      S.model = 'opus';
      renderSidebar(); renderAccount(); renderMain();
      $('prompt').value = 'Fix the failing checkout tests';
      // The server's answer, put where loadRunSize looks first.
      window.sized = () => { const about = { sessionId: 'cost', modelId: S.model, promptText: $('prompt').value };
        runSize.key = runSizeQuestion(about);
        runSize.answer = { billed_tokens: { low: 60000, typical: 150000, high: 500000 },
          based_on: { messages: 60, in_this_chat: 12 }, weekly_total: 1200, weekly_remaining: 300, credits: 20 }; };
      sized(); updateCostHint();
    `);
    assert.equal(await run(`$('costPill').textContent`), '≈ 42–350 cr');
    await run(`window.reply = clearedToSpend('cost', $('prompt').value); new Promise((r) => setTimeout(r, 300))`);
    const text = await run(`document.querySelector('.cost-modal').innerText.replace(/\\s+/g, ' ')`);
    assert.match(text, /This run could use 42–350 credits/);
    assert.match(text, /4–29% of your weekly quota/);
    assert.match(text, /300 of 1,200 credits left this week\. This run can use all of them/);
    assert.match(text, /your last 60 messages, 12 of them in this session/);
    assert.match(text, /Kimi K3\.2 Flash High Included in your plan: 0 credits/);
    assert.match(text, /Gemini 4 Carbon Low ≈ 12–100 credits instead of 42–350 — 71% less/);
    assert.deepEqual(await run(`[...document.querySelectorAll('.cost-modal .btn.primary')].map((b) => b.textContent)`),
      ['Send with Kimi K3.2 Flash']);
    assert.equal(await run(`document.activeElement.textContent`), 'Send with Kimi K3.2 Flash');
    if (process.argv[2] && process.argv[2].endsWith('.png')) {
      fs.writeFileSync(process.argv[2], (await win.webContents.capturePage()).toPNG());
    }
    await run(`document.querySelector('.cost-modal .btn.primary').click()`);
    assert.deepEqual(await run(`window.reply.then((ok) => [ok, S.model, $('prompt').value])`), [true, 'kimi', 'Fix the failing checkout tests']);

    for (const [label, answer] of [['Stay with Claude Opus 5.6', true], ['Cancel', false]]) {
      await run(`S.model = 'opus'; sized(); window.reply = clearedToSpend('cost', $('prompt').value); new Promise((r) => setTimeout(r, 100))`);
      await run(`[...document.querySelectorAll('.cost-modal .btn')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
      assert.deepEqual(await run(`window.reply.then((ok) => [ok, S.model])`), [answer, 'opus'], label);
    }
    console.log('cost warning: ok');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
