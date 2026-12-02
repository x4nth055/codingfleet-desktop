'use strict';
// ── Free trial limit: the strip and the stop screen ────────────────────────
// A free trial may spend a fixed dollar amount of real model cost before its
// first payment (lib/trial-cap.js). At that amount the account has the Free
// plan limits. The strip above the composer says so while it lasts, and the
// stop screen offers "Start my plan now": it shows the amount first, then ends
// the trial, which charges the saved card.
let trialCap = null;          // what the server last said, when the limit is reached
let trialCapSeen = null;      // the trial the dialog already opened for in this run
let trialCapOverlay = null;
let trialCapBusy = false;
// The two server calls: GET reads the price, POST charges it. A screenshot run
// (--shot-menu=trialcap-confirm) puts sample data here.
let trialCapAction = (method, state) => call(cf.billingAction,
  { id: state.subscriptionId, action: 'start_now', method });

// `source`: a run's notice, a refused run, or the answer of /v1/credits.
function noteTrialCap(source, { open = true } = {}) {
  if (!CF_TRIAL_CAP.mentions(source)) return;
  const state = CF_TRIAL_CAP.stateFrom(source);
  if (!state) {
    // Only /v1/credits says "no limit": the first payment arrived.
    if (source.plan && trialCap) {
      trialCap = null;
      renderTrialStrip();
    }
    return;
  }
  trialCap = state;
  renderTrialStrip();
  if (open && !trialCapOverlay && CF_TRIAL_CAP.shouldOpen(state, trialCapSeen)) openTrialCap(state);
}

function renderTrialStrip() {
  const strip = $('trialStrip');
  if (!trialCap) {
    strip.hidden = true;
    return;
  }
  const button = el('button', 'btn small primary', trialCap.canStartNow ? 'Start my plan now' : 'See details');
  button.addEventListener('click', () => openTrialCap(trialCap));
  strip.replaceChildren(
    el('span', 'trial-dot'),
    el('span', 'cap-text', 'Free trial limit reached. Your account has the Free plan limits.'),
    button,
  );
  strip.hidden = false;
}

function closeTrialCap() {
  if (trialCapBusy || !trialCapOverlay) return;
  document.removeEventListener('keydown', onTrialCapKey, true);
  trialCapOverlay.remove();
  trialCapOverlay = null;
}

function onTrialCapKey(event) {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  closeTrialCap();
}

function trialCapModal(eyebrow, title) {
  const modal = trialCapOverlay.firstChild;
  const close = el('button', 'icon-button trial-close');
  close.title = 'Close';
  close.innerHTML = ICON.x;
  close.addEventListener('click', closeTrialCap);
  modal.replaceChildren(close, el('p', 'trial-eyebrow', eyebrow), el('h2', 'trial-title', title));
  return modal;
}

function trialCapActions(...buttons) {
  const actions = el('div', 'trial-actions');
  actions.append(...buttons);
  return actions;
}

function billingUrl() {
  const urls = (S.credits && S.credits.plan && S.credits.plan.urls) || {};
  return urls.billing || `${originOf(S.settings.apiBase)}/billing/`;
}

// Step 1: what happened.
function openTrialCap(state) {
  if (!state) return;
  trialCapSeen = state.subscriptionId;
  if (!trialCapOverlay) {
    trialCapOverlay = el('div', 'overlay');
    const modal = el('div', 'modal trial-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    trialCapOverlay.append(modal);
    trialCapOverlay.addEventListener('mousedown', (event) => {
      if (event.target === trialCapOverlay) closeTrialCap();
    });
    document.addEventListener('keydown', onTrialCapKey, true);
    document.body.append(trialCapOverlay);
  }
  const modal = trialCapModal('Free trial', 'You reached the free trial limit');
  const numbers = CF_TRIAL_CAP.figures(state);
  const figures = el('p', 'trial-figures');
  figures.append(el('b', null, numbers.used), ' used', el('span', 'trial-sep', '·'),
    `${numbers.included} included in the trial`);
  const meter = el('div', 'trial-meter');
  meter.append(el('span'));
  const start = state.canStartNow
    ? el('button', 'btn primary wide', 'Start my plan now')
    : el('button', 'btn primary wide', 'Open Billing');
  start.addEventListener('click', () => {
    if (state.canStartNow) confirmTrialStart(state);
    else window.open(billingUrl());
  });
  const later = el('button', 'btn wide', 'Continue with the Free plan');
  later.addEventListener('click', closeTrialCap);
  modal.append(
    meter, figures,
    el('p', 'trial-text', 'This is the real cost of the AI models you ran during the trial. '
      + 'Your account now has the Free plan limits.'),
    trialCapActions(start, later),
  );
  const note = CF_TRIAL_CAP.waitNote(state);
  if (note) modal.append(el('p', 'trial-note', note));
  setTimeout(() => start.focus(), 0);
}

// Step 2: the amount, before any charge.
async function confirmTrialStart(state) {
  const modal = trialCapModal('Start your plan now', state.plan || 'Your plan');
  const rows = el('dl', 'trial-rows');
  const row = (label, value) => {
    const line = el('div');
    const dd = el('dd', null, value);
    line.append(el('dt', null, label), dd);
    rows.append(line);
    return dd;
  };
  const amount = row('Charged today', '…');
  const card = row('Card', CF_TRIAL_CAP.cardLabel(state.card));
  const error = el('p', 'trial-error');
  error.hidden = true;
  const pay = el('button', 'btn primary wide', 'Pay and start');
  pay.disabled = true;
  const back = el('button', 'btn wide', 'Back');
  back.addEventListener('click', () => { if (!trialCapBusy) openTrialCap(state); });
  modal.append(
    rows,
    el('p', 'trial-text', 'Your free trial ends now. We charge your card this amount at once, '
      + 'and your plan starts immediately.'),
    error,
    trialCapActions(pay, back),
  );
  const fail = (text) => {
    error.textContent = text;
    error.hidden = false;
  };
  let preview;
  try {
    preview = await trialCapAction('GET', state);
  } catch (err) {
    fail(err.message || 'The price could not be read. Try again in a minute.');
    return;
  }
  if (!pay.isConnected) return;       // the dialog moved on
  amount.textContent = preview.amount;
  card.textContent = CF_TRIAL_CAP.cardLabel(preview.card || state.card);
  if (preview.renews_at) row('Next payment', CF_TRIAL_CAP.day(preview.renews_at));
  pay.textContent = `Pay ${preview.amount} and start`;
  pay.disabled = false;
  pay.addEventListener('click', async () => {
    if (trialCapBusy) return;
    trialCapBusy = true;
    pay.disabled = true;
    pay.textContent = 'Charging your card…';
    error.hidden = true;
    let result;
    try {
      result = await trialCapAction('POST', state);
    } catch (err) {
      trialCapBusy = false;
      pay.disabled = false;
      pay.textContent = 'Try again';
      fail(err.message || 'The plan could not be started. Nothing was charged.');
      return;
    }
    if (result.result === 'paid') trialStartPaid(result);
    else trialStartNeedsCustomer(result);
  });
}

// Step 3: the result.
function trialStartPaid(result) {
  const modal = trialCapModal('Payment complete', 'Your plan is active');
  modal.append(el('p', 'trial-text', `We charged ${result.amount} to your card. Your plan comes back in a moment.`));
  // The payment reaches the server a few seconds after the charge.
  let tries = 15;
  const check = async () => {
    await loadCredits({ quiet: true });
    if (!trialCap || tries-- <= 0) {
      trialCapBusy = false;
      trialCap = null;
      renderTrialStrip();
      closeTrialCap();
      loadModels();
      return;
    }
    setTimeout(check, 2000);
  };
  setTimeout(check, 2000);
}

function trialStartNeedsCustomer(result) {
  trialCapBusy = false;
  const modal = trialCapModal('One more step', 'Your card needs your confirmation');
  const open = el('button', 'btn primary wide', 'Complete the payment');
  open.addEventListener('click', () => window.open(result.url || billingUrl()));
  const close = el('button', 'btn wide', 'Close');
  close.addEventListener('click', closeTrialCap);
  modal.append(
    el('p', 'trial-text', 'The payment did not go through by itself. Complete it on the secure payment page, '
      + 'and your plan starts at once.'),
    trialCapActions(open, close),
  );
}
