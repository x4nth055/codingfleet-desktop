'use strict';
// What the pull-request buttons ask the agent. Written into the prompt, not
// sent, so the user can read and change it first. No DOM and no state: the
// window loads this before its own scripts, and the tests and the live e2e
// run require it, so they send the very words the buttons write.
(function (root) {
  /**
   * Review a pull request, or look over one's own before others do.
   * @param {{ slug: string }} repo
   * @param {{ number: number, title: string, url: string }} pr
   */
  function reviewPrompt(repo, pr, { own = false } = {}) {
    const slug = repo.slug;
    const lines = [
      own
        ? `Look over my pull request #${pr.number} ("${pr.title}") in ${slug} before others review it: ${pr.url}`
        : `Review pull request #${pr.number} ("${pr.title}") in ${slug}: ${pr.url}`,
      '',
      `Use the GitHub CLI: \`gh pr view ${pr.number} --repo ${slug} --comments\` for the description and the discussion so far, and \`gh pr diff ${pr.number} --repo ${slug}\` for the changes. Read the surrounding code where you need context. Do not check out the branch or change any files.`,
      '',
      'Report what you find, most important first: bugs, security problems, missing tests, and anything unclear. Give the file and line for each.',
      '',
    ];
    if (own) lines.push('Then offer to fix what you found on this branch.');
    else {
      lines.push(`Then ask me whether to post it on GitHub as a review (\`gh pr review ${pr.number} --repo ${slug} --comment\`, \`--approve\` or \`--request-changes\`). Do not post anything until I say so.`);
    }
    return lines.join('\n');
  }

  /**
   * Open a pull request for the work in the folder.
   * @param {{ slug: string, remote: string }} repo  `remote` is where the PR goes: "upstream" in a fork
   * @param {{ base?: string, onBase?: boolean }} where
   */
  function createPrompt(repo, { base = '', onBase = false } = {}) {
    const into = base || 'the default branch';
    const fork = repo.remote === 'upstream';
    const steps = [];
    if (onBase) steps.push(`I am on ${into}: first create a new branch with a short name that says what the change is.`);
    steps.push('If there are uncommitted changes, look at them and commit them with a clear message. Leave out anything that should not be committed (secrets, build output, local settings) and tell me what you left out.');
    steps.push(fork
      ? 'Push the branch to my fork: `git push -u origin HEAD`.'
      : `Push the branch: \`git push -u ${repo.remote} HEAD\`.`);
    steps.push(`Create the pull request with \`gh pr create --repo ${repo.slug} --base ${base || '<default branch>'}${fork ? ' --head <my user>:<branch>' : ''} --title "…" --body "…"\`: a short title, and a body that says what changed, why, and how it was tested.`);
    steps.push('Give me the link.');
    return [`Open a pull request for my work in ${repo.slug}, into ${into}.`, '',
      ...steps.map((step, i) => `${i + 1}. ${step}`)].join('\n');
  }

  // Where the branch is pushed: in a fork the pull request goes upstream, the branch to origin.
  const pushTo = (repo) => (repo.remote === 'upstream' ? 'origin' : repo.remote);

  /**
   * Fix the checks that fail on the branch's own pull request.
   * @param {{ slug: string, remote: string }} repo
   * @param {{ number: number, title: string, url: string, head: string }} pr
   * @param {string[]} failing The names of the checks that failed.
   */
  function fixChecksPrompt(repo, pr, failing = []) {
    const slug = repo.slug;
    const names = failing.slice(0, 8).map((name) => `"${name}"`).join(', ');
    return [
      `The checks of my pull request #${pr.number} ("${pr.title}") in ${slug} fail${names ? `: ${names}` : ''}. Fix them: ${pr.url}`,
      '',
      `1. See which failed with \`gh pr checks ${pr.number} --repo ${slug}\`, and read why with \`gh run view <run id> --repo ${slug} --log-failed\` (the run id is in the check's link). A check from another service has its details at its link.`,
      '2. Find the cause in the code. Run the same command the check runs here, when you can, to see it fail and then pass. Fix the cause, not the test, unless the test itself is wrong; say so if it is.',
      `3. Commit the fix on this branch (${pr.head}) and push it: \`git push ${pushTo(repo)} HEAD\`. No force push.`,
      `4. Tell me what was wrong and what you changed. The checks start again by themselves; \`gh pr checks ${pr.number} --repo ${slug}\` shows them.`,
    ].join('\n');
  }

  /**
   * Take up what reviewers asked for on the branch's own pull request.
   * @param {{ slug: string, remote: string }} repo
   * @param {{ number: number, title: string, url: string, head: string }} pr
   */
  function addressReviewPrompt(repo, pr) {
    const slug = repo.slug;
    return [
      `Reviewers commented on my pull request #${pr.number} ("${pr.title}") in ${slug}. Address what they asked for: ${pr.url}`,
      '',
      `1. Read the reviews and the discussion with \`gh pr view ${pr.number} --repo ${slug} --comments\`, and the comments on lines of code with \`gh api repos/${slug}/pulls/${pr.number}/comments\`.`,
      '2. Make the changes asked for. Where you think a comment is wrong, or it asks a question, do not change the code for it: tell me, and say what you would answer.',
      `3. Commit on this branch (${pr.head}) and push: \`git push ${pushTo(repo)} HEAD\`. No force push.`,
      '4. Give me a list: each comment, and what you did about it.',
      '',
      'Do not reply to or resolve anything on GitHub until I say so.',
    ].join('\n');
  }

  /**
   * The branch's own pull request conflicts with its base: merge the base in.
   * @param {{ slug: string, remote: string }} repo
   * @param {{ number: number, title: string, url: string, head: string, base: string }} pr
   */
  function conflictsPrompt(repo, pr) {
    const slug = repo.slug;
    const base = pr.base || 'the base branch';
    return [
      `My pull request #${pr.number} ("${pr.title}") in ${slug} has conflicts with ${base}. Resolve them: ${pr.url}`,
      '',
      `1. If there are uncommitted changes, stop and ask me first. Otherwise bring ${base} in: \`git fetch ${repo.remote} ${base}\`, then \`git merge ${repo.remote}/${base}\`. Merge, do not rebase: the branch is already pushed.`,
      '2. Resolve each conflict by understanding both sides, keeping what each meant. Where they truly disagree, ask me.',
      `3. Run the tests, then commit the merge and push: \`git push ${pushTo(repo)} HEAD\`. No force push.`,
      '4. Tell me which files conflicted and how you resolved each.',
    ].join('\n');
  }

  const api = { reviewPrompt, createPrompt, fixChecksPrompt, addressReviewPrompt, conflictsPrompt };
  root.CF_PR_PROMPTS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
