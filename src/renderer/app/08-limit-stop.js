'use strict';
/* global cf, CF_LIMIT */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. A message stopped at the 5-hour limit on
// Unlimited models: the account's own order (Settings > Usage,
// lib/limit-fallback.js) had nothing left to pay for it. Its card offers what
// this one message can still use, or sends it when the limit clears.

const limitWaits = new Map(); // session id -> its stopped message that waits for the limit
let limitTimer = 0;

// The refusal of a run -> the card. Null for a run this window did not send:
// its message is not here to send again. A stopped message that is sent again
// and does not get to start, for another reason, gets its card back.
function limitStopItem(sessionId, data) {
  const run = S.running.get(sessionId);
  if (!run || !run.sent || run.runId) return null;
  if (data.code !== 'pool_cap' || !data.limit_stop) {
    if (!run.stopped) return null;
    // One that waits by itself goes on waiting while the problem can pass.
    const again = Boolean(run.waited) && CF_LIMIT.passes(data.status);
    const lost = !data.status || data.status >= 500;
    return {
      ...run.stopped, node: null, waited: again, ...(again ? CF_LIMIT.waitMore() : {}),
      ...(lost && run.stopped.lostKnown == null ? { lostKnown: timesShown(sessionId, run.stopped.prompt) } : {}),
    };
  }
  return {
    type: 'limit-stop', sessionId, text: data.message, sent: run.sent,
    prompt: run.stopped ? run.stopped.prompt : transcriptOf(sessionId)[run.turnStart - 1],
    waited: Boolean(run.waited), ...CF_LIMIT.stopView(data.limit_stop),
  };
}

// A try whose answer was lost may have got to the server. `lostKnown` is how
// many times the session had that same message before it: once the server has
// more, the message is there, and sending it again would be a second, paid run.
function timesShown(sessionId, prompt) {
  return transcriptOf(sessionId).filter((other) => other !== prompt && other.type === 'user' && !other.steer
    && prompt && other.text === prompt.text).length;
}
function gotThere(item, data) {
  if (item.lostKnown == null) return false;
  const same = (data.messages || []).filter((message) => message.role === 'user' && message.text === item.sent.message);
  return same.length > item.lostKnown;
}

const stoppedIn = (sessionId) => (S.transcripts.get(sessionId) || []).find((item) => item.type === 'limit-stop' && !item.over);

// The stopped message of a session and its card, for a transcript read again
// from the server (`data`), which knows nothing of it, unless it got there.
function stoppedTail(sessionId, data) {
  const item = stoppedIn(sessionId);
  if (!item) return [];
  if (gotThere(item, data)) {
    stopWaiting(sessionId);
    return [];
  }
  return [item.prompt, item].filter(Boolean);
}

// This app picks up a run whose start was lost: it is the stopped message's.
function takeLostStop(sessionId) {
  const item = stoppedIn(sessionId);
  if (!item || item.lostKnown == null) return;
  stopWaiting(sessionId);
  const items = transcriptOf(sessionId);
  items.splice(items.indexOf(item), 1);
  if (item.node) item.node.remove();
}

function addLimitStop(item) {
  addItem(item.sessionId, item);
  // It already waited for the limit once: it goes on waiting.
  if (item.waited && item.sendAt) waitForLimit(item);
}

function waitForLimit(item) {
  limitWaits.set(item.sessionId, item);
  if (!limitTimer) limitTimer = setInterval(sendWaiting, 5000);
  refreshItem(item.sessionId, item);
}

function stopWaiting(sessionId) {
  const item = limitWaits.get(sessionId);
  limitWaits.delete(sessionId);
  if (!limitWaits.size) {
    clearInterval(limitTimer);
    limitTimer = 0;
  }
  if (item) refreshItem(sessionId, item);
}

// Another account signed in, or none: its messages must not go out.
function forgetLimitWaits() {
  limitWaits.clear();
  clearInterval(limitTimer);
  limitTimer = 0;
}

// By the clock, not a countdown: a computer that slept did not run its timers.
function sendWaiting() {
  for (const item of [...limitWaits.values()]) {
    // Whether another client works there is only kept up to date for the
    // session on screen: for the others the server says so (409).
    const busy = S.running.has(item.sessionId) || (item.sessionId === S.current && S.remoteBusy.has(item.sessionId));
    if (Date.now() >= item.sendAt && !busy) sendStopped(item, null);
  }
}

// Sends the message again: with one step ('quota', 'credits', 'free'), or by
// the account's own order once the limit has cleared.
async function sendStopped(item, use) {
  const { sessionId, sent } = item;
  // S.sending: a new message is on its way, and takes this one's place.
  if (S.sending || S.running.has(sessionId) || item.over || item.checking) return;
  const waited = !use;
  if (item.lostKnown != null) {
    item.checking = true;
    const read = await reloadTranscript(sessionId).catch(() => null);
    item.checking = false;
    if (stoppedIn(sessionId) !== item || S.sending || S.running.has(sessionId)) return; // it got there, or is replaced
    if (waited && limitWaits.get(sessionId) !== item) return; // cancelled meanwhile
    if (!read) {
      // One that waits is looked at again in a few seconds.
      if (!waited && sessionId === S.current) showBanner('No connection. The message was not sent.');
      return;
    }
  }
  stopWaiting(sessionId);
  const items = transcriptOf(sessionId);
  const at = items.indexOf(item);
  if (at >= 0) items.splice(at, 1);
  if (item.node) item.node.remove();
  dropWatch(sessionId);
  S.running.set(sessionId, { runId: null, started: Date.now(), turnStart: items.length, sent, waited, stopped: item });
  renderSidebar();
  if (sessionId === S.current) renderMain();
  try {
    await call(cf.startRun, { sessionId, ...sent, ...(use ? { limitFallback: [use] } : {}) });
    loadCredits();
  } catch (err) {
    S.running.delete(sessionId);
    // The app could not start it, as when it still recovers the run before: one that waits tries again.
    addLimitStop(waited ? { ...item, node: null, waited, ...CF_LIMIT.waitMore() } : item);
    renderSidebar();
    if (sessionId === S.current) {
      renderMain();
      showBanner(err.message);
    }
  }
}

// Another message was sent instead: the stopped one is not sent any more.
function dropLimitStops(sessionId) {
  stopWaiting(sessionId);
  for (const item of transcriptOf(sessionId)) {
    if (item.type !== 'limit-stop' || item.over) continue;
    item.over = true;
    refreshItem(sessionId, item);
  }
}

function renderLimitStop(item) {
  const node = el('div', 'limit-stop');
  node.append(el('div', null, item.text));
  if (item.over) {
    node.append(el('div', 'limit-stop-note', 'This message was not sent.'));
    return node;
  }
  const waiting = limitWaits.get(item.sessionId) === item;
  const actions = el('div', 'limit-stop-actions');
  for (const choice of item.choices) {
    const button = el('button', 'btn small', choice.label);
    if (choice.left) button.append(el('small', null, choice.left));
    button.title = choice.title;
    button.addEventListener('click', () => sendStopped(item, choice.use));
    actions.append(button);
  }
  if (item.sendAt) {
    const wait = el('button', 'btn small', waiting ? 'Cancel' : `Send at ${item.sendTime}`);
    if (!waiting) wait.title = 'Send this message when the limit clears';
    wait.addEventListener('click', () => (waiting ? stopWaiting(item.sessionId) : waitForLimit(item)));
    actions.append(wait);
  }
  if (actions.childElementCount) node.append(actions);
  if (waiting) {
    node.append(el('div', 'limit-stop-note', `This message goes out at ${item.sendTime}. Keep the app open.`));
  }
  const link = el('button', 'notice-link limit-stop-link', 'Change what happens at the limit');
  link.addEventListener('click', openUsage);
  node.append(link);
  return node;
}

// ── The setting (Settings > Usage) ──────────────────────────────────────────
// The steps in order, each with a switch, then the stop that is always last.
function limitLadder(pane) {
  const box = el('div', 'limit-ladder');
  if (!S.account) {
    if (!S.accountError) loadAccountSettings().then(() => { if (settingsTab === 'usage') renderUsagePane(); });
    return box;
  }
  const order = CF_LIMIT.orderOf(S.account.preferences);
  if (!order) return box; // a server without the setting
  const save = (next, focus) => saveLimitOrder(pane, order, next, focus);
  box.append(el('div', 'pane-section', 'When the 5-hour limit is reached'),
    el('p', 'usage-note limit-ladder-intro', 'A message on a standard model goes on with the first of these that is available.'));
  const list = el('div', 'limit-steps');
  let dragged = null;
  for (const row of CF_LIMIT.rows(order)) {
    const line = el('div', `limit-step${row.on ? '' : ' off'}`);
    line.dataset.step = row.step;
    const text = el('div', 'set-text');
    text.append(el('div', 'set-title', row.title), el('div', 'set-desc', row.desc));
    line.append(el('span', 'limit-step-n', row.on ? String(row.place) : '–'), text);
    if (row.on) {
      const move = (by, name, enabled) => {
        const button = el('button', `limit-move ${name}`);
        button.append(chevron());
        button.disabled = !enabled;
        button.setAttribute('aria-label', `Move ${row.title} ${name}`);
        button.addEventListener('click', () => save(CF_LIMIT.moved(order, row.step, row.place - 1 + by), `[data-step="${row.step}"] .limit-move.${name}`));
        line.append(button);
      };
      move(-1, 'up', row.canUp);
      move(1, 'down', row.canDown);
      line.draggable = order.length > 1;
      line.addEventListener('dragstart', (e) => {
        dragged = row.step;
        line.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', row.step);
      });
      line.addEventListener('dragend', () => { dragged = null; line.classList.remove('dragging'); });
    }
    const toggle = el('span', 'switch');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = row.on;
    input.setAttribute('aria-label', `Use ${row.title}`);
    input.addEventListener('change', () => save(CF_LIMIT.switched(order, row.step, input.checked), `[data-step="${row.step}"] input`));
    toggle.append(input, el('span', 'switch-track'));
    line.append(toggle);
    line.addEventListener('dragover', (e) => { if (dragged) e.preventDefault(); });
    line.addEventListener('drop', (e) => {
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
      save(CF_LIMIT.moved(order, dragged, row.on ? row.place - 1 : order.length));
    });
    list.append(line);
  }
  const last = el('div', 'limit-step');
  const text = el('div', 'set-text');
  text.append(el('div', 'set-title', 'Stop and ask me'),
    el('div', 'set-desc', 'Choose for that message, or send it when the limit clears'));
  last.append(el('span', 'limit-step-n', String(order.length + 1)), text);
  list.append(last);
  const summary = el('p', 'usage-note', CF_LIMIT.says(order));
  if (!CF_LIMIT.isDefault(order)) {
    const reset = el('button', 'notice-link', 'Reset to default');
    reset.addEventListener('click', () => save([...CF_LIMIT.DEFAULT_ORDER]));
    summary.append(' ', reset);
  }
  box.append(list, summary, el('div', 'pane-status'));
  return box;
}

// The order can be changed on the web and on a phone too, and a new plan can
// bring the setting: read again each time the tab is opened.
async function refreshLimitOrder() {
  const { account } = S;
  const turn = limitSaves;
  if (!account || limitSaved) return;
  let fresh;
  try { fresh = await call(cf.getSettings); } catch { return; }
  if (S.account !== account || turn !== limitSaves) return;
  const now = fresh.preferences.limit_fallback;
  if (JSON.stringify(now) === JSON.stringify(account.preferences.limit_fallback)) return;
  account.preferences.limit_fallback = now;
  if (settingsTab === 'usage') renderUsagePane();
}

let limitSaves = 0;
let limitSaving = Promise.resolve(); // one save after the other: the last choice is the one that stays
let limitSaved = null; // the order the server has, while saves are on their way

// Shown at once, and taken back if the server refuses it.
async function saveLimitOrder(pane, was, order, focus) {
  if (order.join() === was.join()) return;
  const show = (value) => {
    S.account.preferences.limit_fallback = value;
    if (settingsTab === 'usage') renderUsagePane();
  };
  const turn = ++limitSaves;
  if (!limitSaved) limitSaved = was;
  pane.statusNote = null;
  show(order);
  // The rows are new elements: the keyboard stays on the one it used.
  let again = focus && pane.querySelector(focus);
  if (again && again.disabled) again = again.parentNode.querySelector('.limit-move:not(:disabled)');
  if (again) again.focus();
  limitSaving = limitSaving.then(async () => {
    let refused = null;
    try {
      await call(cf.updateSettings, { preferences: { limit_fallback: order } });
      limitSaved = order;
    } catch (err) {
      refused = err;
    }
    if (turn !== limitSaves) return; // a later change decides
    const kept = limitSaved;
    limitSaved = null;
    if (!refused) return;
    show(kept);
    paneStatus(pane, refused.message, 'error');
  });
  await limitSaving;
}
