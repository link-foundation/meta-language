// CI runs the JavaScript tests as one job per group of scripts/test-groups.mjs.
// These checks keep every test file in exactly one group and the workflow
// running every group before the JavaScript Package check passes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { testBatches, TEST_GROUPS, partitionGroupFiles, partitionMeasuredWorkloads, partitionProblems, partitionTests, testFiles } from '../scripts/test-groups.mjs';
import { readProjectData } from '../scripts/project-data.mjs';

test('CI file partitions preserve every original native, conformance and translation file exactly once', () => {
  const groups = partitionTests(testFiles()).groups;
  for (const [name, count] of [['grammar', 3], ['grammar-native', 3], ['grammar-native', 6], ['conformance', 2], ['conformance', 4], ['translation', 3]]) {
    const shards = Array.from({ length: count }, (_, index) => partitionGroupFiles(groups[name], `${index + 1}/${count}`));
    assert.ok(shards.every(files => files.length > 0));
    assert.equal(new Set(shards.flat()).size, groups[name].length);
    assert.deepEqual(shards.flat().sort(), groups[name]);
  }
  for (const shard of ['0/3', '4/3', '1/0', '1/999', '1.5/3', '1/2x']) assert.throws(() => partitionGroupFiles(['a', 'b', 'c'], shard), /test group shard/u);
});

test('eight translation shards balance observed whole-file costs and keep every test exactly once', () => {
  const files = partitionTests(testFiles()).groups.translation;
  const costs = readProjectData(new URL('../../parity/fixtures/ci-45186623729-translation-wall-costs.lino', import.meta.url));
  const actual = Array.from({ length: 8 }, (_, index) => partitionGroupFiles(files, `${index + 1}/8`));
  assert.deepEqual(actual.flat().sort(), files);
  const observedCosts = new Map(costs.entries.map(({ file, milliseconds }) => [file.slice('js/tests/'.length), milliseconds]));
  const estimates = actual.map(shard => shard.reduce((total, file) => total + (observedCosts.get(file) ?? 0), 0));
  assert.ok(Math.max(...estimates) <= 600_000, `observed test costs by shard: ${estimates.join(', ')} ms`);
  assert.deepEqual(costs.logs.filter(log => !log.completed).map(log => log.job), [137641360015, 137733805489]);

  const historicalCosts = readProjectData(new URL('../../parity/fixtures/ci-45080642295-translation-costs.lino', import.meta.url));
  const historical = partitionMeasuredWorkloads(files.map(file => `js/tests/${file}`), 6, { costs: historicalCosts });
  for (const [index, shard] of historical.entries()) {
    assert.deepEqual(partitionGroupFiles(files, `${index + 1}/6`), shard.map(file => file.slice('js/tests/'.length)));
  }
});

test('four tooling shards keep every file while balancing observed whole-file costs', () => {
  const files = partitionTests(testFiles()).groups.tooling;
  const costs = readProjectData(new URL('../../parity/fixtures/ci-45186623729-tooling-wall-costs.lino', import.meta.url));
  const actual = Array.from({ length: 4 }, (_, index) => partitionGroupFiles(files, `${index + 1}/4`));
  const batches = actual.flatMap(shard => testBatches('tooling', shard));
  assert.deepEqual(batches.flatMap(batch => batch.files).sort(), files);
  const shared = batches.filter(batch => batch.options.includes('--experimental-test-isolation=none'))
    .flatMap(batch => batch.files);
  assert.deepEqual(shared.sort(), [
    'aggregate-failure-history', 'ci-node-runtime', 'concurrency-history', 'conformance-history',
    'dag', 'dependency-appends', 'formal-ai-partitions', 'generated-owner-history',
    'grammar-test-partitions', 'native-coverage-history', 'native-test-profile',
    'node-test-placement', 'platform-test-deadline', 'raw-contract-partitions',
    'raw-oracle-partitions', 'raw-planning-deadline', 'resources', 'rust-shards',
    'tooling-partitions', 'translation-feedback', 'translation-partition-conservation',
    'windows-linker-timeout',
  ].map(name => `issue-195-evidence-${name}.test.js`));
  assert.deepEqual(actual.flat().sort(), files);
  const observedCosts = new Map(costs.entries.map(({ file, milliseconds }) => [file.slice('js/tests/'.length), milliseconds]));
  assert.ok(files.filter(file => observedCosts.has(file)).length >= files.length * 0.9);
  const estimates = actual.map(shard => shard.reduce((total, file) => total + (observedCosts.get(file) ?? 0), 0));
  assert.ok(Math.max(...estimates) <= 600_000, `observed tooling costs by shard: ${estimates.join(', ')} ms`);
  assert.deepEqual(costs.logs.filter(log => !log.completed).map(log => log.job), [137733805955]);
});

test('tooling charges the median rate only for growth beyond the previously timed source', () => {
  const sources = new Map([['workflow.js', 'a'.repeat(100)], ['slow.js', 'bbb'], ['fast.js', 'cc']]);
  const entries = [...sources].map(([file, source], index) => ({
    file, bytes: source.length, sha256: createHash('sha256').update(source).digest('hex'),
    milliseconds: [10, 30, 20][index],
  }));
  const costs = { schemaVersion: 1, model: 'observed CI workload scheduling costs 1', run: 39615628279,
    revision: '8bc0ef9725388c7927acf1854870bf46f5e365be', entries };
  const schedule = () => partitionMeasuredWorkloads([...sources.keys()], 2, {
    costs, readSource: file => sources.get(file), prioritizeUnmeasured: true, retainObservedCost: true, estimateGrowth: true,
  });
  sources.set('workflow.js', 'd'.repeat(100));
  assert.deepEqual(schedule(), [['fast.js', 'workflow.js'], ['slow.js']]);
  sources.set('workflow.js', 'd'.repeat(103));
  assert.deepEqual(schedule(), [['workflow.js'], ['fast.js', 'slow.js']]);
});

test('tooling spreads changed and unmeasured files before balancing measured work', () => {
  const sources = new Map([['slow.js', 'a'.repeat(100)], ['fast.js', 'b'.repeat(100)], ['changed.js', 'c'.repeat(100)]]);
  const entries = [...sources].map(([file, source], index) => ({
    file, bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex'),
    milliseconds: [1_000, 600, 900][index],
  }));
  const costs = { schemaVersion: 1, model: 'observed CI workload scheduling costs 1', run: 39615628279,
    revision: '8bc0ef9725388c7927acf1854870bf46f5e365be', entries };
  sources.set('changed.js', 'c');
  sources.set('unmeasured.js', 'dd');
  const files = [...sources.keys()];
  const options = { costs, readSource: file => sources.get(file) };
  const unmeasuredOwners = shards => shards.filter(shard => shard.includes('changed.js') || shard.includes('unmeasured.js')).length;
  assert.equal(unmeasuredOwners(partitionMeasuredWorkloads(files, 2, options)), 1);
  const spread = partitionMeasuredWorkloads(files, 2, { ...options, prioritizeUnmeasured: true });
  assert.equal(unmeasuredOwners(spread), 2);
  assert.deepEqual(spread.flat().sort(), [...files].sort());
  assert.deepEqual(spread, partitionMeasuredWorkloads([...files].reverse(), 2, { ...options, prioritizeUnmeasured: true }));
});

test('measured workload scheduling balances complete sources and rejects duplicate owners or malformed costs',()=>{
  const sources=new Map([['slow-a.js','a'],['slow-b.js','b'],['fast-a.js','c'],['fast-b.js','d']]);
  const entries=[300,290,10,10].map((milliseconds,index)=>{const [file,source]=[...sources][index];return{file,bytes:Buffer.byteLength(source),sha256:createHash('sha256').update(source).digest('hex'),milliseconds};});
  const costs={schemaVersion:1,model:'observed CI workload scheduling costs 1',run:39615628279,revision:'8bc0ef9725388c7927acf1854870bf46f5e365be',entries};
  const files=[...sources.keys()],options={costs,readSource:file=>sources.get(file)};
  const shards=partitionMeasuredWorkloads(files,2,options);
  assert.deepEqual(shards.flat().sort(),files.sort());
  assert.notEqual(shards.findIndex(shard=>shard.includes('slow-a.js')),shards.findIndex(shard=>shard.includes('slow-b.js')));
  const load=shard=>shard.reduce((sum,file)=>sum+entries.find(row=>row.file===file).milliseconds,0);
  assert.ok(Math.abs(load(shards[0])-load(shards[1]))<=10);
  assert.deepEqual(partitionMeasuredWorkloads([...files].reverse(),2,options),shards,'source traversal order cannot change owners');
  for(const count of[0,1.5,5])assert.throws(()=>partitionMeasuredWorkloads(files,count,options));
  assert.throws(()=>partitionMeasuredWorkloads([...files,files[0]],2,options));
  for(const change of[value=>{value.entries[0].milliseconds=-1;},value=>{value.entries.push(value.entries[0]);},value=>{value.revision='0'.repeat(40);}]){
    const changed=structuredClone(costs);change(changed);assert.throws(()=>partitionMeasuredWorkloads(files,2,{...options,costs:changed}));
  }
  sources.set('slow-a.js','changed source');
  const stale=structuredClone(costs);stale.entries[0].milliseconds=900000000;
  const current=partitionMeasuredWorkloads(files,2,options),changed=partitionMeasuredWorkloads(files,2,{...options,costs:stale});
  assert.deepEqual(changed,current,'a stale source pin cannot assign its historical expensive cost to changed bytes');
});

test('six measured grammar cells retain the entire catalog exactly once under the existing deadline',()=>{
  const files=partitionTests(testFiles()).groups.grammar;
  const shards=Array.from({length:6},(_,index)=>partitionGroupFiles(files,`${index+1}/6`));
  assert.equal(new Set(shards.flat()).size,files.length);assert.deepEqual(shards.flat().sort(),files);
  assert.equal(shards.filter(shard=>shard.includes('issue-195-interchange-api-cli.test.js')).length,1);
  const costs=readProjectData(new URL('../../parity/fixtures/ci-39615628279-workload-costs.lino',import.meta.url));
  assert.equal(costs.logs.length,14);assert.ok(costs.entries.filter(row=>row.file.startsWith('js/src/')).length>300);
  assert.ok(costs.entries.find(row=>row.file==='js/tests/issue-195-interchange-api-cli.test.js').milliseconds>=262000);
});

test('six JavaScript native grammar partitions conserve each historical partition after the recorded automatic deadline', async () => {
  const path = 'parity/fixtures/javascript-native-grammar-deadline-2026-10-18.lino';
  const bytes = await readFile(new URL('../../' + path, import.meta.url));
  assert.equal(bytes.length, 188134);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '3b2db46a8d37f7a0f81f1095e9a0c377571ac06e68526d55345aa9726d4d5e8c');
  const capture = readProjectData(new URL('../../' + path, import.meta.url));
  assert.equal(capture.head, 'd41b44f26a9e5224a7c061d14cdc735ba4f1885f');
  assert.equal(capture.runId, 39125289901);
  assert.equal(capture.jobId, 117669022340);
  for (const response of Object.values(capture.responses)) {
    assert.equal(Buffer.byteLength(response.text), response.bytes);
    assert.equal(createHash('sha256').update(response.text).digest('hex'), response.sha256);
    assert.deepEqual(JSON.parse(response.text), response.data);
  }
  const job = capture.responses.job.data;
  assert.equal(job.id, capture.jobId);
  assert.equal(job.run_id, capture.runId);
  assert.equal(job.head_sha, capture.head);
  assert.equal(job.conclusion, 'cancelled');
  assert.ok(Date.parse(job.completed_at) - Date.parse(job.started_at) >= 900000);
  const deadline = capture.responses.annotations.data.filter(row => row.message.includes('maximum execution time'));
  assert.equal(deadline.length, 1);
  assert.equal(deadline[0].message, 'The job has exceeded the maximum execution time of 15m0s');
  assert.equal(deadline[0].annotation_level, 'failure');
  const original = execFileSync('git', ['show', capture.head + ':' + capture.workflow.path], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), maxBuffer: 128 * 1024,
  });
  assert.equal(original.length, capture.workflow.bytes);
  assert.equal(createHash('sha256').update(original).digest('hex'), capture.workflow.sha256);
  assert.equal(original.toString('utf8'), capture.workflow.text);
  const historical = original.toString('utf8').slice(original.indexOf('\n  tests:\n'), original.indexOf('\n  package-checks:\n'));
  assert.match(historical, /timeout-minutes: 15\n/u);
  assert.deepEqual([...historical.matchAll(/\{group: grammar-native, partition: (\d+), shards: (\d+)\}/gu)].map(([, index, count]) => [Number(index), Number(count)]), [[1, 3], [2, 3], [3, 3]]);
  const files = partitionTests(testFiles()).groups['grammar-native'];
  for (let index = 1; index <= 3; index += 1) {
    assert.deepEqual([...partitionGroupFiles(files, `${index}/6`), ...partitionGroupFiles(files, `${index + 3}/6`)].sort(),
      partitionGroupFiles(files, `${index}/3`));
  }
});

test('every JavaScript test file is in exactly one test group', () => {
  const files = testFiles();
  const partition = partitionTests(files);
  assert.deepEqual(partitionProblems(partition), []);
  assert.equal(Object.values(partition.groups).flat().length, files.length);
});

test('four conformance jobs preserve each original two-job partition under its unchanged deadline', async () => {
  const capture = readProjectData(new URL('../../parity/fixtures/javascript-conformance-deadline-2026-10-20.lino', import.meta.url));
  assert.equal(capture.runId, 39331179950); assert.equal(capture.jobId, 118329453701);
  assert.equal(capture.oldCount, 2); assert.equal(capture.newCount, 4); assert.equal(capture.timeoutMinutes, 15);
  for (const response of Object.values(capture.responses)) {
    assert.equal(Buffer.byteLength(response.text), response.bytes);
    assert.equal(createHash('sha256').update(response.text).digest('hex'), response.sha256);
    assert.deepEqual(JSON.parse(response.text), response.data);
  }
  const job = capture.responses.job.data;
  assert.equal(job.id, capture.jobId); assert.equal(job.run_id, capture.runId); assert.equal(job.head_sha, capture.head);
  assert.equal(job.conclusion, 'cancelled');
  assert.ok(Date.parse(job.completed_at) - Date.parse(job.started_at) >= 15 * 60 * 1000);
  assert.equal(capture.responses.annotations.data.filter(row => row.message === 'The job has exceeded the maximum execution time of 15m0s').length, 1);
  const workflow = restoreRawContractPartitionHistory(restoreTranslationWorkflowHistory(await readFile(new URL('../../.github/workflows/js.yml', import.meta.url), 'utf8')));
  assert.equal(createHash('sha256').update(workflow).digest('hex'), capture.change.currentSha256);
  assert.equal(workflow.split(capture.change.after).length, 2);
  const inverse = workflow.replace(capture.change.after, capture.change.before);
  assert.equal(inverse, capture.workflow.text, 'only the complete two-to-four conformance matrix block changed');
  assert.equal(Buffer.byteLength(inverse), capture.workflow.bytes);
  assert.equal(createHash('sha256').update(inverse).digest('hex'), capture.workflow.sha256);
  assert.deepEqual(Buffer.from(inverse), execFileSync('git', ['show', capture.head + ':' + capture.workflow.path],
    {cwd: fileURLToPath(new URL('../../', import.meta.url)), maxBuffer: 128 * 1024}));
  const tests = workflow.slice(workflow.indexOf('\n  tests:\n'), workflow.indexOf('\n  package-checks:\n'));
  assert.match(tests, /timeout-minutes: 15\n/u);
  assert.deepEqual([...tests.matchAll(/\{group: conformance, partition: (\d+), shards: (\d+)\}/gu)]
    .map(([, index, count]) => [Number(index), Number(count)]), [[1, 4], [2, 4], [3, 4], [4, 4]]);
  const files = partitionTests(testFiles()).groups.conformance;
  for (let index = 1; index <= 2; index++) {
    assert.deepEqual([...partitionGroupFiles(files, `${index}/4`), ...partitionGroupFiles(files, `${index + 2}/4`)].sort(),
      partitionGroupFiles(files, `${index}/2`));
  }
});

test('eight current conformance jobs preserve each four-job partition and its configured deadline', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/js.yml', import.meta.url), 'utf8');
  const tests = workflow.slice(workflow.indexOf('\n  tests:\n'), workflow.indexOf('\n  package-checks:\n'));
  assert.match(tests, /timeout-minutes: 15\n/u);
  const shards = [...tests.matchAll(/\{group: conformance, partition: (\d+), shards: (\d+)\}/gu)]
    .map(([, index, count]) => `${index}/${count}`);
  assert.deepEqual(shards, Array.from({ length: 8 }, (_, index) => `${index + 1}/8`));
  const files = partitionTests(testFiles()).groups.conformance;
  for (let index = 1; index <= 4; index++) {
    assert.deepEqual([...partitionGroupFiles(files, shards[index - 1]), ...partitionGroupFiles(files, shards[index + 3])].sort(),
      partitionGroupFiles(files, `${index}/4`));
  }
});

test('the test group guard reports unassigned, ambiguous and empty groups', () => {
  const problems = partitionProblems(partitionTests(['grammar-a.test.js', 'unknown.test.js']));
  assert.ok(problems.includes('tests/unknown.test.js is in no test group of scripts/test-groups.mjs'));
  for (const group of Object.keys(TEST_GROUPS).filter((group) => group !== 'grammar')) {
    assert.ok(problems.includes(`test group ${group} has no test files`), group);
  }
  const overlapping = partitionTests(['x.test.js']);
  overlapping.ambiguous.push('x.test.js (grammar, tooling)');
  assert.ok(partitionProblems(overlapping).includes('tests/x.test.js (grammar, tooling) is in more than one test group'));
});

test('native corpora, recovery and scaling checks run independently with every assertion retained', () => {
  const partition = partitionTests([
    'grammar-native-field-expression-context.test.js',
    'issue-195-grammar-native-agda.test.js',
    'issue-195-grammar-native-zig.test.js',
    'issue-195-grammar-native-recovery.test.js',
    'error-recovery-parity.test.js',
    'parse-scaling.test.js',
    'lino-grammar-scaling.test.js',
    'issue-195-grammar-profile-ruby.test.js',
    'typed-program-constructor-references.test.js',
    'typed-program-pattern-bindings.test.js',
  ]);
  assert.deepEqual(partition.unassigned, []);
  assert.deepEqual(partition.ambiguous, []);
  assert.deepEqual(partition.groups.grammar, ['grammar-native-field-expression-context.test.js']);
  assert.deepEqual(partition.groups['grammar-native'], [
    'issue-195-grammar-native-agda.test.js', 'issue-195-grammar-native-zig.test.js',
  ]);
  assert.deepEqual(partition.groups['grammar-recovery'], [
    'issue-195-grammar-native-recovery.test.js', 'error-recovery-parity.test.js',
  ]);
  assert.deepEqual(partition.groups['grammar-scaling'], ['parse-scaling.test.js', 'lino-grammar-scaling.test.js']);
  assert.deepEqual(partition.groups['grammar-ruby'], ['issue-195-grammar-profile-ruby.test.js']);
  assert.deepEqual(partition.groups.translation, [
    'typed-program-constructor-references.test.js', 'typed-program-pattern-bindings.test.js',
  ]);
});

test('the JavaScript workflow runs every test group and gates the package check on them', async () => {
  const workflow = restoreTranslationWorkflowHistory(await readFile(new URL('../../.github/workflows/js.yml', import.meta.url), 'utf8'));
  const tests = workflow.slice(workflow.indexOf('\n  tests:\n'), workflow.indexOf('\n  package-checks:\n'));
  const groups = tests.match(/group: \[([^\]]+)\]/u)[1].split(',').map((group) => group.trim());
  assert.deepEqual(groups, Object.keys(TEST_GROUPS).filter(group => group !== 'report-artifacts'));
  const reports = workflow.slice(workflow.indexOf('\n  report-assertions:\n'), workflow.indexOf('\n  tests:\n'));
  assert.match(reports, /needs: reports\n/u);
  assert.match(reports, /test-groups\.mjs --run report-artifacts\n/u);
  assert.deepEqual([...groups, 'report-artifacts'].sort(), Object.keys(TEST_GROUPS).sort());
  assert.match(tests, /timeout-minutes: 15\n/u);
  assert.match(tests, /fail-fast: false\n/u);
  assert.match(tests, /partition: \[1\]\n/u);
  for (const [group, count] of [['grammar', 3], ['grammar-native', 6], ['conformance', 4], ['translation', 3]]) {
    for (let partition = 1; partition <= count; partition += 1) {
      assert.ok(tests.includes(`{group: ${group}, partition: ${partition}, shards: ${count}}`));
    }
  }
  assert.ok(tests.includes('TEST_GROUP_SHARD: ${{ matrix.partition }}/${{ matrix.shards || 1 }}'));
  assert.ok(tests.includes('javascript-tests-${{ matrix.group }}-${{ matrix.partition }}'));
  assert.match(
    tests,
    /run: node \.\.\/scripts\/with-cache-cleanup\.mjs --event test -- node scripts\/test-groups\.mjs --run "\$TEST_GROUP"\n/u,
  );
  const packageJob = workflow.slice(workflow.indexOf('\n  test:\n'), workflow.indexOf('\n  publish:\n'));
  assert.match(packageJob, /name: JavaScript Package\n    needs: \[tests, report-assertions, package-checks, translation-test-feedback\]\n    if: \$\{\{ !cancelled\(\) \}\}\n/u);
  assert.match(packageJob, /PACKAGE_CHECKS_RESULT: \$\{\{ needs\.package-checks\.result \}\}\n/u);
  assert.match(packageJob, /if \[ "\$PACKAGE_CHECKS_RESULT" != "success" \]; then/u);
  assert.match(packageJob, /TRANSLATION_FEEDBACK_RESULT: \$\{\{ needs.translation-test-feedback.result \}\}\n/u);
  assert.match(packageJob, /if \[ "\$TRANSLATION_FEEDBACK_RESULT" != "success" \]; then/u);
  assert.match(packageJob, /TESTS_RESULT: \$\{\{ needs\.tests\.result \}\}\n/u);
  assert.match(packageJob, /if \[ "\$TESTS_RESULT" != "success" \]; then/u);
  assert.match(packageJob, /REPORTS_RESULT: \$\{\{ needs\.report-assertions\.result \}\}\n/u);
  assert.match(packageJob, /if \[ "\$EXTERNAL_REPORTS" != "true" \] && \[ "\$REPORTS_RESULT" != "success" \]; then/u);
  assert.match(packageJob, /run: node scripts\/test-groups\.mjs --check\n/u);
  assert.doesNotMatch(packageJob, /-- npm test\n/u);
});

test('CI report assertions consume every exact-commit shard and gate Rust and delivery', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const parsed = new Map((await import('../../scripts/check-cache-policy.mjs')).parseWorkflow(workflow).map(job => [job.id, job]));
  const required = job => /^ {4}needs:\s*(.+)$/mu.exec(job.header)?.[1].replace(/^\[|\]$/gu, '').split(',').map(value => value.trim()) ?? [];
  const assertions = parsed.get('self-translation-report-validation');
  assert.deepEqual(required(assertions), ['self-translation-report']);
  assert.match(assertions.header, /timeout-minutes: 15/u);
  assert.match(assertions.header, /!cancelled\(\)/u);
  const download = assertions.steps.findIndex(step => step.name === 'Download the complete self-translation reports');
  const run = assertions.steps.findIndex(step => /test-groups\.mjs --run report-artifacts/u.test(step.run));
  assert.ok(download >= 0 && run > download);
  assert.match(assertions.steps[download].text, /pattern: self-translation-report-\$\{\{ github.sha \}\}-\*/u);
  assert.doesNotMatch(assertions.steps[download].text, /merge-multiple: true/u);
  assert.match(assertions.steps[run].text, /ISSUE_195_SELF_TRANSLATION_REPORT_DIRECTORY:/u);
  for (const id of ['self-translation-report', 'self-translation-report-validation']) {
    const checkout = parsed.get(id).steps.find(step => /actions\/checkout@/u.test(step.text));
    assert.match(checkout.text, /ref: \$\{\{ github.sha \}\}/u);
    assert.ok(!parsed.get(id).steps.some(step => /simulate-fresh-merge/u.test(step.run)), id);
  }
  for (const name of ['rust', 'candidates', 'runtime-parity', 'acceptance']) {
    assert.ok(required(parsed.get(name)).includes('self-translation-report-validation'), name);
  }
  assert.match(parsed.get('js').header, /external_reports: true/u);
  const rust = parsed.get('rust').header;
  assert.doesNotMatch(rust, /always\(\)/u);
  assert.match(rust, /!cancelled\(\) && needs\.changes\.result == 'success' && needs\.js\.result == 'success'/u);
  assert.match(rust, /!\(inputs\.automated_translation \|\| vars\.META_LANGUAGE_AUTOMATED_TRANSLATION == 'true'\) \|\| needs\.self-translation-report-validation\.result == 'success'/u);
  const seen = new Set();
  const active = new Set();
  const visit = id => {
    assert.ok(!active.has(id), `workflow dependency cycle at ${id}`);
    if (seen.has(id)) return;
    active.add(id);
    required(parsed.get(id)).forEach(visit);
    active.delete(id);
    seen.add(id);
  };
  [...parsed.keys()].forEach(visit);
});

test('standalone JavaScript runs produce and validate the same report shards', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/js.yml', import.meta.url), 'utf8');
  const parsed = new Map((await import('../../scripts/check-cache-policy.mjs')).parseWorkflow(workflow).map(job => [job.id, job]));
  const producers = parsed.get('reports');
  const assertions = parsed.get('report-assertions');
  assert.match(workflow, /external_reports:\n(?:[^\n]*\n)*? {8}default: false\n/u);
  assert.match(producers.header, /!inputs.external_reports/u);
  assert.match(producers.header, /fail-fast: false/u);
  assert.match(producers.header, /shard: \[1, 2, 3, 4, 5, 6, 7, 8\]/u);
  assert.match(producers.steps.map(step => step.text).join('\n'), /--shard \$\{\{ matrix.shard \}\}\/8/u);
  assert.match(producers.steps.map(step => step.text).join('\n'), /name: self-translation-report-\$\{\{ github.sha \}\}-\$\{\{ matrix.shard \}\}/u);
  assert.match(assertions.header, /needs: reports/u);
  assert.match(assertions.header, /!cancelled\(\) && !inputs.external_reports/u);
  assert.match(assertions.header, /inputs\.automated_translation \|\| vars\.META_LANGUAGE_AUTOMATED_TRANSLATION == 'true'/u);
  for (const job of [producers, assertions]) {
    const checkout = job.steps.find(step => /actions\/checkout@/u.test(step.text));
    assert.match(checkout.text, /ref: \$\{\{ github.sha \}\}/u);
    assert.ok(!job.steps.some(step => /simulate-fresh-merge/u.test(step.run)));
  }
  const download = assertions.steps.find(step => /actions\/download-artifact@/u.test(step.text));
  assert.match(download.text, /pattern: self-translation-report-\$\{\{ github.sha \}\}-\*/u);
  assert.doesNotMatch(download.text, /merge-multiple: true/u);
});

import {restoreRawContractPartitionHistory} from './support/raw-contract-partition-history.js';
import {restoreTranslationWorkflowHistory} from './support/translation-workflow-history.js';
