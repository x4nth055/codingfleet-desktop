'use strict';
/* global cf, CF_PLAN */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. Plan mode: one of the modes in the composer's
// picker, the model it goes on with, and the button that carries the plan out.
// What the agent is told, and what is refused meanwhile: core/plan-mode.js.

// A session keeps its own choice, across restarts. A new one starts without.
const planOf = (id = S.current) => (id ? Boolean(local(id).plan) : S.draftPlan);

// A model kept from before, unless it is no longer offered. Taken at its word
// while the list of models is not here yet.
const keptModel = (id) => (S.models.length ? resolveModel(id) : id) || null;

// The model this session goes back to when its plan is carried out.
const buildModelOf = (id = S.current) => keptModel(id ? local(id).buildModel : S.draftBuildModel) || newSessionModel();

// Planning and building each keep a model: picking one in plan mode is
// remembered for the next plan (chooseModel), and turning it off goes back to
// the model the session had. So a strong model can plan and a cheap one build.
function setPlan(on) {
  if (on === planOf()) return;
  const buildModel = on ? S.model : null;
  S.model = on ? keptModel(S.init.state.planModel) || S.model : buildModelOf();
  if (S.current) keepPlan(S.current, on, buildModel);
  else {
    S.draftPlan = on;
    S.draftBuildModel = buildModel;
  }
  renderComposer();
}

function keepPlan(id, plan, buildModel) {
  const { plan: _plan, buildModel: _buildModel, ...rest } = local(id);
  S.init.state.sessions[id] = { ...rest, model: S.model, ...(plan ? { plan, buildModel } : {}) };
  cf.setSessionPlan({ sessionId: id, plan, model: S.model, buildModel });
}

// The new session on screen was made: what was chosen for it is now its own.
function draftPlanTo(id) {
  if (S.draftPlan) keepPlan(id, true, S.draftBuildModel);
  dropDraftPlan();
}

function dropDraftPlan() {
  S.draftPlan = false;
  S.draftBuildModel = null;
}

function togglePlan() {
  closeMenus();
  setPlan(!planOf());
  $('prompt').focus();
}

// The composer's modes. Ask and Auto-approve are one choice for the whole app;
// Plan is a session's own, on top of it: commands go on following the other two.
const MODES = {
  ask: { id: 'ask', icon: 'shield', name: 'Ask before changes',
    sub: 'Reading the project folder runs at once, ls, grep and git diff included. Other commands and file changes wait for you.' },
  auto: { id: 'auto', icon: 'bolt', name: 'Auto-approve',
    sub: 'Every tool call runs without asking. Use it only in folders you trust.' },
  plan: { id: 'plan', icon: 'list', name: 'Plan',
    sub: 'Reads the project and answers with a plan. Nothing is built until you say so. Keeps a model of its own.' },
};

const modeOf = () => MODES[planOf() ? 'plan' : S.permission === 'auto' ? 'auto' : 'ask'];

function chooseMode(id) {
  if (id !== 'plan') {
    S.permission = id;
    cf.setState({ permissionMode: id });
  }
  setPlan(id === 'plan');
  closeMenus();
  renderComposer();
}

// The last message asked for a plan, and an answer to it is there in full. It
// may be a question instead: the bar says what can be done, not what it is.
function planAnswered(id) {
  if (!id || !planOf(id) || S.running.has(id) || S.remoteBusy.has(id) || watchedRunId(id)) return false;
  const items = transcriptOf(id);
  const asked = items.findLastIndex((item) => item.type === 'user' && !item.steer);
  if (asked < 0 || !items[asked].plan) return false;
  const answer = items.slice(asked + 1);
  return answer.some((item) => item.type === 'assistant' && String(item.text || '').trim())
    && !answer.some((item) => ['error', 'limit-stop'].includes(item.type) || (item.type === 'footer' && item.note));
}

function renderPlan() {
  const bar = $('planBar');
  const ready = planAnswered(S.current);
  bar.hidden = !ready;
  if (!ready) return;
  const build = el('button', 'btn small primary', `Build with ${modelLabel(buildModelOf())}`);
  build.id = 'planBuild';
  build.title = 'Turns plan mode off, and asks the agent to carry out the plan';
  build.disabled = S.sending;
  build.addEventListener('click', buildPlan);
  bar.replaceChildren(el('span', null, 'Reply to change the plan, or build it.'), build);
}

// What was typed and not sent goes along with the go-ahead.
async function buildPlan() {
  if (S.sending || !planAnswered(S.current)) return;
  setPlan(false);
  const prompt = $('prompt');
  const typed = prompt.value.trim();
  prompt.value = typed ? `${CF_PLAN.BUILD}\n\n${typed}` : CF_PLAN.BUILD;
  autosize();
  await sendMessage();
}
