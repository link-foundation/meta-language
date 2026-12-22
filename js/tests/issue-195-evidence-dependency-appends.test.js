import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {readProjectData} from '../scripts/project-data.mjs';
import {collectDependencies,checkInventory} from '../scripts/dependency-inventory.mjs';
import {readDependencyInventoryAppendHistory,verifyDependencyInventoryAppends,
  readDependencyInventoryBeforeRefresh,readNodeDependencyInventoryOriginalView,
  restoreNodeDependencyInventoryTestSource} from '../scripts/dependency-inventory-append-history.mjs';
import {collectDependencyDeclarationsBeforeRefresh,generateDependencyInventoryAppendHistory} from '../scripts/generate-dependency-inventory-append-history.mjs';
import {structuredDataToLino,readStructuredDataLino} from '../src/structured-data-links.js';

const root=new URL('../../',import.meta.url);
const actual=()=>readProjectData(new URL('parity/dependency-inventory.lino',root));
const declarations=()=>collectDependencies(fileURLToPath(root));
// The root runtime was added after the original dependency refresh snapshot.
const documentRevision='dc466d06462e4b22031048e551e15f7f26bef57f';
const documentInventory=()=>readStructuredDataLino(execFileSync('git',['show',documentRevision+':parity/dependency-inventory.lino'],
  {cwd:root,encoding:'utf8',maxBuffer:2*1024*1024}));
const flate2Id='crate rust/Cargo.lock flate2@1.1.10';

test('every current dependency declaration remains checked while the complete original inventory is reconstructed',()=>{
  generateDependencyInventoryAppendHistory({check:true});
  assert.deepEqual(checkInventory(actual(),declarations()),[]);
  const inventory=readDependencyInventoryBeforeRefresh(),history=readDependencyInventoryAppendHistory();
  const declared=collectDependencyDeclarationsBeforeRefresh(inventory);
  assert.deepEqual(checkInventory(inventory,declared),[]);
  const original=verifyDependencyInventoryAppends(inventory,declared);
  assert.equal(original.items.length,745);
  assert.equal(structuredDataToLino(original),history.inventory.source);
  assert.deepEqual(readNodeDependencyInventoryOriginalView(),original);
  const originalFlate2=original.items.find(row=>row.id===flate2Id);
  const document=documentInventory();
  const documentDeclarations=collectDependencyDeclarationsBeforeRefresh(document,documentRevision);
  assert.deepEqual(verifyDependencyInventoryAppends(document,documentDeclarations),original);
  const activeFlate2=documentDeclarations.find(row=>row.id===flate2Id);
  assert.ok(originalFlate2.declaredIn.includes('rust/Cargo.lock'));
  assert.deepEqual(activeFlate2.declaredIn,[...originalFlate2.declaredIn,'rust/Cargo.toml'].sort());
  assert.equal(activeFlate2.requirement,'1; =1.1.10');
  assert.equal(activeFlate2.kind,'build, runtime');
  const ids=new Set(original.items.map(row=>row.id));
  const appended=inventory.items.slice(original.items.length);
  assert.deepEqual(appended.map(row=>row.id).sort(),declared.filter(row=>!ids.has(row.id)).map(row=>row.id).sort());
  for(const name of [
    'js/scripts/generate-string-relative-character-template.mjs',
    'js/scripts/generate-contributor-instruction-coverage.mjs',
    'js/scripts/generate-dependency-inventory-append-history.mjs',
    'src/data/string-relative-character-template.lino',
  ])assert.equal(appended.filter(row=>row.name===name).length,1);
  for(const row of inventory.items.slice(original.items.length)){
    assert.equal(ids.has(row.id),false);
    assert.equal(declared.filter(item=>item.id===row.id).length,1);
  }
});

test('historical inventory selection refuses changed old facts missing declarations and forged append identities',()=>{
  const original=readDependencyInventoryBeforeRefresh(),history=readDependencyInventoryAppendHistory();
  const declared=collectDependencyDeclarationsBeforeRefresh(original);
  const mutations=[value=>{value.items[0].evidence='altered';},value=>{value.auditDate='2026-10-07';},
    value=>{[value.items[0],value.items[1]]=[value.items[1],value.items[0]];},
    value=>{value.items.splice(1,1);},value=>{value.items.push(structuredClone(value.items[0]));}];
  for(let index=745;index<original.items.length;index++){
    mutations.push(value=>{value.items.splice(index,1);});
    mutations.push(value=>{value.items[index].id+=' unregistered';});
  }
  for(const mutate of mutations){const changed=structuredClone(original);mutate(changed);assert.throws(()=>verifyDependencyInventoryAppends(changed,declared));}
  const forged=structuredClone(history);forged.inventory.source+=' ';
  assert.throws(()=>verifyDependencyInventoryAppends(original,declared,forged));
  const revision='7c0a19857db0a1646f0a96fb5ea5e718d8ad6865'; // Snapshot with the Rust 1.99.0 workflow append.
  const pinnedWorkflowInventory=readStructuredDataLino(execFileSync('git', ['--no-replace-objects', 'show',
    revision+':parity/dependency-inventory.lino'], {cwd:root,encoding:'utf8',maxBuffer:2*1024*1024}));
  const pinnedWorkflowDeclarations=collectDependencyDeclarationsBeforeRefresh(pinnedWorkflowInventory,revision);
  assert.deepEqual(checkInventory(pinnedWorkflowInventory,pinnedWorkflowDeclarations),[]);
  assert.equal(structuredDataToLino(verifyDependencyInventoryAppends(pinnedWorkflowInventory,pinnedWorkflowDeclarations)),history.inventory.source);
  const changedInventory=structuredClone(pinnedWorkflowInventory),changedDeclarations=structuredClone(pinnedWorkflowDeclarations);
  for(const items of [changedInventory.items,changedDeclarations]){
    items.find(row=>row.id==='action dtolnay/rust-toolchain@1.99.0').declaredIn.push('.github/workflows/unreviewed.yml');
  }
  assert.deepEqual(checkInventory(changedInventory,changedDeclarations),[]);
  assert.throws(()=>verifyDependencyInventoryAppends(changedInventory,changedDeclarations),
    /the Rust workflow is the only added declaration for the pinned action/u);
  for(const mutate of [
    row=>row.declaredIn.push('rust/unreviewed/Cargo.toml'),
    row=>{row.requirement='1; ^1.1.10';},
  ]){
    const changedInventory=documentInventory(),changedDeclarations=collectDependencyDeclarationsBeforeRefresh(changedInventory,documentRevision);
    for(const items of [changedInventory.items,changedDeclarations]){
      mutate(items.find(row=>row.id===flate2Id));
    }
    assert.deepEqual(checkInventory(changedInventory,changedDeclarations),[]);
    assert.throws(()=>verifyDependencyInventoryAppends(changedInventory,changedDeclarations),
      /the pinned flate2 runtime is the only added declaration for this release/u);
  }
  const reloaded=readStructuredDataLino(structuredDataToLino(history));
  assert.equal(structuredDataToLino(verifyDependencyInventoryAppends(original,declared,reloaded)),history.inventory.source);
});

test('dependency source views retain every original assertion and both complete preceding guard modules',()=>{
  const revision='e4d60c822135ac3e4dc55d9141dabd30faf1e94a';
  const previous=file=>execFileSync('git',['show',revision+':'+file],{cwd:root,encoding:'utf8',maxBuffer:2*1024*1024});
  const file='js/tests/issue-195-evidence-node-dependency.test.js',current=readFileSync(new URL(file,root),'utf8');
  assert.equal(restoreNodeDependencyInventoryTestSource(current),previous(file));
  for(const changed of [current+' ',current.replace('744','743'),current.replace('const node=','const other=')]){
    assert.throws(()=>restoreNodeDependencyInventoryTestSource(changed));
  }
  for(const [file,before,after]of [
    ['js/scripts/node-dependency-registration-history.mjs','export function restoreNodeDependencyGeneratorTestHistory(source) {',
      'export function restoreNodeDependencyGeneratorTestHistory(source) {\n  source=restoreNodeDependencyInventoryTestSource(source);'],
    ['js/scripts/generate-node-dependency-test-placement.mjs',"const destination=readFileSync(new URL(policy.placement.destination,root),'utf8');",
      "const destination=restoreNodeDependencyInventoryTestSource(readFileSync(new URL(policy.placement.destination,root),'utf8'));"],
  ]){
    const source=readFileSync(new URL(file,root),'utf8');
    const insertion="\nimport {restoreNodeDependencyInventoryTestSource} from './dependency-inventory-append-history.mjs';\n";
    assert.equal(source.split(insertion).length,2);assert.equal(source.split(after).length,2);
    assert.equal(source.replace(insertion,'').replace(after,before),previous(file));
  }
});
