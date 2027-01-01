'use strict';
// What a run will cost, as arithmetic with no state and no DOM, so it can be
// tested on its own. The window loads this before app.js; the tests require it.
//
// It is an estimate, not a quote. The size of a run comes from the server, which
// reads it off the account's own last messages (GET /v1/cost_estimate): a range
// in billed tokens. This file prices it on the picked model and on the ones the
// warning offers. The web chat does the same in its chat-cost.js.
(function (root) {
  const WARN_CREDITS = 100;       // when the high end reaches this, the app asks before spending
  const TOKENS_PER_CREDIT_UNIT = 20000;
  const MAX_CREDITS = 5000;       // one message is never billed more

  /**
   * A run of this size at a model's price.
   * @param {{low: number, typical: number, high: number}} size billed tokens
   * @param {number} rate credits per 20k tokens (0 for free or plan-covered)
   */
  function priceOf(size, rate) {
    const at = (tokens) => (rate
      ? Math.min(Math.max((tokens / TOKENS_PER_CREDIT_UNIT) * rate, rate >= 1 ? 1 : rate), MAX_CREDITS) : 0);
    return { low: at(size.low), typical: at(size.typical), high: at(size.high) };
  }

  /**
   * What this session's earlier runs actually cost, scaled by how much the
   * conversation has grown since: every step re-sends it, so it costs more.
   * @param {Array<{credits: number, contextTokens: number}>} runs
   */
  function fromHistory(runs, contextNow) {
    const used = (runs || []).filter((r) => Number(r.credits) > 0);
    if (!used.length) return null;
    const avgCredits = used.reduce((sum, r) => sum + Number(r.credits), 0) / used.length;
    const avgContext = used.reduce((sum, r) => sum + (Number(r.contextTokens) || 0), 0) / used.length;
    const growth = avgContext > 0 && contextNow > 0 ? Math.max(1, contextNow / avgContext) : 1;
    return { credits: avgCredits * growth, basis: 'history', runs: used.length };
  }

  // The paid model offered beside the included one has to be worth a click: at
  // most half the price, and as close as possible to the picked one.
  const MAX_COST_FRACTION = 0.5;
  const MAX_IQ_DROP = 12;         // points below the picked model (index is 0-100)

  const iqOf = (m) => (m && m.intelligence_index) || 0;

  /**
   * The two models the warning offers.
   *   included  the most intelligent one the plan includes (on a plan without
   *             included models: of the same models, which are the cheapest)
   *   paid      a much cheaper model that costs credits and is more intelligent
   *             than that one: the cheapest of those close to the picked model,
   *             or the most intelligent when none is close
   * @param {Function} rateOf model -> credits per 20k tokens, 0 when covered
   * @param {Function} [fits] model -> whether it can do this run
   */
  function pickAlternatives(models, current, rateOf, fits = () => true) {
    const rate = rateOf(current);
    if (!rate) return { included: null, paid: null };
    const price = (m) => m.credits_per_20k_tokens || 0;
    const pool = (models || []).filter((m) => m.id !== current.id && iqOf(m) > 0
      && rateOf(m) <= rate * MAX_COST_FRACTION && fits(m));
    // Efforts of one model can share a score: then the higher effort.
    const included = pool.filter((m) => m.unlimited)
      .sort((a, b) => (iqOf(b) - iqOf(a)) || (price(b) - price(a)))[0] || null;
    const better = pool.filter((m) => !m.unlimited && rateOf(m) > 0 && iqOf(m) > iqOf(included));
    const close = better.filter((m) => iqOf(m) >= iqOf(current) - MAX_IQ_DROP);
    const paid = close.length
      ? close.sort((a, b) => (rateOf(a) - rateOf(b)) || (iqOf(b) - iqOf(a)))[0]
      : better.sort((a, b) => (iqOf(b) - iqOf(a)) || (rateOf(a) - rateOf(b)))[0] || null;
    return { included, paid };
  }

  // ── Token accounting ────────────────────────────────────────────────────
  // Providers disagree about cache tokens, and it is the one place to get the
  // sum wrong.
  //
  // Anthropic (Claude) counts them *beside* the prompt: its `input_tokens` is
  // only what was neither read from nor written to the cache, and it reports
  // the cache figures separately, so the three parts add up.
  //
  // OpenAI-compatible providers (OpenAI, Gemini, DeepSeek, ...) fold both
  // kinds into `prompt_tokens` -- cache hits and misses together *are* the
  // prompt. There, both cache figures are slices of it, and adding them again
  // counts the same tokens twice.
  const APART = /anthropic|claude/i;

  /** True when this model's provider reports cache tokens beside the prompt. */
  function cacheApart(modelId, provider) {
    return APART.test(`${provider || ''} ${modelId || ''}`);
  }

  /**
   * One run's numbers, split so they add up to the tokens that really moved.
   * @param {object} usage prompt_tokens, cache_read_input_tokens, cache_creation_input_tokens
   * @param {{modelId?: string, provider?: string}} who the model that ran
   * @returns {{fresh: number, cacheRead: number, cacheWrite: number, prompt: number}}
   */
  function promptParts(usage, who = {}) {
    const prompt = (usage && usage.prompt_tokens) || 0;
    const cacheRead = (usage && usage.cache_read_input_tokens) || 0;
    const cacheWrite = (usage && usage.cache_creation_input_tokens) || 0;
    if (cacheApart(who.modelId, who.provider)) {
      return { fresh: prompt, cacheRead, cacheWrite, prompt: prompt + cacheRead + cacheWrite };
    }
    return {
      fresh: Math.max(0, prompt - cacheRead - cacheWrite), cacheRead, cacheWrite, prompt,
    };
  }

  // Credits are shown to a person, not billed from here: keep them readable.
  const round = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

  const fmt = (n) => Number(n).toLocaleString('en-US');

  /** "40–190", or one number when both ends round to it. */
  function range(credits) {
    const high = round(credits.high);
    const low = high >= 10 && credits.low >= 1 ? Math.round(credits.low) : round(credits.low);
    if (high < 1) return '<1';
    return low === high ? fmt(high) : `${low < 1 ? '<1' : fmt(low)}–${fmt(high)}`;
  }

  /** "3–16%" of `whole`. */
  function percent(credits, whole) {
    const low = Math.round((credits.low / whole) * 100);
    const high = Math.round((credits.high / whole) * 100);
    if (high < 1) return 'less than 1%';
    if (low < 1) return `up to ${high}%`;
    return low === high ? `${high}%` : `${low}–${high}%`;
  }

  const api = {
    WARN_CREDITS, MAX_COST_FRACTION, MAX_IQ_DROP,
    priceOf, fromHistory, pickAlternatives, range, percent, round, cacheApart, promptParts,
  };
  root.CF_COST = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
