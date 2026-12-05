'use strict';
// When the window asks the server about a cloud session's preview address
// (renderer/app/08-composer.js). The main process asks each minute only while
// the preview is live, so a sleeping one that started again elsewhere stayed
// "asleep" in the window until the app started again.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SOURCE = path.join(__dirname, '..', 'src', 'renderer', 'app', '08-composer.js');

// The window's script with a fake page, a fake clock and a fake server.
function load() {
  const world = { clock: 1_000_000, timers: [], asked: [], opened: [], server: { state: 'asleep', open_url: 'https://p.codingfleet.app/?__cf_owner=1' } };
  const node = () => {
    const n = {
      children: [], hidden: false, dataset: {}, style: {}, on: {},
      classList: { add() {}, remove() {}, toggle() {} },
      append(...c) { n.children.push(...c); },
      replaceChildren(...c) { n.children = c; },
      addEventListener(type, fn) { n.on[type] = fn; },
      get lastChild() { return n.children[n.children.length - 1]; },
    };
    return n;
  };
  const box = node();
  const context = {
    console, Map, Set, Promise, JSON, Math, String, Number, Boolean, Array, Object, Error,
    Date: class extends Date { static now() { return world.clock; } },
    setInterval: (fn, ms) => { world.timers.push({ fn, ms }); return world.timers.length; },
    clearInterval: (id) => { if (id) world.timers[id - 1] = null; },
    setTimeout: () => 0,
    clearTimeout: () => {},
    S: { current: 'cloud1', settings: { hasKey: true } },
    $: (id) => (id === 'bgJobs' ? box : node()),
    el: (tag, cls, text) => Object.assign(node(), { tag, cls, text }),
    icon: () => node(),
    showBanner: () => {},
    openInAppBrowser: (url) => world.opened.push(url),
    call: async (fn, arg) => {
      const res = await fn(arg);
      if (!res.ok) throw new Error('failed');
      return res.value;
    },
    cf: {
      // Like main.js listCloudJobs: it answers the jobs and tells the window the preview.
      backgroundJobs: async (sessionId) => {
        world.asked.push(sessionId);
        const preview = { url: 'https://p.codingfleet.app', host: 'p.codingfleet.app', ...world.server };
        context.onBackgroundChanged({ sessionId, jobs: [], preview });
        return { ok: true, value: [] };
      },
    },
    window: { CF_COST: {}, open: (url) => world.opened.push(`own:${url}`), addEventListener() {} },
    document: { addEventListener() {}, getElementById: () => node(), querySelector: () => node(), body: node() },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(SOURCE, 'utf8'), context, { filename: SOURCE });
  const row = () => box.children[0];
  return {
    world,
    run: (code) => vm.runInContext(code, context),
    // Time passes; every timer that is due runs once.
    tick: async (ms) => {
      world.clock += ms;
      for (const timer of world.timers.filter(Boolean)) if (timer.ms <= ms) timer.fn();
      await new Promise((resolve) => setImmediate(resolve));
    },
    state: () => row().children.find((c) => c.cls === 'bg-sub').text,
    clickOpen: (shiftKey = false) => row().children.find((c) => c.cls === 'bg-actions').children[1].on.click({ shiftKey }),
  };
}

test('a session opened again asks for its preview again, not more than every 10 seconds', async () => {
  const { world, run, state } = load();
  await run('loadBackground("cloud1")');
  assert.deepEqual(world.asked, ['cloud1']);
  assert.match(state(), /asleep/);

  await run('loadBackground("cloud1")');
  assert.equal(world.asked.length, 1, 'asked again at once');

  // The preview started in another browser. The user comes back a minute later.
  world.server.state = 'live';
  world.clock += 60_000;
  await run('loadBackground("cloud1")');
  assert.equal(world.asked.length, 2);
  assert.match(state(), /live/);
});

test('the window coming back to the front asks for the shown session\'s preview', async () => {
  const { world, run, state } = load();
  await run('loadBackground("cloud1")');
  world.server.state = 'live';
  await run('askPreview(S.current)');
  assert.equal(world.asked.length, 1, 'asked too soon');
  world.clock += 11_000;
  await run('askPreview(S.current)');
  assert.equal(world.asked.length, 2);
  assert.match(state(), /live/);
});

test('a session that never had a preview answer is not asked', async () => {
  const { world, run } = load();
  await run('backgroundBySession.set("local1", [])');
  await run('loadBackground("local1")');
  await run('askPreview("local1", true)');
  assert.deepEqual(world.asked, []);
});

test('Open on a sleeping preview asks until it is live, then stops', async () => {
  const { world, run, tick, state, clickOpen } = load();
  await run('loadBackground("cloud1")');
  await clickOpen();
  assert.deepEqual(world.opened, ['https://p.codingfleet.app/?__cf_owner=1']);
  await tick(4000);
  assert.equal(world.asked.length, 2);
  assert.match(state(), /asleep/);
  world.server.state = 'live';
  await tick(4000);
  assert.equal(world.asked.length, 3);
  assert.match(state(), /live/);
  await tick(4000);
  await tick(4000);
  assert.equal(world.asked.length, 3, 'still asking after it is live');
});

test('Open gets a new owner link when the one it has is older than 8 minutes', async () => {
  const { world, run, clickOpen } = load();
  world.server.state = 'live';
  await run('loadBackground("cloud1")');
  world.clock += 9 * 60_000;
  world.server.open_url = 'https://p.codingfleet.app/?__cf_owner=2';
  await clickOpen();
  assert.equal(world.asked.length, 2);
  assert.deepEqual(world.opened, ['https://p.codingfleet.app/?__cf_owner=2']);
  // Shift+click opens the plain address in the user's own browser.
  await clickOpen(true);
  assert.equal(world.opened[1], 'own:https://p.codingfleet.app');
});
