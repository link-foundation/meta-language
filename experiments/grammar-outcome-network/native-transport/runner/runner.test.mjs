// Injected process contracts only. No Cargo, compiler or oracle runs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {copyFileSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {requireNativeCI,runOverlay,runBounded} from './run.mjs';
import {createOverlayPlan,frozenSourceBytes,git,sha256,verifySharedJavaScriptDependencies} from './plan.mjs';
import {publicationEdit,replayPublication} from './generate-publication.mjs';
import {overlayPolicy} from './policy.mjs';

test('native authorization refuses before even an injected compiler process or scratch creation',async()=>{
  const repository=realpathSync(mkdtempSync(join(tmpdir(),'meta-language-b95-runner-contract-')));
  const plan={repository};let calls=0;
  const base={CI:'true',GITHUB_ACTIONS:'true',META_LANGUAGE_B95_NATIVE_OUTCOME:'1',GITHUB_WORKSPACE:repository,RUNNER_TEMP:tmpdir()};
  for(const field of ['CI','GITHUB_ACTIONS','META_LANGUAGE_B95_NATIVE_OUTCOME']) {
    const environment={...base,[field]:undefined};
    await assert.rejects(()=>runOverlay(plan,{environment,spawnProcess:()=>{calls++;throw new Error('forbidden');}}));
  }
  assert.equal(calls,0);
  assert.throws(()=>requireNativeCI(plan,base,'win32'),/Linux only/);
  assert.equal(requireNativeCI(plan,base,'linux'),realpathSync(tmpdir()));
});

test('injected process transport retains exact diagnostics and explicitly identifies contracts',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'meta-language-b95-process-contract-'));
  const logs=join(directory,'logs');mkdirSync(logs);
  let invocation;
  const fake=(command,args,options)=>{
    invocation={command,args,options};
    const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
    queueMicrotask(()=>{child.stdout.emit('data',Buffer.from('oracle-data\n'));child.stderr.emit('data',Buffer.from('retained warning\n'));child.emit('close',0,null);});
    return child;
  };
  const process=await runBounded('contract-command',['--source-only'],{cwd:directory,environment:{},timeout:1000,logs,label:'contract',spawnProcess:fake});
  assert.equal(process.result.processMode,'injected process contract');
  assert.equal(process.stdout.toString(),'oracle-data\n');assert.equal(process.stderr.toString(),'retained warning\n');
  assert.equal(readFileSync(join(logs,'contract.stderr.log'),'utf8'),'retained warning\n');
  assert.equal(invocation.options.shell,false);assert.equal(invocation.options.detached,true);
  assert.equal(process.result.status,0);assert.equal(process.result.signal,null);
});

test('the default CLI has no native branch and the explicit branch selects only the isolated probe',()=>{
  const source=readFileSync(new URL('./run.mjs',import.meta.url),'utf8');
  assert.ok(source.includes('let native=false'));
  assert.ok(source.includes('if(native) await runOverlay(plan);'));
  assert.ok(source.includes("'--test',policy.testName,'--no-fail-fast','--no-run'"));
  assert.ok(source.includes("'--locked','--offline'"));
  assert.ok(source.includes("['--test-threads=1','--nocapture']"));
  assert.ok(!source.includes('recordIssue195Observations')&&!source.includes('cargo fetch')&&!source.includes('npm install'));
  assert.ok(source.includes("name.startsWith('ISSUE_195_')"));
});

test('the compiled snapshot uses exact frozen blobs while separately retaining current publication metadata',()=>{
  const original=Buffer.from('retained frozen source\n'),current=Buffer.from('later source registration\n');
  const gitObject=createHash('sha1').update('blob '+original.length+'\0').update(original).digest('hex');
  const file={path:'rust/src/data/concept-records.lino',gitObject,sha256:sha256(original)};
  const packet=frozenSourceBytes('/unused',file,{readWorking:()=>current,readBlob:()=>original});
  assert.deepEqual(packet.bytes,original);assert.equal(packet.workingSha256,sha256(current));assert.equal(packet.workingBytes,current.length);
  assert.throws(()=>frozenSourceBytes('/unused',file,{readWorking:()=>current,readBlob:()=>Buffer.from('corrupt')}),/frozen Git blob identity/u);
  assert.throws(()=>frozenSourceBytes('/unused',{...file,workingSha256:sha256(original)},{readWorking:()=>current,readBlob:()=>original}),/production input changed after planning/u);
  let loads=0;const retained=frozenSourceBytes('/unused',file,{readWorking:()=>original,readBlob:()=>{loads++;return original;}});
  assert.deepEqual(retained.bytes,original);assert.equal(loads,0);
});

test('published changelog fragments can be absent without allowing any other missing source',()=>{
  const repository = fileURLToPath(new URL('../../../../', import.meta.url));
  const path = 'rust/changelog.d/0.58.3-character-class-sets.md';
  const source = `${overlayPolicy.baseCommit}:${path}`;
  const original = Buffer.from(git(repository, ['show', source]));
  const file = {path, gitObject: git(repository, ['rev-parse', source]).trim(), sha256: sha256(original)};
  const missing = Object.assign(new Error('missing current file'), {code: 'ENOENT'});
  const readWorking = () => {throw missing;};

  const selected = frozenSourceBytes(repository, file, {readWorking, allowReleasedAbsence: true});
  assert.deepEqual(selected, {bytes: original, workingSha256: null, workingBytes: null});
  const planned = {...file, workingSha256: null};
  assert.deepEqual(frozenSourceBytes(repository, planned, {readWorking}), selected);
  assert.throws(() => frozenSourceBytes(repository, file, {readWorking}), missing);
  assert.throws(() => frozenSourceBytes(repository, {...file, path: 'rust/src/lib.rs'},
    {readWorking, allowReleasedAbsence: true}), missing);
  assert.throws(() => frozenSourceBytes(repository, planned, {readWorking: () => original}), /production input changed/u);
  assert.throws(() => frozenSourceBytes(repository, planned, {readWorking, readBlob: () => Buffer.from('corrupt')}),
    /frozen Git blob identity/u);
});

test('shared JavaScript dependencies accept qualified releases and refuse every other byte change',()=>{
  const repository = fileURLToPath(new URL('../../../../', import.meta.url));
  const manifest = 'js/package.json';
  const lockfile = 'js/package-lock.json';
  const readRelease = commit => Object.fromEntries([manifest, lockfile].map(file =>
    [file, Buffer.from(git(repository, ['show', `${commit}:${file}`]))]));
  const verify = files => verifySharedJavaScriptDependencies(repository, {readWorking: (_directory, file) => files[file]});
  const released = readRelease('8fd7c884ecf8467fd85b6fd8b7db465b0e9b0a18');
  const majorRelease = readRelease('9fa94f32437f0d5145fca59e63e7eed1f377f9f5');
  const minorRelease = readRelease('8e7d40e39c95ff4f2cbb6be1f9e35f723040a648');
  const patchRelease = readRelease('9d340618d74c935c9ae4af817fac147b85fdf1e9');
  const secondMinorRelease = readRelease('4080b367e949eacb56de967c2902219cff28abbc');
  const thirdMinorRelease = readRelease('9d6f3bbfc4f967508350acb79cbac5e4b260bfbf');
  const thirdMinorPatchRelease = readRelease('a742c9ad3ccd71a11127d059a84ef33fdcd681aa');
  verify(readRelease(overlayPolicy.baseCommit));
  verify(released);
  verify(majorRelease);
  verify(minorRelease);
  verify(patchRelease);
  verify(secondMinorRelease);
  verify(thirdMinorRelease);
  verify(thirdMinorPatchRelease);
  verifySharedJavaScriptDependencies(repository);
  const previous = readRelease('0af35a22498fa1943ed5de5cacfa7c8bd01cc241');
  const releaseFiles = (version, files) => Object.fromEntries([manifest, lockfile].map(file => {
    const document = JSON.parse(files?.[file] ?? readFileSync(join(repository, file)));
    document.version = version;
    if (file === lockfile) document.packages[''].version = version;
    return [file, Buffer.from(JSON.stringify(document, null, 2) + '\n')];
  }));
  for (const [version, files] of [
    ['3.3.0', previous], ['3.4.0', previous], ['3.5.0', previous], ['3.5.0'], ['3.5.1'],
  ]) {
    const nextRelease = releaseFiles(version, files);
    verify(nextRelease);
    const previousManifest = JSON.parse(nextRelease[manifest]);
    previousManifest.dependencies['links-notation'] = '^0.35.0';
    assert.throws(() => verify({...nextRelease, [manifest]: Buffer.from(JSON.stringify(previousManifest, null, 2) + '\n')}),
      /uncovered JavaScript package version/u);
    for (const file of [manifest, lockfile]) {
      const altered = Buffer.concat([nextRelease[file], Buffer.from('\n')]);
      assert.throws(() => verify({...nextRelease, [file]: altered}), /uncovered JavaScript package version/u);
    }
  }
  assert.throws(() => verify(releaseFiles('3.5.1', previous)), /uncovered JavaScript package version/u);
  for (const version of ['3.3.1', '3.4.0', '3.4.1', '3.5.2']) {
    assert.throws(() => verify(releaseFiles(version)), /uncovered JavaScript package version/u);
  }

  const edit = (file, mutate) => {
    const document = JSON.parse(released[file]);
    mutate(document);
    return {...released, [file]: Buffer.from(`${JSON.stringify(document, null, 2)}\n`)};
  };
  const patchManifest = edit(manifest, document => {document.version = '1.1.1';});
  const patchLockfile = edit(lockfile, document => {
    document.version = '1.1.1';
    document.packages[''].version = '1.1.1';
  });
  verify({...patchManifest, [lockfile]: patchLockfile[lockfile]});
  for (const version of ['2.0.0', '2.0.1', '2.1.0', '2.1.1', '2.1.2', '2.2.0', '2.2.1', '2.3.0', '2.3.1', '2.3.2', '2.3.3', '2.4.0', '2.4.1', '1.1.1-rc.0', '1.1.1\n']) {
    assert.throws(() => verify(edit(manifest, document => {document.version = version;})), /uncovered JavaScript package version/u);
  }
  for (const release of [majorRelease, minorRelease, patchRelease, secondMinorRelease, thirdMinorRelease, thirdMinorPatchRelease]) {
    for (const file of [manifest, lockfile]) {
      const altered = Buffer.concat([release[file], Buffer.from('\n')]);
      assert.throws(() => verify({...release, [file]: altered}), /uncovered JavaScript package version/u);
    }
  }
  const morphologyRelease = readRelease('bf0b8463ce1140aafd26ada3962afd6bd2df6861');
  verify(morphologyRelease);
  for (const file of [manifest, lockfile]) {
    const altered = Buffer.concat([morphologyRelease[file], Buffer.from('\n')]);
    assert.throws(() => verify({...morphologyRelease, [file]: altered}), /uncovered JavaScript package version/u);
  }
  const grammarDocumentRelease = readRelease('1510a75117a7ae634a431a72387ed21718bb7c4d');
  verify(grammarDocumentRelease);
  for (const file of [manifest, lockfile]) {
    const altered = Buffer.concat([grammarDocumentRelease[file], Buffer.from('\n')]);
    assert.throws(() => verify({...grammarDocumentRelease, [file]: altered}), /uncovered JavaScript package version/u);
  }
  const rawStringRelease = readRelease('7418695905780dfc28bd4cf29c17a0e8ea4fad82');
  verify(rawStringRelease);
  for (const file of [manifest, lockfile]) {
    const altered = Buffer.concat([rawStringRelease[file], Buffer.from('\n')]);
    assert.throws(() => verify({...rawStringRelease, [file]: altered}), /uncovered JavaScript package version/u);
  }
  const visibleTextRelease = readRelease('a35ef2b87bc3e9b0315337130113948b18f2f359');
  verify(visibleTextRelease);
  for (const file of [manifest, lockfile]) {
    const altered = Buffer.concat([visibleTextRelease[file], Buffer.from('\n')]);
    assert.throws(() => verify({...visibleTextRelease, [file]: altered}), /uncovered JavaScript package version/u);
  }
  for (const revision of ['dc466d06462e4b22031048e551e15f7f26bef57f', '4bc2fae7e3cf4328a3c249d987cb291c0395aff4', '7166153c1306cec3b3e5ec087fe9204f3653ed15']) {
    const pair = readRelease(revision);
    verify(pair);
    for (const file of [manifest, lockfile]) {
      const altered = Buffer.concat([pair[file], Buffer.from('\n')]);
      assert.throws(() => verify({...pair, [file]: altered}), /uncovered JavaScript package version/u);
    }
  }
  const checkoutManifest = JSON.parse(thirdMinorPatchRelease[manifest]);
  checkoutManifest.scripts = {'provision:grammars':'node scripts/provision-runtime-grammars.mjs', ...checkoutManifest.scripts};
  const checkoutLock = JSON.parse(thirdMinorPatchRelease[lockfile]);
  const verifyCheckout = () => verify({
    [manifest]: Buffer.from(`${JSON.stringify(checkoutManifest, null, 2)}\n`),
    [lockfile]: Buffer.from(`${JSON.stringify(checkoutLock, null, 2)}\n`),
  });
  verifyCheckout();
  checkoutManifest.version = checkoutLock.version = checkoutLock.packages[''].version = '2.3.2';
  verifyCheckout();
  checkoutManifest.version = checkoutLock.version = checkoutLock.packages[''].version = '2.4.0';
  verifyCheckout();
  checkoutManifest.scripts['provision:grammars'] = 'node scripts/another-script.mjs';
  assert.throws(verifyCheckout, /uncovered JavaScript package version/u);
  assert.throws(() => verify(edit(manifest, document => {document.dependencies['links-notation'] = '0.23.0';})), /frozen input/u);
  assert.throws(() => verify(edit(lockfile, document => {document.packages['node_modules/links-notation'].version = '0.23.0';})), /frozen input/u);
  assert.throws(() => verify(edit(lockfile, document => {document.packages[''].version = '1.0.0';})), /frozen input/u);
  assert.throws(() => verify({...released, [lockfile]: Buffer.concat([released[lockfile], Buffer.from('\n')])}), /frozen input/u);
});

test('publication edits retain the complete original and refuse a changed original interval',()=>{
  const original='before\nreviewed source\nafter\n',published='before\nportable reviewed source\nafter\n';
  const edit=publicationEdit(original,published);
  assert.equal(replayPublication(original,edit),published);
  assert.throws(()=>replayPublication(original,{...edit,removed:'unrelated'}),/exact publication source interval/u);
  assert.throws(()=>replayPublication(original,{...edit,end:original.length+1}));
  assert.equal(replayPublication(original,publicationEdit(original,original)),original);
});

test('output overflow retains the bounded prefix and reports a failed process contract',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'meta-language-b95-output-contract-'));
  const fake=()=>{
    const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
    queueMicrotask(()=>{child.stderr.emit('data',Buffer.alloc(overlayPolicy.maximumOutputBytes+1,120));child.emit('close',0,null);});
    return child;
  };
  const result=await runBounded('contract-command',[],{cwd:directory,environment:{},timeout:1000,logs:directory,label:'overflow',spawnProcess:fake});
  assert.equal(result.result.error,'stderr output limit');
  assert.equal(result.result.stderrBytes,overlayPolicy.maximumOutputBytes+1);
  assert.equal(result.stderr.length,overlayPolicy.maximumOutputBytes);
  assert.equal(result.result.streams.stderr.truncated,true);
  assert.equal(result.result.processMode,'injected process contract');
});

test('an alternate probe directory cannot substitute an unqualified oracle or native source',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'meta-language-b95-probe-source-contract-'));
  const files=['oracle.mjs','native-outcome-probe.rs'];
  for(const file of files)copyFileSync(new URL('../probe/'+file,import.meta.url),join(directory,file));
  for(const file of files) {
    const path=join(directory,file),bytes=readFileSync(path);
    writeFileSync(path,Buffer.concat([bytes,Buffer.from('\n')]));
    await assert.rejects(()=>createOverlayPlan({probeDirectory:directory}),/selected actual probe source/u);
    writeFileSync(path,bytes);
  }
});
