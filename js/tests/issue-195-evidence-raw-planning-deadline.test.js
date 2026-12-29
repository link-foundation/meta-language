import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {captureGitArtifactCertificate} from '../scripts/capture-git-artifact-certificate.mjs';
import {verifyGitArtifactCertificate} from '../scripts/git-object-certificate.mjs';
import {parseWorkflow} from '../../scripts/check-cache-policy.mjs';
import {restoreRawPlanningWorkflowHistory} from '../scripts/raw-planning-workflow-history.mjs';
import {restoreGrammarTestPartitionHistory} from '../scripts/grammar-test-partition-history.mjs';

test('raw generation and complete replay retain every prior command and assertion in distinct required ten-minute jobs',()=>{
  const revision='76e27c44c5854a2cb547aea5cef06ea80adf729c',path='.github/workflows/js.yml';
  const original=captureGitArtifactCertificate(revision,path);
  verifyGitArtifactCertificate(original.certificate,original.blob,{revision,path});
  const before=original.blob.toString('utf8'),actual=restoreGrammarTestPartitionHistory(readFileSync(new URL('../../'+path,import.meta.url),'utf8'),path);
  const matrix='          - group: source-model-raw\n            generated_slice: first\n';
  assert.equal(before.split(matrix).length,2);
  let expected=before.replace(matrix,matrix+'          - group: source-model-raw-generation\n            generated_slice: first\n');
  const names=['Check complete original link raw projection native generation','Run complete original link raw projection checks'];
  for(const name of names){
    const start=expected.indexOf('      - name: '+name+'\n');assert.ok(start>=0);
    const end=expected.indexOf('\n      - name:',start+1);assert.ok(end>start);
    const step=expected.slice(start,end);assert.equal(step.split("matrix.group == 'source-model-raw'").length,2);
    expected=expected.slice(0,start)+step.replace("matrix.group == 'source-model-raw'","matrix.group == 'source-model-raw-generation'")+expected.slice(end);
  }
  assert.equal(actual,expected,'only one required matrix cell and two complete scheduling predicates change');
  const old=parseWorkflow(before),current=parseWorkflow(actual);
  assert.equal(old.length,current.length);
  const job=current.find(row=>row.id==='package-checks'),previous=old.find(row=>row.id===job.id);
  assert.match(job.header,/^    timeout-minutes: 10$/mu);
  assert.match(job.header,/^      fail-fast: false$/mu);
  assert.equal(job.steps.length,previous.steps.length);
  assert.deepEqual(job.steps.map(row=>row.name),previous.steps.map(row=>row.name));
  const retained=job.steps.find(row=>row.name==='Run complete original link raw native oracle contracts');
  assert.equal(retained.text,previous.steps.find(row=>row.name===retained.name).text);
  for(const other of old.filter(row=>row.id!==job.id))assert.deepEqual(current.find(row=>row.id===other.id),other);
  assert.match(current.find(row=>row.id==='test').header,/package-checks/u);
});

test('historical workflow views authenticate the entire new schedule and refuse unknown current authentication',()=>{
  const path='.github/workflows/js.yml',source=readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  const old=captureGitArtifactCertificate('76e27c44c5854a2cb547aea5cef06ea80adf729c',path).blob.toString('utf8');
  assert.equal(restoreRawPlanningWorkflowHistory(source,path),old);
  for(const legacyHint of ['.github/workflows/ci.yml','.github/workflows/rust.yml']){
    assert.equal(restoreRawPlanningWorkflowHistory(source,legacyHint),old,
      'legacy cross-workflow hints still require the exact complete JavaScript digest and certificate');
  }
  assert.equal(restoreRawPlanningWorkflowHistory(source,'unknown.js'),source);
  for(const changed of [source+'\n# unknown source\n',source.replace('timeout-minutes: 10','timeout-minutes: 11'),
    source.replace('source-model-raw-generation','unknown-generation')]){
    assert.notEqual(changed,source);
    assert.equal(restoreRawPlanningWorkflowHistory(changed,path),changed);
  }
});

test('complete raw planning uses blobless history and retains the required ten-minute contract',()=>{
  const path='.github/workflows/js.yml',source=readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  const revision='f082c35a62a857020a271946f244edfc9a5afa38';
  const original=captureGitArtifactCertificate(revision,path);
  verifyGitArtifactCertificate(original.certificate,original.blob,{revision,path});
  const job=parseWorkflow(source).find(row=>row.id==='package-checks');
  const checkout=job.steps.find(row=>row.name==='- uses: actions/checkout@v7');
  assert.match(checkout.text,/^          fetch-depth: 0$/mu);
  assert.match(checkout.text,/^          filter: \$\{\{ matrix\.group == 'source-model-raw' && 'blob:none' \|\| '' \}\}$/mu);
  const setup=job.steps.find(row=>row.name==='Provision the pinned external grammar check inputs');
  assert.match(setup.text,/^        if: \$\{\{ matrix\.group != 'source-model-raw' \}\}$/mu);
  assert.equal(setup.run.trim(),'node js/scripts/external-grammar-cache.mjs --all --materialize');
  const plan=job.steps.find(row=>row.name==='Run complete original link raw native oracle contracts');
  const previous=parseWorkflow(original.blob.toString('utf8')).find(row=>row.id===job.id);
  const freshMerge='Simulate fresh merge with base branch';
  assert.equal(job.steps.find(row=>row.name===freshMerge).text,previous.steps.find(row=>row.name===freshMerge).text);
  const pause = " && env.META_LANGUAGE_AUTOMATED_TRANSLATION == 'true'";
  assert.equal(plan.text,previous.steps.find(row=>row.name===plan.name).text.replace("== 'source-model-raw' }}", "== 'source-model-raw'" + pause + " }}"));
  assert.match(job.header,/^    timeout-minutes: 10$/mu);
});
