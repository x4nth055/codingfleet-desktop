'use strict';
// The free trial's dollar limit: which answers of the server open the stop
// screen, and what it says.
const assert = require('node:assert/strict');
const test = require('node:test');

const cap = require('../src/renderer/lib/trial-cap');

function reached(extra = {}) {
  return {
    reached: true, cap_usd: 7, spent_usd: 7.04, plan: 'Unlimited: Monthly', subscription_id: 'sub_1',
    trial_ends_at: '2026-12-09T10:00:00+00:00', card: { brand: 'visa', last4: '4242' },
    can_start_now: true, message: 'Your free trial includes $7.00 of AI model usage.', ...extra,
  };
}

test('a notice, a refused run and the credits answer all carry the limit', () => {
  for (const source of [
    { code: 'trial_cap', message: 'x', trial_cap: reached() },
    { status: 402, code: 'trial_cap', trial_cap: reached() },
    { plan: { key: 'free' }, credits: 20, trial_cap: reached() },
  ]) {
    const state = cap.stateFrom(source);
    assert.equal(state.subscriptionId, 'sub_1');
    assert.equal(state.canStartNow, true);
    assert.deepEqual(state.card, { brand: 'visa', last4: '4242' });
  }
});

test('under the limit, or nothing said, there is no stop screen', () => {
  assert.equal(cap.stateFrom({ trial_cap: reached({ reached: false, spent_usd: 2 }) }), null);
  assert.equal(cap.stateFrom({ trial_cap: null }), null);
  assert.equal(cap.stateFrom({ code: 'pool_cap', message: 'x' }), null);
  assert.equal(cap.stateFrom(null), null);
});

test('only an answer with the key speaks of the limit', () => {
  assert.equal(cap.mentions({ plan: {}, trial_cap: null }), true);
  assert.equal(cap.mentions({ code: 'pool_cap' }), false);
  assert.equal(cap.mentions(undefined), false);
});

test('the figures are dollars, and never under the limit once it is reached', () => {
  assert.deepEqual(cap.figures(cap.stateFrom({ trial_cap: reached() })), { used: '$7.04', included: '$7.00' });
  assert.deepEqual(cap.figures(cap.stateFrom({ trial_cap: reached({ spent_usd: 6.99 }) })),
    { used: '$7.00', included: '$7.00' });
});

test('the wait note names the plan and the day the trial ends', () => {
  const note = cap.waitNote(cap.stateFrom({ trial_cap: reached() }), 'en-US');
  assert.ok(note.includes('Unlimited: Monthly'));
  assert.ok(note.includes('Dec 9, 2026'));
  // A trial that is over cannot be started early: no note, and no start button.
  const over = cap.stateFrom({ trial_cap: reached({ can_start_now: false }) });
  assert.equal(over.canStartNow, false);
  assert.equal(cap.waitNote(over, 'en-US'), '');
});

test('the card label falls back when the card is unknown', () => {
  assert.equal(cap.cardLabel({ brand: 'visa', last4: '4242' }), 'Visa •••• 4242');
  assert.equal(cap.cardLabel(null), 'Your saved payment method');
});

test('the dialog opens once for a trial', () => {
  const state = cap.stateFrom({ trial_cap: reached() });
  assert.equal(cap.shouldOpen(state, null), true);
  assert.equal(cap.shouldOpen(state, 'sub_1'), false);
  assert.equal(cap.shouldOpen(null, null), false);
});
