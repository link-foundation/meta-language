// Exact source views for the current CI repair; current execution stays separate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readBootstrapStructuredDataLino} from '../../scripts/lib/structured-data-bootstrap.mjs';
import {verifyGitArtifactCertificate} from './git-object-certificate.mjs';
import {restoreCurrentNativeHostSource} from './current-native-host-source-history.mjs';
import {restoreDependencyWorkflowSource} from './dependency-workflow-source-history.mjs';
import {restoreAutomatedTranslationPauseSource} from './automated-translation-pause-source-history.mjs';
const root=new URL('../../',import.meta.url);
const file='parity/self-translation/ci-39422441941-repair-source-history.lino';
const archiveSha256='5b50046591ff194808c3d151e3a41df7de1c677230995f3e7356e498a7f161c6';
const revision='90636f9fb52b1b9095defbac041c8089608b8576';
const pin=value=>({bytes:Buffer.byteLength(value),sha256:createHash('sha256').update(value).digest('hex')});
let history;

/** Unknown bytes remain visible to the original historical validator. Only a
 * complete independently pinned current source gets an original source view. */
export function restoreCurrentCiRepairSource(source,path) {
  assert.equal(typeof source,'string');assert.equal(typeof path,'string');
  source=restoreDependencyWorkflowSource(source,path);
  if(path!=='js/tests/test-groups.test.js')source=restoreAutomatedTranslationPauseSource(source,path);
  source=restoreCurrentNativeHostSource(source,path);
  source=restoreBooleanValueGuardHistory(source,path);
  source=restoreRawPlanningWorkflowHistory(source,path);
  source=restoreGrammarContextMetadataHistory(source,path);
  if(!history){const bytes=readFileSync(new URL(file,root));assert.equal(pin(bytes).sha256,archiveSha256);history=readBootstrapStructuredDataLino(bytes.toString('utf8'));assert.equal(history.revision,revision);}
  const row=history.sources.find(row=>row.file===path);if(!row)return source;
  if(path==='experiments/grammar-outcome-network/native-transport/diagnostic-order/generate.mjs') {
    const releaseProfileSuffix={
      '75b1d18c44bc758702e38a9d3f926f75d9872bf4ec6004bf4dae8bfe6332420e':27347,
      '6f2fc890ef0c3ccd036c4c6efc5c48adb18a12647de6c6b16dca9343898290bb':27604,
      '7afccc93141faa29ec81454e00f9461629ea5ccf8f3b4bd68d2826ab8ff0dce8':27831,
      '01898a8d3201cbed028cd28c7526ad71dbe4559da3c45d03fc58b372f55612d1':28354,
      'c23bc75c0d15ef169a23461c6b12adc0975b06cddc967b83dd9a16ab5b6b70bd':29106,
      'e459b64523de34bce703ecfe3c8c413a9d9650239a8aaa470da99a92de6a8d78':29482,
      '68aed3984d4a533f34091d71836a17761081eaa317067408c1647e241c579315':29858,
      '9120669b45f3b3cd26e344e72f63588b4ff7cfa5b53f9c44e88de2284cd7ac21':30234,
      '396274f245343dec96d6ce4448f578ea2baa277d7c1e7522fe025d9c338456e7':30610,
      '43b5ac890fa166ce66eec2368f725cba05655ec208be725fd00650ac8e71a50f':30986,
      '0d621df21e0fea1f3f7bf0a03a18836b483cf2d94032462fdacb96bb8a8fe8e7':31362,
      '17a15c7c74f9ee73a9be0dffeee87f535c979d43900f8f4a2834ba5567f68a4d':31362,
      '2543a845d4935ac0688e8937c5d75e9a8454ea729cc0094adf9e8c7ec1194cdd':31738,
      '0ac89659797ab74594f7e5480132dc7b644773ad55608c462226f4563585e78c':32114,
    }[pin(source).sha256];
    if(releaseProfileSuffix!==undefined) {
      const bytes=Buffer.from(source);
      source=Buffer.concat([bytes.subarray(0,26177),
        Buffer.from("return {schemaVersion:1,profile:'actual JavaScript selection diagnostic order 1',sources,cases,\n"
          +'    dependencyProfile:captureDiagnosticDependencyProfile(root'),
        bytes.subarray(releaseProfileSuffix)]).toString('utf8');
      assert.deepEqual(pin(source),row.current,'complete diagnostic generator before the release profile');
    }
  }
  const actual=pin(source);
  if(actual.sha256!==row.current.sha256)return source;
  assert.deepEqual(actual,row.current);
  const bytes=Buffer.from(source),edit=row.edit;
  assert.equal(edit.offsetUnit,'UTF-8 bytes');
  assert.ok(Number.isSafeInteger(edit.start)&&Number.isSafeInteger(edit.end)&&edit.start>=0&&edit.end>=edit.start&&edit.end<=bytes.length);
  assert.equal(bytes.subarray(edit.start,edit.end).toString('utf8'),edit.inserted);
  const original=Buffer.concat([bytes.subarray(0,edit.start),Buffer.from(edit.removed),bytes.subarray(edit.end)]);
  assert.deepEqual(pin(original),{bytes:row.bytes,sha256:row.sha256});assert.equal(original.toString('utf8'),row.sourceText);
  verifyGitArtifactCertificate(row.certificate,original,{revision,path});
  return row.sourceText;
}

import {restoreGrammarContextMetadataHistory} from './grammar-context-metadata-history.mjs';
import {restoreRawPlanningWorkflowHistory} from './raw-planning-workflow-history.mjs';
import {restoreBooleanValueGuardHistory} from './boolean-value-source-history.mjs';
