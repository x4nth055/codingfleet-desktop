'use strict';
// What pays past the 5-hour limit: the setting's rows and the stopped message's choices.
const assert = require('node:assert/strict');
const test = require('node:test');

const limit = require('../src/renderer/lib/limit-fallback');

const NOW = Date.parse('2026-12-23T12:00:00Z');

test('a server without the setting shows nothing', () => {
  assert.equal(limit.orderOf({ economy_mode: true }), null);
  assert.equal(limit.orderOf(undefined), null);
  assert.deepEqual(limit.orderOf({ limit_fallback: [] }), []);
  assert.deepEqual(limit.orderOf({ limit_fallback: ['free', 'later-step', 'quota'] }), ['free', 'quota']);
});

test('steps that are off come after the ones in use', () => {
  const rows = limit.rows(['free', 'quota']);
  assert.deepEqual(rows.map((row) => [row.step, row.on, row.place, row.canUp, row.canDown]), [
    ['free', true, 1, false, true], ['quota', true, 2, true, false], ['credits', false, null, false, false]]);
});

test('a step moves, goes off and comes back last', () => {
  assert.deepEqual(limit.moved(['quota', 'credits', 'free'], 'free', 0), ['free', 'quota', 'credits']);
  assert.deepEqual(limit.moved(['quota', 'credits', 'free'], 'quota', 2), ['credits', 'free', 'quota']);
  assert.deepEqual(limit.moved(['quota', 'credits'], 'quota', 9), ['credits', 'quota']);
  assert.deepEqual(limit.switched(['quota', 'credits', 'free'], 'credits', false), ['quota', 'free']);
  assert.deepEqual(limit.switched(['quota', 'free'], 'credits', true), ['quota', 'free', 'credits']);
});

test('the setting says what it does', () => {
  assert.match(limit.says([]), /stops at the limit\. Nothing is spent/);
  assert.equal(limit.says(['quota', 'free']),
    'Uses your weekly credits, then a free model. After that, your message stops and asks you.');
  assert.equal(limit.isDefault(['quota', 'credits', 'free']), true);
  assert.equal(limit.isDefault(['credits', 'quota', 'free']), false);
});

test('a stopped message offers what the server says it can use', () => {
  const view = limit.stopView({
    resets_at: '2026-12-23T14:30:00+00:00',
    options: [{ use: 'credits', left: 1240, model: 'Sonnet' }, { use: 'free', model: 'Ling' }, { use: 'unknown' }],
  }, NOW);
  assert.deepEqual(view.choices.map((choice) => choice.label), ['Use permanent credits', 'Use a free model']);
  assert.match(view.choices[0].left, /1.?240 left/);
  assert.equal(view.choices[1].left, '');
  assert.equal(view.sendAt, Date.parse('2026-12-23T14:30:05Z'));
});

test('it never sends at once, and not at all without a time', () => {
  assert.equal(limit.stopView({ resets_at: '2026-12-23T11:59:00+00:00' }, NOW).sendAt, NOW + 60000);
  const view = limit.stopView({ resets_at: null, options: [] }, NOW);
  assert.deepEqual([view.sendAt, view.choices.length], [null, 0]);
});

test('a waiting message goes on waiting only while the problem can pass', () => {
  assert.equal(limit.waitMore(NOW).sendAt, NOW + 5 * 60000);
  assert.deepEqual([null, 0, 409, 429, 503].map(limit.passes), [true, true, true, true, true]);
  assert.deepEqual([400, 401, 403, 404].map(limit.passes), [false, false, false, false]);
});
