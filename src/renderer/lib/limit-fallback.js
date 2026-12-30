'use strict';
// What pays for a run past the 5-hour limit on Unlimited models. The account
// keeps an ordered list of steps (`preferences.limit_fallback` of /v1/settings):
// a step that is off is not in it, and an empty list always stops the run. A
// run that no step can take is refused with `pool_cap` and `limit_stop`: when
// the limit clears, and the steps that one run can still be sent again with.
// No DOM and no state, so the tests can require it.
(function (root) {
  const DEFAULT_ORDER = ['quota', 'credits', 'free'];
  const STEPS = {
    quota: { title: 'Weekly credits', desc: 'Keeps your model, paid from your weekly credits', says: 'your weekly credits', use: 'Use weekly credits' },
    credits: { title: 'Permanent credits', desc: 'Keeps your model, paid from your permanent credits', says: 'your permanent credits', use: 'Use permanent credits' },
    free: { title: 'Free models', desc: 'Switches to a free model, no credits', says: 'a free model', use: 'Use a free model' },
  };

  // The account's order, or null from a server that does not have the setting.
  function orderOf(preferences) {
    const order = preferences && preferences.limit_fallback;
    return Array.isArray(order) ? order.filter((step) => STEPS[step]) : null;
  }

  // The rows of the setting: the steps in use, in order, then the ones that are off.
  function rows(order) {
    const off = DEFAULT_ORDER.filter((step) => !order.includes(step));
    return [...order, ...off].map((step) => {
      const at = order.indexOf(step);
      return { step, ...STEPS[step], on: at >= 0, place: at >= 0 ? at + 1 : null,
               canUp: at > 0, canDown: at >= 0 && at < order.length - 1 };
    });
  }

  // `step` put at place `to` (0 is first) of the order.
  function moved(order, step, to) {
    const rest = order.filter((other) => other !== step);
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, step);
    return rest;
  }

  // Switched on, a step goes last.
  function switched(order, step, on) {
    const rest = order.filter((other) => other !== step);
    return on ? [...rest, step] : rest;
  }

  const isDefault = (order) => order.join() === DEFAULT_ORDER.join();

  function says(order) {
    if (!order.length) return 'Your message stops at the limit. Nothing is spent until you choose.';
    return `Uses ${order.map((step) => STEPS[step].says).join(', then ')}. After that, your message stops and asks you.`;
  }

  function clock(ms, now) {
    const at = new Date(ms);
    const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return at.toDateString() === new Date(now).toDateString()
      ? time : `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  }

  // `limit_stop` -> what the stopped message offers: a button per step it can
  // use, and the time it can be sent at by itself (null when it is not known).
  function stopView(stop, now = Date.now()) {
    const choices = ((stop && stop.options) || []).filter((option) => STEPS[option.use]).map((option) => ({
      use: option.use,
      label: STEPS[option.use].use,
      left: option.left == null ? '' : `${Number(option.left).toLocaleString()} left`,
      title: option.model ? `Answer this message with ${option.model}` : '',
    }));
    const resets = Date.parse(stop && stop.resets_at);
    // A few seconds late, and never at once: the server decides.
    const sendAt = Number.isFinite(resets) ? Math.max(resets + 5000, now + 60000) : null;
    return { choices, sendAt, sendTime: sendAt ? clock(sendAt, now) : '' };
  }

  // When a waiting message that could not go out (no connection, every run
  // slot in use, another turn going, a busy server) is tried again.
  function waitMore(now = Date.now()) {
    const sendAt = now + 5 * 60000;
    return { sendAt, sendTime: clock(sendAt, now) };
  }
  const passes = (status) => !status || status === 409 || status === 429 || status >= 500;

  const api = { DEFAULT_ORDER, STEPS, orderOf, rows, moved, switched, isDefault, says, stopView, waitMore, passes };
  root.CF_LIMIT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
