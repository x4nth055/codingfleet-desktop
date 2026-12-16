'use strict';
// Which remotes count as a GitHub repository for the pull-request pill.
const test = require('node:test');
const assert = require('node:assert');

const { parseRemote, deviceCode } = require('../src/main/github');

test('deviceCode finds the sign-in code in what every gh version prints', () => {
  // gh 2.100 and later
  assert.strictEqual(deviceCode('\n! One-time code (B718-6900) copied to clipboard\n'
    + 'Open this URL to continue in your web browser: https://github.com/login/device\n'), 'B718-6900');
  // gh before 2.100
  assert.strictEqual(deviceCode('! First copy your one-time code: 3F2A-9C1D\n'
    + 'Open this URL to continue in your web browser: https://github.com/login/device\n'), '3F2A-9C1D');
  assert.strictEqual(deviceCode('Open this URL to continue in your web browser: https://github.com/login/device\n'), null);
  assert.strictEqual(deviceCode(''), null);
});

test('parseRemote reads the owner and name from every URL shape git uses', () => {
  const want = { owner: 'x4nth055', name: 'codingfleet-desktop' };
  for (const url of [
    'https://github.com/x4nth055/codingfleet-desktop.git',
    'https://github.com/x4nth055/codingfleet-desktop',
    'https://github.com/x4nth055/codingfleet-desktop/',
    'https://token@github.com/x4nth055/codingfleet-desktop.git',
    'git@github.com:x4nth055/codingfleet-desktop.git',
    'ssh://git@github.com/x4nth055/codingfleet-desktop.git',
    'HTTPS://GitHub.com/x4nth055/codingfleet-desktop.git',
  ]) {
    assert.deepStrictEqual(parseRemote(url), want, url);
  }
});

test('parseRemote keeps dots in a repository name', () => {
  assert.deepStrictEqual(parseRemote('https://github.com/owner/my.site.git'), { owner: 'owner', name: 'my.site' });
});

test('parseRemote says no to other hosts and to nonsense', () => {
  for (const url of [
    'https://gitlab.com/owner/repo.git',
    'git@bitbucket.org:owner/repo.git',
    'https://github.com.evil.example/owner/repo.git',
    'https://github.com/owner',
    '/home/me/repos/thing.git',
    '',
    null,
  ]) {
    assert.strictEqual(parseRemote(url), null, String(url));
  }
});

const { reviewPrompt, createPrompt } = require('../src/renderer/lib/pr-prompts');
const repo = { slug: 'acme/app', remote: 'origin' };
const pr = { number: 42, title: 'Fix the login', url: 'https://github.com/acme/app/pull/42' };

test('reviewPrompt reads the PR with gh, changes nothing, and posts nothing unasked', () => {
  const text = reviewPrompt(repo, pr);
  assert.match(text, /^Review pull request #42 \("Fix the login"\) in acme\/app: https:\/\/github\.com\/acme\/app\/pull\/42/);
  assert.match(text, /`gh pr view 42 --repo acme\/app --comments`/);
  assert.match(text, /`gh pr diff 42 --repo acme\/app`/);
  assert.match(text, /Do not check out the branch or change any files/);
  assert.match(text, /Do not post anything until I say so/);
});

test('reviewPrompt for your own PR offers fixes instead of posting', () => {
  const text = reviewPrompt(repo, pr, { own: true });
  assert.match(text, /^Look over my pull request #42/);
  assert.match(text, /offer to fix/);
  assert.doesNotMatch(text, /gh pr review/);
});

test('createPrompt: a branch first when on the base, then commit, push, gh pr create', () => {
  const text = createPrompt(repo, { base: 'main', onBase: true });
  assert.match(text, /into main\./);
  assert.match(text, /1\. I am on main: first create a new branch/);
  assert.match(text, /`git push -u origin HEAD`/);
  assert.match(text, /`gh pr create --repo acme\/app --base main --title/);
  assert.doesNotMatch(text, /--head/);
  assert.doesNotMatch(createPrompt(repo, { base: 'main' }), /create a new branch/);
});

test('createPrompt in a fork pushes to origin and opens the PR upstream', () => {
  const text = createPrompt({ slug: 'cli/cli', remote: 'upstream' }, { base: 'trunk' });
  assert.match(text, /Push the branch to my fork: `git push -u origin HEAD`/);
  assert.match(text, /gh pr create --repo cli\/cli --base trunk --head <my user>:<branch>/);
});

const { summarizeChecks, slimCurrent } = require('../src/main/github');
const { fixChecksPrompt, addressReviewPrompt, conflictsPrompt } = require('../src/renderer/lib/pr-prompts');

test('summarizeChecks counts Actions runs and commit statuses alike', () => {
  const run = (name, status, conclusion = '') => ({ __typename: 'CheckRun', name, status, conclusion });
  const ctx = (context, state) => ({ __typename: 'StatusContext', context, state });
  const all = summarizeChecks([
    run('test', 'COMPLETED', 'SUCCESS'),
    run('lint', 'COMPLETED', 'FAILURE'),
    run('lint', 'COMPLETED', 'FAILURE'),
    run('build', 'IN_PROGRESS'),
    run('docs', 'COMPLETED', 'SKIPPED'),
    run('deploy', 'COMPLETED', 'CANCELLED'),
    ctx('ci/circleci', 'PENDING'),
    ctx('vercel', 'SUCCESS'),
    ctx('coverage', 'ERROR'),
  ]);
  assert.deepStrictEqual(all, {
    total: 9, passed: 2, failed: 4, pending: 2, skipped: 1, failing: ['lint', 'deploy', 'coverage'], state: 'fail',
  });
  assert.strictEqual(summarizeChecks([run('a', 'QUEUED'), run('b', 'COMPLETED', 'SUCCESS')]).state, 'pending');
  assert.strictEqual(summarizeChecks([run('a', 'COMPLETED', 'SUCCESS'), run('b', 'COMPLETED', 'NEUTRAL')]).state, 'pass');
  assert.strictEqual(summarizeChecks([]).state, 'none');
  assert.strictEqual(summarizeChecks(null).state, 'none');
  assert.strictEqual(summarizeChecks([null, 'x']).total, 0);
});

test('slimCurrent: the branch\'s PR with its checks, mergeability and reviews by others', () => {
  const pr = slimCurrent({
    number: 7, title: 'T', author: { login: 'me' }, headRefName: 'feat', baseRefName: 'main', isDraft: false,
    reviewDecision: 'CHANGES_REQUESTED', url: 'u', state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }],
    reviews: [
      { author: { login: 'me' }, state: 'COMMENTED' },
      { author: { login: 'ana' }, state: 'CHANGES_REQUESTED' },
      { author: { login: 'bo' }, state: 'APPROVED' },
      { author: { login: 'cy' }, state: 'COMMENTED' },
    ],
  }, 'me');
  assert.strictEqual(pr.mine, true);
  assert.strictEqual(pr.checks.state, 'fail');
  assert.deepStrictEqual(pr.checks.failing, ['ci']);
  assert.strictEqual(pr.mergeable, 'CONFLICTING');
  assert.strictEqual(pr.mergeState, 'DIRTY');
  assert.strictEqual(pr.reviewed, 2, 'the author\'s own comments and approvals ask for nothing');
  const bare = slimCurrent({ number: 1, title: 'x', state: 'OPEN' }, null);
  assert.deepStrictEqual([bare.mergeable, bare.mergeState, bare.reviewed, bare.checks.state], ['UNKNOWN', 'UNKNOWN', 0, 'none']);
});

const own = { number: 9, title: 'Speed up search', url: 'https://github.com/acme/app/pull/9', head: 'fast-search', base: 'main' };

test('fixChecksPrompt reads the failed logs with gh, fixes the cause, and pushes without force', () => {
  const text = fixChecksPrompt(repo, own, ['test (ubuntu)', 'lint']);
  assert.match(text, /^The checks of my pull request #9 \("Speed up search"\) in acme\/app fail: "test \(ubuntu\)", "lint"\./);
  assert.match(text, /`gh pr checks 9 --repo acme\/app`/);
  assert.match(text, /`gh run view <run id> --repo acme\/app --log-failed`/);
  assert.match(text, /Fix the cause, not the test/);
  assert.match(text, /`git push origin HEAD`\. No force push\./);
  assert.doesNotMatch(text, /--force|-f\b/);
});

test('addressReviewPrompt reads reviews and line comments, and posts nothing unasked', () => {
  const text = addressReviewPrompt(repo, own);
  assert.match(text, /`gh pr view 9 --repo acme\/app --comments`/);
  assert.match(text, /`gh api repos\/acme\/app\/pulls\/9\/comments`/);
  assert.match(text, /Do not reply to or resolve anything on GitHub until I say so\./);
  assert.match(text, /each comment, and what you did about it/);
});

test('conflictsPrompt merges the base in (no rebase, no force), and in a fork fetches upstream and pushes to origin', () => {
  const text = conflictsPrompt(repo, own);
  assert.match(text, /has conflicts with main/);
  assert.match(text, /`git fetch origin main`, then `git merge origin\/main`\. Merge, do not rebase/);
  assert.match(text, /`git push origin HEAD`\. No force push\./);
  const fork = conflictsPrompt({ slug: 'acme/app', remote: 'upstream' }, own);
  assert.match(fork, /`git fetch upstream main`, then `git merge upstream\/main`/);
  assert.match(fork, /`git push origin HEAD`/);
  assert.match(fixChecksPrompt({ slug: 'acme/app', remote: 'upstream' }, own, []), /`git push origin HEAD`/);
});
