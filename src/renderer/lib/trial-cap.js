'use strict';
// The free trial's dollar limit. A free trial may spend a fixed amount of real
// model cost before its first payment; at that amount the server withholds the
// plan (the account has the Free plan limits) and says so three ways, each
// with the same `trial_cap` object: the notice that ends the run which reached
// the limit, the refusal of a later run, and /v1/credits. No DOM and no state,
// so the tests can require it.
(function (root) {
  // A notice, a refused run or the credits answer -> what the stop screen
  // shows, or null when the limit is not reached (or nothing is said of it).
  function stateFrom(source) {
    const data = source && source.trial_cap;
    if (!data || typeof data !== 'object' || !data.reached) return null;
    return {
      capUsd: Number(data.cap_usd) || 0,
      spentUsd: Number(data.spent_usd) || 0,
      plan: String(data.plan || ''),
      subscriptionId: String(data.subscription_id || ''),
      trialEndsAt: data.trial_ends_at || null,
      card: data.card && data.card.last4 ? { brand: String(data.card.brand || ''), last4: String(data.card.last4) } : null,
      canStartNow: Boolean(data.can_start_now && data.subscription_id),
      message: String(data.message || ''),
    };
  }

  // Whether `source` speaks of the limit at all: /v1/credits always has the
  // key, so its null means "no limit applies", which takes the strip away.
  function mentions(source) {
    return Boolean(source) && Object.prototype.hasOwnProperty.call(source, 'trial_cap');
  }

  const usd = (amount) => `$${(Number(amount) || 0).toFixed(2)}`;

  function day(iso, locale) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function cardLabel(card) {
    if (!card || !card.last4) return 'Your saved payment method';
    const brand = String(card.brand || 'Card').replace(/_/g, ' ');
    return `${brand.charAt(0).toUpperCase()}${brand.slice(1)} •••• ${card.last4}`;
  }

  // "$7.04 used · $7.00 included in the trial", as two parts.
  function figures(state) {
    return { used: usd(Math.max(state.spentUsd, state.capUsd)), included: usd(state.capUsd) };
  }

  function waitNote(state, locale) {
    const ends = day(state.trialEndsAt, locale);
    if (!state.canStartNow || !ends) return '';
    return `If you wait, your ${state.plan || 'plan'} plan starts by itself on ${ends}, when the trial ends `
      + 'and your card is charged. You can cancel before that in Billing.';
  }

  // The dialog opens by itself once per trial in one run of the app; the strip
  // stays and opens it again.
  function shouldOpen(state, seenSubscriptionId) {
    return Boolean(state) && state.subscriptionId !== seenSubscriptionId;
  }

  const api = { stateFrom, mentions, usd, day, cardLabel, figures, waitNote, shouldOpen };
  root.CF_TRIAL_CAP = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
