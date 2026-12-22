import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readProjectData } from '../../../../js/scripts/project-data.mjs';
import { verifyGitArtifactCertificate } from '../../../../js/scripts/git-object-certificate.mjs';
import { readRustSourceItems } from '../../../../js/scripts/generate-private-output-test-model.mjs';
import { outcomeWirePolicy } from '../wire/wire-policy.mjs';

export const nativeCodecPath = 'rust/src/structured_data_links.rs';
export const javascriptCodecPath = 'js/src/structured-data-encode.js';
const revision = '4080b367e949eacb56de967c2902219cff28abbc';
const predecessors = new URL('./structured-scalar-source-predecessors.lino', import.meta.url);
const qualified = new Map([
  [nativeCodecPath, { bytes: 35433, sha256: '189faebb33ee19d077b16f2db9c2f0bfd5213bf620b2ace9afd30bf900402a98' }],
  [javascriptCodecPath, { bytes: 6050, sha256: '343b845e705e73290ac5575026ea780785ed9db20c03cf6254e7ead99d5400e9' }],
]);
const pin = source => ({ bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex') });
let sources;
let nativeProof;

export function readStructuredScalarPredecessor(file) {
  if (!sources) {
    const records = readProjectData(predecessors);
    assert.deepEqual(records.map(row => row.certificate.path), [...qualified.keys()]);
    for (const { source, certificate } of records) {
      verifyGitArtifactCertificate(certificate, Buffer.from(source), { revision, path: certificate.path });
    }
    sources = new Map(records.map(row => [row.certificate.path, row.source]));
  }
  assert.ok(sources.has(file), 'registered structured scalar codec');
  return sources.get(file);
}

export function restoreStructuredScalarSource(file, source) {
  const predecessor = readStructuredScalarPredecessor(file);
  if (source !== predecessor) assert.deepEqual(pin(source), qualified.get(file), 'qualified structured scalar codec source');
  return predecessor;
}

function nativeNumericOwners(source) {
  const parsed = readRustSourceItems(Buffer.from(source));
  return ['from_json', 'write_number', 'read_number'].map(name => {
    const functions = parsed.items.filter(item => item.kind === 'function_item' && item.name === name);
    assert.equal(functions.length, 1, 'unique native codec function ' + name);
    const { node } = functions[0];
    return { name, source: parsed.text(node), span: { start: node.start, end: node.end } };
  });
}

/** Have the original transport consume its exact codec and record which bytes are active. */
export function finalizeStructuredScalarSourceView(predecessorView, currentSource) {
  const predecessorSource = restoreStructuredScalarSource(nativeCodecPath, currentSource);
  const predecessor = pin(predecessorSource);
  assert.equal(predecessor.sha256, outcomeWirePolicy.pins[nativeCodecPath]);
  assert.notEqual(currentSource, predecessorSource);
  if (!nativeProof) {
    const before = nativeNumericOwners(predecessorSource);
    const after = nativeNumericOwners(currentSource);
    assert.deepEqual(after.map(row => row.source), before.map(row => row.source), 'the original numeric conversion owners stay byte-exact');
    nativeProof = { predecessor: before, current: after };
  }
  const currentPins = structuredClone(predecessorView.currentPins);
  const row = currentPins.find(item => item.file === nativeCodecPath);
  assert.deepEqual(row, { file: nativeCodecPath, ...predecessor });
  Object.assign(row, pin(currentSource));
  return {
    schemaVersion: 4, profile: 'structured scalar codec source succession 1',
    historicalPins: structuredClone(predecessorView.historicalPins), currentPins,
    predecessorView: structuredClone(predecessorView),
    structuredScalarSuccessor: {
      file: nativeCodecPath, predecessorSource, currentSource,
      revision, numericOwners: structuredClone(nativeProof),
    },
    boundary: 'Whole-source and numeric conversion provenance only. Native observations require execution.',
  };
}
