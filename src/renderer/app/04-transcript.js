'use strict';
/* global cf, marked, DOMPurify, hljs */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. Drawing a conversation: messages, the thread rail, the token footer, sub-agents.

// ── Transcript ─────────────────────────────────────────────────────────────
function renderMain() {
  renderTopbar();
  renderTranscript();
  renderComposer();
}

// The window holds the DOM of the session on screen only, and of its newest
// turns only: a long session is drawn from its last TURNS_SHOWN turns, and
// earlier ones are drawn above them as the conversation is scrolled up
// (drawEarlier). Every item stays in S.transcripts as data, so drawing more
// asks nothing of the server.
const TURNS_SHOWN = 30;
const TURNS_MORE = 30;
// The session drawn, the first item drawn of it, and how many turns that is.
const DRAWN = { session: null, first: null, turns: TURNS_SHOWN };

// An item keeps the node it was drawn as (item.node), for redrawing it in
// place. A session off screen must let go of its nodes, or its whole drawing
// stays alive behind the one shown. `agents`: its sub-agents' too, once the
// session itself is left (the panel reuses those while it is shown).
function forgetNodes(sessionId, { agents = false } = {}) {
  if (!sessionId) return;
  for (const item of S.transcripts.get(sessionId) || []) {
    delete item.node;
    delete item.navButton;
  }
  if (!agents) return;
  for (const agent of (S.agents.get(sessionId) || new Map()).values()) {
    for (const item of agent.items) delete item.node;
  }
}

function renderTranscript() {
  const box = $('transcript');
  box.replaceChildren();
  // The same session drawn again keeps the turns already drawn, even when its
  // items are new objects (a transcript read again after a run).
  const same = DRAWN.session === S.current;
  const keepFrom = same && DRAWN.first ? transcriptOf(S.current).indexOf(DRAWN.first) : -1;
  forgetNodes(DRAWN.session, { agents: !same });
  if (!same) DRAWN.turns = TURNS_SHOWN;
  DRAWN.session = S.current;
  DRAWN.first = null;
  if (!S.current) {
    box.append(renderEmpty());
    // A new session has no messages: the rail must not keep the last one's.
    renderThreadNav();
    return;
  }
  noteOpened(S.current);
  const column = el('div', 'column');
  column.id = 'column';
  if (!S.loaded.has(S.current) && !loadFailures.has(S.current)) {
    // A packed session is read back from memory in a moment: no message for that.
    if (!isPacked(S.current)) column.append(el('div', 'loading', 'Loading session…'));
  } else {
    const items = transcriptOf(S.current);
    const from = keepFrom >= 0 ? keepFrom : CF_SESSION_TOOLS.recentTurnsStart(items, DRAWN.turns);
    if (from > 0) column.append(earlierButton(items, from));
    for (const item of items.slice(from)) column.append(renderItem(item));
    DRAWN.first = items[from] || null;
    DRAWN.turns = Math.max(TURNS_SHOWN, CF_SESSION_TOOLS.turnsFrom(items, from));
    if (S.running.has(S.current)) column.append(renderWorking(S.current));
    else if (S.remoteBusy.has(S.current)) column.append(renderRemoteWorking());
  }
  box.append(column);
  box.scrollTop = box.scrollHeight;
  updateScrollButton();
  renderThreadNav();
}

// The line above the turns drawn, while earlier ones are not: a click draws
// them, and so does scrolling up to it (onTranscriptScroll).
function earlierButton(items, from) {
  const hidden = CF_SESSION_TOOLS.turnsFrom(items.slice(0, from), 0);
  const button = el('button', 'earlier',
    hidden ? `Show ${hidden} earlier ${hidden === 1 ? 'turn' : 'turns'}` : 'Show the start of the session');
  button.id = 'earlier';
  button.type = 'button';
  button.addEventListener('click', () => drawEarlier());
  return button;
}

// Draws `more` turns above the ones drawn (Infinity: all of them), keeping
// what is on screen where it is. False when there is nothing more to draw.
function drawEarlier(more = TURNS_MORE) {
  const column = $('column');
  const marker = $('earlier');
  if (!column || !marker || !S.current || DRAWN.session !== S.current) return false;
  const items = transcriptOf(S.current);
  const end = items.indexOf(DRAWN.first);
  if (end <= 0) {
    // The items were replaced since they were drawn: draw them again, with more.
    DRAWN.first = null;
    DRAWN.turns = more === Infinity ? Infinity : DRAWN.turns + more;
    renderTranscript();
    return true;
  }
  const from = more === Infinity ? 0 : CF_SESSION_TOOLS.recentTurnsStart(items.slice(0, end), more);
  const box = $('transcript');
  const anchor = marker.nextElementSibling;
  const before = anchor ? anchor.getBoundingClientRect().top : 0;
  const drawn = document.createDocumentFragment();
  for (const item of items.slice(from, end)) drawn.append(renderItem(item));
  marker.after(drawn);
  if (from > 0) marker.replaceWith(earlierButton(items, from));
  else marker.remove();
  DRAWN.first = items[from];
  DRAWN.turns = Math.max(TURNS_SHOWN, CF_SESSION_TOOLS.turnsFrom(items, from));
  if (anchor && anchor.isConnected) box.scrollTop += anchor.getBoundingClientRect().top - before;
  renderThreadNav();
  return true;
}

// Draws the turns down to `item`, so that it can be scrolled to.
function drawThrough(item) {
  const items = transcriptOf(S.current);
  const at = items.indexOf(item);
  const end = items.indexOf(DRAWN.first);
  if (at < 0 || end < 0 || at >= end) return;
  drawEarlier(CF_SESSION_TOOLS.turnsFrom(items.slice(0, end), at));
}

function renderEmpty() {
  const box = el('div', 'empty');
  const logo = el('div', 'empty-logo');
  logo.innerHTML = LOGO;
  box.append(
    logo,
    el('h1', null, 'What should we work on?'),
    el('p', null, 'CodingFleet reads, edits and runs code in the folder you choose. It asks before it runs a command or changes a file.'),
  );

  const card = el('button', 'folder-card');
  const text = el('div', 'fc-text');
  if (S.draftSandbox) {
    text.append(
      el('div', 'fc-title', 'Cloud sandbox'),
      el('div', 'fc-sub', "Runs on CodingFleet's servers, not on this computer"),
    );
    card.append(icon('sparkle'), text, el('span', 'fc-change', 'Change'));
  } else {
    text.append(
      el('div', 'fc-title', S.draftCwd ? baseName(S.draftCwd) : 'Choose a project folder'),
      S.draftCwd ? el('div', 'fc-path', S.draftCwd) : el('div', 'fc-sub', 'The agent works inside this folder'),
    );
    card.append(icon('folder'), text, el('span', 'fc-change', S.draftCwd ? 'Change' : 'Browse'));
  }
  card.addEventListener('click', openFolderMenu);
  box.append(card);

  const suggestions = el('div', 'suggestions');
  for (const idea of ['Explain how this project is organized', 'Find and fix a bug', 'Write tests for the main module']) {
    const chip = el('button', 'suggestion', idea);
    chip.addEventListener('click', () => {
      $('prompt').value = idea;
      rememberDraft();
      autosize();
      updateSendButton();
      $('prompt').focus();
    });
    suggestions.append(chip);
  }
  box.append(suggestions);
  return box;
}

const nearBottom = () => {
  const box = $('transcript');
  return box.scrollHeight - box.scrollTop - box.clientHeight < 160;
};
const scrollToBottom = () => {
  const box = $('transcript');
  box.scrollTop = box.scrollHeight;
  updateScrollButton();
};

// ── Thread navigation ─────────────────────────────────────────────────────
// One tick per prompt on the right edge; hovering shows the prompts, a click
// goes to one. The tick of the prompt being read is lit as the page scrolls.
// Every prompt of the session, drawn or not: one not drawn yet is drawn when
// its tick is clicked.
function navItems() {
  if (!S.current || !S.loaded.has(S.current) || DRAWN.session !== S.current) return [];
  return transcriptOf(S.current).filter((i) => i.type === 'user' && !i.steer);
}

const isDrawn = (item) => Boolean(item.node && item.node.isConnected);

function renderThreadNav() {
  const nav = $('threadNav');
  nav.replaceChildren();
  const prompts = navItems();
  nav.hidden = prompts.length < 2;
  if (nav.hidden) return;
  for (const item of prompts) {
    const text = String(item.text || '').replace(/\s+/g, ' ').trim();
    const button = el('button', 'tn-item');
    button.title = text.length > 240 ? `${text.slice(0, 240)}…` : text;
    button.append(el('span', 'tn-text', text || 'Message'), el('span', 'tn-tick'));
    button.addEventListener('click', () => {
      if (!isDrawn(item)) drawThrough(item);
      if (isDrawn(item)) item.node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    item.navButton = button;
    nav.append(button);
  }
  updateThreadNavActive();
}

function updateThreadNavActive() {
  const nav = $('threadNav');
  if (nav.hidden) return;
  const box = $('transcript');
  const line = box.getBoundingClientRect().top + box.clientHeight * 0.35;
  const prompts = navItems().filter((i) => i.navButton);
  let active = prompts[0];
  for (const item of prompts) {
    // A prompt not drawn is above everything drawn.
    if (!isDrawn(item) || item.node.getBoundingClientRect().top <= line) active = item;
  }
  // At the very bottom the last prompt is the one being read.
  if (nearBottom() && box.scrollHeight > box.clientHeight) active = prompts[prompts.length - 1];
  for (const item of prompts) item.navButton.classList.toggle('active', item === active);
}

let navFrame = 0;
function onTranscriptScroll() {
  updateScrollButton();
  if (navFrame) return;
  navFrame = requestAnimationFrame(() => {
    navFrame = 0;
    // Within a screen of the top: the turns above are drawn before they are reached.
    const box = $('transcript');
    if ($('earlier') && box.scrollTop < box.clientHeight) drawEarlier();
    updateThreadNavActive();
  });
}

// The button back to the newest message, shown only when there is one to go to.
function updateScrollButton() {
  const button = $('scrollDown');
  if (button) button.hidden = !S.current || nearBottom();
}

function addItem(sessionId, item) {
  transcriptOf(sessionId).push(item);
  if (sessionId !== S.current) return;
  const column = $('column');
  if (!column) return;
  if (item.type === 'user' && !item.steer && DRAWN.session === sessionId) DRAWN.turns += 1;
  const stick = nearBottom();
  const node = renderItem(item);
  const working = column.querySelector('.working');
  if (working) column.insertBefore(node, working);
  else column.append(node);
  if (stick) scrollToBottom();
  if (item.type === 'user') renderThreadNav();
}

function refreshItem(sessionId, item) {
  if (sessionId !== S.current || !item || !item.node || !item.node.isConnected) return;
  // A sub-agent's step is drawn in the panel, which scrolls on its own.
  const panelBody = item.agentId ? item.node.closest('.ap-body') : null;
  const stick = panelBody ? panelAtBottom(panelBody) : nearBottom();
  const old = item.node;
  old.replaceWith(renderItem(item));
  if (stick && panelBody) panelBody.scrollTop = panelBody.scrollHeight;
  else if (stick) scrollToBottom();
}

function stamp(at, side) {
  const node = el('div', `stamp ${side}`, fmtStamp(at));
  node.title = new Date(at).toLocaleString();
  return node;
}

function renderItem(item) {
  let node;
  switch (item.type) {
    case 'user': {
      node = el('div', `msg user${item.steer ? ' steer' : ''}`);
      const wrap = el('div', 'user-wrap');
      if (item.at) {
        const when = stamp(item.at, 'user');
        // Sent from a linked phone (12-phones.js): the line says which.
        if (item.from) when.textContent = `${when.textContent} · From ${item.from}`;
        if (item.plan) when.textContent = `${when.textContent} · Plan`;
        wrap.append(when);
      }
      // Sent while a run worked: drawn where the answer had got to, and not a
      // turn of its own (no tick on the rail, not counted as a turn).
      if (item.steer) wrap.append(el('div', 'steer-label', 'Sent while responding'));
      if (item.files && item.files.length) {
        const files = el('div', 'msg-files');
        for (const file of item.files) {
          if (showsAsImage(file)) {
            files.append(imageCard(file));
          } else {
            files.append(attachmentChip({ ...file, status: file.deleted ? 'error' : 'ready',
              error: file.deleted ? 'Deleted' : null }, { removable: false }));
          }
        }
        wrap.append(files);
      }
      const bubble = el('div', 'bubble', item.text);
      bubble.dir = 'auto';
      wrap.append(bubble);
      node.append(wrap);
      break;
    }
    case 'stamp':
      node = stamp(item.at, 'assistant');
      break;
    case 'assistant': {
      node = el('div', 'msg assistant');
      const body = el('div', 'markdown');
      if (item.live) streamMarkdown(body, item.text, true);
      else setMarkdown(body, item.text);
      node.append(body);
      break;
    }
    case 'tools':
      node = renderGroup(item);
      break;
    case 'files':
      node = renderFiles(item);
      break;
    case 'computer':
      node = renderComputer(item);
      break;
    case 'notice':
      node = el('div', item.link && item.link.tab === 'usage' ? 'notice notice-quiet' : 'notice', item.text);
      if (item.link && item.link.tab === 'usage') {
        // The 5-hour limit notices: Settings at Usage shows how much is used.
        const link = el('button', 'notice-link', item.link.label);
        link.addEventListener('click', openUsage);
        node.append(' ', link);
      }
      break;
    case 'limit-stop':
      node = renderLimitStop(item);
      break;
    case 'compaction':
      node = compactionChip(item);
      break;
    case 'error':
      node = el('div', 'error-card');
      // A provider's raw error, made readable (lib/format.js). The app's log
      // keeps the original.
      node.append(el('span', null, runErrorText(item.text)));
      if (errorLinkUrl(item.link)) {
        // The page that fixes the refusal (pricing, account settings), in the browser.
        const button = el('button', 'btn small primary', item.link.label || 'Open');
        button.addEventListener('click', () => window.open(errorLinkUrl(item.link)));
        node.append(button);
      }
      break;
    case 'note':
      node = el('div', 'note-card');
      node.append(icon('file'), el('span', null, item.text));
      break;
    case 'load-error': {
      const failure = loadFailures.get(item.sessionId) || { message: 'Something went wrong.', next: null };
      node = el('div', 'error-card load-error');
      const text = el('div', 'load-error-text');
      text.append(el('strong', null, 'This session could not be loaded.'), el('span', null, failure.message));
      const side = el('div', 'load-error-side');
      side.append(el('span', 'retry-in', S.loading.has(item.sessionId) ? 'Trying again…' : retryText(failure)));
      const retry = el('button', 'btn', 'Try again');
      retry.addEventListener('click', () => retryNow(item.sessionId));
      side.append(retry);
      node.append(text, side);
      break;
    }
    case 'footer':
      node = renderFooter(item);
      break;
    default:
      node = el('div');
  }
  item.node = node;
  return node;
}

// What the working line says, from the run's latest status event.
const STATUS_LABELS = {
  thinking: 'Thinking…',
  compacting: 'Compacting the conversation…',
  writing_code: 'Writing code…',
  writing_file: 'Writing a file…',
  editing_file: 'Editing a file…',
  writing_query: 'Writing a query…',
};

function workingText(run) {
  if (!run) return 'Working…';
  if (run.stopping) return 'Stopping…';
  return STATUS_LABELS[run.status] || 'Working…';
}

function updateWorkingLabel(sessionId) {
  if (sessionId !== S.current) return;
  const label = document.querySelector('.working .shimmer');
  if (label) label.textContent = workingText(S.running.get(sessionId));
}

function renderWorking(sessionId) {
  const run = S.running.get(sessionId);
  const node = el('div', 'working');
  node.append(el('span', 'spinner'), el('span', 'shimmer', workingText(run)), el('span', 'hint', ''));
  return node;
}

function renderRemoteWorking() {
  const node = el('div', 'working remote');
  node.append(el('span', 'spinner'), el('span', 'shimmer', 'Working in another app or the web chat…'),
    el('span', 'hint', remoteWorkingHint(S.current)));
  return node;
}

setInterval(() => {
  const run = S.current && S.running.get(S.current);
  const clock = document.querySelector('.working .hint');
  if (run && clock) clock.textContent = fmtDuration((Date.now() - run.started) / 1000);
}, 1000);

// The assistant's side of a turn gets one timestamp, above its first output.
function assistantStamp(sessionId) {
  const run = S.running.get(sessionId);
  if (!run || run.stamped) return;
  run.stamped = true;
  addItem(sessionId, { type: 'stamp', at: nowIso() });
}

// Streamed text is drawn at most once a frame, and only its blocks that
// changed (streamMarkdown).
// Web-chat chip markup, as an older server can still send it as text.
const LEAKED_MARKUP = /replace>>>>>|<span class='(custom-tooltip|tool-done-chip)/;

function appendText(sessionId, text) {
  if (LEAKED_MARKUP.test(text)) return;
  const items = transcriptOf(sessionId);
  const last = items[items.length - 1];
  if (last && last.type === 'assistant' && last.live) {
    last.text += text;
    if (!last.scheduled) {
      last.scheduled = true;
      requestAnimationFrame(() => {
        last.scheduled = false;
        if (sessionId !== S.current || !last.node || !last.node.isConnected) return;
        const stick = nearBottom();
        streamMarkdown(last.node.querySelector('.markdown'), last.text, last.live);
        if (stick) scrollToBottom();
      });
    }
    return;
  }
  if (!text.trim()) return;
  assistantStamp(sessionId);
  addItem(sessionId, { type: 'assistant', text, live: true });
}

// A message sent while a run works goes where its answer has got to: after
// the text and tool rows drawn so far, with the answer going on below it (the
// paragraph being written is closed, so more text starts a new one). Its
// `place` says where that was, for a replay of the run (lib/steer-place.js).
function putSteer(sessionId, item) {
  closeLiveText(sessionId);
  addItem(sessionId, item);
}

// A steer the run did not take: off the conversation again.
function takeBackSteer(sessionId, item) {
  const items = transcriptOf(sessionId);
  const at = items.indexOf(item);
  if (at >= 0) items.splice(at, 1);
  for (const flow of [S.running.get(sessionId), S.watching.get(sessionId)]) {
    if (flow && flow.heldSteers) flow.heldSteers = flow.heldSteers.filter((held) => held !== item);
  }
  if (item.node) item.node.remove();
  delete item.node;
}

function closeLiveText(sessionId) {
  for (const item of transcriptOf(sessionId)) {
    if (item.type !== 'assistant') continue;
    const wasLive = item.live;
    item.live = false;
    // Drawn as it came: what is still to draw, and any code drawn from an
    // older guess of its language, is drawn now for good.
    const body = wasLive && sessionId === S.current && item.node && item.node.isConnected
      && item.node.querySelector('.markdown');
    if (body && (!body.mdFinal || body.mdText !== item.text)) {
      const stick = nearBottom();
      streamMarkdown(body, item.text, false);
      if (stick) scrollToBottom();
    }
  }
}

// ── Footer with the token breakdown ────────────────────────────────────────
// What a run's price means, on hover: why a run cost nothing, above all.
function creditsWhy(usage, modelName) {
  const plan = (S.credits && S.credits.plan && S.credits.plan.name) || '';
  const planText = `Included in your ${plan || 'Unlimited'} plan: this model costs no credits in this app `
    + 'and on the web (fair use applies).';
  if (usage.billing === 'plan') return planText;
  if (usage.billing === 'byok') return 'Paid with your own API key for this provider: no credits.';
  if (usage.billing === 'free') return 'A free model: no credits.';
  if (Number(usage.credits) !== 0) return 'Credits this run cost. Your weekly allowance is used first, then your credits.';
  // A run loaded from the history does not say why; the model does.
  const model = S.models.find((m) => m.name === modelName || m.id === modelName);
  if (planIncludes(model)) return planText;
  if (model && !model.credits_per_20k_tokens) return 'A free model: no credits.';
  return 'This run cost no credits.';
}

function creditsLabel(usage, modelName) {
  const label = el('span', 'has-tip credits-label');
  label.tabIndex = 0;
  const n = Number(usage.credits);
  label.append(el('span', 'tip-anchor', `${fmtNum(usage.credits)} ${n === 1 ? 'credit' : 'credits'}`));
  const tip = el('span', 'tip tip-text', creditsWhy(usage, modelName));
  label.append(tip);
  return label;
}

function renderFooter(item) {
  const node = el('div', 'turn-footer');
  const usage = item.usage;
  if (item.model) node.append(el('span', null, modelLabel(item.model)));
  if (usage) {
    if (usage.credits != null) node.append(creditsLabel(usage, item.model));
    // Anthropic reports its cache tokens beside the prompt and OpenAI-compatible
    // providers report them inside it; COST knows which, so the total is right
    // for both. See promptParts in cost.js.
    const entry = entryOf(item.model);
    const parts = COST.promptParts(usage, {
      modelId: item.model, provider: entry && entry.provider ? entry.provider.name : '',
    });
    const output = usage.completion_tokens || 0;
    const total = parts.prompt + output;
    const tokens = el('span', 'has-tip');
    tokens.tabIndex = 0;
    tokens.append(el('span', 'tip-anchor', fmtTokens(total)));
    const tip = el('span', 'tip');
    const rows = [
      ['Input (not cached)', parts.fresh],
      ['Cache read', parts.cacheRead],
      ['Cache write', parts.cacheWrite],
      ['Output', output],
    ];
    if (usage.reasoning_tokens) rows.push(['of which reasoning', usage.reasoning_tokens, 'sub']);
    rows.push(['Total', total, 'total']);
    if (usage.context_tokens) rows.push(['Context used', usage.context_tokens, 'sub']);
    for (const [label, value, kind] of rows) {
      const line = el('span', `tip-row${kind ? ` ${kind}` : ''}`);
      line.append(el('span', null, label), el('b', null, fmtNum(value)));
      tip.append(line);
    }
    tokens.append(tip);
    node.append(tokens);
    if (usage.time_taken) node.append(el('span', null, fmtDuration(usage.time_taken)));
  }
  if (item.note) node.append(el('span', null, item.note));
  node.append(copyAnswerButton(item));
  return node;
}

// The turn's answer as Markdown, from the button at the end of its footer:
// every paragraph the agent wrote in that turn, without the tool steps.
function copyAnswerButton(footer) {
  const button = el('button', 'footer-copy');
  button.type = 'button';
  button.title = 'Copy this answer as Markdown';
  button.innerHTML = ICON.copy;
  const label = el('span', null, 'Copy');
  button.append(label);
  button.addEventListener('click', async () => {
    const items = transcriptOf(S.current);
    const index = items.indexOf(footer);
    const text = index >= 0 ? CF_SESSION_TOOLS.turnText(items, index) : '';
    if (!text) {
      label.textContent = 'Nothing to copy';
    } else {
      const res = await cf.copyText(text);
      label.textContent = res && res.ok ? 'Copied' : 'Could not copy';
      button.classList.toggle('done', Boolean(res && res.ok));
    }
    clearTimeout(button.timer);
    button.timer = setTimeout(() => {
      label.textContent = 'Copy';
      button.classList.remove('done');
    }, 1600);
  });
  return button;
}

// ── Sub-agents ─────────────────────────────────────────────────────────────
// With parallel_agents the agent hands tasks to sub-agents. Each is one row in
// the transcript; its own work (text, tool calls, approvals) is shown in the
// panel on the right, which opens by itself when one starts, as in the web chat.
function agentsOf(sessionId) {
  if (!S.agents.has(sessionId)) S.agents.set(sessionId, new Map());
  return S.agents.get(sessionId);
}

function agentWaiting(agent) {
  return agent.items.some((i) => i.type === 'tools' && i.tools.some((t) => t.status === 'waiting'));
}

function agentState(agent) {
  if (agent.status === 'running' && agentWaiting(agent)) return 'waiting';
  return agent.status;
}

const AGENT_STATE_LABELS = {
  running: 'Working', waiting: 'Needs approval', done: 'Done', failed: 'Failed', cancelled: 'Stopped',
};

function ensureAgent(sessionId, id, fields = {}) {
  const agents = agentsOf(sessionId);
  let agent = agents.get(id);
  if (!agent) {
    agent = { id, sessionId, role: 'Sub-agent', task: '', model: null, status: 'running', items: [],
      credits: null, summary: '', callId: null, loaded: true, taskOpen: false };
    agents.set(id, agent);
  }
  Object.assign(agent, fields);
  return agent;
}

function parentToolOf(agent) {
  const tools = transcriptOf(agent.sessionId).filter((i) => i.type === 'tools').flatMap((g) => g.tools);
  return tools.find((t) => (agent.callId && t.id === agent.callId) || t.agentId === agent.id) || null;
}

// Something about a sub-agent changed: its row in the transcript and the panel.
// `textOnly`: it wrote more of its answer. Its row says how it is doing, not
// what it writes, so the row stays as it is; and in the panel only the
// paragraph being written is drawn again (streamPanelText).
let panelFrame = 0;
let panelWhole = false;   // the next frame redraws the whole panel
function agentChanged(sessionId, agentId, { textOnly = false } = {}) {
  const agent = agentsOf(sessionId).get(agentId);
  if (!agent) return;
  if (!textOnly) {
    const parent = parentToolOf(agent);
    if (parent) refreshItem(sessionId, parent.group);
  }
  // A file in the panel is not drawn again for what a sub-agent writes.
  if (sessionId !== S.current || !S.panel.open || S.panel.view === 'file') return;
  if (!textOnly) panelWhole = true;
  if (panelFrame) return;
  panelFrame = requestAnimationFrame(() => {
    panelFrame = 0;
    const whole = panelWhole;
    panelWhole = false;
    if (whole || !streamPanelText()) renderPanel();
  });
}

// The sub-agent shown in the panel wrote more: its newest paragraph is drawn
// again, or added. False when the panel is not showing what this assumes, and
// has to be drawn whole.
function streamPanelText() {
  const panel = $('agentsPanel');
  const body = panel.querySelector('.ap-body');
  const agent = S.current ? agentsOf(S.current).get(S.panel.agentId) : null;
  if (panel.hidden || !body || !agent || !agent.loaded || panel.dataset.agent !== agent.id) return false;
  const last = agent.items[agent.items.length - 1];
  // Text always ends an answer with a paragraph: without one, the text that
  // came was another sub-agent's, which shows nothing here.
  if (!last || last.type !== 'assistant') return true;
  const stick = panelAtBottom(body);
  const shown = last.node && body.contains(last.node) ? last.node.querySelector('.markdown') : null;
  if (shown) {
    streamMarkdown(shown, last.text, agent.status === 'running');
  } else {
    // A new paragraph: after the step before it, or first under the card.
    const before = agent.items[agent.items.length - 2];
    const anchor = before ? before.node : body.querySelector('.ap-card');
    if (!anchor || !body.contains(anchor) || body.querySelector('.ap-empty')) return false;
    const node = el('div', 'msg assistant');
    const markdown = el('div', 'markdown');
    streamMarkdown(markdown, last.text, agent.status === 'running');
    node.append(markdown);
    last.node = node;
    anchor.after(node);
  }
  if (stick) body.scrollTop = body.scrollHeight;
  return true;
}

// A paragraph in the panel already drawn as it stands is moved into the new
// panel rather than drawn again: a sub-agent's answer can be long.
function panelItemNode(item) {
  if (item.type === 'assistant' && item.node) {
    const markdown = item.node.querySelector('.markdown');
    if (markdown && markdown.mdFinal && markdown.mdText === item.text) return item.node;
  }
  return renderItem(item);
}

function agentAppendText(agent, text) {
  if (!text) return;
  const last = agent.items[agent.items.length - 1];
  if (last && last.type === 'assistant') last.text += text;
  else agent.items.push({ type: 'assistant', text });
}

function agentAddTool(agent, tool) {
  const last = agent.items[agent.items.length - 1];
  if (last && last.type === 'tools') {
    tool.group = last;
    last.tools.push(tool);
    return;
  }
  const group = { type: 'tools', sessionId: agent.sessionId, agentId: agent.id, tools: [tool], open: false };
  tool.group = group;
  agent.items.push(group);
}

// ── Panel width ────────────────────────────────────────────────────────────
// The panel on the right can be widened with its two header buttons or by
// dragging its left edge. The chosen width is remembered between runs.
const PANEL_WIDTH_KEY = 'cf.panel-width';
const PANEL_MIN_WIDTH = 280;
const PANEL_STEP = 80;
let panelWidth = null;      // px once the user has chosen one; null = the default

const panelWidthMax = () => Math.max(PANEL_MIN_WIDTH, Math.round(window.innerWidth * 0.8));

function storedPanelWidth() {
  if (panelWidth != null) return panelWidth;
  try {
    const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY));
    if (Number.isFinite(saved) && saved > 0) panelWidth = saved;
  } catch { /* nothing remembered */ }
  return panelWidth;
}

function applyPanelWidth(px) {
  panelWidth = Math.round(Math.min(panelWidthMax(), Math.max(PANEL_MIN_WIDTH, px)));
  document.documentElement.style.setProperty('--agents-panel-width', `${panelWidth}px`);
  return panelWidth;
}

function savePanelWidth() {
  try { localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth)); } catch { /* kept for this run only */ }
}

function restorePanelWidth() {
  const saved = storedPanelWidth();
  if (saved != null) applyPanelWidth(saved);
}

function stepPanelWidth(direction) {
  const panel = $('agentsPanel');
  const current = panelWidth != null ? panelWidth
    : panel && !panel.hidden ? Math.round(panel.getBoundingClientRect().width) : 380;
  applyPanelWidth(current + direction * PANEL_STEP);
  savePanelWidth();
}

// Dragging the edge: the pointer events live on the document, so the drag
// survives the panel being re-rendered while a sub-agent is working.
function startPanelDrag(event) {
  const panel = $('agentsPanel');
  if (!panel || event.button !== 0) return;
  event.preventDefault();
  const startX = event.clientX;
  const startWidth = Math.round(panel.getBoundingClientRect().width);
  document.body.classList.add('panel-resizing');
  const move = (e) => {
    e.preventDefault();
    applyPanelWidth(startWidth + (startX - e.clientX));
  };
  const up = () => {
    document.body.classList.remove('panel-resizing');
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
    savePanelWidth();
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}

function openPanel(agentId) {
  S.panel = { ...S.panel, open: true, view: 'agents', agentId: agentId || S.panel.agentId };
  renderPanel();
  const agent = S.current && agentsOf(S.current).get(S.panel.agentId);
  if (agent && !agent.loaded) loadAgent(agent);
}

// Following the end of the panel: a redraw keeps it there.
const panelAtBottom = (body) => body.scrollHeight - body.scrollTop - body.clientHeight < 80;

function closePanel() {
  S.panel = { ...S.panel, open: false };
  renderPanel();
}

async function loadAgent(agent) {
  if (agent.loading) return;
  agent.loading = true;
  try {
    const data = await call(cf.agent, { sessionId: agent.sessionId, agentId: agent.id });
    Object.assign(agent, {
      role: data.role || agent.role,
      task: data.task || '',
      model: data.model || agent.model,
      credits: data.credits,
      summary: data.summary || '',
      status: data.error ? 'failed' : 'done',
      items: data.text ? [{ type: 'assistant', text: data.text, history: true }] : [],
      loaded: true,
    });
  } catch (err) {
    agent.items = [{ type: 'error', text: `Could not load this sub-agent: ${err.message}` }];
    agent.loaded = true;
  } finally {
    agent.loading = false;
  }
  agentChanged(agent.sessionId, agent.id);
}

function renderAgentTool(tool) {
  const agent = agentsOf(tool.group.sessionId).get(tool.agentId);
  const state = agent ? agentState(agent) : tool.status;
  const iconState = state === 'waiting' ? 'waiting' : state === 'running' ? 'running'
    : state === 'done' ? 'done' : state === 'cancelled' ? 'cancelled' : 'failed';
  const node = el('div', `tool agent-tool ${iconState}`);
  const head = el('button', 'tool-head');
  head.title = 'Open in the sub-agents panel';
  const role = (agent && agent.role) || (tool.arguments && tool.arguments.role) || 'Sub-agent';
  const verb = el('span', 'tool-verb');
  verb.append(icon('robot'), ` ${role}`);
  verb.style.display = 'inline-flex';
  verb.style.alignItems = 'center';
  verb.style.gap = '6px';
  head.append(statusIcon(iconState), verb,
    el('span', 'tool-target', firstLine((tool.arguments && tool.arguments.task) || '')),
    toolMeta(tool), el('span', 'tool-open-panel', 'View'));
  head.addEventListener('click', () => openPanel(tool.agentId));
  node.append(head);
  return node;
}

// The panel's frame: the edge to drag, and a header with a title, `extra`
// buttons, the width buttons and the close button.
function panelHeader(panel, { iconName, title, count = null, extra = [] }) {
  panel.replaceChildren();
  const grip = el('div', 'ap-resizer');
  grip.title = 'Drag to resize the panel';
  grip.addEventListener('pointerdown', startPanelDrag);
  panel.append(grip);
  const head = el('div', 'ap-head drag');
  const close = el('button', 'icon-button');
  close.title = 'Close the panel';
  close.innerHTML = ICON.x;
  close.addEventListener('click', closePanel);
  const widthGroup = el('div', 'ap-width');
  const narrower = el('button', 'icon-button');
  narrower.title = 'Make the panel narrower';
  narrower.innerHTML = ICON.narrower;
  narrower.addEventListener('click', () => stepPanelWidth(-1));
  const wider = el('button', 'icon-button');
  wider.title = 'Make the panel wider';
  wider.innerHTML = ICON.wider;
  wider.addEventListener('click', () => stepPanelWidth(1));
  widthGroup.append(narrower, wider);
  const mark = icon(iconName, 'icon');
  mark.style.cssText = 'width:16px;height:16px;color:var(--accent)';
  head.append(mark, el('span', 'ap-title', title));
  if (count != null) head.append(el('span', 'ap-count', String(count)));
  head.append(el('div', 'top-spacer'), ...extra, widthGroup, close);
  panel.append(head);
  return head;
}

// The panel shows the session's sub-agents, or a file the conversation
// links to (12-files.js): the file when it was the last asked for, or when
// there is nothing else to show.
function renderPanel() {
  const panel = $('agentsPanel');
  const app = document.querySelector('.app');
  const agents = S.current ? [...agentsOf(S.current).values()] : [];
  const file = panelFile();
  const showFile = S.panel.open && Boolean(file) && (S.panel.view === 'file' || !agents.length);
  const show = showFile || (S.panel.open && agents.length > 0);
  const was = !panel.hidden;
  panel.hidden = !show;
  panel.setAttribute('aria-label', showFile ? 'File' : 'Sub-agents');
  app.classList.toggle('with-panel', show);
  // The panel takes room from the middle: the sidebar gives some back if it must.
  if (was !== show) applySidebarWidth(sidebarWidth ?? SIDEBAR_DEFAULT);
  if (!show) return;
  if (showFile) {
    renderFilePanel(panel, file, agents);
    return;
  }
  if (!agents.some((a) => a.id === S.panel.agentId)) S.panel.agentId = agents[agents.length - 1].id;
  const agent = agents.find((a) => a.id === S.panel.agentId);

  const keepScroll = panel.querySelector('.ap-body');
  const wasAtBottom = keepScroll ? panelAtBottom(keepScroll) : true;
  const oldTop = keepScroll ? keepScroll.scrollTop : 0;
  const sameAgent = panel.dataset.agent === agent.id;

  const extra = file ? [fileBarButton('file', `Show ${file.data ? file.data.name : baseName(file.shown)}`, showFilePanel)] : [];
  panelHeader(panel, { iconName: 'robot', title: 'Sub-agents', count: agents.length, extra });
  panel.dataset.agent = agent.id;
  delete panel.dataset.file;

  if (agents.length > 1) {
    const tabs = el('div', 'ap-tabs');
    for (const item of agents) {
      const tab = el('button', `ap-tab${item.id === agent.id ? ' selected' : ''}`);
      tab.title = item.task || item.role;
      tab.append(el('span', `agent-dot ${agentState(item)}`), el('span', null, item.role));
      tab.addEventListener('click', () => openPanel(item.id));
      tabs.append(tab);
    }
    panel.append(tabs);
  }

  const body = el('div', 'ap-body');
  const card = el('div', 'ap-card');
  const role = el('div', 'ap-role');
  const state = agentState(agent);
  role.append(icon('robot'), el('span', null, agent.role),
    el('span', `ap-state ${state}`, AGENT_STATE_LABELS[state] || state));
  card.append(role);
  const meta = el('div', 'ap-meta');
  if (agent.model) meta.append(el('span', null, agent.model));
  if (agent.credits != null) meta.append(el('span', null, `${fmtNum(agent.credits)} ${Number(agent.credits) === 1 ? 'credit' : 'credits'}`));
  if (meta.childNodes.length) card.append(meta);
  if (agent.task) {
    card.append(el('div', 'ap-label', 'Task'));
    const task = el('div', `ap-task${agent.taskOpen ? ' open' : ''}`, agent.task);
    card.append(task);
    if (agent.task.length > 280) {
      const toggle = el('button', 'ap-task-toggle', agent.taskOpen ? 'Show less' : 'Show all');
      toggle.addEventListener('click', () => {
        agent.taskOpen = !agent.taskOpen;
        renderPanel();
      });
      card.append(toggle);
    }
  }
  body.append(card);

  if (!agent.loaded) {
    body.append(el('div', 'ap-empty', 'Loading…'));
  } else {
    for (const item of agent.items) body.append(panelItemNode(item));
    if (!agent.items.length && agent.status !== 'running') {
      body.append(el('div', 'ap-empty', 'This sub-agent left no transcript.'));
    }
  }
  if (agent.status === 'running') {
    const working = el('div', 'ap-working');
    working.append(el('span', 'spinner'), el('span', 'shimmer',
      state === 'waiting' ? 'Waiting for your approval…' : (agent.statusText || 'Working…')));
    body.append(working);
  }
  if (agent.summary && agent.status !== 'running') body.append(el('div', 'ap-summary', agent.summary));
  panel.append(body);
  body.scrollTop = !sameAgent || wasAtBottom ? body.scrollHeight : oldTop;
}

function onAgentEvent(sessionId, event, data) {
  const agentId = data.agent_id;
  if (!agentId) return;
  const agents = agentsOf(sessionId);
  const opening = !agents.has(agentId);
  switch (event) {
    case 'subagent.started': {
      const agent = ensureAgent(sessionId, agentId, {
        role: data.role || 'Sub-agent', task: data.task || '', model: data.model || null,
        callId: data.call_id || null, status: 'running',
      });
      const parent = parentToolOf(agent);
      if (parent) {
        parent.agentId = agentId;
        refreshItem(sessionId, parent.group);
      }
      // As in the web chat: the panel opens when a sub-agent starts, unless
      // it shows a file the user opened.
      if (sessionId === S.current && opening
        && (!S.panel.open || (S.panel.view !== 'file' && !agents.get(S.panel.agentId)))) openPanel(agentId);
      break;
    }
    case 'subagent.text':
      agentAppendText(ensureAgent(sessionId, agentId), data.text || '');
      // A new sub-agent has a row to draw; one already known only wrote more.
      if (!opening) {
        agentChanged(sessionId, agentId, { textOnly: true });
        return;
      }
      break;
    case 'subagent.status': {
      const agent = ensureAgent(sessionId, agentId);
      agent.statusText = data.state === 'started' ? (STATUS_LABELS[data.kind] || null) : null;
      break;
    }
    case 'subagent.done': {
      const agent = ensureAgent(sessionId, agentId);
      Object.assign(agent, {
        status: data.cancelled ? 'cancelled' : data.ok === false ? 'failed' : 'done',
        credits: data.credits != null ? data.credits : agent.credits,
        summary: data.summary || '',
        model: data.model || agent.model,
        statusText: null,
      });
      break;
    }
    case 'tool.call': {
      const agent = ensureAgent(sessionId, agentId);
      if (!findTool(sessionId, data.id)) {
        agentAddTool(agent, {
          id: data.id, name: data.name, arguments: data.arguments || {},
          status: data.executor === 'client' ? 'queued' : 'running',
          ...S.running.get(sessionId)?.replayTools?.get(data.id),
        });
      }
      break;
    }
    case 'tool.result': {
      const tool = findTool(sessionId, data.id);
      if (tool) {
        tool.status = tool.status === 'denied' ? 'denied' : data.ok ? 'done' : 'failed';
        tool.output = data.output;
      }
      break;
    }
    default:
      return;
  }
  agentChanged(sessionId, agentId);
}

// Only a page on the server this app talks to: the link comes in an API error.
function errorLinkUrl(link) {
  if (!link || typeof link.url !== 'string') return null;
  try {
    const url = new URL(link.url);
    return url.origin === originOf(S.settings.apiBase) && /^https?:$/.test(url.protocol) ? url.href : null;
  } catch { return null; }
}
