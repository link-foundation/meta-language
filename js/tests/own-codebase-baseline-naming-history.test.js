import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {restoreAutomatedTranslationPauseSource} from '../scripts/automated-translation-pause-source-history.mjs';
import {ciIntegrationParents,restoreCiIntegrationSource} from '../scripts/ci-integration-source-history.mjs';
import {extractNameInventory,NAME_INVENTORIES} from '../scripts/issue-195-naming.mjs';
import {extractOwnCodebaseHistoricalNames,readOwnCodebaseHistoricalNamingPolicy,
  readOwnCodebaseHistoricalNamingSources,verifyOwnCodebaseHistoricalNamingSources} from '../scripts/own-codebase-baseline-naming-history.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

test('historical naming retains complete certified definitions and every independent current inventory name',()=>{
  const history=readOwnCodebaseHistoricalNamingSources(),before=structuredClone(history);
  const entries=NAME_INVENTORIES.filter(entry=>history.views.some(view=>entry.inventory===view.inventory&&entry.files.length===1&&entry.files[0]===view.file));
  assert.equal(entries.length,2);
  const current=extractNameInventory(root,entries),historical=extractOwnCodebaseHistoricalNames(root,entries,history);
  assert.deepEqual(historical.map(row=>({name:row.name,record:row.record})),history.views.flatMap(view=>view.names));
  const combined=[...current,...historical];assert.deepEqual(combined.slice(0,current.length),current);
  assert.equal(combined.length,current.length+2);
  for(const row of historical){
    const view=history.views.find(view=>view.file===row.file);
    assert.equal(row.sourceView.kind,'complete certified historical source');
    assert.equal(row.sourceView.path,view.file);assert.equal(row.sourceView.revision,history.revision);
    assert.equal(row.sourceView.sha256,digest(view.predecessor.source));
    assert.notEqual(row.sourceView.sha256,view.current.sha256);
  }
  assert.deepEqual(history,before,'extractors cannot replace the retained original source or current pins');
  const changed=readOwnCodebaseHistoricalNamingPolicy();changed.views[0].current.sha256='0'.repeat(64);
  assert.deepEqual(readOwnCodebaseHistoricalNamingPolicy().views,before.views.map(({predecessor,...view})=>view));
  const additional=readOwnCodebaseHistoricalNamingPolicy().additionalSourceViews,retained=structuredClone(additional);
  additional.sources[0].predecessor.source+='caller mutation';additional.views.length=0;
  assert.deepEqual(readOwnCodebaseHistoricalNamingPolicy().additionalSourceViews,retained,'cached policy values remain detached from callers');
  history.views[0].predecessor.source+='caller mutation';
  assert.deepEqual(readOwnCodebaseHistoricalNamingSources(),before,'the full-input hash guard and original certificate snapshot survive caller mutation');
});

test('unknown whole current naming sources and driver bytes cannot borrow historical authority',()=>{
  const history=readOwnCodebaseHistoricalNamingSources();
  const requiredFiles=new Set([...history.views.map(view=>view.file),history.driver.file,
    ...readOwnCodebaseHistoricalNamingPolicy().additionalSourceViews.views.map(row=>row.file)]);
  const expected=extractOwnCodebaseHistoricalNames(root,NAME_INVENTORIES,history);
  // The complete B63 validator definition predates a74478502's Rust version
  // check. Authenticate that branch independently of the ec9f4efb0 witness.
  for(const [file,record,dependencyDigest] of [
    ['js/scripts/formal-ai-workload-partitions.mjs','repository.validate-formal-artificial-intelligence-workload-partition','62d4a78a49f5cc3c73bc9f7110bf9a0d5c1d9a9a1b82731285b2b6e2b6c10055'],
    ['rust/tests/unit/grammar_recursive_selection.rs','repository.check-native-mapped-correspondence-forgeries','116fcf4b8a130d633c19acb378bdcf73e9b6d5dc6f218be2eb92e93fa314521d'],
  ]){
    const original=readFileSync(join(root,file),'utf8');
    const predecessor=restoreCiIntegrationSource(original,file,'dependencies');
    assert.notEqual(original,predecessor);
    assert.equal(digest(predecessor),dependencyDigest);
    assert.equal(restoreCiIntegrationSource(original+'\n',file,'dependencies'),original+'\n');
    const witness=restoreAutomatedTranslationPauseSource(original,file,ciIntegrationParents.naming);
    const rows=expected.filter(row=>row.file===file&&row.record===record);
    // B70 also registered the JavaScript validator on the dependency branch.
    const inventories=['B63 actual source names for '+file];
    if(file==='js/scripts/formal-ai-workload-partitions.mjs'){
      inventories.push('B70 physical field source view names for '+file);
      assert.equal(rows[1].sourceView.archive,'parity/self-translation/ci-integration-source-history.lino');
      assert.equal(rows[1].sourceView.revision,ciIntegrationParents.dependencies);
      assert.equal(rows[1].sourceView.sha256,dependencyDigest);
    }
    assert.deepEqual(rows.map(row=>row.inventory),inventories,record);
    assert.equal(rows[0].sourceView.archive,'parity/self-translation/automated-translation-pause-source-history.lino');
    assert.equal(rows[0].sourceView.revision,ciIntegrationParents.naming);
    assert.equal(rows[0].sourceView.sha256,digest(witness));
  }
  const files=new Set([...requiredFiles,...expected.map(row=>row.file)]);
  const dependencyInputs=NAME_INVENTORIES.flatMap(entry=>entry.files)
    .filter(file=>Object.hasOwn(dependencyWorkflowPredecessors,file));
  const fixtureFiles=new Set([...files,...dependencyInputs]);
  const scratch=mkdtempSync(join(tmpdir(),'meta-language-own-naming-'));
  try{
    for(const file of fixtureFiles){const destination=join(scratch,file);mkdirSync(dirname(destination),{recursive:true});writeFileSync(destination,readFileSync(join(root,file)));}
    assert.deepEqual(extractOwnCodebaseHistoricalNames(scratch,NAME_INVENTORIES,history),expected);
    for(const file of files){
      const destination=join(scratch,file),source=readFileSync(destination);writeFileSync(destination,Buffer.concat([source,Buffer.from('\n')]));
      if(requiredFiles.has(file)){
        assert.throws(()=>extractOwnCodebaseHistoricalNames(scratch,NAME_INVENTORIES,history),file);
      }else{
        assert.deepEqual(extractOwnCodebaseHistoricalNames(scratch,NAME_INVENTORIES,history),
          expected.filter(row=>row.file!==file),`unknown bytes cannot authenticate the historical rows for ${file}`);
      }
      writeFileSync(destination,source);
    }
    const missing=NAME_INVENTORIES.filter(entry=>entry.inventory!==history.views[0].inventory);
    assert.throws(()=>extractOwnCodebaseHistoricalNames(scratch,missing,history));
    assert.throws(()=>extractOwnCodebaseHistoricalNames(scratch,[...NAME_INVENTORIES,NAME_INVENTORIES.find(entry=>entry.inventory===history.views[0].inventory)],history));
  }finally{rmSync(scratch,{recursive:true,force:true});}
});

import {dependencyWorkflowPredecessors} from '../scripts/dependency-workflow-source-history.mjs';

test('complete certificate and coherent historical source forgeries refuse without replacing original definitions',()=>{
  const history=readOwnCodebaseHistoricalNamingSources();
  const mutations=[
    value=>{value.revision='0'.repeat(40);},
    value=>{value.sourceArchive.sha256='0'.repeat(64);},
    value=>{value.views.reverse();},
    value=>{value.views[0].file='rust/src/lib.rs';},
    value=>{value.views[0].names[0].record='repository.invented-source-owner';},
    value=>{value.views[0].current.sha256='0'.repeat(64);},
    value=>{value.views[0].predecessor.certificate.commitText+='\n';},
    value=>{value.views[0].predecessor.certificate.trees[0].entries.pop();},
    value=>{value.views[0].predecessor.certificate.blob.objectId='0'.repeat(40);},
    value=>{
      const row=value.views[0].predecessor;row.source+='\n';row.bytes=Buffer.byteLength(row.source);row.sha256=digest(row.source);
      row.certificate.blob.bytes=row.bytes;row.certificate.blob.sha256=row.sha256;
      row.certificate.blob.objectId=createHash('sha1').update('blob '+row.bytes+'\0').update(row.source).digest('hex');
    },
    value=>{value.driver.source+='\n';value.driver.original.bytes=Buffer.byteLength(value.driver.source);value.driver.original.sha256=digest(value.driver.source);},
    value=>{value.driver.edits[0].after+='\n';},
    value=>{value.unregistered='extra authority';},
  ];
  for(const mutate of mutations){const forged=structuredClone(history);mutate(forged);assert.throws(()=>verifyOwnCodebaseHistoricalNamingSources(forged));}
  assert.deepEqual(verifyOwnCodebaseHistoricalNamingSources(structuredClone(history)),history);
});
