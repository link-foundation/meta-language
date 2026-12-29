import { githubQuery } from './issue-195-merge-enforcement.mjs';

// Retry a singleton once when even the smallest page has a transport failure.
const pageSizes = [25, 5, 1, 1];

async function readPage(endpoint, offset) {
  for (const [index, size] of pageSizes.entries()) {
    // A smaller page must begin at the same offset after a failed request.
    if (offset % size !== 0) continue;
    const page = offset / size + 1;
    try {
      return { result: await githubQuery(['api', `${endpoint}?per_page=${size}&page=${page}`]), size };
    } catch (error) {
      const retryable = /\bHTTP (?:502|503|504)\b|\bstream error:.*\bCANCEL\b/u.test(error.stderr ?? '');
      if (!retryable || index === pageSizes.length - 1) throw error;
      console.error(`Retrying Jobs API at offset ${offset} after page ${page} (size ${size}) failed.`);
    }
  }
}

async function readWorkflowJobs(endpoint) {
  const jobs = [];
  const seen = new Set();
  let totalCount;
  do {
    const offset = jobs.length;
    const { result, size } = await readPage(endpoint, offset);
    totalCount ??= result.total_count;
    if (!Number.isSafeInteger(totalCount) || totalCount < 1 || result.total_count !== totalCount ||
        !Array.isArray(result.jobs) || result.jobs.length !== Math.min(size, totalCount - offset)) {
      throw new Error(`incomplete Jobs API page at offset ${offset}`);
    }
    for (const job of result.jobs) {
      if (!Number.isSafeInteger(job.id) || job.id < 1 || seen.has(job.id)) {
        throw new Error(`invalid or duplicate Jobs API job ID at offset ${offset}`);
      }
      seen.add(job.id);
      jobs.push(job);
    }
  } while (jobs.length < totalCount);
  return [{ total_count: totalCount, jobs }];
}

try {
  const [endpoint] = process.argv.slice(2);
  if (!endpoint) throw new Error('expected a workflow attempt Jobs API endpoint');
  process.stdout.write(JSON.stringify(await readWorkflowJobs(endpoint)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
