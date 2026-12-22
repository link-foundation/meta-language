// Select an earlier, successful CI run only when its tested merge tree
// differs from the new one solely by the solver's root placeholder.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const placeholder = '.gitkeep';
const commitPattern = /^[0-9a-f]{40}$/u;
const candidatePattern = /^issue-195-candidates-([0-9a-f]{40})$/u;

function gitCommand(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function githubRequest(endpoint, ...args) {
  return JSON.parse(execFileSync('gh', ['api', endpoint, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // The paginated job list includes steps for every matrix job.
    maxBuffer: 8 * 1024 * 1024,
  }));
}

function ordinaryPlaceholder(git, revision) {
  const entry = git('ls-tree', revision, '--', placeholder);
  return entry === '' || /^100644 blob [0-9a-f]{40}\t\.gitkeep\n$/u.test(entry);
}

function sameVerificationInputs(git, before, after) {
  return git('diff', '--no-renames', '--name-only', '-z', before, after, '--',
    '.', ':(top,exclude,literal).gitkeep') === ''
    && ordinaryPlaceholder(git, before) && ordinaryPlaceholder(git, after);
}

function exactMerge(git, revision, base, head) {
  return git('rev-list', '--parents', '-n', '1', revision).trim() === `${revision} ${base} ${head}`;
}

/**
 * Return a prior run for a synchronize event, or null to run the complete
 * checks. Git or API errors also take the complete path in the entry point.
 */
export function selectPlaceholderVerification(event, { merge, runId, git = gitCommand, request = githubRequest }) {
  const { before, after, pull_request: pullRequest, repository } = event;
  if (event.action !== 'synchronize' || !pullRequest || !repository
    || ![before, after, merge, pullRequest.base.sha].every(sha => commitPattern.test(sha))
    || !Number.isSafeInteger(runId) || runId < 1
    || before === after || after !== pullRequest.head.sha
    || pullRequest.base.repo.id !== repository.id || pullRequest.head.repo.id !== repository.id
    || pullRequest.base.ref !== repository.default_branch) return null;

  const base = pullRequest.base.sha;
  if (git('diff', '--no-renames', '--name-only', '-z', before, after, '--') !== `${placeholder}\0`
    || !sameVerificationInputs(git, before, after) || !exactMerge(git, merge, base, after)) return null;
  git('merge-base', '--is-ancestor', before, after);
  const baseRef = `refs/heads/${pullRequest.base.ref}`;
  if (git('ls-remote', '--exit-code', 'origin', baseRef).trim() !== `${base}\t${baseRef}`) return null;

  const endpoint = `repos/${repository.full_name}/actions`;
  const branch = encodeURIComponent(pullRequest.head.ref);
  const { workflow_runs: runs } = request(`${endpoint}/workflows/ci.yml/runs?event=pull_request&branch=${branch}&per_page=10`);
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id) || run.id >= runId || run.head_sha === after
      || !commitPattern.test(run.head_sha)
      || run.head_repository?.id !== repository.id
      || !run.pull_requests.some(pr => pr.id === pullRequest.id)) continue;
    if (!sameVerificationInputs(git, run.head_sha, before)) continue;
    if (run.status !== 'completed' || run.conclusion !== 'success') return null;

    // Delivery names its artifact with the synthetic merge SHA. A lightweight
    // run has no candidate artifact and cannot originate a verification.
    const pages = request(`${endpoint}/runs/${run.id}/artifacts?per_page=100`, '--paginate', '--slurp');
    const candidates = pages.flatMap(page => page.artifacts).filter(artifact =>
      !artifact.expired && artifact.workflow_run?.id === run.id
      && artifact.workflow_run?.repository_id === repository.id
      && artifact.workflow_run?.head_sha === run.head_sha && candidatePattern.test(artifact.name));
    if (candidates.length === 0) continue;
    if (candidates.length !== 1) return null;

    const [, verifiedMerge] = candidatePattern.exec(candidates[0].name);
    git('fetch', '--no-tags', 'origin', verifiedMerge);
    if (!exactMerge(git, verifiedMerge, base, run.head_sha)
      || !sameVerificationInputs(git, verifiedMerge, merge)) return null;

    const jobs = request(`${endpoint}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`, '--paginate', '--slurp')
      .flatMap(page => page.jobs);
    if (['Full Requirements Aggregate', 'Delivery Candidates'].every(name =>
      jobs.some(job => job.name === name && job.conclusion === 'success'))) {
      return { runId: run.id, merge: verifiedMerge };
    }
    return null;
  }
  return null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { GITHUB_EVENT_PATH, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
  let earlier;
  try {
    earlier = selectPlaceholderVerification(JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')), {
      merge: GITHUB_SHA,
      runId: Number(GITHUB_RUN_ID),
    });
  } catch {
    console.log('Git or GitHub could not confirm the previous verification.');
  }
  if (earlier) {
    appendFileSync(GITHUB_OUTPUT, `run=${earlier.runId}\nmerge=${earlier.merge}\n`);
  } else {
    console.log('No verified placeholder-only update was found. Running the complete checks.');
  }
}
