'use strict';
// What a run will cost: the estimate the composer shows, and the cheaper
// models it offers when the estimate is high.
const test = require('node:test');
const assert = require('node:assert');

const cost = require('../src/renderer/cost');
const {
  priceOf, fromHistory, pickAlternatives, range, percent, round, cacheApart, promptParts,
} = cost;

// The plan includes the models marked unlimited.
const rateOf = (m) => (m.unlimited ? 0 : m.credits_per_20k_tokens || 0);

const model = (id, price, score, extra = {}) => ({ id, name: id, credits_per_20k_tokens: price, intelligence_index: score, ...extra });
const models = [
  model('fable-max', 36, 62),
  model('fable-high', 28, 58),           // a fifth off: no help
  model('sonnet-max', 7.5, 59),
  model('carbon', 5, 52),                // the cheapest that stays within 12 points
  model('terra', 3.5, 47),
  model('kimi-low', 0.3, 44, { unlimited: true }),
  model('kimi-high', 0.5, 44, { unlimited: true }),
  model('deepseek-max', 0.6, 40, { unlimited: true }),
  model('unrated', 0.1, 0, { unlimited: true }),
];
const byId = (id) => models.find((m) => m.id === id);

test('a run is priced from its size, with the billing rules', () => {
  const size = { low: 100000, typical: 250000, high: 475000 };
  assert.deepEqual(priceOf(size, 8), { low: 40, typical: 100, high: 190 });
  assert.deepEqual(priceOf(size, 0), { low: 0, typical: 0, high: 0 });
  assert.equal(priceOf({ low: 10, typical: 10, high: 10 }, 14).low, 1, 'a whole-credit model costs at least 1');
  assert.equal(priceOf({ low: 1e9, typical: 1e9, high: 1e9 }, 14).high, 5000, 'the ceiling of one message');
});

test('a range reads well', () => {
  assert.equal(range({ low: 40, high: 190 }), '40–190');
  assert.equal(range({ low: 12.2, high: 12.4 }), '12');
  assert.equal(range({ low: 0.2, high: 0.4 }), '<1');
  assert.equal(range({ low: 0.3, high: 7 }), '<1–7');
  assert.equal(range({ low: 9.6, high: 39 }), '10–39');
  assert.equal(range({ low: 900, high: 4200 }), '900–4,200');
});

test('the share of the week reads well', () => {
  assert.equal(percent({ low: 40, high: 190 }, 1200), '3–16%');
  assert.equal(percent({ low: 1, high: 2 }, 1200), 'less than 1%');
  assert.equal(percent({ low: 1, high: 60 }, 1200), 'up to 5%');
});

test('history beats the price list: past runs scale with the conversation', () => {
  const doubled = fromHistory([{ credits: 80, contextTokens: 25000 }], 50000);
  assert.equal(doubled.credits, 160);
  assert.equal(doubled.basis, 'history');
  assert.equal(doubled.runs, 1);
});

test('history averages several runs', () => {
  const out = fromHistory([
    { credits: 10, contextTokens: 1000 },
    { credits: 30, contextTokens: 1000 },
  ], 1000);
  assert.equal(out.credits, 20);
  assert.equal(out.runs, 2);
});

test('history never scales down: a compacted session is not suddenly cheap', () => {
  const out = fromHistory([{ credits: 100, contextTokens: 80000 }], 5000);
  assert.equal(out.credits, 100);
});

test('no priced history means no history estimate', () => {
  assert.equal(fromHistory([], 1000), null);
  assert.equal(fromHistory([{ credits: 0, contextTokens: 900 }], 1000), null);
});

test('the included model offered is the most intelligent one, at its higher effort', () => {
  assert.equal(pickAlternatives(models, byId('fable-max'), rateOf).included.id, 'kimi-high');
});

test('the paid model offered is the cheapest that stays close', () => {
  assert.equal(pickAlternatives(models, byId('fable-max'), rateOf).paid.id, 'carbon');
});

test('a paid model is offered only when it is better than the included one', () => {
  const few = [byId('sonnet-max'), byId('kimi-high'), model('weak-paid', 1, 41)];
  assert.deepEqual(pickAlternatives(few, few[0], rateOf), { included: byId('kimi-high'), paid: null });
});

test('with nothing close, the best of the much cheaper paid models is offered', () => {
  const lonely = [model('genius', 200, 95), model('ok', 10, 60), model('meh', 5, 50)];
  assert.equal(pickAlternatives(lonely, lonely[0], rateOf).paid.id, 'ok');
});

test('every paid suggestion at least halves the bill', () => {
  for (const current of [byId('fable-max'), byId('sonnet-max'), byId('carbon')]) {
    const { paid } = pickAlternatives(models, current, rateOf);
    if (paid) assert.ok(rateOf(paid) <= rateOf(current) * 0.5, `${paid.id} is not half of ${current.id}`);
  }
});

test('a model that cannot do the run is not offered', () => {
  const { included } = pickAlternatives(models, byId('fable-max'), rateOf, (m) => !m.id.startsWith('kimi'));
  assert.equal(included.id, 'deepseek-max');
});

test('a plan without included models is offered the same ones, at their price', () => {
  const price = (m) => m.credits_per_20k_tokens;
  assert.equal(pickAlternatives(models, byId('fable-max'), price).included.id, 'kimi-high');
});

test('a covered model has nothing to suggest', () => {
  assert.deepEqual(pickAlternatives(models, byId('kimi-high'), rateOf), { included: null, paid: null });
});

test('credits are rounded for reading, not for billing', () => {
  assert.equal(round(512.03), 512);
  assert.equal(round(3.14159), 3.1);
  assert.equal(round(0.04), 0);
});

// ── Tokens a run moved ─────────────────────────────────────────────────────
// Anthropic reports the cache beside the prompt: input_tokens is neither what
// was read from nor what was written to the cache, so the parts are disjoint.
test('Claude reports the cache beside the prompt, so the parts add up', () => {
  const usage = { prompt_tokens: 120, cache_read_input_tokens: 48000, cache_creation_input_tokens: 9000 };
  assert.deepEqual(promptParts(usage, { modelId: 'claude-opus-5', provider: 'Anthropic' }),
    { fresh: 120, cacheRead: 48000, cacheWrite: 9000, prompt: 57120 });
});

test('an Anthropic model is recognised by its provider or by its id', () => {
  assert.ok(cacheApart('claude-opus-5', 'Anthropic'));
  assert.ok(cacheApart('claude-sonnet-5', ''), 'the id alone can say so');
  assert.ok(cacheApart('', 'Anthropic'));
  assert.ok(!cacheApart('gpt-5.6-luna', 'OpenAI'));
  assert.ok(!cacheApart('', ''));
});

// Everywhere else the cache hits and misses together are prompt_tokens, so the
// cached part has to come out of it or the same tokens are counted twice.
test('cache hits are inside the prompt elsewhere, so they are not counted again', () => {
  const usage = { prompt_tokens: 50000, cache_read_input_tokens: 48000, cache_creation_input_tokens: 0 };
  assert.deepEqual(promptParts(usage, { modelId: 'gpt-5.6-luna', provider: 'OpenAI' }),
    { fresh: 2000, cacheRead: 48000, cacheWrite: 0, prompt: 50000 });
});

test('a prompt that is all cache still leaves a whole prompt', () => {
  const parts = promptParts({ prompt_tokens: 48000, cache_read_input_tokens: 48000 },
    { modelId: 'gemini-3.6-flash', provider: 'Google' });
  assert.equal(parts.fresh, 0);
  assert.equal(parts.prompt, 48000, 'the prompt stays what the provider charged for');
});

test('a provider that over-reports the cache never yields a negative input', () => {
  const usage = { prompt_tokens: 1000, cache_read_input_tokens: 900, cache_creation_input_tokens: 400 };
  assert.equal(promptParts(usage, { modelId: 'deepseek-v4.1-flash' }).fresh, 0);
});

test('a run with nothing cached is just its prompt', () => {
  assert.deepEqual(promptParts({ prompt_tokens: 700 }, { modelId: 'claude-opus-5' }),
    { fresh: 700, cacheRead: 0, cacheWrite: 0, prompt: 700 });
});

test('a run that says nothing about tokens moved none', () => {
  assert.deepEqual(promptParts(null), { fresh: 0, cacheRead: 0, cacheWrite: 0, prompt: 0 });
});
