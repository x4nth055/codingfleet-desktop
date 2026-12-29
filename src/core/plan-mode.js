'use strict';
// Plan mode: the agent reads the project and answers with a plan, and changes
// nothing until the user says go.
//
// What it must do is said in a note at the end of the user's message, so it
// works with every model, server and place the tools run. The window takes the
// note off again when it draws the conversation. The tools that write files
// are also refused while such a run goes (core/runner.js), sub-agents'
// included. Commands are not: the note says what they are for.
//
// No Node and no DOM here: the window loads this as a script, the runner and
// the tests require it.
(function (root) {
  const START = '\n\n--- Plan mode ---\n';
  const END = '\n--- End of plan mode ---';

  const NOTE = `Plan mode is on for this message: work out how to do what I ask, and answer with a plan. Do not do the work yet.

Only read:
- Do not create, change, move or delete anything: no files, commits, branches, installs, database changes, or changes on a website or in another service. fs_write and fs_edit are not available.
- run_command is there to look around: listing and searching files, git status, log, diff and show, printing versions. Never write with it or with execute_code: no redirection into a file, no sed -i, no formatter, generator, migration or script that changes something.
- The same goes for MCP tools and the browser: look, do not act. If you use sub-agents, tell each of them to only read.

Before you write the plan:
- Read the code it touches, not just the file names. Follow the callers, the tests and the way similar things are already done here.
- If something that changes the plan is unclear and the code does not answer it, ask me first, and say what you would choose. Do not ask what you can find out yourself.

The plan:
- What will be different when it is done, in a sentence or two.
- The approach, and why. Name an alternative only when it is a real choice for me to make.
- The steps in order, each with the files and functions it changes, and what already exists to reuse. Another model may carry it out: leave nothing it would have to guess.
- How to check that it works.
- Risks, and what the plan leaves out.
Keep it as short as the task allows, with code only where words are not precise enough.

Then stop, however small the change is. I will ask for changes, or tell you to go ahead. This note is for this message only: when a later message comes without it, plan mode is off and you can make changes.`;

  // Sent by the button that carries out a plan.
  const BUILD = 'Plan mode is off. Go ahead and carry out the plan above.';

  const withPlan = (text) => `${text}${START}${NOTE}${END}`;

  // The reverse of withPlan, for a message read back from the server. By its
  // first and last lines only: the words between may be an older version's.
  function splitPlan(text) {
    const value = String(text || '');
    const at = value.endsWith(END) ? value.lastIndexOf(START) : -1;
    return at < 0 ? { text: value, plan: false } : { text: value.slice(0, at), plan: true };
  }

  // What the agent gets for a call that writes a file while it plans.
  const refusal = (name) => `${name} is not available in plan mode: nothing was written. Only read, and put the change `
    + 'in the plan instead. The user turns plan mode off when the plan is to be carried out.';

  const api = { withPlan, splitPlan, refusal, NOTE, BUILD };
  root.CF_PLAN = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
