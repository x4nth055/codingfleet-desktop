'use strict';
/* global cf, marked, DOMPurify, hljs */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. The composer: voice, the cost estimate, the prompt, the git and background pills.

// ── Voice input ────────────────────────────────────────────────────────────
// Click the microphone to record, click again to stop; the text is typed into
// the composer where the cursor is. The recording goes to CodingFleet to be
// transcribed and is not kept.
const MAX_RECORDING_MS = 120_000;
const voice = {
  recorder: null, stream: null, chunks: [], state: 'idle', started: 0, timer: null, cancelled: false,
  sendAfter: false, // Send was pressed while recording: send once the words are in
};

function renderMic() {
  const button = $('micButton');
  if (!button) return;
  button.classList.toggle('recording', voice.state === 'recording');
  button.classList.toggle('busy', voice.state === 'transcribing');
  button.disabled = voice.state === 'transcribing';
  if (voice.state === 'recording') {
    const secs = Math.floor((Date.now() - voice.started) / 1000);
    button.replaceChildren(el('span', 'rec-dot'), el('span', 'rec-time',
      `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`));
    button.title = 'Stop and type what you said (Esc cancels)';
  } else if (voice.state === 'transcribing') {
    button.replaceChildren(el('span', 'spinner small'));
    button.title = 'Turning your recording into text…';
  } else {
    button.replaceChildren(icon('mic'));
    button.title = 'Voice input';
  }
}

async function toggleVoice() {
  if (voice.state === 'recording') return stopVoice();
  if (voice.state !== 'idle') return undefined;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    showBanner(err && err.name === 'NotFoundError'
      ? 'No microphone was found.'
      : 'The microphone could not be used. Check that Windows lets apps use it (Settings → Privacy → Microphone).');
    return undefined;
  }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    .find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  Object.assign(voice, { recorder, stream, chunks: [], state: 'recording', started: Date.now(), cancelled: false });
  recorder.addEventListener('dataavailable', (event) => { if (event.data.size) voice.chunks.push(event.data); });
  recorder.addEventListener('stop', finishVoice);
  recorder.start(1000);
  updateSendButton();
  voice.timer = setInterval(() => {
    if (Date.now() - voice.started >= MAX_RECORDING_MS) stopVoice();
    else renderMic();
  }, 500);
  renderMic();
  return undefined;
}

function stopVoice(cancel = false) {
  if (voice.state !== 'recording') return;
  voice.cancelled = cancel;
  if (cancel) voice.sendAfter = false;
  clearInterval(voice.timer);
  voice.recorder.stop();
  for (const track of voice.stream.getTracks()) track.stop();
}

async function finishVoice() {
  // The recorder can stop by itself (the microphone was unplugged).
  clearInterval(voice.timer);
  const { chunks, recorder, cancelled } = voice;
  Object.assign(voice, { recorder: null, stream: null, chunks: [], state: cancelled ? 'idle' : 'transcribing' });
  renderMic();
  updateSendButton();
  if (cancelled || !chunks.length) {
    voice.state = 'idle';
    voice.sendAfter = false;
    renderMic();
    updateSendButton();
    return;
  }
  let heard = false;
  const blob = new Blob(chunks, { type: (recorder && recorder.mimeType) || 'audio/webm' });
  try {
    const data = new Uint8Array(await blob.arrayBuffer());
    const result = await call(cf.transcribe, { data, type: blob.type });
    heard = Boolean(insertIntoPrompt((result && result.text) || ''));
  } catch (err) {
    showBanner(`Your recording could not be turned into text: ${err.message}`);
  } finally {
    voice.state = 'idle';
    renderMic();
    updateSendButton();
  }
  const send = voice.sendAfter;
  voice.sendAfter = false;
  if (send && heard) sendMessage();
  else if (send) showBanner('Nothing was heard in your recording, so nothing was sent.');
}

// Send while recording: stop, type the words, then send. While the words
// are still on their way, it sends once they arrive.
function sendAfterVoice() {
  if (voice.state === 'idle') return false;
  voice.sendAfter = true;
  if (voice.state === 'recording') stopVoice();
  updateSendButton();
  return true;
}

function insertIntoPrompt(text) {
  text = text.trim();
  if (!text) return false;
  const prompt = $('prompt');
  const start = prompt.selectionStart ?? prompt.value.length;
  const end = prompt.selectionEnd ?? prompt.value.length;
  const before = prompt.value.slice(0, start);
  const after = prompt.value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  prompt.value = before + lead + text + tail + after;
  const caret = (before + lead + text).length;
  prompt.focus();
  prompt.setSelectionRange(caret, caret);
  rememberDraft();
  autosize();
  updateSendButton();
  return true;
}

// ── What a run will cost ───────────────────────────────────────────────────
// An estimate, not a quote. The server sizes the run from the account's own last
// messages (GET /v1/cost_estimate), and cost.js, which has no state and its own
// tests, prices that size on a model. On Auto the server picks per message, so
// there the session's own earlier runs are the only guide.
// When the high end reaches WARN_CREDITS the composer stops and offers an
// included model first.
// Kept behind COST: 09-navigation.js has its own fromHistory, for transcripts.
const COST = window.CF_COST;
const { WARN_CREDITS } = COST;
const roundCredits = COST.round;

// What a model costs here: nothing when the plan covers it or it is free.
function effectiveRate(model) {
  if (!model) return null;
  if (planIncludes(model)) return 0;
  return model.credits_per_20k_tokens || 0;
}

function contextTokensOf(sessionId) {
  const session = sessionId ? S.sessions.find((s) => s.id === sessionId) : null;
  return (session && session.context && session.context.tokens) || 0;
}

// What this session's past runs on this model really cost, scaled to the
// conversation's size now. Nothing to say until a run has finished.
// modelId null means any model: on Auto the server picks per message, so what
// the session has cost so far is the only honest guide.
function historyEstimate(sessionId, modelId, contextNow) {
  if (!sessionId) return null;
  const sameModel = (i) => !modelId || !i.model || i.model === modelId
    || modelLabel(i.model) === modelLabel(modelId);
  const past = transcriptOf(sessionId)
    .filter((i) => i.type === 'footer' && i.usage && Number(i.usage.credits) > 0 && sameModel(i))
    .slice(-3)
    .map((i) => ({ credits: Number(i.usage.credits), contextTokens: i.usage.context_tokens || 0 }));
  return COST.fromHistory(past, contextNow);
}

const RUN_SIZE_PAUSE = 600;    // ms without a key before the size is asked again
const RUN_SIZE_WAIT = 2500;    // ms a message waits for its estimate, at most
// The server's last answer, and what it was asked about.
const runSize = { key: '', answer: null, asking: null, timer: 0 };

// The prompt counts by its order of size, so a new letter asks nothing. The
// session's context changes with every run, so a finished run asks again.
function runSizeQuestion({ sessionId, modelId, promptText }) {
  return JSON.stringify([sessionId || '', modelId, Math.round(Math.log2(String(promptText || '').length + 1)),
    contextTokensOf(sessionId)]);
}

/** The size of this run, or null when the server does not say. */
function loadRunSize(about) {
  const key = runSizeQuestion(about);
  if (runSize.answer && runSize.key === key) return Promise.resolve(runSize.answer);
  if (runSize.asking && runSize.asking.key === key) return runSize.asking.promise;
  const promise = call(cf.costEstimate, {
    session: about.sessionId || '', model: about.modelId, promptChars: String(about.promptText || '').length,
  }).catch(() => null).then((answer) => {
    if (runSize.asking && runSize.asking.key === key) runSize.asking = null;
    if (!answer || !answer.billed_tokens) return null;
    runSize.key = key;
    runSize.answer = answer;
    return answer;
  });
  runSize.asking = { key, promise };
  return promise;
}

/** @returns {{known: boolean, credits?: {low, typical, high}, basis?: string, model?: object, answer?: object}} */
function estimateRun({ sessionId, modelId }, answer = runSize.answer) {
  if (!modelId || modelId === 'auto') {
    const past = historyEstimate(sessionId, null, contextTokensOf(sessionId));
    if (!past) return { known: false, basis: 'auto' };
    return { ...past, known: true, model: null,
      credits: { low: past.credits, typical: past.credits, high: past.credits } };
  }
  const model = findModel(modelId);
  if (!model) return { known: false, basis: 'unknown' };
  const rate = effectiveRate(model);
  if (rate === 0) {
    return { known: true, credits: { low: 0, typical: 0, high: 0 }, basis: planIncludes(model) ? 'plan' : 'free', model };
  }
  if (!answer) return { known: false, basis: 'asking' };
  return { known: true, credits: COST.priceOf(answer.billed_tokens, rate), basis: 'messages', model, answer };
}

// Where the numbers come from, in words.
function estimateBasis(estimate) {
  if (estimate.basis === 'history') {
    return `Estimated from this session's last ${estimate.runs === 1 ? 'run' : `${estimate.runs} runs`}.`;
  }
  const { messages = 0, in_this_chat: here = 0 } = estimate.answer.based_on || {};
  if (messages < 5) return 'Estimated from similar messages of other users, because you have few of your own yet.';
  return `Estimated from your last ${messages} messages${here ? `, ${here} of them in this session` : ''}.`;
}

// The pill beside the model button: what this run looks likely to cost. It
// sits next to the model because that is what it depends on, and it stays put
// when the sub-agent panel opens.
function updateCostHint() {
  const pill = $('costPill');
  if (!pill) return;
  const about = { sessionId: S.current, modelId: S.model, promptText: $('prompt').value };
  const model = about.modelId && about.modelId !== 'auto' ? findModel(about.modelId) : null;
  if (model && effectiveRate(model) && runSize.key !== runSizeQuestion(about)) {
    clearTimeout(runSize.timer);
    runSize.timer = setTimeout(() => loadRunSize(about).then((answer) => { if (answer) drawCostHint(); }), RUN_SIZE_PAUSE);
  }
  drawCostHint();
}

function drawCostHint() {
  const pill = $('costPill');
  const estimate = estimateRun({ sessionId: S.current, modelId: S.model });
  // Nothing to say yet: Auto before its first run, a model we do not know, or
  // no answer from the server.
  if (!estimate.known) {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  pill.classList.toggle('high', estimate.credits.high >= WARN_CREDITS);
  // The pill is a price and nothing else. A word like "Included" took the place
  // of the number, which is the one thing this is here to say.
  if (!estimate.credits.high) {
    pill.textContent = '0 cr';
    pill.title = estimate.basis === 'plan'
      ? 'Your plan covers this model: this run costs no credits.'
      : 'A free model: this run costs no credits.';
    return;
  }
  const weekly = estimate.answer && estimate.answer.weekly_total;
  pill.textContent = `≈ ${COST.range(estimate.credits)} cr`;
  pill.title = `This run will probably use ${COST.range(estimate.credits)} credits`
    + `${weekly ? ` (${COST.percent(estimate.credits, weekly)} of your week)` : ''}. ${estimateBasis(estimate)}`;
}

// A button has no room for the effort: "Claude Opus 5.6", not "... High".
const shortName = (model) => (model.family && model.family.name) || model.name;

// The weekly quota as a bar: used already, this run, and what it can reach.
function costQuota(estimate) {
  const answer = estimate.answer;
  if (!answer) return null;
  const { weekly_total: total, weekly_remaining: left, credits: balance } = answer;
  const box = el('div', 'cost-quota');
  if (!total) {
    if (balance == null) return null;
    box.append(el('div', 'cost-left', `You have ${fmtNum(balance)} credits.`));
    return box;
  }
  const width = (n) => Math.min(100, Math.max(0, (n / total) * 100));
  const used = width(total - left);
  const low = Math.min(width(estimate.credits.low), 100 - used);
  const more = Math.min(width(estimate.credits.high - estimate.credits.low), 100 - used - low);
  const share = el('div', 'cost-share');
  share.append(el('strong', null, COST.percent(estimate.credits, total)), ' of your weekly quota');
  const bar = el('div', 'cost-bar');
  bar.setAttribute('aria-hidden', 'true');
  for (const [name, size] of [['used', used], ['low', low], ['high', more]]) {
    const part = el('i', name);
    part.style.width = `${size}%`;
    bar.append(part);
  }
  box.append(share, bar, el('div', 'cost-left',
    `${fmtNum(Math.round(left))} of ${fmtNum(Math.round(total))} credits left this week`
    + `${estimate.credits.high >= left ? '. This run can use all of them.' : ''}`));
  return box;
}

// Above the threshold, offer an included model before spending.
// Resolves 'send', 'cancel', or a model id to switch to and then send.
function costDialog({ estimate, included, paid }) {
  return new Promise((resolve) => {
    const overlay = el('div', 'overlay confirm-overlay');
    const modal = el('div', 'modal cost-modal');
    modal.setAttribute('role', 'alertdialog');
    modal.append(el('h2', 'confirm-title', `This run could use ${COST.range(estimate.credits)} credits`));
    const quota = costQuota(estimate);
    if (quota) modal.append(quota);
    const score = estimate.model && estimate.model.intelligence_index;
    const on = estimate.model
      ? `On ${estimate.model.name}${score ? ` (intelligence ${score}/100)` : ''}. ` : '';
    const note = estimate.model ? 'About 1 in 4 such runs uses more.'
      : 'The real cost depends on how much work the agent does. Choose a model instead of Auto to see cheaper ones here.';
    modal.append(el('p', 'confirm-text', `${on}${estimateBasis(estimate)} ${note}`));

    const main = included || paid;
    if (main) {
      modal.append(el('div', 'cost-lead', 'Send it with a cheaper model'));
      const list = el('div', 'cost-options');
      for (const alt of [included, paid].filter(Boolean)) {
        const row = el('button', `menu-item cost-option${alt === included ? ' included' : ''}`);
        const text = el('div', 'mi-main');
        // The same run, priced at this model instead: the whole point is the gap.
        const price = COST.priceOf(estimate.answer.billed_tokens, effectiveRate(alt));
        const less = Math.round((1 - effectiveRate(alt) / effectiveRate(estimate.model)) * 100);
        text.append(el('div', 'mi-name', alt.name), el('div', 'mi-sub', price.high
          ? `≈ ${COST.range(price)} credits instead of ${COST.range(estimate.credits)} — ${less}% less`
          : 'Included in your plan: 0 credits'));
        row.append(text, modelColumns(
          alt.supports_vision,
          alt.intelligence_index || 0,
          planIncludes(alt) ? includedPill() : creditRange([alt]),
          modelStats([alt], alt.name),
        ));
        row.addEventListener('click', () => close(alt.id));
        list.append(row);
      }
      modal.append(list);
    }

    const cancel = el('button', 'btn', 'Cancel');
    const send = el('button', 'btn', estimate.model ? `Stay with ${shortName(estimate.model)}` : 'Send anyway');
    const actions = el('div', 'modal-actions');
    actions.append(el('div', 'bar-spacer'), cancel, send);
    const primary = main ? el('button', 'btn primary', `Send with ${shortName(main)}`) : null;
    if (primary) {
      primary.addEventListener('click', () => close(main.id));
      actions.append(primary);
    }
    modal.append(actions);
    overlay.append(modal);

    const close = (answer) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(answer);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close('cancel');
      }
    };
    document.addEventListener('keydown', onKey, true);
    cancel.addEventListener('click', () => close('cancel'));
    send.addEventListener('click', () => close('send'));
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close('cancel'); });
    document.body.append(overlay);
    setTimeout(() => (primary || cancel).focus(), 0);
  });
}

// Whether a model can take this run: the pictures attached to it, and a
// conversation of this size.
function fitsRun(model, sessionId) {
  const pictures = S.attachments.some((a) => a.kind === 'image');
  if (pictures && !model.supports_vision) return false;
  return !model.context_window || contextTokensOf(sessionId) < model.context_window * 0.9;
}

/** False when the person decided not to send after seeing the price. */
async function clearedToSpend(sessionId, promptText) {
  const about = { sessionId, modelId: S.model, promptText };
  const model = S.model && S.model !== 'auto' ? findModel(S.model) : null;
  let answer = null;
  if (model) {
    if (!effectiveRate(model)) return true;
    // No answer in time, or none at all: the run starts. A guess made up here
    // would warn about the wrong runs.
    answer = await Promise.race([loadRunSize(about), new Promise((r) => { setTimeout(r, RUN_SIZE_WAIT, null); })]);
  }
  const estimate = estimateRun(about, answer);
  if (!estimate.known || estimate.credits.high < WARN_CREDITS) return true;
  // On Auto there is no chosen model to be dearer than, so there is nothing to
  // recommend: the warning still stands, without a list.
  const offers = estimate.model
    ? COST.pickAlternatives(S.models, estimate.model, effectiveRate, (m) => fitsRun(m, sessionId)) : {};
  const reply = await costDialog({ estimate, ...offers });
  if (reply === 'cancel') return false;
  if (reply !== 'send') {
    chooseModel(reply);
    $('prompt').value = promptText;
    autosize();
  }
  return true;
}

// ── Composer ───────────────────────────────────────────────────────────────
// Each session keeps the message typed but not sent, and so does the new
// session. They are kept on this computer, across restarts.
const DRAFTS_KEY = 'cf.drafts';
const drafts = (() => {
  try { return JSON.parse(localStorage.getItem(DRAFTS_KEY)) || {}; } catch { return {}; }
})();
let draftTimer = null;
const draftKey = (id) => id || 'new';

function storeDrafts() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts)); } catch { /* kept for this run only */ }
  }, 300);
}

// Keeps what the composer holds now as the draft of session `id`.
function rememberDraft(id = S.current) {
  const text = $('prompt').value;
  if (text.trim()) drafts[draftKey(id)] = text;
  else delete drafts[draftKey(id)];
  storeDrafts();
}

function forgetDraft(id) {
  delete drafts[draftKey(id)];
  storeDrafts();
}

function restoreDraft() {
  $('prompt').value = drafts[draftKey(S.current)] || '';
  autosize();
  updateSendButton();
}

function autosize() {
  const prompt = $('prompt');
  prompt.style.height = 'auto';
  prompt.style.height = `${Math.min(prompt.scrollHeight, 240)}px`;
}

function renderComposer() {
  const session = currentSession();
  // A run of this app, or one followed from another client: both are steered.
  const running = Boolean(S.current && (S.running.has(S.current) || watchedRunId(S.current)));
  const prompt = $('prompt');
  prompt.placeholder = running
    ? 'Send a message to steer the agent while it works…'
    : planOf() ? 'Describe what to plan…'
    : session ? 'Reply to CodingFleet…' : 'Ask CodingFleet to build, fix or explain something…';

  const sandbox = session ? session.executor !== 'client' : S.draftSandbox;
  const cwd = session ? local(session.id).cwd : (sandbox ? null : S.draftCwd);
  const folder = $('folderButton');
  // A session in a worktree is shown by its folder, with the branch beside it.
  const home = session ? homeOf(session.id) : cwd;
  const branchTag = sandbox ? null : worktreeTag(session ? session.id : null);
  folder.replaceChildren(
    icon(sandbox ? 'sparkle' : 'folder'),
    el('span', null, sandbox ? cloudButtonLabel(session) : home ? baseName(home) : 'Choose folder'),
    ...(branchTag ? [branchTag] : []),
    icon('caret', 'icon caret'),
  );
  folder.title = sandbox ? cloudButtonTitle(session) : (cwd || 'Choose where this session runs');

  const modelButton = $('modelButton');
  modelButton.replaceChildren(...modelButtonParts(S.model));
  modelButton.title = 'Model';

  const effortParts = effortButtonParts(S.model);
  const effortButton = $('effortButton');
  effortButton.hidden = !effortParts;
  if (effortParts) {
    effortButton.replaceChildren(...effortParts);
    effortButton.title = 'Thinking effort';
  }

  $('attachButton').replaceChildren(icon('plus'));
  $('attachButton').setAttribute('aria-label', 'Attach');
  const mode = modeOf();
  $('permButton').replaceChildren(icon(mode.icon), el('span', null, mode.name), icon('caret', 'icon caret'));
  $('permButton').classList.toggle('plan', mode.id === 'plan');
  $('permButton').title = mode.id === 'plan'
    ? `The agent answers with a plan. Its commands follow ${MODES[S.permission].name} (${altLabel()}P: turn plan mode off)`
    : `What the agent may do without asking (${altLabel()}P: plan mode)`;

  renderPlan();

  $('hint').textContent = running ? 'Enter to steer' : '';
  updateSendButton(); // and the cost hint with it
  ensureGit();
  if (typeof ensureGithub === 'function') ensureGithub();
  renderBackground();
}

function updateSendButton() {
  updateCostHint();
  const running = Boolean(S.current && S.running.has(S.current));
  const hasText = Boolean($('prompt').value.trim());
  const uploading = S.attachments.some((a) => a.status === 'uploading');
  const send = $('send');
  if (voice.state !== 'idle') {
    // Recording: Send stops it, types the words, and sends them.
    send.classList.remove('stop');
    send.innerHTML = ICON.arrowUp;
    send.disabled = voice.sendAfter;
    send.title = voice.sendAfter ? 'Sends as soon as your words are typed'
      : voice.state === 'recording' ? 'Stop recording and send what you said' : 'Send once your words are typed';
    return;
  }
  // A run followed from another client is steered from here, never stopped.
  const steering = running || Boolean(watchedRunId(S.current));
  const stop = running && !hasText;
  send.classList.toggle('stop', stop);
  send.innerHTML = stop ? ICON.stop : ICON.arrowUp;
  send.title = stop ? 'Stop' : steering ? 'Steer (Enter)' : 'Send (Enter)';
  send.disabled = (!stop && !hasText) || S.sending;
  send.title = uploading && !stop ? 'Sends once the files finish uploading' : send.title;
}

// ── Uncommitted changes, above the prompt ─────────────────────────────────
// The folder a session works in may be a git repository. When it is, and when
// something in it is uncommitted, the composer says by how much — "+531 −12" —
// and a click lists the files and shows any one file's diff. A sandbox session
// runs on CodingFleet's servers, so it has no changes here to show.
let gitFetching = null;
let gitRetryAt = 0;
let gitStamp = 0;

// Which folder's changes this window is showing: the session on screen, or the
// folder a new session would start in. Null when there is nothing to look at.
function gitTarget() {
  const session = currentSession();
  if (session) {
    if (session.executor !== 'client') return null;
    const cwd = local(session.id).cwd;
    return cwd ? { sessionId: session.id, cwd } : null;
  }
  if (S.draftSandbox || !S.draftCwd) return null;
  return { sessionId: null, cwd: S.draftCwd };
}

// A session and the folder it works in: moving the session to another folder
// is a different set of changes, even though it is the same session.
const gitTag = (target) => `${target.sessionId || 'draft'}|${target.cwd}`;

function ensureGit() {
  const bar = $('changes');
  if (!bar) return;
  const target = gitTarget();
  if (!target || typeof cf.gitStatus !== 'function') {
    if (S.git) {
      S.git = null;
      S.gitFor = '';
      S.gitDiffs.clear();
    }
    renderChanges();
    return;
  }
  const tag = gitTag(target);
  if (S.gitFor === tag) {
    renderChanges();
    return;
  }
  if (gitFetching === tag || Date.now() < gitRetryAt) return;
  gitFetching = tag;
  // The last folder's count is not this folder's: it goes before the new one
  // arrives, rather than sitting there wrong while the answer travels.
  if (S.git) {
    S.git = null;
    // No folder's count is held now: coming back to the last one asks again.
    S.gitFor = '';
    S.gitDiffs.clear();
    renderChanges();
  }
  const arg = target.sessionId ? { sessionId: target.sessionId, cwd: target.cwd } : { cwd: target.cwd };
  call(cf.gitStatus, arg).then((summary) => {
    if (gitFetching === tag) gitFetching = null;
    const now = gitTarget();
    if (!now || gitTag(now) !== tag) return; // the window moved on
    S.gitFor = tag;
    S.git = { ...summary, stamp: ++gitStamp };
    renderChanges();
    // Only now is it known whether the folder can have a worktree: its tag beside the folder's name.
    if (!target.sessionId && typeof worktreeWanted === 'function' && worktreeWanted(target.cwd)) renderComposer();
  }).catch(() => {
    if (gitFetching === tag) gitFetching = null;
    // A folder that vanished, or a slow repository: ask again later, not in a
    // loop while the composer is painted.
    gitRetryAt = Date.now() + 15_000;
  });
}

// ── Background commands ────────────────────────────────────────────────────
// A dev server or watcher the agent started keeps running after its run; the
// pill above the prompt says so and can stop it. The main process owns the
// processes (core/background.js) and says when the list changes.
const backgroundBySession = new Map(); // session id -> jobs, newest first
// session id -> a cloud session's preview address: the permanent
// <name>.codingfleet.app of the app its sandbox runs, shown while the app
// answers ('live') and while a visit can start it again ('asleep').
const previewBySession = new Map();
const previewAskedAt = new Map(); // session id -> when the server was last asked, or told us
let backgroundOpen = false;

// The main process asks about a preview each minute only while it is live. A
// sleeping one wakes when somebody visits it, here or in any browser, so the
// window asks again when the user comes back to the session or to the app,
// and for a while after they open the address.
const PREVIEW_ASK_MS = 10_000;        // not more often, whatever the reason
const PREVIEW_WAKE_ASK_MS = 4000;     // while a sleeping preview starts
const PREVIEW_WAKE_WATCH_MS = 150_000;
// The owner's link in open_url is good for 10 minutes on the server.
const PREVIEW_LINK_MS = 8 * 60_000;
let previewWatch = null;

function onBackgroundChanged({ sessionId, jobs, preview }) {
  backgroundBySession.set(sessionId, jobs || []);
  // Only a cloud session's list says anything about a preview.
  if (preview !== undefined) {
    previewBySession.set(sessionId, preview || null);
    previewAskedAt.set(sessionId, Date.now());
  }
  if (sessionId === S.current) renderBackground();
}

// Ask the server again for a cloud session's preview. The answer comes back
// through onBackgroundChanged. `force`: now, even if it was just asked.
async function askPreview(sessionId, force = false) {
  // Only a cloud session that answered once has an entry here.
  if (!sessionId || !previewBySession.has(sessionId) || typeof cf.backgroundJobs !== 'function') return;
  if (!force && Date.now() - (previewAskedAt.get(sessionId) || 0) < PREVIEW_ASK_MS) return;
  previewAskedAt.set(sessionId, Date.now());
  try {
    await call(cf.backgroundJobs, sessionId);
  } catch { /* the row stays as it was */ }
}

// After the user opened a sleeping preview: ask until it is live.
function watchPreviewWake(sessionId) {
  clearInterval(previewWatch);
  const until = Date.now() + PREVIEW_WAKE_WATCH_MS;
  previewWatch = setInterval(() => {
    const preview = previewBySession.get(sessionId);
    if (!preview || preview.state === 'live' || Date.now() > until) {
      clearInterval(previewWatch);
      previewWatch = null;
      return;
    }
    askPreview(sessionId, true);
  }, PREVIEW_WAKE_ASK_MS);
}

// The row of a preview address: the address, its state, Copy and Open.
function previewRow(preview) {
  const live = preview.state === 'live';
  const row = el('div', 'bg-preview');
  const open = async (event) => {
    if (event.shiftKey) {
      window.open(preview.url);
    } else {
      const sessionId = S.current;
      let now = preview;
      // An old owner's link no longer skips the notice page: get a new one.
      if (Date.now() - (previewAskedAt.get(sessionId) || 0) > PREVIEW_LINK_MS) {
        await askPreview(sessionId, true);
        now = previewBySession.get(sessionId) || preview;
      }
      openInAppBrowser(now.open_url || now.url);
    }
    if (!live) watchPreviewWake(S.current);
  };
  const link = el('button', 'bg-preview-link', preview.host || preview.url);
  link.type = 'button';
  link.title = live
    ? 'The app that runs in this session\'s sandbox. The address stays the same. Click to open it (Shift+click: in your own browser).'
    : 'The sandbox is asleep. Opening this address starts it and the app again (about half a minute).';
  link.addEventListener('click', open);
  const copy = el('button', 'btn small');
  copy.title = 'Copy the address to give to somebody';
  copy.append(icon('copy'), el('span', null, 'Copy'));
  copy.addEventListener('click', async () => {
    try {
      await call(cf.copyText, preview.url);
      copy.lastChild.textContent = 'Copied';
    } catch (err) {
      showBanner(err.message);
    }
    setTimeout(() => { copy.lastChild.textContent = 'Copy'; }, 1500);
  });
  const visit = el('button', 'btn small');
  visit.title = 'Open it in the app\'s browser (Shift+click: in your own browser)';
  visit.append(icon('external'), el('span', null, 'Open'));
  visit.addEventListener('click', open);
  const actions = el('div', 'bg-actions');
  actions.append(copy, visit);
  row.append(el('span', live ? 'bg-dot' : 'bg-dot off'), icon('globe'), link,
    el('span', 'bg-sub', live ? 'Preview · live' : 'Preview · asleep, starts when opened'), actions);
  return row;
}

function uptime(since) {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

// ' · stops in 4m' for a job started with stop_after.
function stopsIn(job) {
  if (!job.stopAfter || !job.started) return '';
  const left = job.started + job.stopAfter * 1000 - Date.now();
  return left > 0 ? ` · stops in ${uptime(Date.now() - left)}` : '';
}

function renderBackground() {
  const box = $('bgJobs');
  if (!box) return;
  const jobs = (S.current && backgroundBySession.get(S.current)) || [];
  const running = jobs.filter((j) => j.status === 'running');
  const preview = (S.current && previewBySession.get(S.current)) || null;
  if (!running.length) {
    backgroundOpen = false;
    box.hidden = !preview;
    if (preview) box.replaceChildren(previewRow(preview));
    return;
  }
  box.hidden = false;
  const pill = el('button', 'changes-pill bg-pill');
  pill.type = 'button';
  pill.title = 'Commands the agent started in the background. Click to see or stop them.';
  pill.append(el('span', 'bg-dot'), el('span', null,
    `${running.length} running in the background`), icon('caret', 'icon caret'));
  pill.addEventListener('click', () => { backgroundOpen = !backgroundOpen; renderBackground(); });
  const parts = preview ? [previewRow(preview), pill] : [pill];
  if (backgroundOpen) {
    const list = el('div', 'bg-list');
    for (const job of running) {
      const open = bgLogOpen === job.id;
      const row = el('div', `bg-row${open ? ' open' : ''}`);
      // The row itself unfolds the log; its buttons do their own thing.
      const text = el('button', 'bg-text');
      text.type = 'button';
      text.title = open ? 'Hide the output' : 'Show the output as it comes';
      text.append(el('code', 'bg-command', job.command), el('span', 'bg-sub',
        `${job.id} · running ${uptime(job.started)}${stopsIn(job)}${job.pid ? ` · pid ${job.pid}` : ''}`));
      const last = String(job.tail || '').trim().split(/\r?\n/).pop();
      if (last && !open) text.append(el('span', 'bg-tail', last.slice(0, 200)));
      text.addEventListener('click', () => toggleBackgroundLog(job.id));
      const actions = el('div', 'bg-actions');
      // A dev server that said where it listens: open it in the browser.
      if (job.url) {
        const visit = el('button', 'btn small');
        visit.title = `Open ${job.url} in the app's browser (Shift+click: in your own browser)`;
        visit.append(icon('external'), el('span', null, 'Open'));
        visit.addEventListener('click', (event) => (event.shiftKey ? window.open(job.url) : openInAppBrowser(job.url)));
        actions.append(visit);
      }
      const stop = el('button', 'btn small danger', 'Stop');
      stop.addEventListener('click', async () => {
        stop.disabled = true;
        stop.textContent = 'Stopping…';
        try {
          await call(cf.stopBackground, { sessionId: S.current, id: job.id });
        } catch (err) {
          stop.disabled = false;
          stop.textContent = 'Stop';
          showBanner(err.message);
        }
      });
      actions.append(stop);
      row.append(chevron(), text, actions);
      list.append(row);
      if (open) {
        const log = el('pre', 'bg-log');
        log.id = 'bgLog';
        log.textContent = bgLogText || 'Waiting for output…';
        list.append(log);
      }
    }
    parts.push(list);
  }
  box.replaceChildren(...parts);
  const log = $('bgLog');
  if (log) log.scrollTop = log.scrollHeight;
}

// ── The output of a background command, as it comes ────────────────────────
// One log open at a time, read every second while it shows. Reading it here
// does not count as the agent reading it: read_background still sees it all.
let bgLogOpen = null;   // job id
let bgLogText = '';
let bgLogTimer = null;

function toggleBackgroundLog(id) {
  const opening = bgLogOpen !== id;
  bgLogOpen = opening ? id : null;
  bgLogText = '';
  clearInterval(bgLogTimer);
  bgLogTimer = null;
  renderBackground();
  if (!opening) return;
  const sessionId = S.current;
  const tick = async () => {
    const alive = (backgroundBySession.get(sessionId) || []).some((j) => j.id === id && j.status === 'running');
    if (bgLogOpen !== id || S.current !== sessionId || $('bgJobs').hidden || !alive) {
      clearInterval(bgLogTimer);
      if (bgLogOpen === id) bgLogOpen = null;
      return;
    }
    let tail;
    try { tail = await call(cf.backgroundTail, { sessionId, id }); } catch { return; }
    if (!tail || bgLogOpen !== id) return;
    const text = `${tail.cut ? '…\n' : ''}${tail.text}`;
    if (text === bgLogText) return;
    bgLogText = text;
    const log = $('bgLog');
    if (!log) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    log.textContent = text || 'No output yet.';
    if (atEnd) log.scrollTop = log.scrollHeight;
  };
  tick();
  bgLogTimer = setInterval(tick, 1000);
}

// A session opened after the app started: ask once which of its jobs run.
// Opened again: its preview may have gone to sleep or started since.
async function loadBackground(sessionId) {
  if (sessionId && backgroundBySession.has(sessionId)) return askPreview(sessionId);
  if (!sessionId || typeof cf.backgroundJobs !== 'function') return;
  try {
    backgroundBySession.set(sessionId, await call(cf.backgroundJobs, sessionId));
    if (sessionId === S.current) renderBackground();
  } catch { /* the pill stays hidden */ }
}

function renderChanges() {
  const bar = $('changes');
  if (!bar) return;
  const summary = S.git;
  if (!summary || !summary.repo || !summary.files.length) {
    bar.hidden = true;
    if (!$('changesMenu').hidden) $('changesMenu').hidden = true;
    return;
  }
  bar.hidden = false;
  const repo = summary.repo;
  const branch = repo.branch || repo.commit || 'detached';
  const files = summary.files.length;
  const pill = $('changesPill');
  pill.title = `${files} uncommitted file${files === 1 ? '' : 's'} in ${repo.name} (${branch})`
    + `\n+${summary.added} −${summary.removed} lines\nClick to see the files and their diffs`;
  pill.replaceChildren(
    icon('branch'),
    el('span', 'changes-branch', branch),
    el('span', 'changes-files', `${files} file${files === 1 ? '' : 's'}`),
    el('span', 'add', `+${summary.added}`),
    el('span', 'del', `−${summary.removed}`),
  );
  if (!$('changesMenu').hidden && $('changesList').dataset.stamp !== String(summary.stamp)) renderChangesMenu();
}

function openChangesMenu() {
  if (!S.git || !S.git.repo || !S.git.files.length) return;
  closeMenus();
  placeMenu($('changesMenu'), $('changesPill'));
  renderChangesMenu();
  $('changesMenu').hidden = false;
}

function renderChangesMenu() {
  const menu = $('changesMenu');
  const summary = S.git;
  if (!summary || !summary.repo || !summary.files.length) {
    menu.hidden = true;
    return;
  }
  const repo = summary.repo;
  const files = summary.files.length;
  const branch = repo.branch || repo.commit || 'detached';

  const head = $('changesHead');
  const title = el('div', 'mi-main');
  title.append(
    el('div', 'ch-title', `${files} uncommitted file${files === 1 ? '' : 's'}`),
    el('div', 'ch-sub', `${repo.name} · ${branch}${repo.noCommits ? ' · no commits yet' : ''}`),
  );
  const stats = el('span', 'ch-stats');
  stats.append(el('span', 'add', `+${summary.added}`), el('span', 'del', `−${summary.removed}`));
  const again = el('button', 'icon-button');
  again.title = 'Check again';
  again.append(icon('refresh'));
  again.addEventListener('click', () => reloadGit());
  head.replaceChildren(title, stats, again);

  const list = $('changesList');
  const keep = list.scrollTop;
  list.dataset.stamp = String(summary.stamp);
  list.replaceChildren();
  for (const file of summary.files) {
    const row = changesRow(file);
    // Paths are the repository's: a right-click opens the file's menu (12-files.js).
    if (repo.root) row.dataset.filePath = `${repo.root}/${file.path}`;
    list.append(row);
    if (S.gitOpen.has(file.path)) list.append(gitDiffWrap(file.path));
  }
  if (summary.truncated) {
    list.append(el('div', 'diff-note', `Only the first ${files} changed files are listed.`));
  }
  list.scrollTop = keep;

  const foot = $('changesFoot');
  const where = el('span', 'ch-path', repo.root);
  where.title = repo.root;
  const open = el('button', 'btn small', 'Open folder');
  open.addEventListener('click', () => cf.openFolder(repo.root));
  foot.replaceChildren(where, open);
}

function changesRow(file) {
  const open = S.gitOpen.has(file.path);
  const row = el('button', `file-row${open ? ' open' : ''}`);
  const slash = file.path.lastIndexOf('/');
  const name = el('span', 'file-name');
  if (slash >= 0) name.append(el('span', 'file-dir', file.path.slice(0, slash + 1)));
  name.append(file.path.slice(slash + 1));
  row.append(name);
  if (file.status && file.status !== 'modified') row.append(el('span', 'file-badge', file.status));
  if (file.binary) row.append(el('span', 'file-badge', 'no diff'));
  const stats = el('span', 'file-stats');
  stats.append(el('span', 'add', `+${file.added}`), el('span', 'del', `−${file.removed}`));
  row.append(stats, chevron());
  row.addEventListener('click', () => toggleGitFile(file.path, row));
  return row;
}

function gitDiffWrap(path) {
  const wrap = el('div', 'file-diff');
  wrap.append(gitDiffBox(path));
  return wrap;
}

function toggleGitFile(path, row) {
  const next = row.nextElementSibling;
  const holder = next && next.classList.contains('file-diff') ? next : null;
  if (S.gitOpen.has(path)) {
    S.gitOpen.delete(path);
    row.classList.remove('open');
    if (holder) holder.remove();
    return;
  }
  S.gitOpen.add(path);
  row.classList.add('open');
  row.after(gitDiffWrap(path));
}

function gitDiffBox(path) {
  const known = S.gitDiffs.get(path);
  if (known) return gitDiffNode(known);
  const box = el('div', 'diff');
  box.append(el('div', 'diff-note', 'Loading the diff…'));
  loadGitDiff(path, box);
  return box;
}

// A file whose diff holds no lines — a mode change, most of the time — says so
// rather than unfolding an empty box.
function gitDiffNode(file) {
  if (!file.binary && !file.hunks.length) {
    return el('div', 'diff-note', file.untracked ? 'This file is empty.' : 'No lines changed: only the file’s mode or name.');
  }
  return renderDiff(file);
}

function loadGitDiff(path, box) {
  const target = gitTarget();
  if (!target) return;
  call(cf.gitDiff, { ...target, path }).then((file) => {
    S.gitDiffs.set(path, file);
    if (box.isConnected) box.replaceWith(gitDiffNode(file));
  }).catch((err) => {
    box.replaceChildren(el('div', 'diff-note', err.message));
  });
}

// Asked for by the refresh button, and after the folder changes underfoot.
function reloadGit() {
  S.gitFor = '';
  S.gitDiffs.clear();
  gitRetryAt = 0;
  ensureGit();
}

function onGitChanged({ sessionId, cwd, summary }) {
  const target = gitTarget();
  const tag = `${sessionId || 'draft'}|${cwd}`;
  if (!target || gitTag(target) !== tag) return;
  // A diff already unfolded stays as it is unless the numbers under it moved.
  const before = new Map((S.git && S.git.files ? S.git.files : []).map((f) => [f.path, `${f.added}:${f.removed}`]));
  // A folder that is not a repository has no files list at all.
  const files = (summary && summary.files) || [];
  if (files.length !== before.size
    || files.some((f) => before.get(f.path) !== `${f.added}:${f.removed}`)) {
    S.gitDiffs.clear();
  }
  S.gitFor = tag;
  S.git = { ...summary, stamp: ++gitStamp };
  renderChanges();
  if (typeof githubGitChanged === 'function') githubGitChanged();
}

// `dismiss` changes what the closing button says and does besides closing.
function showBanner(text, actions = [], dismiss = {}) {
  const banner = $('banner');
  banner.replaceChildren(el('span', null, text));
  for (const action of actions) {
    const button = el('button', 'btn', action.label);
    button.addEventListener('click', action.run);
    banner.append(button);
  }
  const close = el('button', 'btn', dismiss.label || 'Dismiss');
  close.addEventListener('click', () => {
    hideBanner();
    if (dismiss.run) dismiss.run();
  });
  banner.append(close);
  banner.hidden = false;
}

function hideBanner() {
  $('banner').hidden = true;
}

// ── 5-hour limit strip ─────────────────────────────────────────────────────
// Past the 5-hour limit on Unlimited models, credits pay for a run's model or a
// free model answers it, and its notice says so. The limit is the account's, not a session's, so the strip
// is one for the window and stays until the models are back, restarts included.
const POOL_CAP_KEY = 'cf.poolCap';
const POOL_CAP_DISMISSED_KEY = 'cf.poolCapDismissed';
let poolCapTimer = null;

function readPoolCap(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function writePoolCap(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* kept for this run only */ }
}

function notePoolCap(notice) {
  const cap = CF_POOL_CAP.capFromNotice(notice);
  if (!cap) return;
  writePoolCap(POOL_CAP_KEY, cap);
  renderPoolCap();
}

function forgetPoolCap() {
  writePoolCap(POOL_CAP_KEY, null);
  writePoolCap(POOL_CAP_DISMISSED_KEY, null);
  renderPoolCap();
}

// `preview` (--shot-menu=poolcap) draws a strip without storing anything.
function renderPoolCap(preview = null) {
  const strip = $('capStrip');
  clearTimeout(poolCapTimer);
  const cap = preview || readPoolCap(POOL_CAP_KEY);
  if (!CF_POOL_CAP.capVisible(cap, preview ? null : readPoolCap(POOL_CAP_DISMISSED_KEY))) {
    strip.hidden = true;
    return;
  }
  const urls = S.credits?.plan?.urls || {};
  const link = (label, url, primary) => {
    const button = el('button', `btn small${primary ? ' primary' : ''}`, label);
    button.addEventListener('click', () => window.open(url));
    return button;
  };
  strip.replaceChildren(icon('hourglass', 'cap-icon'), el('span', 'cap-text', CF_POOL_CAP.capText(cap)));
  if (cap.upgrade) {
    strip.append(link('Upgrade', urls.plans || `${originOf(S.settings.apiBase)}/pricing/`, true));
  }
  strip.append(link('Buy credits', creditsUrl(urls)));
  const close = el('button', 'icon-button');
  close.title = 'Hide until Unlimited models are back';
  close.innerHTML = ICON.x;
  close.addEventListener('click', () => {
    if (preview) { strip.hidden = true; return; }
    writePoolCap(POOL_CAP_DISMISSED_KEY, { until: cap.until, uses: cap.uses });
    renderPoolCap();
  });
  strip.append(close);
  strip.hidden = false;
  // Once a minute for the countdown, and once more when the models are back.
  poolCapTimer = setTimeout(() => renderPoolCap(preview),
    Math.max(1000, Math.min(60000, cap.until - Date.now() + 500)));
}

async function pickFolder() {
  const dir = await call(cf.pickFolder);
  if (!dir) return null;
  S.draftCwd = dir;
  S.init.state.lastCwd = dir;
  cf.setState({ lastCwd: dir });
  renderMain();
  return dir;
}

async function sendMessage() {
  if (sendAfterVoice()) return;
  const prompt = $('prompt');
  const text = prompt.value.trim();
  if (!text || S.sending) return;
  const typedIn = S.current;
  if (!S.settings.hasKey) {
    openSettings(true);
    return;
  }
  hideBanner();

  // A run of this app, or one another client started and this window follows:
  // the message steers it. The followed one is named, since it is not ours.
  const followed = S.current && !S.running.has(S.current) ? watchedRunId(S.current) : null;
  if (S.current && (S.running.has(S.current) || followed)) {
    const id = S.current;
    if (S.attachments.some((a) => a.kind === 'file')) {
      showBanner('Only images can be sent while the agent works. Attach other files to your next message.');
      return;
    }
    prompt.value = '';
    forgetDraft(typedIn);
    autosize();
    updateSendButton();
    let steerFiles = [];
    let shown = null;
    try {
      steerFiles = await readyAttachments(id);
      if (uploadedIds(steerFiles).length > 3) throw new Error('At most 3 images can be sent while the agent works.');
      // Drawn at once where the answer has got to, the answer going on below
      // it; taken back if the run does not take it.
      const flow = S.running.get(id) || watchOf(id);
      shown = { type: 'user', text, steer: true, at: nowIso(), files: steerFiles, place: CF_STEER.livePlace(flow) };
      putSteer(id, shown);
      await call(cf.steerRun, {
        sessionId: id, message: withReferences(text, steerFiles), files: uploadedIds(steerFiles),
        ...(followed ? { runId: followed } : {}),
      });
      clearAttachments();
    } catch (err) {
      if (shown) takeBackSteer(id, shown);
      prompt.value = text;
      rememberDraft();
      autosize();
      showBanner(err.message);
    }
    updateSendButton();
    return;
  }

  // A costly run says so before it starts, and offers cheaper models.
  // Already sending: a message that waits for the 5-hour limit must not start under the question.
  S.sending = true;
  updateSendButton();
  let cleared = false;
  try {
    cleared = await clearedToSpend(S.current, text);
  } finally {
    if (!cleared) {
      S.sending = false;
      updateSendButton();
    }
  }
  if (!cleared) return;
  let id = S.current;
  let started = false;
  let created = false; // a session was made for this send
  let sentFiles = [];
  let sendTarget = attachTarget().key;
  try {
    checkAttachments(sendTarget);
    if (!id) {
      // No folder means a cloud sandbox: the tools run on CodingFleet instead.
      const cwd = S.draftSandbox ? null : (S.draftCwd || (await pickFolder()));
      if (!cwd && !S.draftSandbox) return;
      // The spec its sandbox is built from, when one is chosen (12-sandboxes.js).
      const sandboxSpec = cwd ? null : chosenSpecId();
      if (sandboxSpec && !(await specReadyToSend(sandboxSpec))) return;
      let session;
      try {
        // A git worktree of its own, when chosen for this folder (12-worktree.js).
        const worktree = Boolean(cwd) && draftWorktree();
        if (worktree) flashHint('Making a git worktree for this session…', 8000);
        session = await call(cf.createSession, { cwd, model: S.model, label: text, sandboxSpec, worktree });
      } catch (err) {
        if (err.code === 'spec_not_found') {
          specVanished();
          err.message = 'The sandbox spec you chose no longer exists. Choose another from the folder button, '
            + 'or send again to use the standard image.';
        }
        throw err;
      }
      S.init.state.sessions[session.id] = session.local || { cwd: cwd || null, label: text.slice(0, 80) };
      S.sessions.unshift(session);
      S.transcripts.set(session.id, []);
      S.loaded.add(session.id);
      id = session.id;
      S.current = id;
      draftPlanTo(id);
      // What was attached to the draft belongs to the session it became: if an
      // upload fails now, the others can still be sent with the next try.
      const createdTarget = attachTarget().key;
      for (const item of S.attachments) if (item.target === sendTarget) item.target = createdTarget;
      sendTarget = createdTarget;
      created = true;
      if (session.agentsFile) {
        transcriptOf(id).push({
          type: 'note',
          text: `Following ${session.agentsFile} from this folder.`,
        });
      }
      if (session.memoryEntries) {
        transcriptOf(id).push({
          type: 'note',
          text: `Project memory: ${session.memoryEntries} ${session.memoryEntries === 1 ? 'entry' : 'entries'} from earlier sessions here.`,
        });
      }
    } else {
      const session = currentSession();
      if (session && session.executor === 'client' && !local(id).cwd) {
        const cwd = await call(cf.pickFolder);
        if (!cwd) return;
        await call(cf.setFolder, { sessionId: id, cwd });
        S.init.state.sessions[id] = { ...local(id), cwd };
      }
    }

    sentFiles = await readyAttachments(id, sendTarget);
    prompt.value = '';
    forgetDraft(typedIn);
    autosize();
    dropLimitStops(id);
    const plan = planOf(id);
    transcriptOf(id).push({ type: 'user', text, at: nowIso(), files: sentFiles, ...(plan ? { plan } : {}) });
    clearAttachments();
    dropWatch(id);
    const session = S.sessions.find((s) => s.id === id);
    const sent = {
      message: plan ? CF_PLAN.withPlan(withReferences(text, sentFiles)) : withReferences(text, sentFiles), model: S.model,
      executor: session ? session.executor : 'client', files: uploadedIds(sentFiles), ...(plan ? { plan } : {}),
    };
    S.running.set(id, { runId: null, started: Date.now(), turnStart: transcriptOf(id).length, sent });
    started = true;
    if (session) session.last_used_at = nowIso();
    renderSidebar();
    renderMain();
    await call(cf.startRun, { sessionId: id, ...sent });
    S.init.state.sessions[id] = { ...local(id), model: S.model };
    loadCredits(); // the run now holds one of the account's run slots
  } catch (err) {
    if (started) {
      S.running.delete(id);
      const items = transcriptOf(id);
      if (items.length && items[items.length - 1].type === 'user') items.pop();
      // Back into the composer, to send again.
      if (sentFiles.length && !S.attachments.length) {
        S.attachments = sentFiles;
        renderAttachments();
      }
      renderMain();
    } else if (created) {
      // The session exists although nothing was sent: show it, with what was typed.
      // The text now belongs to it, not to the next new session.
      forgetDraft(typedIn);
      renderSidebar();
      renderMain();
    }
    if (!prompt.value) {
      prompt.value = text;
      rememberDraft();
      autosize();
    }
    showBanner(err.message);
  } finally {
    S.sending = false;
    renderComposer();
  }
}

async function stopRun() {
  const id = S.current;
  const run = id && S.running.get(id);
  if (!run) return;
  run.stopping = true;
  const label = document.querySelector('.working .shimmer');
  if (label) label.textContent = 'Stopping…';
  const res = await cf.cancelRun(id);
  if (!res.ok) {
    run.stopping = false;
    if (label) label.textContent = 'Working…';
    showBanner(res.error.message);
  }
}
