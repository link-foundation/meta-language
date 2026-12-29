import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { readBootstrapStructuredDataLino } from '../../scripts/lib/structured-data-bootstrap.mjs';
import { verifyGitArtifactCertificate } from './git-object-certificate.mjs';

export const ciIntegrationHistoryPath = 'parity/self-translation/ci-integration-source-history.lino';
export const ciIntegrationParents = Object.freeze({
  naming: 'ec9f4efb0e9ef936114e09823981352f6db13700',
  grammarSearch: 'b7b4dd4f2b79ea20a720cc17e04ff73530145f5b',
  dependencies: 'a74478502d3d068c11b474fd7f0917f2103d80d9',
  translationPause: 'dc466d06462e4b22031048e551e15f7f26bef57f',
});
export const mainNamingSources = Object.freeze([
  'js/scripts/generate-translation-stage-refresh-receipt.mjs',
  'js/scripts/generate-grammar-attribute-order-fixtures.mjs',
  'js/tests/grammar-attribute-order.test.js',
  'js/tests/dependency-inventory.test.js',
  'js/scripts/external-grammar-cache.mjs',
  'js/tests/external-grammar-cache.test.js',
  'experiments/original-link-complete-table-projection/raw-emission-producer-applicability.mjs',
  'js/tests/issue-195-evidence-tooling-partitions.test.js',
  'js/scripts/generate-tooling-frozen-source-history.mjs',
  'js/tests/issue-195-evidence-tooling-frozen-sources.test.js',
  'experiments/original-link-complete-table-projection/raw-consuming-emission.test.mjs',
  'experiments/original-link-complete-table-projection/raw-consuming-emission.mjs',
  'js/scripts/raw-consuming-snapshot-source-profile.mjs',
  'js/scripts/generate-own-codebase-baseline-naming-history.mjs',
  'js/scripts/current-ci-repair-source-history.mjs',
  'scripts/ci-rocq-toolchain-cache.mjs',
  'js/tests/ci-rocq-toolchain-cache.test.js',
  'js/tests/translation-frontend-rules.test.js',
  'experiments/binary-metadata-buffer/native-observations.mjs',
  'experiments/grammar-outcome-network/native-transport/inverse/generate-publication-runner.mjs',
  'js/tests/translation-native-number-retention.test.js',
  // Preserve each pre-1.101 definition alongside the current source inventory.
  'rust/src/shared_numeric_function_rules.rs',
  'rust/src/translation/ascii_text_predicate_rules/part_1.rs',
  'rust/src/translation/emit_javascript.rs',
  'rust/src/translation/frontend_rules.rs',
  'rust/src/translation/grammar_selection_mapping_rules/part_1.rs',
  'rust/src/translation/grammar_selection_mapping_rules/part_2.rs',
  'rust/src/translation/guarded_private_array_write_rules/part_1.rs',
  'rust/src/translation/guarded_private_array_write_rules/part_2.rs',
  'rust/src/translation/guarded_private_array_write_rules/part_3.rs',
  'rust/src/translation/link_network_binary_buffer_rules/part_1.rs',
  'rust/src/translation/rust_character_rules/part_1.rs',
  'rust/src/translation/rust_character_rules/part_2.rs',
  'rust/src/translation/typed_program_link_rules.rs',
]);
// These existing inventories identify complete source definitions changed by the merge.
export const ciIntegrationNamingSources = Object.freeze({
  'js/scripts/current-native-host-source-history.mjs': 'B70 physical field source view names',
  'js/scripts/formal-ai-partition-bundles.mjs': 'B70 physical field source view names',
  'js/scripts/formal-ai-workload-partitions.mjs': 'B70 physical field source view names',
  'js/scripts/generate-ascii-text-predicate-host-history.mjs': 'B70 physical field source view names',
  'js/scripts/generate-ascii-text-predicate-hosts.mjs': 'B70 physical field source view names',
  'js/scripts/generate-boolean-value-source-history.mjs': 'B70 physical field source view names',
  'js/scripts/generate-javascript-mutable-array-bindings.mjs': 'B70 physical field source view names',
  'js/scripts/generate-modern-javascript-array-parity-fixtures.mjs': 'B70 physical field source view names',
  'js/scripts/generate-program-string-host-registration-history.mjs': 'B70 physical field source view names',
  'rust/tests/unit/grammar_included_range_archive.rs': 'B69 included range archive names',
  'rust/tests/unit/grammar_recursive_selection.rs': 'B63 actual source names',
  'rust/tests/unit/self_translation_scope.rs': 'B70 physical field source view names',
  'rust/tests/unit/shared_numeric_function_links.rs': 'B70 physical field source view names',
  'rust/tests/unit/translation_arrays.rs': 'B70 physical field source view names',
  'rust/tests/unit/translation_ascii_text_predicates.rs': 'B70 physical field source view names',
  'rust/tests/unit/translation_javascript_array_bindings.rs': 'B70 physical field source view names',
  'rust/tests/unit/translation_owned_array_append.rs': 'B70 physical field source view names',
  'rust/tests/unit/typescript_erasure.rs': 'B70 physical field source view names',
});
const root = new URL('../../', import.meta.url);
const archiveDigest = '9643ad97da763d12e005c6b923135aedfce209be7e9cce1e9b02b9d62f641d1c';
const digest = source => createHash('sha256').update(source).digest('hex');
let archive;

/** Authenticate a complete input before exposing either review's source view. */
export function restoreCiIntegrationSource(source, file, parent) {
  if (file === 'js/src/index.d.ts' && digest(source) === '834abe5cff6ab7019562e8f4992e9f75579eb3132a84b89f60da514052522092') {
    source = source.slice(0, source.indexOf('\n/** A JSON Schema 2020-12'));
    assert.equal(digest(source), 'a7ddff77fa7200c9d9ecd825ee90af4978ec1f0d84b505be54c7a62cf864d050');
  }
  if (!archive) {
    const bytes = readFileSync(new URL(ciIntegrationHistoryPath, root));
    assert.equal(digest(bytes), archiveDigest);
    const history = readBootstrapStructuredDataLino(bytes.toString('utf8'));
    assert.deepEqual(history.parents, ciIntegrationParents);
    archive = {
      ...history,
      sources: new Map(history.sources.map(row => [`${row.parent}:${row.current}`, row])),
      verified: new Map(),
    };
    assert.equal(archive.sources.size, history.sources.length);
  }
  const key = `${parent}:${digest(source)}`;
  const row = archive.sources.get(key);
  if (!row || (row.file !== file && !(file.startsWith('.github/workflows/') && row.file.startsWith('.github/workflows/')))) {
    return source;
  }
  if (!archive.verified.has(key)) {
    assert.equal(row.bytes, Buffer.byteLength(source));
    const revision = ciIntegrationParents[parent];
    const certificate = {
      ...row.certificate,
      commitText: archive.commits[revision],
      trees: row.certificate.trees.map(id => archive.trees[id]),
    };
    const original = verifyGitArtifactCertificate(certificate, Buffer.from(row.original), { revision, path: row.file });
    archive.verified.set(key, original.toString('utf8'));
  }
  return archive.verified.get(key);
}
