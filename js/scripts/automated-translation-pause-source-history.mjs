import { restoreCiIntegrationSource } from './ci-integration-source-history.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { readBootstrapStructuredDataLino } from '../../scripts/lib/structured-data-bootstrap.mjs';
import { verifyGitArtifactCertificate } from './git-object-certificate.mjs';

// Native CI repairs changed full-source naming witnesses on these paths.
export const nativeRepairNamingSources = Object.freeze([
  'experiments/binary-metadata-buffer/native-observations.mjs',
  'js/scripts/ascii-text-predicate-host-history.mjs',
  'js/scripts/declaration-dependency-native-interface.mjs',
  'js/scripts/generate-ascii-text-predicate-host-history.mjs',
  'js/scripts/generate-ascii-text-predicate-hosts.mjs',
  'js/scripts/generate-boolean-declaration-value-hosts.mjs',
  'js/scripts/generate-boolean-value-source-history.mjs',
  'js/scripts/generate-javascript-mutable-array-bindings.mjs',
  'js/scripts/generate-scoped-iteration-native-host-source-history.mjs',
  'js/scripts/record-rule-library.mjs',
  'js/scripts/scoped-iteration-native-host-source-history.mjs',
  'js/tests/translation-ascii-text-predicate-hosts.test.js',
  'js/tests/translation-required-field-native-host-succession.test.js',
  'js/tests/translation-scoped-iteration-native-source-history.test.js',
  'rust/src/formal_concept_definition.rs',
  'rust/src/self_translation/binding/deferred_scope.rs',
  'rust/src/self_translation/binding/dependency_rules.rs',
  'rust/src/self_translation/binding/owned_recursive_emission.rs',
  'rust/src/self_translation/binding/recursive_groups.rs',
  'rust/src/self_translation/scope.rs',
  'rust/src/shared_numeric_function_model.rs',
  'rust/src/translation/ascii_text_predicate_rules/part_2.rs',
  'rust/src/translation/declaration_dependency_rules/part_2.rs',
  'rust/src/translation/declaration_dependency_rules/part_3.rs',
  'rust/src/translation/declaration_dependency_rules/part_4.rs',
  'rust/src/translation/declaration_dependency_rules/part_5.rs',
  'rust/src/translation/emit_javascript/expressions.rs',
  'rust/src/translation/emit_rust/declarations.rs',
  'rust/src/translation/emit_rust/expressions.rs',
  'rust/src/translation/external_emission_rules/part_1.rs',
  'rust/src/translation/grammar_lexer_rules/part_4.rs',
  'rust/src/translation/javascript/declarations.rs',
  'rust/src/translation/javascript/infer/arrays.rs',
  'rust/src/translation/javascript_record_parameter_rules/part_3.rs',
  'rust/src/translation/reference_identity_rules/part_1.rs',
  'rust/src/translation/rust/expressions.rs',
  'rust/src/translation/rust_literal_match_rules/part_1.rs',
  'rust/src/typed_program_links/checked.rs',
  'rust/tests/unit/grammar_included_range_archive.rs',
  'rust/tests/unit/grammar_recursive_selection.rs',
  'rust/tests/unit/self_translation_recursive_declaration_groups.rs',
  'rust/tests/unit/self_translation_scope.rs',
  'rust/tests/unit/translation_arrays.rs',
  'rust/tests/unit/translation_javascript_record_parameters.rs',
  'rust/tests/unit/translation_owned_array_append.rs',
  'rust/tests/unit/translation_surface_reference_analysis.rs',
  'rust/tests/unit/typescript_erasure.rs',
  'js/tests/support/platform-test-deadline-history.js',
  'rust/tests/unit/ci-cd/workflow_release.rs',
  'js/scripts/dependency-inventory-append-history.mjs',
  'js/scripts/generate-dependency-inventory-order-history.mjs',
  'js/tests/issue-195-evidence-dependency-appends.test.js',
  'js/scripts/dependency-inventory.mjs',
]);

// Historical host generators must preserve the exact files captured before lint-only edits.
export const nativeLintCaptureSources = Object.freeze([
  'rust/tests/unit/shared_numeric_function_links.rs',
  'rust/tests/unit/translation_ascii_text_predicates.rs',
  'rust/tests/unit/translation_javascript_array_bindings.rs',
]);

export const nativePlatformPausePredecessor = '7853a7351adf37d1ccc8f73479abf3d1960623bc';

const archive = new URL('../../parity/self-translation/automated-translation-pause-source-history.lino', import.meta.url);
const archiveDigest = 'e733270109f2b15b511d9670955ebb20c6c885393dab1bd886de525a141499b8';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
// These exact source variants retain the same certified source views.
const certifiedSourceVersions = new Map([
  ['js/scripts/current-ci-repair-source-history.mjs', [
    '08e6e0a5dac7145be28ad50cd2567040f0f4f3bc1c047d94ef731faceecb776f',
    'cb7ff05ed9a11831b69b0fd232a974266dded8eac53dffa307ed335baeddca44',
    '20d55159c1a02a0a95b5d2f9961cb69b35eec3170c400489f6041270f31266e6',
    '30fe30750c88bcf5216426b5adf9a975d1e551b908bcbbadb108006b01bcbe1a',
    '227b1bdcc7a05871e6bfc18ab53667374c536f570058a95df49139feeca82748',
    'fbde3f9342c1c81bc60c4498ccad6f84bdd2f85a7ad4735cf37a9c8e2039fe39',
    '6875acf51bc0eefaee3221088e8db1819058fdab8274ea0dfd9c3d0e70d41dd8',
    '994f2dc23b62c7859d60528e6c7db3707e08b55395a4cb3bbf63b17202ee6dc4',
    '83dda02d77c794bf3595eeba8e829d7671481f00f6c6b9b05b993483bf9740fc',
  ]],
  ['.github/workflows/ci.yml', [
    '4bfb687df512b7f3e169c97706ea9344dee317694619e058d2dbe80ac991ce54',
    '359ce648bdfd29be2bdedf0cae69e6cdc48c9c63cffa08c2e94ecdb314668695',
    'ae22035fd12a586e7ba3608a26d6027452a82d7a795fa6930878019208892bf3',
    '65637a02250b4abebdf8eaf90593209be80d9c36ddbc53210ee7ac1a65e958af',
  ]],
  ['js/scripts/own-codebase-baseline-naming-history.mjs', [
    'f089808f51973527899dcd87fb067ae5ab8e429872a7d1d98375703bcb6b5580',
    '24c8a023126e27a6bca8ec1faf31d7284431c87cc69664701e8567eda17f832e',
    '5cf2e48c25d41940f3acaeef7d8f9f98436d0bc7f0306cd87949cc624a9c03bc',
  ]],
  ['js/scripts/generate-modern-javascript-array-parity-fixtures.mjs', [
    '5f2dd9df1ef1bafd20d643806c68b4e5c236ca7db4f898b7ef4f58cc4bd89ced',
    '957614748849e3618839b8c0de537ee3ed660897472a98b50a26f0f9761bc6b7',
    'c6c11e41cfe6e220ad8955cab363229257463c952f348e88755dd45f4de82d65',
    '3d8cb6291ba180bfcb5f378c6ed3c35094495bfe99722cacbdf1d686478234d1',
  ]],
  ['js/scripts/test-groups.mjs', [
    '31eb5379bb88c05581d453b4ac9ef15177973cce8858f5c9458274a75516c5f7',
    'd995510ca10ffabd8be756085e620113e0790b8ecf22277399ecdd6a6a9806a6',
    'ff67062aa9fc400163049daa0dbfc88f0ddbdd0ca2f497de173712e8de8d697e',
  ]],
  ['js/scripts/dependency-inventory-append-history.mjs', [
    'f8346364aa21ab7b1621db9edc3e7bc26916a0de63ce7c82cfcfbee6c5c1fe4d',
    '9fded149dcfa533b764eb6436f031ca7748d27c6d1948d03ccea80e4b17dea92',
    '52f75d4670f8aecb3f2a18948bd4610a475df8dab74ef36f5192238ebc8c186e',
  ]],
  ['js/tests/issue-195-evidence-dependency-appends.test.js', [
    '3cce77528ab8c501c8e973ab1e562a0ca1d3f6b0ce5693149d886ef0b9b0c56c',
    '53b9c9013722d9a08c61697ea2ab7c1e992cafc74d51a47ac90f1206e2be056b',
  ]],
  ['js/scripts/tooling-frozen-source-history.mjs', [
    '236f80d90e3c247a84bac474256cb7ce8f5488a8aeb95f1eb1951dc3742d5c8a',
    '991e59a4abbbd8a658f527357ec4457e4361bc99cc8dd8f00e946ea0205abc52',
    'b7ed04a225f27288357d7a2b93f17516eb2bad98f59624540037b910756c3264',
  ]],
  ['js/tests/issue-195-naming.test.js', [
    'd4ef8b3a3cd9179a9c27c21f4fd2b405a6ec8b6c53bcd587b3271cb5dcb27cda',
    '0c0503b13183e554bc0570e2f0d383213da07016ba603151d884b36b49c991cd',
    '0858dbefc23a475c65eb1c16a444a0ba4220cb1ae9097359e9119ee759b4d428',
    '1886208f158511bbfd81db6137c1997bdc2154fa698a72113232f672246dc1a0',
  ]],
  ['js/tests/support/modern-javascript-array-parity.js', [
    '805a0a09c2deb3cf091692b4112cd8561e98a56ae31c850aedd5546a1a0156e8',
    'fd5cfc18a81daeaf858fca0a9f7545bf6da31a31f88c0f37e4c8ea6bc153bfe3',
    '9ddc330492e878555f25ed1ec3d6f2c6663db2cba83f4925edb468606a0308c9',
    '7a03f83a828edecb05f0bd77f25c6c9c9654864e2ddf50ecb1052eeeca7144cf',
    'bddf6c7aa98738f5fd301e9c9f53a2c82be978c8f77d71cc291482106c431d9f',
    'c44466e36db080d451aaa36063d7b2d24105d3689ae9ba5d2cf734049ae29271',
    '132b4a9489d0e37e695c542dd05c285802eac0d578741ade18f7bca2c9e94239',
    '071518080c65114d4ef07404d177f2fa4079a7d636f9475d581816e902d9078f',
    'b33c456d8d356356f3ad9d0030d697ec43aa531bdb5c3aac214e95f36b93c4f6',
    '0cf067a2da71ac409d0e1ec7ad75a7cb22adb4e4a81532f28c7e8c04d7d181fe',
    '6150089dbbc8b5227ea4521bc37f8df0670165e06ed8d5b086a0d1d2390dfb52',
    '5bf426dd8cc219b48a38cd86d0e734d4ce9cceb95fb7b1c50eb3c8f90f2d6f6d',
    '134c35f8d0dcf154d6735d3fa943cacbbdcd04bc6f32cf17326a1dd44883e38a',
    'bf5e486bf12db4729a5691cc44d9eea6664506b98601ea6a3cf84c12635f5c7c',
  ]],
  ['parity/fixtures/grammar-selection-diagnostic-order.lino', [
    '88f63f235958da792e4be01fd583c73fdcb372e2f22cd183958f4d3a2d25d38a',
    '786030d4bfc91257536a300c6aeac59f21b120d927b0685b363fe11c7a9afe79',
    '819bf2640c4858a11791623a929c097d17e1abb2afd9047375dc22eec9234cf2',
    'c8939d3a3fb26f0ab951899cd24ded6a2a25916efe052fafb113a1bc5fae5964',
    'b8d756eec494b598e94ed9aeedc6287386718b75933f429f8225570f021eeec0',
    '38d900a1da3c5dce13a7ac83758867d4163ed6e12711f1990bab92d5d316a651',
    '34a269a3c687ad2661fc0f37df762b383e824194ee50608c990af2d0d0eb9b0b',
    'f2b1565c86adeb09982556cc35e6752ef47d807ff2e20bd35e84461d7737d64f',
    '7befea7316dedaca95a2948a96c13823e1e79accb81557122b8e4849e849f067',
    '4532b40b7b36d3bc013a0ffc1dc8e3c33602dc313a2b1dff4ffcac7949ada3e0',
    'c52e95bdc9f65b4b02eed567dad29b95c769dfaf2a90cc37b315774748d9f20e',
    '51724decad245bc5cf0cd0bfe0505e205d365cfe4db4f5a3507b93baf78d3463',
    'd2445a02154ea1f5ed8c32c4d2bd6f77573dccfb61bf3eb84044f922009855ea',
    'a2b16141fbfd57bb2419d8117dea258d4440e54f14b17be3b101f02c7ade532c',
    'dd47c6dc13f216fef23a8b9030019875d81c28a0d337034621ee9a9fe00dff60',
    '74ec6f672dba7ff8782db911a82332d2262d69eafba0526f6939698a18720116',
    '0472828afda96380f78534901be8027d7cdec61f24a839e97ea0385523ee04b9',
    '319b070eb55834a07b60cd6b4314b4bb89d317c403958f9037e11cf3df82b886',
    'feda22e91553c527febb3e19e291c1a66afcc635ff2173e78c3ce96ac6af0f0e',
    '6853263d05fec231a3a3d90d3b5d0ecc73f1f1fadf5201744140e038cd68d76f',
  ]],
  ['rust/tests/unit/translation_arrays.rs', [
    'a26d9c1f298f37138b82a364b989bc2d502f0f968934f99001f640e95c5086f7',
    '7be073c8c4cfc6f0f2d3fbb5dbadb7415096c664287302e57c84373bb357b04c',
    '8590953cd77b208243ce30a88e7b4f77b4f048593b304083e84e4fa2b9a9cc57',
    'dd217e6fcc61535484ef6e7d46b66d2405de541a8b8da5840e9c4edeaaa9b0fe',
    '8958079afaedfddabdc8ee130fd5dad19810ea0f519cfdb7e0e2b2a65ccffc88',
    '0a03b3bdc71abfd4f583098ad218428eb4df2b1040225674b90f0c31ed7f9485',
    '2c58f04b92fc0a5fe4f2d02ed55d4a50b6170377db4cde0b6065f9fe2dbc8c20',
  ]],
  ['rust/tests/unit/translation_surface_reference_analysis.rs', [
    '536f0c3165e5cc676f89c6f6d1a78a77565bdf8f79daf51a5ce4a2a7f229aef5',
    'a7821e3902f632dd22123b88ddb8f5e9ac85c2ce7637db0a7bb4d60f183ed167',
    '92eb362f33d3600ac49958d3ac577628c91d4c4cb910286a32f195bca0b8972f',
    '8ff44aa06d97545bf87421fafed0b463c7129b6bdceab6be4c78b1cb6cf63e2b',
    '8861ead7abcf2c76a82a66f5390516b2191182353512cd3eb0e16628891ce3e5',
    '48cb4230da78ce0976a9ef6a7b93c3d8a1049adae52821cfc16bf40a8cd32c87',
  ]],
]);
let history;

export function restoreAutomatedTranslationPauseSource(source, file, revision) {
  source = restoreCiIntegrationSource(source, file, 'translationPause');
  if (revision === undefined) {
    const predecessor = restoreDocumentTextBatchSource(source, file);
    if (predecessor !== source) return predecessor;
  }
  const workflow = file.startsWith('.github/workflows/');
  if (!workflow && !nativeRepairNamingSources.includes(file) && !nativeLintCaptureSources.includes(file) &&
    !['js/scripts/current-ci-repair-source-history.mjs', 'js/scripts/rust-test-shards.mjs',
    'js/scripts/grammar-test-partition-history.mjs', 'js/scripts/generate-link-network-binary-rules.mjs', 'js/tests/cache-fresh-merge-dependencies.test.js',
    'js/scripts/own-codebase-baseline-naming-history.mjs', 'js/scripts/own-codebase-test-registration-history.mjs',
    'js/scripts/run-issue-195-consumer.mjs', 'js/scripts/test-groups.mjs',
    'js/scripts/scheduling-source-history.mjs', 'js/scripts/tooling-frozen-source-history.mjs',
    'js/scripts/formal-ai-partition-bundles.mjs', 'js/scripts/formal-ai-workload-partitions.mjs',
    'js/scripts/contributor-instruction-coverage.mjs', 'js/scripts/generate-contributor-instruction-coverage.mjs',
    'js/scripts/generate-raw-oracle-contract-partitions.mjs', 'js/scripts/raw-oracle-contract-partition-history.mjs',
    'js/scripts/issue-195-formal-ai-workloads.mjs', 'js/tests/grammar-embedded-region-rules.test.js',
    'js/tests/issue-195-evidence-contributor-instructions.test.js', 'js/tests/issue-195-evidence-formal-ai-partitions.test.js',
    'js/tests/issue-195-evidence-node-dependency.test.js', 'js/tests/issue-195-evidence-node-test-placement.test.js',
    'js/tests/issue-195-evidence-translation-partition-conservation.test.js',
    'js/tests/issue-195-formal-ai-partitions.test.js', 'js/tests/issue-195-naming.test.js', 'js/tests/link-network-binary.test.js',
    'js/tests/own-codebase-baseline-naming-history.test.js',
    'js/scripts/generate-modern-javascript-array-parity-fixtures.mjs',
    'js/tests/support/modern-javascript-array-parity.js',
    'js/tests/test-groups.test.js', 'rust/src/formal_concept_definition.rs', 'rust/src/shared_numeric_function_model.rs',
    'parity/fixtures/grammar-selection-diagnostic-order.lino', 'rust/src/translation/javascript/declarations.rs',
    'rust/tests/unit/translation_surface_reference_analysis.rs'].includes(file)) {
    return source;
  }
  if (!history) {
    const bytes = readFileSync(archive);
    assert.equal(digest(bytes), archiveDigest);
    history = readBootstrapStructuredDataLino(bytes.toString('utf8'));
  }
  // Some older workflow readers identify the owner by digest alone. A match
  // still has to authenticate the predecessor under its actual Git path.
  const current = digest(source);
  const versions = certifiedSourceVersions.get(file);
  const entry = history.sources.find((row) =>
    (row.current === current || (row.file === file && versions?.includes(current) && versions.includes(row.current))) &&
    (revision === undefined || row.predecessor === revision) &&
    (row.file === file || (workflow && row.file.startsWith('.github/workflows/'))));
  if (!entry) return source;
  const original = Buffer.from(entry.original, 'utf8');
  verifyGitArtifactCertificate({
    ...entry.certificate,
    commitText: history.commits[entry.predecessor],
    trees: entry.certificate.trees.map((id) => history.trees[id]),
  }, original, { revision: entry.predecessor, path: entry.file });
  return entry.original;
}

// Exact inverses preserve the complete inputs of the historical name checks.
function restoreDocumentTextBatchSource(source, file) {
  let predecessor;
  let expected;
  switch (file) {
    case 'js/scripts/grammar-context-metadata-history.mjs':
      if (digest(source) !== '567b30cba8fc427fd9c5f5b08eab9e6869745add59c98c14b5ef5b8f213dbe00') return source;
      predecessor = source.replace('0fe187a0143ce090ba6ea0e43ec61b15a3ae7f9d92f2c5aca0cd696986898d04',
        '1343197e224b4823babac5b8d59c79ba8143a252cf964d3d504b472ac44007bc');
      expected = 'e6415e34282f4053a51d69eed5ae4982030db4ceff95e58fa6edd6adb63b2b53';
      break;
    case 'experiments/grammar-context-source-metadata/generate.mjs':
      if (digest(source) !== '388cb8535a0e1b79cf6905860dc328c4441b059972b861cb336a6710eb24c30c') return source;
      predecessor = source.replace(/^    \/\/ Only the opening hash guard[^]*?inverse\.parserGrammarSha256=.*\n/mu, '');
      expected = '53ddd8e238252f969828eb8e080e0737529b5e9bd334c9638a4bf422403b907e';
      break;
    case 'js/src/index.d.ts': {
      if (digest(source) === 'd423befec4db3689a6fbf6ced448c2ccdef4b801f708601413df44bf8f5b0b52') {
        source = source.replace(
          'export function renderGrammarLinks(grammar: Grammar, options?: { flat?: boolean }): string;\nexport function renderFlatGrammarLinks(grammar: Grammar): string;',
          'export function renderGrammarLinks(grammar: Grammar): string;',
        );
        assert.equal(digest(source), '5cba9e9fda3ad7169848114319a645ed6f5b876be35b00f6f912e23ed429b198');
      }
      const preMorphologyPin = {
        '5fede639992e1fa59125554f03bfbd66b6feb8b1f1298211195f216abf39710a': 'e891609067d0c57ea6687e566e9f2a913d39f6ff3fd68ba62650161b2e8b49d3',
        '5cba9e9fda3ad7169848114319a645ed6f5b876be35b00f6f912e23ed429b198': '95914a688cf431a048a39c36c3d642c7e6bfd492e55605d43fb2d1534302260c',
      }[digest(source)];
      if (preMorphologyPin) {
        source = source.replace(/export interface MorphologyReading \{[\s\S]*?^export function agreeWithNumber\([^\n]*\n\n/mu, '');
        assert.equal(digest(source), preMorphologyPin);
      }
      if (digest(source) === 'e891609067d0c57ea6687e566e9f2a913d39f6ff3fd68ba62650161b2e8b49d3') {
        expected = '1f04f9f64c292fd4fa0d430340092d45868c877ed8f6d8007cced622a4ce7254';
      } else if (digest(source) === 'dbd9033f3c9ce239763b27891faa4e28948c231cc61c15ec360e7b79d3fa7239') {
        expected = '91fe1770abcd9aab51926a7b1bf9be81aca7b04c88e27b0f31a5bfc34d84f7a0';
      } else if (digest(source) === '95914a688cf431a048a39c36c3d642c7e6bfd492e55605d43fb2d1534302260c') {
        expected = '60c55978a74cadad2f453a07178ff5a52c89777934c1facdaf87de28286f413e';
      } else {
        return source;
      }
      predecessor = source
        .replace(/export interface DocumentTextOptions \{[\s\S]*?\nexport class LinkNetwork \{/u, 'export class LinkNetwork {')
        .replace(/^ {2,4}(?:static parseDocumentBytes\(|visibleText\(|(?:readonly )?decodeDocumentStreams(?:\?:|:)|withDocumentStreamDecoding\().*\n/gmu, '');
      break;
    }
    case 'experiments/grammar-outcome-network/native-transport/runner/plan.mjs':
      if (digest(source) === 'f727c22eeba37a83f8c8f076abdf2154a963020739b7549beaecf26061412e5e') {
        source = source.replace(/^    \['3\.1\.0',.*\n/mu, '')
          .replaceAll('3.0.0, 3.0.1 and 3.1.0', '3.0.0 and 3.0.1');
        assert.equal(digest(source), '7f0013f6795efbc64489c7572c63f56d035a8ea68405dd7a6b63679d15fec2ed');
      }
      if (digest(source) === '7f0013f6795efbc64489c7572c63f56d035a8ea68405dd7a6b63679d15fec2ed') {
        source = source.replace(/^    \['3\.0\.1',.*\n/mu, '')
          .replaceAll('2.5.0, 3.0.0 and 3.0.1', '2.5.0 and 3.0.0');
        assert.equal(digest(source), '5851ab836c8c8d7be330a8c52eb617f2859d8a2097fc789b6e6cc948fff7ef74');
      }
      if (digest(source) === '5851ab836c8c8d7be330a8c52eb617f2859d8a2097fc789b6e6cc948fff7ef74') {
        source = source.replace(/^    \['3\.0\.0',.*\n/mu, '')
          .replaceAll('2.4.0, 2.5.0 and 3.0.0', '2.4.0 and 2.5.0')
          .replaceAll('qualifiedRelease', 'qualifiedVersionTwo');
        assert.equal(digest(source), '054efe7705adf059306bbb8dc2742c80ef46050baf9251ce8be2ac75cf6ca046');
      }
      if (digest(source) === '054efe7705adf059306bbb8dc2742c80ef46050baf9251ce8be2ac75cf6ca046') {
        source = source.replace(/^    \['2\.5\.0',.*\n/mu, '')
          .replaceAll('2.3.2, 2.4.0 and 2.5.0', '2.3.2 and 2.4.0');
        assert.equal(digest(source), 'bb14896187311e6ed163201f078ed1d0e777d2c8fdea95c3b2a30817f58206fd');
      }
      if (digest(source) === 'bb14896187311e6ed163201f078ed1d0e777d2c8fdea95c3b2a30817f58206fd') {
        predecessor = source
          .replace('The 2.3.2 and 2.4.0 pairs change only the npm root version.',
            'The 2.3.2 pair is the resulting patch release from `npm version 2.3.2`.')
          .replace(/^    \['2\.4\.0',.*\n/mu, '')
          .replace('2.3.1, 2.3.2 and 2.4.0 dependency', '2.3.1 and 2.3.2 dependency');
        expected = '458318dc306247c6d28710258677894b8c60c883bec08f50a6285c6f38bd12ad';
        break;
      }
      if (digest(source) !== '6b90fa9ad679375f913bb70311422961a34b89874bb64f40a8f9e53eae333345') return source;
      predecessor = source
        .replace('The releases below changed only npm root versions. The 2.3.1 commit is a742c9ad3.',
          'Releases 9fa94f324, 8e7d40e39, 9d340618d, 4080b367e and 9d6f3bbfc changed only npm root versions.')
        .replace(/^    \['2\.3\.1',.*\n/mu, '')
        .replace('2.2.0, 2.3.0 and 2.3.1 dependency', '2.2.0 and 2.3.0 dependency');
      expected = 'a27cef358bbb8c207f271da608f618e3294708953f643bb799bc69b213e3d8c1';
      break;
    case 'experiments/grammar-outcome-network/native-transport/runner/runner.test.mjs':
      if (digest(source) === '1dd95dc9d69f7dddf4d3324b61a2b2ed6a325b640f6f2ad44d244bf6f217c4d5') {
        source = source.replace(/^  const visibleTextRelease = [\s\S]*?(?=^  const checkoutManifest =)/mu, '');
        assert.equal(digest(source), '78de92e11e01620705e82d8b6a3c8c163c733bc6865feb5152586eab029200f1');
      }
      if (digest(source) === '78de92e11e01620705e82d8b6a3c8c163c733bc6865feb5152586eab029200f1') {
        source = source.replace(/^  const rawStringRelease = [\s\S]*?(?=^  const checkoutManifest =)/mu, '');
        assert.equal(digest(source), '9b5652d5a8612e59e94e8733b45f10a4bb139fd4dafe8b9516bdb2ce2545cfb4');
      }
      if (digest(source) === '9b5652d5a8612e59e94e8733b45f10a4bb139fd4dafe8b9516bdb2ce2545cfb4') {
        source = source.replace(/^  const grammarDocumentRelease = [\s\S]*?(?=^  const checkoutManifest =)/mu, '');
        assert.equal(digest(source), 'cf8c01e30fd244b6b2b916792649ca2d282a7051e29fd8a43ee2566d52e18f49');
      }
      if (digest(source) === 'cf8c01e30fd244b6b2b916792649ca2d282a7051e29fd8a43ee2566d52e18f49') {
        source = source.replace(/^  const morphologyRelease = [\s\S]*?(?=^  const checkoutManifest =)/mu, '');
        assert.equal(digest(source), '0c617d036814d52576d2d57e9694b5d250064d2aa5a7668f885b7181d6c140be');
      }
      if (digest(source) === '0c617d036814d52576d2d57e9694b5d250064d2aa5a7668f885b7181d6c140be') {
        predecessor = source
          .replace("'2.3.2', '2.3.3', '2.4.0', '2.4.1',", "'2.3.2', '2.3.3',")
          .replace(/^  checkoutManifest\.version = checkoutLock\.version = checkoutLock\.packages\[''\]\.version = '2\.4\.0';\n  verifyCheckout\(\);\n/mu, '');
        expected = '7345d3b48c32ef50d882d470da3fea85fae19e49a57636bd687f92e727179690';
        break;
      }
      if (digest(source) !== 'bae3e723aa512952b671d1adfe4ba1b1540accdc687d864efbed400e1ab6af03') return source;
      predecessor = source
        .replace(/^  (?:const secondPatchRelease|verify\(secondPatchRelease\)).*\n/gmu, '')
        .replace('thirdMinorRelease, secondPatchRelease', 'thirdMinorRelease');
      expected = 'f3494b161b8dc46020476746a4a02ff2e88baed2c82b505538465412375ecd7f';
      break;
    default:
      return source;
  }
  assert.equal(digest(predecessor), expected);
  return predecessor;
}
