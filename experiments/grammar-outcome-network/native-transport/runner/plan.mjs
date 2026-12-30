// Source-only planner. No Cargo/oracle invocation and no writes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {resolve,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {overlayPolicy as policy} from './policy.mjs';
import {checkRunnerPublication} from './generate-publication.mjs';
import {buildIntegration} from '../bridge/generate.mjs';
import {verifyPublication} from '../wire/publication.mjs';
import {applyFrozenOutcomeProducerCorrection} from '../diagnostic-order/source-view.mjs';
import {diagnosticOrderDecorator} from '../diagnostic-order/decorator.mjs';
import {deriveOutcomeTargetProbe} from './compiler-profile.mjs';

export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export const within=(root,file)=>{const path=relative(root,file);return path!==''&&!path.startsWith('..'+sep)&&path!=='..'&&!path.startsWith(sep);};
export function git(repository,args) {
  return execFileSync('git',['-C',repository,...args],{shell:false,encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});
}
export function bytesAt(directory,file,maximum=policy.maximumFileBytes) {
  const path=resolve(directory,file);assert.ok(within(directory,path),'owned input path');
  const stat=lstatSync(path);assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=maximum,'bounded regular input: '+file);
  assert.ok(within(directory,realpathSync(path)),'input cannot escape its owner');
  return readFileSync(path);
}

/** Authenticate the existing npm installation inputs against the frozen crate. */
export function verifySharedJavaScriptDependencies(repository, {readWorking = bytesAt} = {}) {
  const manifest = 'js/package.json';
  const lockfile = 'js/package-lock.json';
  const currentManifest = readWorking(repository, manifest);
  const currentLockfile = readWorking(repository, lockfile);
  const {version} = JSON.parse(currentManifest);
  const stableVersionOne = typeof version === 'string' && /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.exec(version)?.[0] === version;
  // Releases 9fa94f324, 8e7d40e39, 9d340618d, 4080b367e and 9d6f3bbfc changed only npm root versions.
  // Release a742c9ad3 also changed only npm root versions. Issue #244 adds one
  // checkout script to that release's manifest without changing dependencies.
  // The 2.3.2, 2.4.0, 2.5.0, 3.0.0, 3.0.1 and 3.1.0 pairs change only the npm root version.
  const qualifiedRelease = [
    ['2.0.0', '3df852aeafd7bb6155a3be69bd7ae4ef5e098b30732a94f6c9d24f14d96a7ab4', '6979f8485afb013d39cffb7ce4eadd68e56953d33ee06bb94162dd13db71c4bf'],
    ['2.1.0', '150e33b96438a872a4f298bf220cbd8377aa51aeb347f14cb9777c288f299316', '45cf13fa82724f366e0384a8d5b5b491b855b42cf7abfdfb0058fe6cf2c899d6'],
    ['2.1.1', '5382e9ddfa2eebbfac9151444e399b49e618004beb5dea5c5c3be7b8bb3aecd4', 'e93abe46bc70137607d167c3913bf568d6e5e97639ee550950078075d5550388'],
    ['2.2.0', '1ad7fe5d4233d9b85d0a5a7760eae8e7a293fa1fae5e86cc31a43267c985e7e0', '6a398ae9ba41449ef49f8345cc722ad462edc8515015ef59237f769539de0b2a'],
    ['2.3.0', '874f65b854490da1fa8dfe6ee35fec86d9708b2bbeac1f1e4b56fbbdb06a035e', 'bb1c5b9e288185008be908b5b98d08f906a99a3c2b2c6c3488053d5d3b451906'],
    ['2.3.1', '4486985ce57e42d983f8c82fb7829dd86b36ab5b23ad1c0af44bce2bc40e15b7', '8aaa50aaa07a3490bbf8cfacbcd72e6d262a5134620128311fc73d477f8b4f5b'],
    ['2.3.1', 'a8f30eb8c6dc969e74e31b1321c94ff1d539e1a7d74a08f921907079f20d1660', '8aaa50aaa07a3490bbf8cfacbcd72e6d262a5134620128311fc73d477f8b4f5b', true],
    ['2.3.2', 'd461122261df49f894dba24238c07212fa19c51e1ed6e25695294589e019aef9', '239289fc8c5e47ccc18b105f906ce69be2c0248e4f54aa84237aebf0187c5e3a', true],
    ['2.4.0', 'd0d667fbf6397e5b40c018906d56bdaaeccab2969ff2deb802aa965b3c00efaf', 'c15994525a0f1e1bb6812f41e6efdf352c9c2b61b80449865e201b5b64b73b2c', true],
    ['2.5.0', '79551df9b3f9f81c7e0af079c33ee43a2d30fe60190908f11f864d4504134805', '6bc7a7176adfbb7e36cb62edd71e3b486f28fd5331cf51366f063eb54c3ad830', true],
    ['3.0.0', '1fc06aaf56145cd2d3941b11ae34371c6076a1c66d3d7b21681ba5091be5d3fb', '2348b4e61adb139b042b36ce3942e51cb3c9e06a1dd9b2ac76355f5bed5b120b', true],
    ['3.0.1', '49de746e713002fca74ceac61d920be9af7388052e986656217ef88b5771917f', '799475ba49510588aed19c9828e4f37bfdd80312760f103a6c3fc9df0e579ffc', true],
    ['3.1.0', 'cfb7ad75745f227445a7abbb7cf14c46eef6f488f9aec921949878ec78a5a057', 'c32a8446fe11f5dc86420567093a7479c26112eaba64f4729d674d247d6c3a0e', true],
    ['3.2.0', '57748a7edbcbe9a1eb20eb219e5c3db7e2aa9f5376b20f6c2b4c550680d6cfb6', 'ffc8226a96ea3fb638f7a1b2e0eb0e544b7ed2a50a2745931b8c99474792fecf', true],
    ['3.2.0', '0118fac70902e5167fc75d2778a497c39811c8903f1969676cb5c64470c29bf6', '9450b31662f0b5486a47c8a6dcc00def3617b317e5153c99632c5a6fa691634f', true, '4bc2fae7e3cf4328a3c249d987cb291c0395aff4'],
    ['3.2.1', 'fa27f73c1387e5612cb793fb4a3f62187939d0c0b6829506404d721b76914a53', '15fe692f49ca1e0c33047d043706b72703a275e07fb3d5f0fdad20774c88ac64', true, '7166153c1306cec3b3e5ec087fe9204f3653ed15'],
  ].find(([release, manifestHash, lockHash]) =>
    version === release && sha256(currentManifest) === manifestHash && sha256(currentLockfile) === lockHash);
  // Authenticate each complete Links Notation refresh. Only a root
  // version bump is allowed between the reviewed pair and its release tag.
  if (!qualifiedRelease && (version === '3.2.1' || version === '3.3.0' || version === '3.4.0' || version === '3.5.0' || version === '3.5.1')) {
    const current = '4053f23ebbc22d3decebd95f71d6871990c9cabdac89cd57c5e1d634e9591663';
    const reviewedLocks = new Map([
      [current, '79188cb38cf62ef646ba477377e6762c89de0168a95046413d83ade9ae05026d'],
      ['09e19674b29c80a52f46e5331f6cbdb6e633219d634226b6e1d8fff82d146bbc', 'e820c847569c3bf8d2fcb164f0fcd7398b96d0f1ed5d0dba39493ad70a2fe5c4'],
      ['bf98ea3a837d031430d5e92ac496d752e539a1630f6d842ca350e216aa0ff8c0', 'd75f9f2aeb45563a292040723752178cac0fa593e923daf92766d06b82f63ac6'],
    ]);
    const hashes = [currentManifest, currentLockfile].map((bytes, index) => {
      const document = JSON.parse(bytes);
      assert.equal(document.version, version, 'uncovered JavaScript package version');
      if (index === 1) assert.equal(document.packages[''].version, version, 'uncovered JavaScript package version');
      assert.equal(bytes.toString(), JSON.stringify(document, null, 2) + '\n', 'uncovered JavaScript package version');
      document.version = '3.2.1';
      if (index === 1) document.packages[''].version = '3.2.1';
      return sha256(Buffer.from(JSON.stringify(document, null, 2) + '\n'));
    });
    // 3.5.0 is the source version both before and after the dependency update.
    if (version === '3.5.1') assert.equal(hashes[0], current, 'uncovered JavaScript package version');
    if (hashes[0] === current) {
      assert.ok(['3.5.0', '3.5.1'].includes(version), 'uncovered JavaScript package version');
    } else if (version === '3.4.0' || version === '3.5.0') {
      assert.equal(hashes[0], 'bf98ea3a837d031430d5e92ac496d752e539a1630f6d842ca350e216aa0ff8c0', 'uncovered JavaScript package version');
    }
    assert.equal(hashes[1], reviewedLocks.get(hashes[0]), 'uncovered JavaScript package version');
    return verifySharedJavaScriptDependencies(repository, {readWorking: (directory, file) =>
      Buffer.from(git(directory, ['show', '7166153c1306cec3b3e5ec087fe9204f3653ed15:' + file]))});
  }
  assert.ok(stableVersionOne || qualifiedRelease,
    `uncovered JavaScript package version ${JSON.stringify(version)} (stable >=1.0.0 <2.0.0 or exact 2.0.0, 2.1.0, 2.1.1, 2.2.0, 2.3.0, 2.3.1, 2.3.2, 2.4.0, 2.5.0, 3.0.0, 3.0.1, 3.1.0, 3.2.0, 3.2.1, 3.3.0, 3.4.0, 3.5.0 and 3.5.1 dependency inputs)`);
  const [, , , includesProvisioningScript, refresh] = qualifiedRelease ?? [];
  if (refresh) {
    // Authenticate both complete refreshed files and replay the unchanged
    // release comparison independently against its original frozen inputs.
    for (const [file, current] of [[manifest, currentManifest], [lockfile, currentLockfile]]) {
      assert.equal(current.toString(), git(repository, ['show', refresh + ':' + file]));
    }
    return verifySharedJavaScriptDependencies(repository, {readWorking: (directory, file) =>
      Buffer.from(git(directory, ['show', 'dc466d06462e4b22031048e551e15f7f26bef57f:' + file]))});
  }

  for (const [file, current] of [[manifest, currentManifest], [lockfile, currentLockfile]]) {
    const frozen = git(repository, ['show', `${policy.baseCommit}:${file}`]);
    const expected = JSON.parse(frozen);
    assert.equal(`${JSON.stringify(expected, null, 2)}\n`, frozen, `exact frozen JSON formatting: ${file}`);
    expected.version = version;
    if (file === lockfile) expected.packages[''].version = version;
    if (file === manifest && includesProvisioningScript) {
      expected.scripts = {'provision:grammars':'node scripts/provision-runtime-grammars.mjs', ...expected.scripts};
    }
    assert.ok(current.equals(Buffer.from(`${JSON.stringify(expected, null, 2)}\n`)),
      `shared JavaScript dependencies differ from the frozen input beyond the qualified changes: ${file}`);
  }
}

/** Compile the named frozen Git snapshot, retaining separate current-input
 * pins so publication metadata cannot silently replace a reviewed source.
 */
export function frozenSourceBytes(repository,file,{readWorking=bytesAt,readBlob,allowReleasedAbsence=false}={}) {
  assert.match(file.gitObject,/^[0-9a-f]{40}$/u,'exact frozen Git object');
  let current=null;
  try {
    current=readWorking(repository,file.path);
  } catch(error) {
    const releasedFragment=/^rust\/changelog\.d\/[^/]+\.md$/u.test(file.path);
    if(error.code!=='ENOENT'||!releasedFragment||!(allowReleasedAbsence||file.workingSha256===null))throw error;
  }
  const workingSha256=current===null?null:sha256(current);
  if(file.workingSha256!==undefined)assert.equal(workingSha256,file.workingSha256,'production input changed after planning: '+file.path);
  const object=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  const bytes=current!==null&&object(current)===file.gitObject?current:(readBlob?readBlob(repository,file.gitObject):execFileSync('git',
    ['-C',repository,'cat-file','blob',file.gitObject],{shell:false,timeout:15000,maxBuffer:policy.maximumFileBytes}));
  assert.ok(bytes.length<=policy.maximumFileBytes,'bounded frozen source');
  assert.equal(object(bytes),file.gitObject,'frozen Git blob identity');
  if(file.sha256)assert.equal(sha256(bytes),file.sha256,'reviewed snapshot bytes');
  return{bytes,workingSha256,workingBytes:current?.length??null};
}

/** Reproduce ONLY the already CST-qualified source move, from receipt spans.
 * No new Number semantics, native parser or hand-written declarations.
 */
export function verifyParentInverse(original,proposed,receipt) {
  assert.equal(sha256(original),receipt.parent.originalSha256);
  assert.equal(sha256(proposed),receipt.parent.proposedSha256);
  const {start,end,sha256:expected}=receipt.parent.sourceFunction;
  assert.ok(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=original.length);
  const sourceFunction=original.subarray(start,end).toString('utf8');assert.equal(sha256(sourceFunction),expected);
  const prefix='        Value::Number(number) => {\n',suffix='\n        }';
  const begin=sourceFunction.indexOf(prefix),finish=sourceFunction.indexOf('\n        Value::String(text) =>',begin);
  assert.ok(begin>=0&&finish>begin&&sourceFunction.indexOf(prefix,begin+1)===-1);
  const arm=sourceFunction.slice(begin,finish);assert.ok(arm.endsWith(suffix));
  assert.equal(sha256(arm),receipt.parent.originalNumberArmSha256);
  const lines=arm.slice(prefix.length,-suffix.length).split('\n');
  assert.ok(lines.every(line=>line===''||line.startsWith('            ')));
  const body=lines.map(line=>line.slice(12)).join('\n');
  const tail='StructuredDataValue::Number(value)';assert.ok(body.endsWith(tail));
  const helper='fn exact_json_number(number: &Number) -> Result<f64, String> {\n'
    +(body.slice(0,-tail.length)+'Ok(value)').split('\n').map(line=>'    '+line).join('\n')+'\n}\n\n';
  assert.equal(sha256(helper),receipt.parent.helperSha256);
  const module='mod grammar_outcome;\npub use grammar_outcome::encode_grammar_parse_outcome_links;\n\n';
  const call='        Value::Number(number) => StructuredDataValue::Number(exact_json_number(number)?),';
  let restored=proposed.toString('utf8');
  for(const part of [module,helper,call]) assert.equal(restored.split(part).length,2,'one exact inverse source operation');
  restored=restored.replace(module,'').replace(helper,'').replace(call,arm);
  assert.deepEqual(Buffer.from(restored),original,'whole original parent inverse');
}

function collectReleasedChangelogFragments(repository) {
  const release = '8fd7c884ecf8467fd85b6fd8b7db465b0e9b0a18';
  const removed = ['diff', '--no-renames', '--diff-filter=D', '--name-only', '-z'];
  const changelog = ['--', 'rust/changelog.d/'];
  const published = new Set(git(repository, [...removed, `${release}^`, release, ...changelog]).split('\0').filter(Boolean));
  const absentFromHead = git(repository, [...removed, policy.baseCommit, 'HEAD', ...changelog]).split('\0');
  return new Set(absentFromHead.filter(path => published.has(path)));
}

/** Authenticate every selected tracked crate file against the frozen Git tree.
 * No ignored target/cache/workload files, symlinks, or hardlinks are copied.
 */
export function crateInventory(repository) {
  const format=git(repository,['rev-parse','--show-object-format']).trim();assert.equal(format,'sha1','explicit current Git object profile');
  const listing=git(repository,['ls-tree','-r','-z',policy.baseCommit,'--','rust',...policy.auxiliarySources]);
  const entries=listing.split('\0').filter(Boolean);assert.ok(entries.length>0&&entries.length<=policy.maximumFiles);
  const releasedFragments=collectReleasedChangelogFragments(repository);
  let total=0;
  const files=entries.map(entry=>{
    const match=/^(100644|100755) blob ([0-9a-f]{40})\t([^\0]+)$/u.exec(entry);assert.ok(match,'ordinary tracked source blob required');
    const [,mode,oid,path]=match;
    const {bytes,workingSha256,workingBytes}=frozenSourceBytes(repository,{path,gitObject:oid},
      {allowReleasedAbsence:releasedFragments.has(path)});
    assert.ok(path.startsWith('rust/')||policy.auxiliarySources.includes(path),'exact build-helper source closure');
    const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');assert.equal(blob,oid,'unchanged pinned crate: '+path);
    assert.ok(total<=policy.maximumCrateBytes-bytes.length,'bounded total crate copy');total+=bytes.length;
    return {path,mode,gitObject:oid,bytes:bytes.length,sha256:sha256(bytes),workingSha256,workingBytes};
  });
  assert.ok(files.some(file=>file.path==='rust/Cargo.toml')&&files.some(file=>file.path==='rust/Cargo.lock'));
  assert.ok(policy.auxiliarySources.every(path=>files.some(file=>file.path===path)),'every declared JS build-helper source remains tracked');
  assert.ok(!files.some(file=>file.path===policy.child||file.path==='rust/tests/'+policy.testName+'.rs'),'overlay additions must be absent in the base');
  return {files,bytes:total};
}

export async function createOverlayPlan({repository=fileURLToPath(new URL('../../../../',import.meta.url)),candidateDirectory,
  probeDirectory=fileURLToPath(new URL('../probe/',import.meta.url))}={}) {
  repository=realpathSync(repository);if(candidateDirectory)candidateDirectory=realpathSync(candidateDirectory);probeDirectory=realpathSync(probeDirectory);
  const runnerPublication=checkRunnerPublication();
  const publication=verifyPublication();
  for(const [group,pins]of [['candidate',policy.candidatePins],['probe',policy.probePins]])for(const [file,expected]of Object.entries(pins)) {
    const original=publication.originalSources.find(source=>source.group===group&&source.file===file);
    assert.ok(original,'archival reviewed input: '+group+'/'+file);
    assert.equal(original.sha256,expected,'retained original reviewed input: '+group+'/'+file);
  }
  for(const file of ['oracle.mjs','native-outcome-probe.rs']) {
    const published=publication.files.find(source=>source.path==='probe/'+file);
    assert.ok(published,'published probe source: '+file);
    const bytes=bytesAt(probeDirectory,file);
    assert.equal(bytes.length,published.bytes,'selected actual probe source bytes: '+file);
    assert.equal(sha256(bytes),published.sha256,'selected actual probe source hash: '+file);
  }
  assert.equal(git(repository,['rev-parse',policy.baseCommit+'^{commit}']).trim(),policy.baseCommit);
  // Future commits may publish experiment files. Core source/dependency drift
  // is authenticated by predecessor pins; the compiled full crate stays frozen.
  // Current source pins are retained separately and checked again after execution.
  verifySharedJavaScriptDependencies(repository);
  const executionCommit=git(repository,['rev-parse','HEAD']).trim();
  const {readProjectData}=await import(pathToFileURL(resolve(repository,'js/scripts/project-data.mjs')));
  const generated=buildIntegration(repository);
  const receipt=candidateDirectory?readProjectData(resolve(candidateDirectory,'integration-receipt.lino')):generated.receipt;
  assert.deepEqual(receipt,generated.receipt,'fresh qualified bridge receipt');
  assert.deepEqual(receipt.predecessor.pins,receipt.predecessor.sourceViews.historicalPins,'frozen predecessors remain separate');
  for(const input of receipt.predecessor.sourceViews.currentPins) assert.equal(sha256(bytesAt(repository,input.file)),input.sha256,'current authenticated source: '+input.file);
  const originalProducer=diagnosticOrderDecorator.inputs.find(input=>input.path==='rust/src/grammar/feature_runtime/grammar_selection.rs').source;
  const producerCorrection=applyFrozenOutcomeProducerCorrection(originalProducer,diagnosticOrderDecorator);
  const original=Buffer.from(generated.original),parent=candidateDirectory?bytesAt(candidateDirectory,'structured_data_links.proposed.rs'):Buffer.from(generated.parent.source);
  const child=candidateDirectory?bytesAt(candidateDirectory,'grammar_outcome.rs'):Buffer.from(generated.child);
  assert.deepEqual(parent,Buffer.from(generated.parent.source),'fresh mechanically generated parent');
  assert.deepEqual(child,Buffer.from(generated.child),'fresh mechanically generated child');
  verifyParentInverse(original,parent,receipt);assert.equal(sha256(child),receipt.child.sha256);
  const manifest=bytesAt(repository,'rust/Cargo.toml').toString('utf8');
  assert.ok(!/^\s*autotests\s*=\s*false\s*$/mu.test(manifest),'actual probe auto-discovery required');
  const targetProbe=deriveOutcomeTargetProbe(bytesAt(probeDirectory,'native-outcome-probe.rs'));
  return {repository,candidateDirectory,probeDirectory,executionCommit,inventory:crateInventory(repository),receipt,parent,child,
    probe:targetProbe.source,probeTargetObservation:targetProbe.receipt,policy,runnerPublication,publication,
    nativeOraclePolicy:runnerPublication.nativeOraclePolicy,producerCorrection};
}
