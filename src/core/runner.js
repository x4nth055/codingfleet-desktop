'use strict';
// One run of a session: reads its event stream, runs the tool calls sent to
// this computer, returns their results, and tracks the files they changed.
// Shared by the desktop app and the CLI.
const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('node:timers/promises');

const api = require('./api');
const { diffLines } = require('./diff');
const planMode = require('./plan-mode');
const { CLIENT_TOOLS, executeTool, isInside, writeTarget } = require('./tools');

// Bigger files are listed as changed, without a line diff.
const MAX_TRACKED_BYTES = 2 * 1024 * 1024;
// Fields a run can start without, which a server older than this app refuses.
const OPTIONAL_RUN_FIELDS = ['browser_use', 'client_meta'];

async function readForDiff(file) {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) return { exists: false, text: '' };
    if (stat.size > MAX_TRACKED_BYTES) return { exists: true, text: null };
    const text = await fs.promises.readFile(file, 'utf8');
    return { exists: true, text: text.includes('\0') ? null : text };
  } catch {
    return { exists: false, text: '' };
  }
}

class Run {
  /**
   * @param {object} o
   * @param {string} o.sessionId
   * @param {string} [o.cwd] Folder the client tools work in.
   * @param {(call) => 'allow'|'deny'|Promise<'allow'|'deny'>} o.approve
   * @param {(event: string, data: object) => void} o.onEvent
   * @param {Map} [o.localTools] Declared tool name -> { server, tool }: local MCP tools.
   * @param {Map} [o.clientHandlers] Tool name -> async (args, { cwd, signal, call }) => { output, is_error }:
   *   tools the host app runs itself (view_image needs an image decoder, a
   *   screenshot needs the screen). `call` is the tool call, so a handler can
   *   report progress of its own against the call's id.
   * @param {(handoff: { child, command, cwd, text }) => object} [o.adopt] Keeps a command
   *   the user moved to the background (BackgroundJobs.adopt); without it a
   *   command cannot move there.
   * @param {boolean} [o.plan] The run only plans (core/plan-mode.js): calls that write a file are refused.
   */
  constructor({ sessionId, cwd, approve, onEvent, localTools, clientHandlers, recovery, journal, confirmRetry, adopt, plan }) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.localTools = localTools || new Map();
    this.clientHandlers = clientHandlers || new Map();
    this.approve = approve;
    this.onEvent = onEvent;
    this.journal = journal || null;
    this.confirmRetry = confirmRetry || (() => 'deny');
    this.adopt = adopt || null;
    this.plan = plan === true;
    this.runId = recovery?.runId || null;
    this.ended = null;
    // The server refused the start itself: no run exists, so nothing is left to recover.
    this.refused = false;
    this.handled = new Set();
    this.pending = new Set();
    this.changes = new Map(Object.entries(recovery?.changes || {})); // absolute path -> { before, after }
    this.suspended = false;
    this.controller = new AbortController();
    this.streamDone = new Promise((resolve) => { this.markStreamDone = resolve; });
    this.heartbeatJob = null;
    // Set once the server refuses a tool result's approval field (it is older than this app).
    this.approvalRefused = false;
  }

  emit(event, data) {
    try { this.onEvent(event, data || {}); } catch { /* a listener error must not stop the run */ }
  }

  async start(body) {
    try {
      let attempts = 0;
      while (!this.ended && !this.controller.signal.aborted) {
        try {
          const replay = Boolean(this.runId);
          const events = replay
            ? await api.runEvents(this.runId, this.controller.signal)
            : await api.startRun(this.sessionId, body, this.controller.signal);
          // Redraw only once the replay is available; retain the transcript
          // while offline. Keep handled calls so replay never executes twice.
          if (replay) this.emit('client.reconnecting', {});
          await this.consume(events);
          attempts = 0;
        } catch (err) {
          // A server older than this app refuses a field it does not know
          // before any run exists (400 unknown_field): start again without it.
          const refused = !this.runId && err.code === 'unknown_field'
            ? OPTIONAL_RUN_FIELDS.filter((field) => field in body && String(err.message || '').includes(field)) : [];
          if (refused.length) {
            body = { ...body };
            for (const field of refused) delete body[field];
            continue;
          }
          if (!this.runId && !attempts && err.status && !err.transient && err.code !== 'run_in_progress') this.refused = true;
          // Never repeat a start POST: it could create a second paid turn.
          if (this.controller.signal.aborted || !err.transient) throw err;
          if (!this.runId) {
            // The POST may have succeeded while its first response frame was
            // lost. Discover that run by session instead of paying twice.
            try {
              const session = await api.getSession(this.sessionId);
              if (session.active_run_id) {
                this.runId = session.active_run_id;
                this.journal?.setRunId(this.runId);
              }
            } catch (lookupError) {
              if (!lookupError.transient) throw lookupError;
            }
            if (!this.runId) {
              if (attempts >= 10) throw err;
              await this.retryDelay(attempts++);
              continue;
            }
          }
        }
        if (this.ended || !this.runId) break;
        await this.retryDelay(attempts++);
      }
    } catch (err) {
      if (!this.ended && err.name !== 'AbortError') {
        // link: the page that fixes a refusal (out of credits, a higher plan), {url, label}.
        this.emit('client.error', {
          message: err.message, status: err.status || null, code: err.code || null,
          link: (err.details && err.details.link) || null,
          // A free trial at its dollar limit: what the stop screen shows.
          ...(err.details && err.details.trial_cap ? { trial_cap: err.details.trial_cap } : {}),
          // Stopped at the 5-hour limit: when it clears, and what this run can use.
          ...(err.details && err.details.limit_stop ? { limit_stop: err.details.limit_stop } : {}),
        });
      }
    }
    // The stream is over: a call still waiting for approval can no longer be
    // answered, and a command still running is of no use to anyone.
    this.markStreamDone();
    this.controller.abort();
    await Promise.allSettled([...this.pending, this.heartbeatJob]);
    if (this.suspended) return;
    const files = this.fileChanges();
    if (files.length) this.emit('client.files_changed', { run_id: this.runId, files });
    this.emit('client.finished', { run_id: this.runId, reason: this.ended ? this.ended.reason : null });
  }

  retryDelay(attempt) {
    const ms = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
    return delay(ms + Math.floor(Math.random() * ms * 0.2), undefined, { signal: this.controller.signal });
  }

  async keepAlive() {
    while (!this.controller.signal.aborted && !this.ended) {
      try {
        await api.heartbeat(this.runId, this.controller.signal);
      } catch (err) {
        // Older servers do not expose heartbeats yet. Other permanent errors
        // are resolved by the event stream; an outage is retried below.
        if (!err.transient) return;
      }
      try { await delay(15000, undefined, { signal: this.controller.signal }); } catch { return; }
    }
  }

  async consume(events) {
    for await (const { event, data } of events) {
      if (event === 'run.started') {
        this.runId = data.run_id;
        this.journal?.setRunId(data.run_id);
        if (!this.heartbeatJob) this.heartbeatJob = this.keepAlive();
      }
      if (event === 'run.ended') this.ended = data;
      this.emit(event, data);
      if (event === 'tool.call' && data.executor === 'client'
          && (CLIENT_TOOLS.has(data.name) || this.localTools.has(data.name) || this.clientHandlers.has(data.name))
          && !this.handled.has(data.id)) {
        if (this.journal?.call(data.id)?.state === 'delivered') continue;
        if (!this.journal?.call(data.id)) this.journal?.setCall(data.id, { state: 'received' });
        this.handled.add(data.id);
        const job = this.handle(data).finally(() => this.pending.delete(job));
        this.pending.add(job);
      }
    }
  }

  async handle(call) {
    let result;
    // How the call was let through, for the usage dashboard: 'auto' (no
    // question), 'allowed' or 'denied' (the user answered one), or
    // 'unanswered' (nobody did in time; a server that does not know it ignores it).
    let approval = null;
    try {
      const saved = this.journal?.call(call.id);
      if (saved?.state === 'result') {
        result = { output: saved.output, is_error: saved.is_error };
        approval = saved.approval || null;
      } else {
        let retryApproved = false;
        if (saved?.state === 'executing') {
          const retry = await Promise.race([this.confirmRetry(call), this.streamDone.then(() => 'deny')]);
          if (retry !== 'allow') {
            result = { output: 'The desktop stopped while this tool was running. Its outcome is unknown; the user chose not to repeat it.', is_error: true };
          } else retryApproved = true;
        }
        // Before anyone is asked: a yes would not make it part of a plan.
        if (!result && this.plan && writeTarget(call.name, call.arguments, this.cwd)) {
          result = { output: planMode.refusal(call.name), is_error: true };
        }
        if (!result) {
          // approve() answers at once when nothing needs asking, and with a
          // promise when it asks the user.
          const answer = retryApproved ? 'allow' : this.approve(call);
          const asked = typeof answer?.then === 'function';
          const decision = await Promise.race([answer, this.streamDone.then(() => 'deny')]);
          // { unanswered, output }: nobody answered the approval in time (main.js approve).
          const unanswered = Boolean(decision && typeof decision === 'object' && decision.unanswered);
          if (unanswered) approval = 'unanswered';
          else if (!retryApproved) approval = decision === 'allow' ? (asked ? 'allowed' : 'auto') : (asked ? 'denied' : null);
          if (unanswered) {
            this.emit('client.tool_denied', { id: call.id, unanswered: true, minutes: decision.minutes });
            result = { output: String(decision.output || 'Not run: nobody answered the approval in time.'), is_error: true };
          } else if (decision === 'allow') {
            this.emit('client.tool_running', { id: call.id });
            this.journal?.setCall(call.id, { state: 'executing' });
            const local = this.localTools.get(call.name);
            const own = this.clientHandlers.get(call.name);
            if (own) {
              result = await own(call.arguments || {}, { cwd: this.cwd, signal: this.controller.signal, call });
            } else if (local) {
              result = await local.server.call(local.tool, call.arguments, this.controller.signal);
            } else {
              const target = writeTarget(call.name, call.arguments, this.cwd);
              // The first version of a file in this run is the one the card compares against.
              if (target && !this.changes.has(target)) {
                this.changes.set(target, { before: await readForDiff(target) });
                this.journal?.setChange(target, this.changes.get(target));
              }
              try {
                result = await executeTool(call.name, call.arguments, {
                  cwd: this.cwd, signal: this.controller.signal, callId: call.id, adopt: this.adopt,
                });
              } finally {
                if (target) {
                  this.changes.get(target).after = await readForDiff(target);
                  this.journal?.setChange(target, this.changes.get(target));
                }
              }
            }
          } else {
            this.emit('client.tool_denied', { id: call.id });
            result = { output: 'The user declined this tool call.', is_error: true };
          }
        }
      }
    } catch (err) {
      result = { output: `The client could not run this tool: ${err.message}`, is_error: true };
    }
    if (this.suspended) return;
    try {
      this.journal?.setCall(call.id, { state: 'result', output: result.output, is_error: Boolean(result.is_error), approval });
    } catch (err) { this.emit('client.error', { message: `Could not save the ${call.name} result: ${err.message}` }); return; }
    // Retain the result until delivery succeeds. Retrying the POST must never
    // re-run the command or ask for approval again.
    let rejectedOutput = false;
    for (let attempt = 0; ; attempt++) {
      try {
        await api.toolResult(this.runId, call.id, result.output, result.is_error, this.controller.signal,
          this.approvalRefused ? null : approval);
        this.journal?.setCall(call.id, { state: 'delivered' });
        break;
      } catch (err) {
        if (this.controller.signal.aborted) break;
        if (err.code === 'call_not_pending' || err.code === 'not_running') {
          this.journal?.setCall(call.id, { state: 'delivered' });
          break;
        }
        // A server older than this app refuses the approval field: send the
        // result without it, for this call and the rest of the run.
        if (approval && !this.approvalRefused && err.code === 'unknown_field') {
          this.approvalRefused = true;
          continue;
        }
        if (!rejectedOutput && (err.status === 413 || err.code === 'invalid_body')) {
          rejectedOutput = true;
          result = { output: `The tool ran, but its output could not be returned: ${err.message}`, is_error: true };
          this.journal?.setCall(call.id, { state: 'result', output: result.output, is_error: true });
          continue;
        }
        if (!err.transient) {
          this.emit('client.error', { message: `Could not send the ${call.name} result: ${err.message}` });
          // No usable result can reach this run. Stop heartbeats as well,
          // rather than leaving the server waiting on this call forever.
          this.controller.abort();
          break;
        }
        try { await this.retryDelay(attempt); } catch { break; }
      }
    }
  }

  /** The files this run changed, with line diffs against their first version. */
  fileChanges() {
    const files = [];
    for (const [abs, { before, after }] of this.changes) {
      if (!after || !before) continue;
      const shown = (this.cwd && isInside(this.cwd, abs) ? path.relative(this.cwd, abs) : abs).replace(/\\/g, '/');
      const created = !before.exists && after.exists;
      if (before.text === null || after.text === null) {
        files.push({ path: shown, created, binary: true, added: 0, removed: 0, hunks: [] });
        continue;
      }
      if (before.exists === after.exists && before.text === after.text) continue;
      const diff = diffLines(before.text, after.text);
      files.push({ path: shown, created, binary: false, added: diff.added, removed: diff.removed, hunks: diff.hunks, truncated: diff.truncated });
    }
    return files;
  }

  /**
   * The copies needed to undo this run: one entry per file it actually
   * changed, each holding the version from before and the version it left.
   * A binary or very large file has text: null, and undo reports it skipped.
   */
  restorePoints() {
    const out = [];
    for (const [abs, { before, after }] of this.changes) {
      if (!after || !before) continue;
      // Two nulls are two unread files, not two equal ones: kept, so undo says
      // it could not put this file back instead of claiming everything is.
      const unread = before.text === null || after.text === null;
      if (!unread && before.exists === after.exists && before.text === after.text) continue;
      out.push({ path: abs, before, after });
    }
    return out;
  }

  async cancel() {
    if (!this.runId) throw new Error('The run has not started yet. Try again in a moment.');
    return api.cancelRun(this.runId);
  }

  suspend() {
    this.suspended = true;
    this.controller.abort();
  }

  async steer(message, files) {
    if (!this.runId) throw new Error('The run has not started yet. Try again in a moment.');
    return api.steerRun(this.runId, message, files);
  }
}

module.exports = { Run };
