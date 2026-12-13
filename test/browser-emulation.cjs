'use strict';
// A phone or tablet size on a page that has no renderer: one just made, one
// loaded again after it was parked, one that crashed. Electron's device
// emulation on such a page took the whole app down (an access violation in
// the main process, reported from 1.5.0); the size now waits for the page.
// Run with: npx electron test/browser-emulation.cjs
const { app, BrowserWindow, webContents } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createBrowser, PARTITION } = require('../src/main/browser');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cf-browser-emulation-')));

const PAGE = '<!doctype html><title>Dev app</title><meta name="viewport" content="width=device-width"><h1>Dev app</h1>';
const ABOUT = '<!doctype html><title>About</title><meta name="viewport" content="width=device-width"><h1>About</h1>';
const PARK_MS = 400;
const RECT = { x: 0, y: 0, width: 1000, height: 700 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url.startsWith('/about') ? ABOUT : PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://localhost:${port}/`;
  // Shown: a screenshot needs a window that draws.
  const win = new BrowserWindow({ width: 1100, height: 800, show: true, x: 40, y: 40 });
  await win.loadURL('data:text/html,<body style="background:#222"></body>');
  const errors = [];
  const make = () => createBrowser({
    getWindow: () => win,
    // The window opens the pane when the agent uses the browser, as the app's does.
    send: (channel) => { if (channel === 'browser:reveal') layout(true); },
    log: { error: (m) => errors.push(m), warn: (m) => errors.push(m), info: () => {} },
    parkAfterMs: PARK_MS,
  });
  let browser = make();
  const layout = (open, rect = RECT) => browser.forUser.setLayout({ visible: open, open, rect });
  const act = (args) => browser.forAgent('S', args, { call: { id: `c${Math.random()}` } });
  const text = (result) => (typeof result.output === 'string' ? result.output : result.output.text);
  // What the page itself sees as its width and height ("Viewport 390x700").
  const viewport = async () => {
    const r = await act({ action: 'read_page' });
    assert.ok(!r.is_error, `read_page failed: ${text(r)}`);
    return (/Viewport (\d+x\d+)/.exec(text(r)) || [])[1];
  };
  // The browser's own page, found by its profile: the test cannot reach into browser.js.
  const pageContents = () => webContents.getAllWebContents()
    .find((c) => !c.isDestroyed() && c.session === require('electron').session.fromPartition(PARTITION));
  const park = async () => {
    layout(false);
    await sleep(PARK_MS * 2.5);
    assert.ok(browser.isParked(), 'the page was parked');
  };
  let checks = 0;
  const check = (cond, message) => { assert.ok(cond, message); checks++; };

  try {
    // 1. The size chosen before there is any page: it waits for the first one.
    browser.forUser.setPreset('mobile');
    layout(true);
    await browser.forUser.navigate(base);
    check(await viewport() === '390x700', 'a size chosen before the first page applies to it');

    // 2. The crash as reported: a phone size, the page parked, the agent's next action.
    await park();
    let r = await act({ action: 'read_page' });
    check(!r.is_error && /Dev app/.test(text(r)), `the agent reads a parked phone-sized page: ${text(r).slice(0, 60)}`);
    check(/Viewport 390x700/.test(text(r)), `and it still has the phone size: ${text(r).split('\n')[1]}`);

    // ...with each action the agent can start on a parked page.
    for (const args of [
      { action: 'screenshot' },
      { action: 'scroll', direction: 'down' },
      { action: 'console' },
      { action: 'viewport', preset: 'tablet' },
      { action: 'viewport', preset: 'mobile' },
      { action: 'navigate', url: `${base}about` },
    ]) {
      await park();
      r = await act(args);
      check(!r.is_error, `${args.action} on a parked phone-sized page: ${text(r)}`);
    }
    check(await viewport() === '390x700', 'navigating from a parked page keeps the phone size');

    // 3. The user opens the pane on a parked phone-sized page.
    await park();
    layout(true);
    await sleep(1500);
    check(!browser.isParked() && await viewport() === '390x700', 'opening the pane loads it again at the phone size');

    // 4. The size changed while the page is parked, then the page comes back.
    await park();
    browser.forUser.setPreset('tablet');
    layout(true);
    await sleep(1500);
    check(/^820x/.test(await viewport()), 'a size chosen while parked applies when the page comes back');
    await park();
    browser.forUser.setPreset('desktop');
    layout(true);
    await sleep(1500);
    check(await viewport() === '1000x700', 'and back to the desktop size, from parked');
    browser.forUser.setPreset('mobile');
    check(await viewport() === '390x700', 'phone size again on the open page');

    // 5. The page's renderer crashes with a phone size on: the pane is
    // resized and the size changed while it has none, then it loads again.
    let contents = pageContents();
    check(Boolean(contents), 'the page is found');
    const gone = new Promise((resolve) => contents.once('render-process-gone', resolve));
    contents.forcefullyCrashRenderer();
    await gone;
    layout(true, { ...RECT, width: 900 });
    layout(true, RECT);
    browser.forUser.setPreset('tablet');
    browser.forUser.setPreset('mobile');
    r = await act({ action: 'reload' });
    check(!r.is_error, `reload after the page crashed: ${text(r)}`);
    check(await viewport() === '390x700', 'the crashed page comes back at the phone size');

    // ...and set back to the desktop size while it has no renderer.
    contents = pageContents();
    const goneAgain = new Promise((resolve) => contents.once('render-process-gone', resolve));
    contents.forcefullyCrashRenderer();
    await goneAgain;
    browser.forUser.setPreset('desktop');
    r = await act({ action: 'reload' });
    check(!r.is_error && await viewport() === '1000x700', 'a crashed page set to desktop comes back at the desktop size');

    // 6. Another site is another renderer: the size goes with the page.
    browser.forUser.setPreset('mobile');
    r = await act({ action: 'navigate', url: `http://127.0.0.1:${port}/about` });
    check(!r.is_error, `navigate to another site: ${text(r)}`);
    check(await viewport() === '390x700', 'another site keeps the phone size');
    r = await act({ action: 'back' });
    check(!r.is_error && await viewport() === '390x700', 'and so does going back to the first');

    // 7. The pane hidden (no size) and shown again, with a phone size on.
    browser.forUser.setLayout({ visible: false, open: true, rect: { ...RECT, width: 0, height: 0 } });
    layout(true);
    check(await viewport() === '390x700', 'the phone size survives the pane being hidden and shown');

    // 8. A browser made afresh (as at every start of the app), its first
    // action with a phone size on.
    browser.dispose();
    browser = make();
    browser.forUser.setPreset('mobile');
    layout(true);
    r = await act({ action: 'navigate', url: base });
    check(!r.is_error && await viewport() === '390x700', 'a new browser\'s first page takes the phone size');
    browser.forUser.setPreset('desktop');
    check(await viewport() === '1000x700', 'and gives it back');

    check(!errors.some((m) => /browser:/.test(m)), `nothing logged as failing: ${errors.join(' | ')}`);
    console.log(`PASS browser emulation: ${checks} checks`);
    server.close();
    app.exit(0);
  } catch (err) {
    console.error(`FAILED after ${checks} checks:`, err.message);
    server.close();
    app.exit(1);
  }
});
