// Run from the repository root with the complete grammar job logs under ci-logs/.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { partitionMeasuredWorkloads, partitionTests, testFiles } from '../js/scripts/test-groups.mjs';
import { readProjectData, writeProjectData } from '../js/scripts/project-data.mjs';

const grammar = partitionTests(testFiles()).groups.grammar;
const original = partitionMeasuredWorkloads(grammar.map(file => 'js/tests/' + file), 6)
  .map(shard => shard.map(file => file.slice(9)));
const run = 47973738331;
const revision = '950958fac374b418a78e04ffeae651670252b775';
const jobIds = new Map([[2, 147166539874], [4, 147166539799], [6, 147166539922]]);
const historical = readProjectData(new URL('../parity/fixtures/ci-39615628279-workload-costs.lino', import.meta.url)).entries;
const rates = historical.map(row => row.milliseconds / row.bytes).sort((left, right) => left - right);
const rate = rates[Math.floor(rates.length / 2)];
const known = new Map(historical.map(row => [row.file, row]));
const fileBytes = new Map(grammar.map(file => [file, readFileSync('js/tests/' + file)]));

function collectTitles(file, titles, visited = new Set()) {
  file = resolve(file);
  if (visited.has(file)) return titles;
  visited.add(file);
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/\btest(?:\.skip|\.todo)?\(\s*(['"`])([^\n]*?)\1\s*,/gu)) titles.add(match[2]);
  for (const match of source.matchAll(/^import ['"](\.\.?\/[^'"]+\.test\.mjs)['"];/gmu)) {
    collectTitles(resolve(file, '..', match[1]), titles, visited);
  }
  return titles;
}

function readTimes(run, shard, files) {
  const log = readFileSync(`ci-logs/CI-${run}-grammar-${shard}.log`, 'utf8');
  const duration = Number(log.match(/# duration_ms ([\d.]+)/u)?.[1]);
  assert.ok(Number.isFinite(duration));
  assert.match(log, /# fail 0\r?\n/u);
  assert.match(log, /command exited 0\)/u);
  const titles = new Map();
  for (const file of files) {
    for (const title of collectTitles('js/tests/' + file, new Set())) {
      titles.set(title, titles.has(title) ? null : file);
    }
  }
  const weights = new Map(files.map(file => [file, 0]));
  const unknown = [];
  let title;
  for (const line of log.split('\n')) {
    if (line.includes('# Subtest: ')) title = line.split('# Subtest: ')[1];
    const value = Number(line.match(/\bduration_ms: ([\d.]+)/u)?.[1]);
    if (title && Number.isFinite(value)) {
      const file = titles.get(title);
      if (file) weights.set(file, weights.get(file) + value);
      else unknown.push([title, value]);
      title = undefined;
    }
  }
  return { duration, weights, unknown, log };
}

const weights = new Map();
const logs = [];
for (const [index, files] of original.entries()) {
  const history = readTimes('47959362324', index + 1, files);
  const recent = readTimes(run, index + 1, files);
  const job = jobIds.get(index + 1);
  if (job) {
    const bytes = Buffer.byteLength(recent.log);
    const sha256 = createHash('sha256').update(recent.log).digest('hex');
    logs.push({ job, shard: index + 1, bytes, sha256 });
  }
  const rows = files.map(file => {
    const bytes = fileBytes.get(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const old = known.get('js/tests/' + file);
    const estimate = old?.sha256 === digest ? old.milliseconds : Math.ceil(bytes.length * rate);
    const first = history.weights.get(file);
    const second = recent.weights.get(file);
    const maximum = Math.max(first, second, estimate);
    weights.set(file, { file, bytes: bytes.length, sha256: digest, milliseconds: Math.round(maximum), estimate, first, second });
    return weights.get(file);
  });
  const unassigned = sample => Math.round(sample.unknown.reduce((sum, [,value]) => sum + value, 0));
  console.log(`Shard ${index + 1} overall ${Math.round(history.duration)} / ${Math.round(recent.duration)} ms, unattributed ${unassigned(history)} / ${unassigned(recent)} ms.`);
  for (const row of rows.toSorted((left, right) => right.milliseconds - left.milliseconds).slice(0, 8)) {
    console.log(`  ${row.file} historical estimate ${row.estimate}, observations ${Math.round(row.first)} / ${Math.round(row.second)}`);
  }
  for (const [title,value] of recent.unknown.filter(([,value]) => value > 10000)) console.log(`  Unknown test ${title}: ${Math.round(value)} ms`);
}

const entries = [...weights.values()].filter(row => row.estimate < 250 && row.second > 20000)
  .map(({ file, bytes, sha256, second }) => ({ file: 'js/tests/' + file, bytes, sha256, milliseconds: Math.round(second) }))
  .sort((left, right) => left.file.localeCompare(right.file));
const updated = partitionMeasuredWorkloads(grammar.map(file => 'js/tests/' + file), 6, { additionalEntries: entries });
for (const [index, files] of updated.entries()) {
  const rows = files.map(file => weights.get(file.slice(9)));
  const observed = Math.round(rows.reduce((total, row) => total + row.second, 0));
  console.log(`Updated shard ${index + 1}: ${observed} ms of attributed test time from run ${run}.`);
}
if (process.argv.includes('--write')) {
  for (const row of entries) {
    const source = execFileSync('git', ['--no-replace-objects', 'show', `${revision}:${row.file}`]);
    assert.equal(source.length, row.bytes);
    assert.equal(createHash('sha256').update(source).digest('hex'), row.sha256);
  }
  writeProjectData(new URL('../parity/fixtures/ci-47973738331-grammar-import-costs.lino', import.meta.url), {
    schemaVersion: 1,
    model: 'observed CI grammar import scheduling costs 1',
    run,
    revision,
    logs,
    entries,
    boundary: 'Advisory elapsed time for uniquely named tests reached through thin import files. The test runner finished before the sixth job was cancelled at its deadline. Samples only choose owners for complete files with matching bytes.',
  });
}
