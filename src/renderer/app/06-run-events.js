'use strict';
/* global cf, marked, DOMPurify, hljs */
// Part of the window's script, split by feature. The files are plain scripts,
// loaded in order by index.html and sharing one global scope: what one
// declares, the later ones use. What the event stream of a run does to the conversation.

// ── Run events ─────────────────────────────────────────────────────────────
function onRunEvent(payload) {
  // A session packed in memory is put back first (12-session-memory.js).
  if (holdRunEvent(payload)) return;
  const { sessionId, event, data } = payload;
  const run = S.running.get(sessionId);
  if (event.startsWith('subagent.') || (data && data.agent_id && (event === 'tool.call' || event === 'tool.result'))) {
    if (run && data?.agent_id) {
      if (!run.agentIds) run.agentIds = new Set();
      run.agentIds.add(data.agent_id);
    }
    onAgentEvent(sessionId, event, data || {});
    return;
  }
  switch (event) {
    case 'client.recovering':
      if (!run) {
        // This app's own run after all: no longer followed as another client's.
        dropWatch(sessionId);
        takeLostStop(sessionId);
        const transcript = transcriptOf(sessionId);
        const startedAt = Date.parse(data.started_at);
        const promptAt = transcript.findLastIndex((item) => item.type === 'user' && !item.steer && item.checkpointId
          && Math.abs(Date.parse(item.at) - startedAt) < 60000);
        let dropped = [];
        if (promptAt >= 0) {
          const checkpointId = transcript[promptAt].checkpointId;
          let end = promptAt + 1;
          while (end < transcript.length && transcript[end].checkpointId === checkpointId) end++;
          dropped = transcript.splice(promptAt + 1, end - promptAt - 1);
        }
        const recovered = {
          runId: data.run_id, started: Date.parse(data.started_at) || Date.now(),
          turnStart: transcript.length,
        };
        // The run is replayed from its start: its steers go back where they were sent.
        CF_STEER.holdSteers(recovered, dropped);
        S.running.set(sessionId, recovered);
        CF_STEER.releaseSteers(recovered, (item) => putSteer(sessionId, item));
        S.remoteBusy.delete(sessionId);
        if (sessionId === S.current) renderMain();
        renderSidebar();
      }
      break;
    case 'client.recovered_finished':
      reloadTranscript(sessionId).then((history) => {
        if (data.status === 'error') {
          if (data.progress?.text && !history?.messages?.some((message) => message.partial)) {
            addItem(sessionId, { type: 'assistant', text: data.progress.text, live: false });
          }
          addItem(sessionId, { type: 'error', text: data.error || 'The run stopped before it finished. Its partial progress is saved.' });
        }
      });
      break;
    case 'context.compacted':
      if (data.agent_id) break;
      closeLiveText(sessionId);
      addItem(sessionId, {
        type: 'compaction', before: data.before_tokens, after: data.after_tokens, manual: false, at: nowIso(),
      });
      setContextTokens(sessionId, data.after_tokens);
      break;
    case 'run.started':
      if (run) run.runId = data.run_id;
      settleLimitStop(sessionId);
      break;
    case 'run.meta':
      if (run) run.model = data.model;
      break;
    case 'status':
      if (run) {
        if (data.state === 'started') run.status = data.kind;
        else if (run.status === data.kind) run.status = null;
        updateWorkingLabel(sessionId);
      }
      break;
    case 'notice':
      assistantStamp(sessionId);
      addItem(sessionId, { type: 'notice', text: data.message, link: CF_USAGE_WINDOW.usageLink(data) });
      notePoolCap(data);
      noteTrialCap(data);
      break;
    case 'text.delta':
      if (run && run.status === 'thinking') {
        run.status = null;
        updateWorkingLabel(sessionId);
      }
      // A steer held for a replay goes back in where the text reaches it.
      CF_STEER.feedText(run, data.text || '', (text) => appendText(sessionId, text),
        (item) => putSteer(sessionId, item));
      break;
    case 'tool.call':
      closeLiveText(sessionId);
      if (!findTool(sessionId, data.id)) {
        addTool(sessionId, {
          id: data.id,
          name: data.name,
          arguments: data.arguments || {},
          status: data.executor === 'client' ? 'queued' : 'running',
          // Runs on this computer: a waiting command can move to the background.
          local: data.executor === 'client',
          // Runs in a cloud session's sandbox: it can too, through the run.
          cloud: !data.executor && sessionExecutor(sessionId) === 'sandbox',
          runningSince: data.executor === 'client' ? null : Date.now(),
          ...run?.replayTools?.get(data.id),
        });
        if (!data.executor) {
          // A sandbox command still running by then offers "Run in background".
          setTimeout(() => {
            const tool = findTool(sessionId, data.id);
            if (tool && tool.status === 'running') updateTool(sessionId, data.id, {});
          }, MOVE_AFTER_MS + 50);
        }
        CF_STEER.feedTool(run, (item) => putSteer(sessionId, item));
      }
      break;
    case 'client.approval': {
      // What is asked about is shown, not just named: the diff of an edit, the
      // whole command, the file being written. A yes should be to something seen.
      const asked = findTool(sessionId, data.id);
      const patch = { status: 'waiting', reason: data.reason };
      if (asked && SHOWN_WHEN_ASKED.has(asked.name)) patch.open = true;
      updateTool(sessionId, data.id, patch);
      const tool = findTool(sessionId, data.id);
      if (tool && tool.group.agentId && sessionId === S.current) openPanel(tool.group.agentId);
      // The main process tells someone in another window (notify in main.js).
      break;
    }
    case 'client.approval_answered': {
      // Answered from a linked phone (main: phones.js): the bar goes, as for an
      // answer given here, and the next call in line answers to the keys.
      const answered = findTool(sessionId, data.id);
      if (!answered || answered.status !== 'waiting') break;
      updateTool(sessionId, data.id, { status: data.decision === 'deny' ? 'denied' : 'queued' });
      const next = waitingTools(sessionId)[0];
      if (next && next.group !== answered.group) {
        refreshItem(sessionId, next.group);
        if (next.group.agentId) agentChanged(sessionId, next.group.agentId);
      }
      break;
    }
    case 'client.tool_running':
      updateTool(sessionId, data.id, { status: 'running', runningSince: Date.now() });
      // A command still running by then offers "Run in background".
      setTimeout(() => {
        const tool = findTool(sessionId, data.id);
        if (tool && tool.status === 'running') updateTool(sessionId, data.id, {});
      }, MOVE_AFTER_MS + 50);
      break;
    case 'client.tool_denied':
      // unanswered: nobody answered the approval in time, so it was skipped and the agent went on.
      updateTool(sessionId, data.id, { status: 'denied', unanswered: Boolean(data.unanswered) });
      break;
    // The picture take_screenshot just took, so the step shows what the agent saw.
    case 'client.tool_image':
      // A computer step keeps its card closed: there can be dozens in a row.
      updateTool(sessionId, data.id, { image: data.url, imageTitle: data.title, ...(data.quiet ? {} : { open: true }) });
      break;
    case 'tool.result': {
      const tool = findTool(sessionId, data.id);
      if (tool) {
        const status = tool.status === 'denied' ? 'denied' : data.ok ? 'done' : 'failed';
        const patch = { status, output: data.output };
        if (data.subagent && data.subagent.id) {
          patch.agentId = data.subagent.id;
          const agent = ensureAgent(sessionId, data.subagent.id, { callId: data.id });
          if (agent.status === 'running') {
            Object.assign(agent, {
              status: data.subagent.error ? 'failed' : 'done',
              credits: data.subagent.credits, summary: data.subagent.summary || agent.summary,
              model: data.subagent.model || agent.model, role: data.subagent.role || agent.role,
            });
          }
        }
        updateTool(sessionId, data.id, patch);
      }
      break;
    }
    case 'session.title': {
      const session = S.sessions.find((s) => s.id === sessionId);
      if (session && data.title) {
        session.title = data.title;
        renderSidebar();
        if (sessionId === S.current) renderTopbar();
      }
      break;
    }
    case 'usage': {
      if (run) run.usage = data;
      const session = S.sessions.find((s) => s.id === sessionId);
      if (session && data.context_tokens) {
        session.context = { ...(session.context || {}), tokens: data.context_tokens };
        if (sessionId === S.current) renderAccount();
      }
      break;
    }
    case 'run.ended':
      if (run) run.ended = data;
      break;
    case 'client.files_changed':
      if (run) {
        run.files = data.files || [];
        run.filesRunId = data.run_id || run.runId || null;
      }
      break;
    case 'client.reconnecting':
      // The whole run is about to be replayed: drop what this turn drew so far.
      if (run) {
        // Approval requests and local progress are not in the server replay.
        // Keep them, or reconnecting would hide an unanswered approval forever.
        if (!run.replayTools) run.replayTools = new Map();
        const remember = (items) => {
          for (const item of items) {
            for (const tool of item.tools || []) {
              const { status, reason, image, imageTitle, unanswered } = tool;
              run.replayTools.set(tool.id, { status, reason, image, imageTitle, unanswered });
            }
          }
        };
        remember(transcriptOf(sessionId).slice(run.turnStart));
        for (const id of run.agentIds || []) {
          const agent = agentsOf(sessionId).get(id);
          if (agent) remember(agent.items);
          agentsOf(sessionId).delete(id);
        }
        // Messages sent while it worked are not in the replay: each goes back
        // where it was sent once the replay gets there.
        CF_STEER.holdSteers(run, transcriptOf(sessionId).slice(run.turnStart));
        transcriptOf(sessionId).length = run.turnStart;
        run.stamped = false;
        CF_STEER.releaseSteers(run, (item) => putSteer(sessionId, item));
        if (sessionId === S.current) renderTranscript();
      }
      break;
    case 'client.error': {
      const stopped = limitStopItem(sessionId, data);
      // The card says why itself, and a message that goes on waiting needs no error.
      if (data.code !== 'pool_cap' || !stopped) {
        if (!stopped || !stopped.waited) addItem(sessionId, { type: 'error', text: data.message, link: data.link || null });
      }
      if (stopped) addLimitStop(stopped);
      noteTrialCap(data);
      break;
    }
    case 'client.finished':
      finishRun(sessionId);
      break;
    default:
      break;
  }
}

function finishRun(sessionId) {
  const run = S.running.get(sessionId);
  S.running.delete(sessionId);
  settleLimitStop(sessionId);
  // A steer a replay never got to: at the end of the answer.
  CF_STEER.flushSteers(run, (item) => putSteer(sessionId, item));
  closeLiveText(sessionId);
  for (const group of transcriptOf(sessionId).filter((i) => i.type === 'tools')) {
    let changed = false;
    for (const tool of group.tools) {
      if (ACTIVE.includes(tool.status)) {
        tool.status = 'cancelled';
        changed = true;
      }
    }
    if (changed) refreshItem(sessionId, group);
  }
  for (const agent of agentsOf(sessionId).values()) {
    for (const tool of agent.items.filter((i) => i.type === 'tools').flatMap((g) => g.tools)) {
      if (ACTIVE.includes(tool.status)) tool.status = 'cancelled';
    }
    if (agent.status === 'running') agent.status = 'cancelled';
    agentChanged(sessionId, agent.id);
  }
  if (sessionId === S.current) {
    const working = document.querySelector('.working');
    if (working) working.remove();
  }

  const ended = run && run.ended;
  // A turn that stopped itself (a rate limit, a lost model stream) already ends
  // its answer with the reason, which the server also sends as the error.
  const saidInAnswer = ended && ended.error && transcriptOf(sessionId).slice(run.turnStart || 0)
    .some((item) => item.type === 'assistant' && String(item.text || '').includes(ended.error));
  if (ended && ended.reason === 'error' && !saidInAnswer) {
    addItem(sessionId, { type: 'error', text: ended.error || 'The run failed.' });
  }
  if (run && run.files && run.files.length) {
    addItem(sessionId, {
      type: 'files', sessionId, files: run.files, open: new Set(), runId: run.runId || run.filesRunId || null,
    });
  }
  if (run) {
    const steps = computerSteps(transcriptOf(sessionId).slice(run.turnStart || 0));
    if (steps.length) addItem(sessionId, { type: 'computer', sessionId, steps, open: false });
  }
  const note = ended && ended.reason === 'cancelled' ? 'Stopped'
    : ended && ended.reason === 'interrupted' ? 'Stopped: this computer stopped answering'
      : ended && ended.reason === 'budget' ? 'Stopped at the spend limit' : null;
  // Asleep or offline mid-run: the turn is saved, and "continue" picks it up.
  // Offered in the composer, never sent on the user's behalf.
  if (ended && ended.reason === 'interrupted' && sessionId === S.current && !$('prompt').value.trim()) {
    $('prompt').value = 'continue';
    autosize();
    updateSendButton();
  }
  const usage = run && run.usage;
  if (usage || note) {
    addItem(sessionId, { type: 'footer', model: (run && run.model) || (usage && usage.model), usage, note });
  }
  // What this window drew for the turn, for a rebuild to keep instead of the
  // server's flat copy of it. The whole turn is kept, not just its answer:
  // every tool group stays where it ran, with the text between them. A start
  // the server refused is no turn, and the one before it keeps its place.
  if (run && run.runId) {
    const items = transcriptOf(sessionId).slice(run.turnStart || 0);
    if (items.length) {
      ownTurns.set(sessionId, {
        text: items.filter((item) => item.type === 'assistant').map((item) => item.text).join('\n\n'),
        items,
      });
    }
  }

  if (S.init.shotExpand) expandForScreenshot(sessionId);
  if (sessionId === S.current) {
    renderTopbar();
    renderComposer();
  }
  renderSidebar();
  // A session left while it worked can be packed now (12-session-memory.js).
  scheduleTrim();
  loadCredits();
  loadSessions().then(() => {
    const known = S.sessions.find((x) => x.id === sessionId);
    if (known) S.seenAnswer.set(sessionId, known.last_message_at || null);
  });
}

function expandForScreenshot(sessionId) {
  for (const item of transcriptOf(sessionId)) {
    if (item.type === 'tools') item.open = true;
    if (item.type === 'files') item.open.add(0);
  }
  if (sessionId === S.current) {
    renderTranscript();
    const tip = [...document.querySelectorAll('.has-tip')].pop();
    if (tip) tip.classList.add('show');
  }
}
