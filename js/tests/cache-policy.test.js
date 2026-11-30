// scripts/check-cache-policy.mjs passes on this checkout and detects each way
// the cache cleanup can be disabled, bypassed or left incomplete
// (requirement I195-CACHE-CLEANUP-POLICY).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CACHE_PRODUCING_COMMAND, REQUIRED_CATEGORIES, checkCachePolicy, checkCargoProfiles, checkWorkflow, parseWorkflow,
} from '../../scripts/check-cache-policy.mjs';
import { CACHE_CLASSES } from '../../scripts/lib/cache-classes.mjs';
import { selectPlaceholderVerification } from '../scripts/select-placeholder-verification.mjs';
import { REPOSITORY_ROOT, observeCacheCleanup } from './support/cache-fixtures.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const read = (relative) => readFileSync(path.join(REPOSITORY_ROOT, relative), 'utf8');
const WORKFLOWS = ['.github/workflows/rust.yml', '.github/workflows/js.yml', '.github/workflows/ci.yml'];

/** The policy problems of this checkout with `files` replaced. */
const problemsWith = (files, overrides = {}) => checkCachePolicy({ overrides: { files, ...overrides } });

function mutate(relative, from, to) {
  const text = read(relative);
  assert.ok(text.includes(from), `${relative} contains ${JSON.stringify(from)}`);
  return { [relative]: text.replaceAll(from, to) };
}

const matching = (problems, pattern) => problems.filter((problem) => pattern.test(problem));

test('the cache policy holds on this checkout', () => {
  assert.deepEqual(checkCachePolicy(), []);
  for (const file of WORKFLOWS) {
    const jobs = parseWorkflow(read(file));
    assert.ok(jobs.length > 0, `${file} has jobs`);
    for (const job of jobs) {
      for (const step of job.steps) {
        if (CACHE_PRODUCING_COMMAND.test(step.run)) assert.match(step.run, /scripts\/with-cache-cleanup\.mjs --event \S+/u);
      }
    }
  }
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['policyPassesOnRepository'], 'the cache policy holds on this checkout');
});

test('a disabled, restricted or non-executable hook is detected', () => {
  assert.deepEqual(problemsWith({ '.githooks/pre-commit': null }), ['.githooks/pre-commit is missing']);
  const commented = read('.githooks/pre-commit').replace(/^(.*scripts\/clean-caches\.mjs.*)$/mu, '# $1');
  assert.ok(matching(problemsWith({ '.githooks/pre-commit': commented }), /does not run scripts\/clean-caches\.mjs/u).length > 0);
  assert.deepEqual(problemsWith({}, { hookExecutable: false }), ['.githooks/pre-commit is not executable']);

  const config = '.pre-commit-config.yaml';
  assert.deepEqual(problemsWith(mutate(config, '- id: clean-caches', '- id: something-else')), ['.pre-commit-config.yaml has no clean-caches hook']);
  assert.ok(matching(problemsWith(mutate(config, 'always_run: true', 'always_run: false')), /always_run/u).length === 1);
  const restricted = mutate(config, 'entry: node scripts/clean-caches.mjs --event pre-commit --quiet',
    'entry: node scripts/clean-caches.mjs --event pre-commit --quiet\n        files: ^rust/');
  assert.ok(matching(problemsWith(restricted), /must not be restricted to some files/u).length === 1);
  const bootstrap = mutate('CONTRIBUTING.md', 'node scripts/install-dev-hooks.mjs', 'node scripts/other.mjs');
  assert.ok(matching(problemsWith(bootstrap), /Development Setup does not run/u).length === 1);
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['disabledHookDetected'], 'a disabled, restricted or non-executable hook is detected');
});

test('an unwrapped cache-producing command is detected', () => {
  const config = '.pre-commit-config.yaml';
  const unwrappedHook = mutate(config, "cd rust && node ../scripts/with-cache-cleanup.mjs --event test -- cargo test'", "cd rust && cargo test'");
  assert.deepEqual(problemsWith(unwrappedHook), ['.pre-commit-config.yaml hook cargo-test runs a cache-producing command without scripts/with-cache-cleanup.mjs']);

  const rust = '.github/workflows/rust.yml';
  const unwrappedStep = mutate(rust, 'node ../scripts/with-cache-cleanup.mjs --event coverage --protect lcov.info -- cargo llvm-cov', 'cargo llvm-cov');
  assert.deepEqual(problemsWith(unwrappedStep), [
    '.github/workflows/rust.yml job coverage step "Generate code coverage" runs a cache-producing command without scripts/with-cache-cleanup.mjs',
  ]);
  const js = '.github/workflows/js.yml';
  const unwrappedPack = mutate(js, 'node ../scripts/with-cache-cleanup.mjs --event package -- npm pack --dry-run', 'npm pack --dry-run');
  assert.equal(matching(problemsWith(unwrappedPack), /job test step "Verify npm package contents"/u).length, 1);
  // A wrapper without an event, or with the command outside it, does not count.
  const noEvent = checkWorkflow('w.yml', 'jobs:\n  a:\n    steps:\n      - run: node scripts/with-cache-cleanup.mjs -- cargo build\n      - if: always()\n        run: node scripts/clean-caches.mjs --event ci-teardown\n');
  assert.equal(noEvent.length, 1);
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['unwrappedCommandDetected'], 'an unwrapped cache-producing command is detected');
});

test('a missing, misplaced or conditional CI teardown is detected', () => {
  const workflow = (steps) => `name: W\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
  const wrapped = '      - run: node ../scripts/with-cache-cleanup.mjs --event build -- cargo build\n';
  const teardown = (condition) => `      - name: Clean\n${condition}        run: node scripts/clean-caches.mjs --event ci-teardown\n`;
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped + teardown('        if: ${{ !cancelled() }}\n'))), []);
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped + teardown('        if: always()\n'))), [], 'always() also runs after failures');
  const expected = ['w.yml job build runs cargo or npm but does not end with an "if: ${{ !cancelled() }}" step running scripts/clean-caches.mjs --event ci-teardown'];
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped)), expected, 'missing');
  assert.deepEqual(checkWorkflow('w.yml', workflow(teardown('        if: ${{ !cancelled() }}\n') + wrapped)), expected, 'not last');
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped + teardown(''))), expected, 'skipped after a failure');
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped + teardown('        if: success()\n'))), expected, 'only on success');
  assert.deepEqual(checkWorkflow('w.yml', workflow(wrapped + teardown('        if: cancelled()\n'))), expected, 'only on cancellation');
  assert.deepEqual(checkWorkflow('w.yml', workflow('      - run: npx --yes secretlint "**/*"\n')), expected, 'npx touches the npm cache');
  assert.deepEqual(checkWorkflow('w.yml', workflow('      - run: echo no caches\n')), [], 'a job without cargo or npm needs none');
  assert.deepEqual(checkWorkflow('w.yml', workflow(`${wrapped}      - if: \${{ always() }}\n        run: node scripts/clean-caches.mjs --event ci-teardown\n`)), [], 'if as the first key');

  const rust = '.github/workflows/rust.yml';
  const text = read(rust);
  const coverage = text.indexOf('  coverage:');
  const teardownStart = text.indexOf('      - name: Clean regenerable caches', coverage);
  const teardownEnd = text.indexOf('\n\n', teardownStart);
  const removed = { [rust]: text.slice(0, teardownStart) + text.slice(teardownEnd + 2) };
  assert.equal(matching(problemsWith(removed), /job coverage runs cargo or npm but does not end/u).length, 1);
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['missingTeardownDetected'], 'a missing, misplaced or conditional CI teardown is detected');
});

test('an omitted cache category is detected', () => {
  const covered = new Set(CACHE_CLASSES.flatMap(({ covers }) => covers));
  for (const category of REQUIRED_CATEGORIES) assert.ok(covered.has(category), `${category} has a class`);
  for (const omitted of ['rust-incremental', 'container', 'nested-consumer-target', 'lean-build']) {
    const classes = CACHE_CLASSES.map((cacheClass) => ({ ...cacheClass, covers: cacheClass.covers.filter((category) => category !== omitted) }));
    assert.deepEqual(problemsWith({}, { classes }), [`cache category ${omitted} has no class in scripts/lib/cache-classes.mjs`]);
  }
  const withoutContainers = CACHE_CLASSES.filter(({ id }) => id !== 'containers');
  assert.deepEqual(matching(problemsWith({}, { classes: withoutContainers }), /container|buildkit/u).length, 2);
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['omittedCategoryDetected'], 'an omitted cache category is detected');
});

test('a Cargo profile that re-enables heavy debug information or incremental state is detected', () => {
  const manifest = read('rust/Cargo.toml');
  assert.deepEqual(checkCargoProfiles(manifest), []);
  assert.deepEqual(checkCargoProfiles(manifest.replace('[profile.dev]', '[profile.unused]')), ['rust/Cargo.toml has no [profile.dev]']);
  assert.equal(checkCargoProfiles(manifest.replace('debug = "line-tables-only"', 'debug = true')).length, 1);
  assert.equal(checkCargoProfiles(manifest.replace('incremental = false', 'incremental = true')).length, 1);
  assert.equal(checkCargoProfiles(`${manifest}\n[profile.test]\nincremental = true\n`).length, 1);
  assert.equal(checkCargoProfiles(`${manifest}\n[profile.test]\ndebug = "full"\n`).length, 1);
  assert.deepEqual(checkCargoProfiles(`${manifest}\n[profile.test]\nopt-level = 1\n`), []);
  assert.deepEqual(problemsWith({ 'rust/Cargo.toml': manifest.replace('incremental = false', 'incremental = true') }),
    ['rust/Cargo.toml [profile.dev] must set incremental = false']);
  observeCacheCleanup('I195-CACHE-CLEANUP-POLICY', ['unboundedProfileDetected'], 'a Cargo profile that re-enables heavy debug information or incremental state is detected');
});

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

  const workflow = read(workflowFile);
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
    for (const overrides of [
      { PREVIOUS_RUN: '' },
      { PREVIOUS_MERGE: '' },
      { CHANGES_RESULT: 'failure' },
      { RUST_RESULT: 'failure' },
      { GRAMMAR_RESULT: 'success' },
      { CANDIDATES_RESULT: 'failure' },
    ]) {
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
