import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseWorkflow } from '../../scripts/check-cache-policy.mjs';
import { selectPlaceholderVerification } from '../scripts/select-placeholder-verification.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const workflowFile = '.github/workflows/ci.yml';
const repository = { id: 31, full_name: 'example/project', default_branch: 'main' };
const pullRequestId = 403;

function verificationFixture(directory) {
  const git = (...args) => execFileSync('git', args, {
    cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const write = (file, contents) => writeFileSync(path.join(directory, file), contents);
  const commit = (message) => {
    git('add', '--all');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD').trim();
  };
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'CI regression fixture');
  git('config', 'user.email', 'ci-fixture@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', directory);
  write('source.txt', 'base\n');
  const base = commit('Main source');
  git('checkout', '-b', 'feature');
  write('source.txt', 'new behavior\n');
  write('.gitkeep', 'Automation placeholder\n');
  const before = commit('Feature with automation placeholder');
  rmSync(path.join(directory, '.gitkeep'));
  const after = commit('Remove automation placeholder');
  write('.gitkeep', 'Restore placeholder\n');
  const restored = commit('Restore automation placeholder');
  write('source.txt', 'different behavior\n');
  rmSync(path.join(directory, '.gitkeep'));
  const code = commit('Change code and remove placeholder');
  git('checkout', '--detach', restored);
  git('update-index', '--chmod=+x', '.gitkeep');
  git('commit', '-m', 'Make placeholder executable');
  const executable = git('rev-parse', 'HEAD').trim();

  const merge = (head, target = base) =>
    git('commit-tree', `${head}^{tree}`, '-p', target, '-p', head, '-m', 'Synthetic merge').trim();
  const verifiedMerge = merge(before);
  const event = (previousHead = before, head = after) => ({
    action: 'synchronize', before: previousHead, after: head, repository,
    pull_request: {
      id: pullRequestId, head: { sha: head, ref: 'feature', repo: repository },
      base: { sha: base, ref: 'main', repo: repository },
    },
  });
  const run = {
    id: 8, head_sha: before, head_repository: repository, run_attempt: 1,
    status: 'completed', conclusion: 'success', pull_requests: [{ id: pullRequestId }],
  };
  const artifact = {
    name: `issue-195-candidates-${verifiedMerge}`, expired: false,
    workflow_run: { id: run.id, head_sha: before, repository_id: repository.id },
  };
  const jobs = [{ name: 'Full Requirements Aggregate', conclusion: 'success' },
    { name: 'Delivery Candidates', conclusion: 'success' }];
  const request = ({
    runs = [run], artifacts = { [run.id]: [artifact] }, conclusions = jobs,
  } = {}) => (endpoint) => {
    if (endpoint.includes('/workflows/')) return { workflow_runs: runs };
    if (endpoint.includes('/artifacts?')) {
      const id = Number(/\/runs\/(\d+)\//u.exec(endpoint)[1]);
      return [{ artifacts: artifacts[id] }];
    }
    assert.match(endpoint, /\/runs\/8\/attempts\/1\/jobs\?/u);
    return [{ jobs: conclusions }];
  };
  return { git, merge, event, request, run, artifact, base, before, after, restored, code, executable, verifiedMerge };
}

test('placeholder-only CI updates reuse a verified merge with full checks as the fallback', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'meta-language-placeholder-verification-'));
  try {
    const fixture = verificationFixture(directory);
    const { event, merge, before, after, restored, code, executable, run, artifact, request, git } = fixture;
    const options = (overrides = {}) => ({ merge: merge(after), runId: 10, git, request: request(), ...overrides });
    const expected = { runId: run.id, merge: fixture.verifiedMerge };
    assert.deepEqual(selectPlaceholderVerification(event(), options()), expected);

    // Repeated placeholder changes may reuse the real run, never the skip itself.
    const lightweight = { ...run, id: 9, head_sha: after };
    assert.deepEqual(selectPlaceholderVerification(event(after, restored), options({
      merge: merge(restored),
      request: request({ runs: [lightweight, run], artifacts: { [lightweight.id]: [], [run.id]: [artifact] } }),
    })), expected);

    const noGitHub = () => assert.fail('irrelevant events must not query earlier runs');
    for (const [payload, checkout] of [
      [{ ...event(), action: 'opened' }, merge(after)],
      [event(restored, code), merge(code)],
      [event(restored, executable), merge(executable)],
      [event(), after],
    ]) {
      assert.equal(selectPlaceholderVerification(payload, options({
        merge: checkout, request: noGitHub,
      })), null);
    }
    const advancedBase = (...args) => args[0] === 'ls-remote'
      ? `${after}\trefs/heads/main\n` : git(...args);
    assert.equal(selectPlaceholderVerification(event(), options({ git: advancedBase, request: noGitHub })), null);

    for (const prior of [
      { runs: [] },
      { runs: [{ ...run, status: 'in_progress' }, run] },
      { runs: [{ ...run, conclusion: 'failure' }, run] },
      { runs: [{ ...run, pull_requests: [{ id: pullRequestId + 1 }] }] },
      { artifacts: { [run.id]: [{ ...artifact, expired: true }] } },
      { artifacts: { [run.id]: [{ ...artifact, name: `issue-195-candidates-${merge(before, after)}` }] } },
      { artifacts: { [run.id]: [{ ...artifact, name: `issue-195-candidates-${merge(code)}` }] } },
      { conclusions: [{ name: 'Full Requirements Aggregate', conclusion: 'skipped' }] },
      { conclusions: [{ name: 'Full Requirements Aggregate', conclusion: 'success' }] },
    ]) {
      assert.equal(selectPlaceholderVerification(event(), options({ request: request(prior) })), null);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const workflow = readFileSync(new URL(`../../${workflowFile}`, import.meta.url), 'utf8');
  const jobs = new Map(parseWorkflow(workflow).map(job => [job.id, job]));
  const selector = jobs.get('changes').steps.find(step => step.name === 'Select verification for a placeholder-only update');
  assert.match(selector.text, /github\.event\.action == 'synchronize'/u);
  assert.match(selector.text, /!\(inputs\.automated_translation \|\| vars\.META_LANGUAGE_AUTOMATED_TRANSLATION == 'true'\)/u);
  for (const id of ['js', 'grammar-bulk-pipeline']) {
    assert.match(jobs.get(id).header, /needs: changes/u);
    assert.match(jobs.get(id).header, /needs\.changes\.outputs\.previous_verification_run == ''/u);
  }
  assert.match(jobs.get('rust').header, /needs\.js\.result == 'success'/u);
  assert.match(jobs.get('candidates').header, /needs\.js\.result == 'success'/u);
  const aggregate = jobs.get('acceptance');
  assert.match(aggregate.header, /if: \$\{\{ always\(\) \}\}/u);
  const guard = aggregate.steps[0];
  assert.equal(guard.name, 'Require delivery candidates');
  assert.match(guard.text, /needs\.candidates\.result != 'success'/u);
  assert.match(guard.text, /PREVIOUS_RUN: \$\{\{ needs\.changes\.outputs\.previous_verification_run \}\}/u);
  assert.match(guard.text, /PREVIOUS_MERGE: \$\{\{ needs\.changes\.outputs\.previous_verification_merge \}\}/u);
  const summaryDirectory = mkdtempSync(path.join(tmpdir(), 'meta-language-placeholder-summary-'));
  try {
    const summary = path.join(summaryDirectory, 'summary.md');
    const environment = {
      ...process.env, PREVIOUS_RUN: '8', PREVIOUS_MERGE: 'a'.repeat(40),
      CHANGES_RESULT: 'success', JAVASCRIPT_RESULT: 'skipped', RUST_RESULT: 'skipped',
      GRAMMAR_RESULT: 'skipped', CANDIDATES_RESULT: 'skipped', REPORTS_RESULT: 'skipped',
      GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'example/project', GITHUB_STEP_SUMMARY: summary,
    };
    assert.match(guard.run, /^\|\n/u);
    const script = guard.run.slice(2);
    const executeGuard = (overrides) => spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8', env: { ...environment, ...overrides },
    });
    const success = executeGuard({});
    assert.equal(success.status, 0, success.stderr);
    const successSummary = readFileSync(summary, 'utf8');
    assert.match(successSummary, /https:\/\/github\.com\/example\/project\/actions\/runs\/8/u);
    assert.match(successSummary, /No tests ran for this update/u);
    for (const overrides of [{ PREVIOUS_RUN: '' }, { PREVIOUS_MERGE: '' }, { CHANGES_RESULT: 'failure' }, { CANDIDATES_RESULT: 'failure' }]) {
      assert.equal(executeGuard(overrides).status, 1);
    }
    assert.equal(readFileSync(summary, 'utf8'), successSummary);
  } finally {
    rmSync(summaryDirectory, { recursive: true, force: true });
  }
  for (const name of ['Install JavaScript dependencies', 'Validate atomic manifest and protected scope baseline']) {
    const step = aggregate.steps.find(step => step.name === name);
    assert.match(step.text, /needs\.changes\.outputs\.previous_verification_run == ''/u);
  }

  recordIssue195Observations({
    requirementId: 'I195-CI-PLACEHOLDER-VERIFICATION', runtime: 'javascript', suffix: 'behavior',
    fixtureId: 'ci-placeholder-verification:workflow', fixtureFile: workflowFile,
    assertions: ['placeholderUsesVerifiedMerge', 'unverifiedUpdatesRunCompleteChecks'],
    testName: 'placeholder-only CI updates reuse a verified merge with full checks as the fallback',
  });
});
