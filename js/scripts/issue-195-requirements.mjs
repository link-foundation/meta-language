import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { buildCacheCleanupRequirements } from './issue-195-cache-requirements.mjs';
import { CONSUMER_MATRIX, downstreamByRow, parseConsumerMatrix } from './issue-195-downstream.mjs';
import { evidenceGroupFor } from './issue-195-evidence-plan.mjs';
import { VISION_REQUIREMENTS, buildVisionRequirements, traceabilityFor } from './issue-195-vision-requirements.mjs';
import { readProjectData, readProjectFileBytes } from './project-data.mjs';

export const ISSUE_195_MANIFEST_SCHEMA_VERSION = 1;

export const ISSUE_195_SOURCES = Object.freeze({
  issue: 'https://github.com/link-foundation/meta-language/issues/195',
  npmPublisherRecovery: 'https://github.com/link-foundation/meta-language/issues/285',
  npmVerificationRecovery: 'https://github.com/link-foundation/meta-language/issues/285#issuecomment-8294728210',
  peggyReleaseToolchain: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-8236878655',
  dependencyUpgradeIssue: 'https://github.com/link-foundation/meta-language/issues/197',
  dependencyConsumerTracking: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-5887340274',
  treeSitterConsumerResolution: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-6382129935',
  npmConsumerResolution: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-6878955660',
  linksNotationMigration: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-7524484978',
  releaseToolConsumer: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-7681515281',
  peggyParserGeneration: 'https://github.com/link-foundation/meta-language/issues/197#issuecomment-7946162742',
  remainingScope: 'https://github.com/link-foundation/meta-language/issues/199',
  nativeHtmlNpm: 'https://github.com/link-foundation/meta-language/issues/230',
  nativeHtmlGrammarConsumer: 'https://github.com/link-foundation/meta-language/issues/230#issuecomment-7413748328',
  nativeHtmlSpanSearch: 'https://github.com/link-foundation/meta-language/issues/230#issuecomment-7677403114',
  nativeHtmlAudit: 'https://github.com/link-foundation/meta-language/issues/230#issuecomment-7879592082',
  nativeHtmlPeggy: 'https://github.com/link-foundation/meta-language/issues/230#issuecomment-8099621569',
  deterministicLanguageTasks: 'https://github.com/link-foundation/meta-language/issues/245',
  languageTaskTranslationPause: 'https://github.com/link-foundation/meta-language/pull/246#issuecomment-7084153784',
  languageTaskPlatforms: 'https://github.com/link-foundation/meta-language/pull/246#issuecomment-7127833773',
  languageTaskReleaseReview: 'https://github.com/link-foundation/meta-language/pull/246#issuecomment-8223336151',
  nativeHtmlLatest: 'https://github.com/link-foundation/meta-language/issues/230#issuecomment-8101495128',
  nativeHtmlCiPause: 'https://github.com/link-foundation/meta-language/pull/251#issuecomment-7127800470',
  nativeHtmlDelivery: 'https://github.com/link-foundation/meta-language/pull/251#issuecomment-8170615887',
  larkRegexTerminals: 'https://github.com/link-foundation/meta-language/issues/233',
  jsonSchema: 'https://github.com/link-foundation/meta-language/issues/240',
  jsonRecovery: 'https://github.com/link-foundation/meta-language/issues/241',
  automatedTranslationPause: 'https://github.com/link-foundation/meta-language/issues/248',
  dependencyPullRequestCiPause: 'https://github.com/link-foundation/meta-language/pull/249#issuecomment-7127808977',
  nativePlatformPause: 'https://github.com/link-foundation/meta-language/pull/250#issuecomment-7127536709',
  clarification:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5795832509',
  acceptanceGate:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5798732287',
  completeScope:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5802299918',
  deliveryCorrection:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5819788893',
  fullDelivery:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5836875663',
  cacheCleanup:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5856764580',
  remainingAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5870004788',
  repositoryDirective:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5885245090',
  consolidatedChecklist:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5895896874',
  currentHeadAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5906611497',
  resourceAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5956284229',
  greenPathAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5965533606',
  nextPhaseAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5971613170',
  remainingWorkAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5979473773',
  recoveryAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-5985077141',
  finishTheWorkAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-6023909737',
  bulkDeliveryAudit:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-6024489303',
  bulkDeliveryRepost:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-6025209380',
  bulkDeliveryFinalRepost:
    'https://github.com/link-foundation/meta-language/pull/196#issuecomment-6025369792',
  followupDeliveryAudit:
    'https://github.com/link-foundation/meta-language/pull/201#issuecomment-6059812347',
  latestDeliveryAudit:
    'https://github.com/link-foundation/meta-language/pull/201#issuecomment-6116039616',
  formalAiSelfTranslation:
    'https://github.com/link-foundation/meta-language/issues/199#issuecomment-6055834620',
  reverseStringSemantics:
    'https://github.com/link-foundation/meta-language/issues/199#issuecomment-6101425254',
  globalConceptSpace:
    'parity/sources/global-concept-space-2026-10-12.txt',
  recursiveDefinitionsRequest:
    'parity/sources/recursive-formal-definitions-2026-10-12.txt',
  linksFoundationRequest:
    'parity/sources/links-foundation-and-fractal-motivation-2026-10-12.txt',
  recordConversationRequest:
    'parity/sources/record-conversation-requirements-2026-10-12.txt',
  associativeFoundationRequest:
    'parity/sources/associative-stack-and-theory-foundation-2026-10-12.txt',
  dynamicKnowledgeRequest:
    'parity/sources/dynamic-knowledge-and-grammar-inference-2026-10-12.txt',
  translationPriorityRequest:
    'parity/sources/bidirectional-translation-priority-2026-10-12.txt',
  multiProjectTranslationRequest:
    'parity/sources/multi-project-translation-reuse-2026-10-12.txt',
  externalGrammarStorageRequest:
    'parity/sources/temporary-external-grammar-inputs-2026-10-12.txt',
  externalGrammarIgnoreRequest:
    'parity/sources/ignored-external-grammar-folders-2026-10-12.txt',
  associativeDataStorageRequest:
    'parity/sources/associative-data-storage-2026-10-12.txt',
  agentReductionRequest:
    'parity/sources/gradual-agent-reduction-2026-10-12.txt',
  ciFollowThroughRequest:
    'parity/sources/ci-follow-through-2026-10-13.txt',
  expandedDelegationRequest:
    'parity/sources/expanded-agent-delegation-2026-10-13.txt',
  localResourceScopeRequest:
    'parity/sources/meta-language-local-resource-scope-2026-10-16.txt',
  ciCancellationInvestigationRequest:
    'parity/sources/ci-cancellation-investigation-2026-10-16.txt',
  recursiveConcreteSyntaxRequest:
    'parity/sources/recursive-concrete-syntax-and-any-grammar-2026-10-16.txt',
  ownLanguageGrammarPriorityRequest:
    'parity/sources/own-language-complete-grammar-priority-2026-10-16.txt',
  routerPracticeRecordingRequest:
    'parity/sources/router-practice-reuse-and-current-recording-2026-10-16.txt',
  modernJavaScriptParityRequest:
    'parity/sources/modern-javascript-parity-expectations-2026-10-16.txt',
  compactContributorInstructionsRequest:
    'parity/sources/compact-contributor-instructions-and-assertion-corrections-2026-10-16.txt',
  versionBoundedAssertionsRequest:
    'parity/sources/version-bounded-assertions-2026-10-16.txt',
  grammarInferenceIssue:
    'https://github.com/link-foundation/meta-language/issues/224',
  localResourceReminderRequest:
    'parity/sources/local-resource-reminder-2026-10-17.txt',
  minimalDiskContinuationRequest:
    'parity/sources/minimal-disk-continuation-2026-10-18.txt',
  twoSubagentContinuationLimitRequest:
    'parity/sources/two-subagent-continuation-limit-2026-10-18.txt',
  soloContinuationRequest:
    'parity/sources/solo-continuation-2026-10-19.txt',
  continuousBulkCompletionRequest:
    'parity/sources/continuous-bulk-completion-2026-10-19.txt',
  continueUnmetRequirementsDuringCiRequest:
    'parity/sources/continue-unmet-requirements-during-ci-2026-10-19.txt',
  automationFirstOwnCodebaseBaselineRequest:
    'parity/sources/automation-first-own-codebase-baseline-2026-10-21.txt',
  latestSoloContinuationRequest:
    'parity/sources/solo-continuation-2026-10-21.txt',
  naturalLanguageSentenceIssue: 'https://github.com/link-foundation/meta-language/issues/232',
  naturalLanguageSentenceScopeFeedback:
    'https://github.com/link-foundation/meta-language/pull/247#issuecomment-7084151602',
  naturalLanguageSentenceCiFeedback:
    'https://github.com/link-foundation/meta-language/pull/247#issuecomment-7127823448',
  naturalLanguageIdentification: 'https://github.com/link-foundation/meta-language/issues/237',
  controlledLanguageIssue: 'https://github.com/link-foundation/meta-language/issues/257',
  naturalLanguageMorphologyIssue: 'https://github.com/link-foundation/meta-language/issues/236',
  naturalLanguageMorphologyOntology: 'https://github.com/link-foundation/meta-language/issues/236#issuecomment-7493983747',
  linkStructureIssue: 'https://github.com/link-foundation/meta-language/issues/256',
  placeholderVerification: 'https://github.com/link-foundation/meta-language/pull/255#issuecomment-7278398503',
  pestBuiltInRules: 'https://github.com/link-foundation/meta-language/issues/234',
  grammarSearch: 'https://github.com/link-foundation/meta-language/issues/235',
  runtimeGrammarAvailability: 'https://github.com/link-foundation/meta-language/issues/244',
  visibleText: 'https://github.com/link-foundation/meta-language/issues/238',
  naturalLanguageValues: 'https://github.com/link-foundation/meta-language/issues/242',
  spanLookup: 'https://github.com/link-foundation/meta-language/issues/243',
  conceptSyntax: 'https://github.com/link-foundation/meta-language/issues/279',
  conceptSyntaxDelivery: 'https://github.com/link-foundation/meta-language/issues/279#issuecomment-8079139872',
  documentText: 'https://github.com/link-foundation/meta-language/issues/239',
});

// The rows the audit of c39470d0 lists as open work.
const FINISH_THE_WORK_ROWS = Object.freeze([
  'I195-SELF-TRANSLATION-TOOL', 'I195-SELF-TRANSLATION-CARRIED-ZERO', 'I195-SELF-TRANSLATION-SHARED-CORPUS',
  'I195-GRAMMAR-NATIVE-MERGED', 'I195-GRAMMAR-LANGUAGE-CATALOG', 'I195-GRAMMAR-LOSSLESS-TREES',
  'I195-GRAMMAR-DEPENDENCY-BOUNDARY', 'I195-DEPENDENCY-PRODUCTION-PARSERS-REMOVED',
  'I195-MERGE-AUTOMATIC-PIPELINE', 'I195-MERGE-SHIPPED-GRAMMARS-ARE-MERGED',
  'I195-ACCEPTANCE-INDEPENDENT-ORACLES', 'I195-INTERCHANGE-FORMAT-FEATURES',
  'I195-INTERCHANGE-CROSS-FORMAT-TOOLS', 'I195-SEMANTICS-CONSTRUCT-INVENTORY',
  'I195-DOWNSTREAM-TYPESCRIPT-TRANSLATIONS',
]);

const FOUR_LANGUAGE_DETAILS = Object.freeze({
  JavaScript: { version: 'ECMAScript 2026', edition: 'ECMA-262, 17th edition' },
  Rust: { version: '1.99.0', edition: '2024' },
  Lean: { version: '4.34.1', edition: 'Lean 4' },
  Rocq: { version: '9.3', edition: 'Vernacular' },
});

export const ASSERTION_PROFILES = Object.freeze({
  cstPositive: [
    'ordinaryPublicParseApi',
    'realGrammarNodes',
    'independentExpectedStructure',
    'grammarVersionRecorded',
    'hierarchy',
    'namedFields',
    'childOrder',
    'tokens',
    'commentsAndTrivia',
    'exactUtf8Spans',
    'errorAndMissingNodes',
    'embeddedLanguageBoundaries',
    'exactReconstruction',
    'allAliases',
    'extensionDispatch',
  ],
  cstNegative: [
    'malformedInputRetained',
    'diagnosticReported',
    'notReportedAsClean',
    'exactReconstruction',
  ],
  semanticPositive: [
    'projectContextLoaded',
    'languageSpecificStructurePreserved',
    'sourceMappingPreserved',
    'missingContextDiagnosed',
    'validContextEnablesBehavior',
  ],
  transformPositive: [
    'publicApiUsed',
    'editSequence',
    'serializeReload',
    'constructionWithoutOriginalSource',
    'treeIntegrity',
    'spansUpdated',
    'sourceMappingsUpdated',
    'diagnosticsUpdated',
    'originalBufferDiscarded',
    'emittedSourceReparses',
    'intendedStructureObserved',
  ],
  bindingRename: [
    'symbolIdentity',
    'shadowing',
    'nestedScopes',
    'qualifiedNames',
    'unicodeIdentifiers',
    'macroOrProofBinders',
    'captureAvoidance',
    'commentsStringsAndLiteralsUnaffected',
  ],
  translationPositive: [
    'publicTranslatorUsed',
    'realTargetArtifact',
    'targetParses',
    'nativeTargetValidation',
    'observationContractChecked',
    'semanticPreservationChecked',
    'observationModelRecorded',
    'encodingAndRuntimeRecorded',
    'assumptionsRecorded',
    'formalObligationsDischarged',
    'sourceMappingsPreserved',
    'provenanceRecorded',
    'noSourceRelabelling',
    'noUnsupportedDescriptor',
    'noSilentWeakening',
  ],
  parityPositive: [
    'sameFixtureRevision',
    'completeStructureCompared',
    'fieldsFlagsAndSpansCompared',
    'triviaAndDiagnosticsCompared',
    'bindingsCompared',
    'transformationsCompared',
    'translationsCompared',
    'normalizationPreservesDistinctions',
    'noTextLevelEqualityShortcut',
  ],
  importerPositive: [
    'ordinaryPublicImportApi',
    'grammarExpressionsPreserved',
    'generatedParserExecuted',
    'generatedEmitterExecuted',
    'independentCorpusParses',
    'roundTripPreservesGrammar',
  ],
  conformancePositive: [
    'claimedConstructInventoryMapped',
    'upstreamCorpusExecuted',
    'representativeRealProjectExecuted',
    'externalCorpusProvenanceRecorded',
    'malformedRecoveryCasesExecuted',
    'unicodeCasesExecuted',
    'mixedLanguageCasesExecuted',
  ],
  generativePositive: [
    'propertyBasedCasesExecuted',
    'fuzzCasesExecuted',
    'metamorphicCasesExecuted',
    'roundTripPropertiesChecked',
    'malformedInputPropertiesChecked',
    'unicodeSpanPropertiesChecked',
    'editSequencePropertiesChecked',
    'independentOracleUsed',
  ],
  validationPositive: [
    'declaredToolchainPresent',
    'artifactValidated',
    'toolchainVersionRecorded',
    'reproducibleCommandRecorded',
    'failureLogRecorded',
  ],
  deliveryPositive: [
    'cleanEnvironment',
    'exactArtifactChecksum',
    'publicEntryPoints',
    'offlineFirstParse',
    'supportedPlatforms',
    'downstreamRmlIntegration',
  ],
  gateFaultInjection: [
    'faultActivated',
    'expectedRequirementFailed',
    'aggregateFailed',
    'failureReasonRecorded',
  ],
});

function slug(value) {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\+/g, '-plus')
    .replace(/#/g, '-sharp')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function fixtureEntry(pathname, selector, digest) {
  return { path: pathname, selector, sha256: digest };
}

function pinnedFixture(pathname, selector) {
  return fixtureEntry(pathname, selector, null);
}

function verification({
  requirementId,
  runtime,
  suffix,
  fixtureIds,
  assertions,
  checkpoint = 'pre-merge',
  kind = 'positive',
  evidenceArtifact = `issue-195-results/${requirementId}-${runtime}-${suffix}.json`.toLowerCase(),
}) {
  const testId = `${requirementId}-${runtime}-${suffix}`.toLowerCase();
  return {
    testId,
    runtime,
    kind,
    checkpoint,
    fixtureIds,
    assertions,
    evidenceArtifact,
  };
}

function requirement({
  id,
  source,
  area,
  scope,
  expectedBehavior,
  requiredRuntimes,
  implementationEntryPoints,
  verifications,
}) {
  return {
    id,
    critical: true,
    fullScopeReleaseBlocker: true,
    source,
    area,
    scope,
    expectedBehavior,
    requiredRuntimes,
    implementationEntryPoints,
    verifications,
  };
}

function languageDetails(language) {
  return (
    FOUR_LANGUAGE_DETAILS[language] ?? {
      version: 'the version pinned by the runtime lockfiles',
      edition: 'every advertised alias, dialect, and registered profile',
    }
  );
}

function buildCstRequirements(inventory, fixtureCatalog) {
  return inventory.languages.map((language) => {
    const languageSlug = slug(language.name);
    const id = `I195-CST-${languageSlug}`;
    const fixtureId = `inventory:${language.name}`;
    const details = languageDetails(language.name);
    fixtureCatalog[fixtureId] = fixtureEntry(
      'parity/language-grammar-inventory.json',
      `languages[name=${JSON.stringify(language.name)}]`,
      null,
    );
    const negativeFixtureId = `planned:cst-negative:${language.name}`;
    fixtureCatalog[negativeFixtureId] = fixtureEntry(
      'parity/language-grammar-inventory.json',
      `languages[name=${JSON.stringify(language.name)}].source + negativeMutation`,
      null,
    );

    const verifications = [];
    for (const runtime of ['javascript', 'rust']) {
      verifications.push(
        verification({
          requirementId: id,
          runtime,
          suffix: 'positive',
          fixtureIds: [fixtureId],
          assertions: ASSERTION_PROFILES.cstPositive,
        }),
        verification({
          requirementId: id,
          runtime,
          suffix: 'negative',
          fixtureIds: [negativeFixtureId],
          assertions: ASSERTION_PROFILES.cstNegative,
          kind: 'negative',
        }),
      );
    }

    return requirement({
      id,
      source: ISSUE_195_SOURCES.acceptanceGate,
      area: 'default-cst',
      scope: {
        language: language.name,
        version: details.version,
        edition: details.edition,
        construct: 'complete lossless concrete syntax tree through the ordinary parse API',
        aliases: language.aliases,
        extensions: inventory.extensionDispatch?.[language.name] ?? [],
        family: language.family,
      },
      expectedBehavior:
        'Both runtimes select a real grammar by default and independently verify complete CST structure, recovery, and byte-exact reconstruction for every alias and extension path.',
      requiredRuntimes: ['javascript', 'rust'],
      implementationEntryPoints: {
        javascript: ['js/src/network.js', 'js/src/programming-language-parser.js'],
        rust: ['rust/src/language_parser.rs', 'rust/src/tree_sitter_adapter.rs'],
      },
      verifications,
    });
  });
}

function buildEmbeddedRequirements(inventory, fixtureCatalog) {
  const requirements = [];
  for (const pathEntry of inventory.embeddedLanguagePaths) {
    for (const target of pathEntry.targets) {
      const id = `I195-EMBED-${slug(pathEntry.host)}-${slug(target)}`;
      const fixtureId = `planned:embedded:${pathEntry.host}:${target}`;
      fixtureCatalog[fixtureId] = pinnedFixture(
        'parity/fixtures/issue-195-evidence.json',
        `${pathEntry.host} host with an independently asserted ${target} embedded boundary`,
      );
      requirements.push(
        requirement({
          id,
          source: ISSUE_195_SOURCES.acceptanceGate,
          area: 'embedded-language',
          scope: {
            language: pathEntry.host,
            version: 'the host and target versions pinned by runtime lockfiles',
            edition: 'all advertised embedded paths',
            construct: `embedded ${target}`,
            aliases: [],
            extensions: [],
          },
          expectedBehavior:
            'The host CST retains an explicit embedded-language boundary and the embedded source is parsed by the target grammar in both runtimes.',
          requiredRuntimes: ['javascript', 'rust'],
          implementationEntryPoints: {
            javascript: ['js/src/network.js', 'js/src/regions.js', 'js/src/programming-language-parser.js'],
            rust: ['rust/src/link_network.rs', 'rust/src/embedded_region_parser.rs'],
          },
          verifications: ['javascript', 'rust'].map((runtime) =>
            verification({
              requirementId: id,
              runtime,
              suffix: 'positive',
              fixtureIds: [fixtureId],
              assertions: ASSERTION_PROFILES.cstPositive,
            }),
          ),
        }),
      );
    }
  }
  return requirements;
}

function buildImporterRequirements(inventory, fixtureCatalog) {
  return inventory.grammarImporters.map((importer) => {
    const id = `I195-IMPORT-${slug(importer)}`;
    const fixtureId = `planned:grammar-importer:${importer}`;
    fixtureCatalog[fixtureId] = pinnedFixture(
      'parity/fixtures/grammar-importers.json',
      `${importer} grammar importing, parsing, emission, and round-trip fixture`,
    );
    return requirement({
      id,
      source: ISSUE_195_SOURCES.acceptanceGate,
      area: 'grammar-importer',
      scope: {
        language: importer,
        version: 'declared importer version',
        edition: 'all advertised importer constructs',
        construct: 'grammar import, generated parser, and generated emitter',
        aliases: [],
        extensions: [],
      },
      expectedBehavior:
        'Both runtimes import the grammar, parse its corpus, emit source, and retain the imported grammar constructs without fallback.',
      requiredRuntimes: ['javascript', 'rust'],
      implementationEntryPoints: {
        javascript: ['js/src/grammar-importers.js', 'js/src/grammar-importers'],
        rust: ['rust/src/grammar'],
      },
      verifications: ['javascript', 'rust'].map((runtime) =>
        verification({
          requirementId: id,
          runtime,
          suffix: 'positive',
          fixtureIds: [fixtureId],
          assertions: ASSERTION_PROFILES.importerPositive,
        }),
      ),
    });
  });
}

function buildFourLanguageCorpusRequirements(fixtureCatalog, extensions) {
  const requirements = [];
  for (const [language, details] of Object.entries(FOUR_LANGUAGE_DETAILS)) {
    for (const [suffix, construct, profile] of [
      [
        'CONFORMANCE',
        'mapped upstream conformance suites, grammar corpora, and representative real projects',
        ASSERTION_PROFILES.conformancePositive,
      ],
      [
        'GENERATIVE',
        'property-based, fuzz, and metamorphic coverage for round trips, recovery, Unicode spans, and edit sequences',
        ASSERTION_PROFILES.generativePositive,
      ],
    ]) {
      const id = `I195-${suffix}-${slug(language)}`;
      const fixtureId = `planned:${suffix.toLowerCase()}:${language}`;
      fixtureCatalog[fixtureId] = pinnedFixture(
        suffix === 'CONFORMANCE'
          ? 'parity/fixtures/issue-195-conformance/manifest.json'
          : 'parity/fixtures/issue-195-generative/manifest.json',
        `${language} ${construct}`,
      );
      requirements.push(
        requirement({
          id,
          source: ISSUE_195_SOURCES.acceptanceGate,
          area: suffix === 'CONFORMANCE' ? 'external-conformance' : 'generative-testing',
          scope: {
            language,
            version: details.version,
            edition: details.edition,
            construct,
            aliases: [],
            extensions: extensions[language],
          },
          expectedBehavior:
            suffix === 'CONFORMANCE'
              ? 'Both runtimes execute mapped external corpora and real projects with provenance and independently asserted construct coverage, including malformed, Unicode, and mixed-language cases.'
              : 'Both runtimes execute reproducible generative tests against an independent oracle; self-consistency between the parser and its own emitter is insufficient.',
          requiredRuntimes: ['javascript', 'rust'],
          implementationEntryPoints: {
            javascript: ['js/src/network.js', 'js/src/program-representation.js'],
            rust: ['rust/src/link_network.rs', 'rust/src/program_representation.rs'],
          },
          verifications: ['javascript', 'rust'].map((runtime) =>
            verification({
              requirementId: id,
              runtime,
              suffix: 'positive-and-negative',
              fixtureIds: [fixtureId],
              assertions: profile,
            }),
          ),
        }),
      );
    }
  }
  return requirements;
}

function buildSemanticRequirements(fixtureCatalog, extensions) {
  const constructs = [
    'modules-and-imports',
    'scopes-and-bindings',
    'recursive-definitions',
    'types-and-universes',
    'effects',
    'attributes',
    'macros-and-notation',
    'proof-terms-and-tactics',
    'surface-expansion-elaboration-traces',
    'project-context-and-dependencies',
  ];
  const requirements = [];
  for (const [language, details] of Object.entries(FOUR_LANGUAGE_DETAILS)) {
    for (const construct of constructs) {
      const id = `I195-SEM-${slug(language)}-${construct}`;
      const fixtureId = `planned:semantic:${language}:${construct}`;
      fixtureCatalog[fixtureId] = pinnedFixture(
        'parity/fixtures/four-language-conformance.json',
        `${language} real-project positive and missing-context cases for ${construct}`,
      );
      requirements.push(
        requirement({
          id,
          source: ISSUE_195_SOURCES.acceptanceGate,
          area: 'four-language-semantics',
          scope: {
            language,
            version: details.version,
            edition: details.edition,
            construct,
            aliases: [],
            extensions: extensions[language],
          },
          expectedBehavior:
            'Both runtimes represent this construct with project-aware symbol identity and language-specific distinctions; missing context is diagnosed and valid context enables the behavior.',
          requiredRuntimes: ['javascript', 'rust'],
          implementationEntryPoints: {
            javascript: ['js/src/program-representation.js', 'js/src/language-support.js'],
            rust: ['rust/src/program_representation.rs', 'rust/src/language_support.rs'],
          },
          verifications: ['javascript', 'rust'].map((runtime) =>
            verification({
              requirementId: id,
              runtime,
              suffix: 'positive-and-negative',
              fixtureIds: [fixtureId],
              assertions: ASSERTION_PROFILES.semanticPositive,
            }),
          ),
        }),
      );
    }
  }
  return requirements;
}

function buildTransformationRequirements(fixtureCatalog, extensions) {
  const operations = ['query', 'insert', 'delete', 'replace', 'move', 'clone', 'construct', 'emit'];
  const requirements = [];
  for (const [language, details] of Object.entries(FOUR_LANGUAGE_DETAILS)) {
    for (const operation of operations) {
      const id = `I195-XFORM-${slug(language)}-${operation}`;
      const fixtureId = `planned:transformation:${language}:${operation}`;
      fixtureCatalog[fixtureId] = pinnedFixture(
        'parity/fixtures/four-language-conformance.json',
        `${language} ${operation} sequences, serialize/reload, and reparsing corpus`,
      );
      requirements.push(
        requirement({
          id,
          source: ISSUE_195_SOURCES.acceptanceGate,
          area: 'structured-transformation',
          scope: {
            language,
            version: details.version,
            edition: details.edition,
            construct: operation,
            aliases: [],
            extensions: extensions[language],
          },
          expectedBehavior:
            'The public structured transformation operates after the original source buffer is discarded, updates derived metadata, emits valid source, and reparses to the intended structure.',
          requiredRuntimes: ['javascript', 'rust'],
          implementationEntryPoints: {
            javascript: ['js/src/program-representation.js', 'js/src/program-snapshot.js'],
            rust: [
              'rust/src/program_representation.rs',
              'rust/src/program_representation/edit.rs',
              'rust/src/program_representation/snapshot.rs',
            ],
          },
          verifications: ['javascript', 'rust'].map((runtime) =>
            verification({
              requirementId: id,
              runtime,
              suffix: 'positive',
              fixtureIds: [fixtureId],
              assertions: ASSERTION_PROFILES.transformPositive,
            }),
          ),
        }),
      );
    }

    const renameId = `I195-RENAME-${slug(language)}`;
    const renameFixtureId = `planned:binding-rename:${language}`;
    fixtureCatalog[renameFixtureId] = pinnedFixture(
      'parity/fixtures/four-language-conformance.json',
      `${language} binding-aware rename and capture-avoidance corpus`,
    );
    requirements.push(
      requirement({
        id: renameId,
        source: ISSUE_195_SOURCES.acceptanceGate,
        area: 'binding-safe-transformation',
        scope: {
          language,
          version: details.version,
          edition: details.edition,
          construct: 'binding-aware rename with capture avoidance',
          aliases: [],
          extensions: extensions[language],
        },
        expectedBehavior:
          'Rename follows symbol identity across scopes and modules, avoids capture, handles Unicode and generated binders, and leaves comments, strings, regexes, and unrelated names unchanged.',
        requiredRuntimes: ['javascript', 'rust'],
        implementationEntryPoints: {
          javascript: ['js/src/program-representation.js'],
          rust: ['rust/src/program_representation.rs', 'rust/src/program_representation/edit.rs'],
        },
        verifications: ['javascript', 'rust'].map((runtime) =>
          verification({
            requirementId: renameId,
            runtime,
            suffix: 'positive-and-negative',
            fixtureIds: [renameFixtureId],
            assertions: ASSERTION_PROFILES.bindingRename,
          }),
        ),
      }),
    );
  }
  return requirements;
}

function buildTranslationRequirements(fixtureCatalog, extensions) {
  const languages = Object.keys(FOUR_LANGUAGE_DETAILS);
  const requirements = [];
  for (const sourceLanguage of languages) {
    for (const targetLanguage of languages) {
      if (sourceLanguage === targetLanguage) continue;
      const id = `I195-TRANSLATE-${slug(sourceLanguage)}-to-${slug(targetLanguage)}`;
      const fixtureId = `planned:translation:${sourceLanguage}:${targetLanguage}`;
      fixtureCatalog[fixtureId] = pinnedFixture(
        'parity/fixtures/four-language-conformance.json',
        `${sourceLanguage} to ${targetLanguage} construct/project corpus and preservation oracle`,
      );
      requirements.push(
        requirement({
          id,
          source: ISSUE_195_SOURCES.acceptanceGate,
          area: 'directed-translation',
          scope: {
            language: `${sourceLanguage} -> ${targetLanguage}`,
            version: `${FOUR_LANGUAGE_DETAILS[sourceLanguage].version} -> ${FOUR_LANGUAGE_DETAILS[targetLanguage].version}`,
            edition: `${FOUR_LANGUAGE_DETAILS[sourceLanguage].edition} -> ${FOUR_LANGUAGE_DETAILS[targetLanguage].edition}`,
            construct: 'control flow, recursion, data/types, modules, effects, and proof constructs',
            aliases: [],
            extensions: extensions[targetLanguage],
          },
          expectedBehavior:
            'The public translator emits a real validated target artifact and satisfies the declared observation and preservation contract without unsupported descriptors, relabelled input, erased effects, added axioms, or weakened theorems.',
          requiredRuntimes: ['javascript', 'rust'],
          implementationEntryPoints: {
            javascript: ['js/src/program-translation.js', 'js/src/translation-renderer.js'],
            rust: ['rust/src/program_translation.rs', 'rust/src/translation_rules/renderer.rs'],
          },
          verifications: ['javascript', 'rust'].map((runtime) =>
            verification({
              requirementId: id,
              runtime,
              suffix: 'positive',
              fixtureIds: [fixtureId],
              assertions: ASSERTION_PROFILES.translationPositive,
            }),
          ),
        }),
      );
    }
  }
  return requirements;
}

function buildCrossCuttingRequirements(fixtureCatalog, extensions) {
  const rows = [
    ['I195-SHARED-SCHEMA', 'shared-concepts', 'schema versioning and extension registration'],
    ['I195-SHARED-PROVENANCE', 'shared-concepts', 'provenance and source mappings'],
    ['I195-SHARED-CONCEPTS', 'shared-concepts', 'binding, typing, module, and proof concepts without semantic collapse'],
    ['I195-PARITY-CST', 'runtime-parity', 'normalized complete CSTs'],
    ['I195-PARITY-DIAGNOSTICS', 'runtime-parity', 'diagnostics and recovery'],
    ['I195-PARITY-SEMANTICS', 'runtime-parity', 'bindings, types, modules, and proof structure'],
    ['I195-PARITY-TRANSFORMS', 'runtime-parity', 'structured transformations'],
    ['I195-PARITY-TRANSLATIONS', 'runtime-parity', 'all directed translations'],
  ];
  return rows.map(([id, area, construct]) => {
    const fixtureId = `planned:cross-cutting:${id}`;
    fixtureCatalog[fixtureId] = pinnedFixture(
      'parity/fixtures/four-language-conformance.json',
      `${construct} shared corpus and expected normalization`,
    );
    return requirement({
      id,
      source: ISSUE_195_SOURCES.acceptanceGate,
      area,
      scope: {
        language: 'JavaScript, Rust, Lean, Rocq, and the complete registered inventory',
        version: 'manifest schema revision 1 and pinned language versions',
        edition: 'all advertised profiles',
        construct,
        aliases: [],
        extensions: [],
      },
      expectedBehavior:
        'The same fixture revision produces faithfully normalized, fully compared observable behavior in both packages without erasing language distinctions.',
      requiredRuntimes: ['javascript', 'rust'],
      implementationEntryPoints: {
        javascript: ['js/src/program-representation.js', 'js/scripts/check-js-rust-parity.mjs'],
        rust: ['rust/src/program_representation.rs', 'rust/src/program_translation.rs'],
      },
      verifications: ['javascript', 'rust'].map((runtime) =>
        verification({
          requirementId: id,
          runtime,
          suffix: 'positive',
          fixtureIds: [fixtureId],
          assertions: ASSERTION_PROFILES.parityPositive,
        }),
      ),
    });
  });
}

function buildValidationAndDeliveryRequirements(fixtureCatalog, extensions) {
  const requirements = [];
  for (const language of Object.keys(FOUR_LANGUAGE_DETAILS)) {
    const id = `I195-NATIVE-${slug(language)}`;
    const fixtureId = `planned:native-validation:${language}`;
    fixtureCatalog[fixtureId] = pinnedFixture(
      'parity/fixtures/issue-195-evidence.json',
      `${language} emitted-artifact validation corpus`,
    );
    requirements.push(
      requirement({
        id,
        source: ISSUE_195_SOURCES.acceptanceGate,
        area: 'native-validation',
        scope: {
          language,
          version: FOUR_LANGUAGE_DETAILS[language].version,
          edition: FOUR_LANGUAGE_DETAILS[language].edition,
          construct: 'emitted artifact validation',
          aliases: [],
          extensions: extensions[language],
        },
        expectedBehavior:
          'The declared native compiler, host, or prover validates emitted artifacts and records reproducible versions and logs without being treated as RML proof authority.',
        requiredRuntimes: ['javascript', 'rust'],
        implementationEntryPoints: {
          javascript: ['js/src/program-translation.js', 'js/scripts/run-issue-195-evidence.mjs'],
          rust: ['rust/src/program_translation.rs'],
        },
        verifications: ['javascript', 'rust'].map((runtime) =>
          verification({
            requirementId: id,
            runtime,
            suffix: 'positive',
            fixtureIds: [fixtureId],
            assertions: ASSERTION_PROFILES.validationPositive,
          }),
        ),
      }),
    );
  }

  const deliveryRows = [
    ['I195-DELIVERY-NPM-CANDIDATE', 'npm candidate package', 'pre-merge'],
    ['I195-DELIVERY-CRATE-CANDIDATE', 'crate candidate package', 'pre-merge'],
    ['I195-DELIVERY-RML-CANDIDATE', 'downstream RML candidate-artifact integration', 'pre-merge'],
    ['I195-DELIVERY-NPM-PUBLISHED', 'published npm package', 'release-delivery'],
    ['I195-DELIVERY-CRATE-PUBLISHED', 'published crates.io package', 'release-delivery'],
    ['I195-DELIVERY-RML-PUBLISHED', 'downstream RML published-artifact integration', 'release-delivery'],
  ];
  for (const [id, construct, checkpoint] of deliveryRows) {
    const fixtureId = `planned:delivery:${id}`;
    fixtureCatalog[fixtureId] = pinnedFixture(
      'parity/fixtures/issue-195-evidence.json',
      `${construct} clean-consumer matrix`,
    );
    requirements.push(
      requirement({
        id,
        source: ISSUE_195_SOURCES.acceptanceGate,
        area: 'package-delivery',
        scope: {
          language: 'JavaScript and Rust packages',
          version: 'matching release version',
          edition: 'all supported OS/runtime combinations',
          construct,
          aliases: [],
          extensions: [],
        },
        expectedBehavior:
          'A clean consumer installs the exact artifact, verifies its checksum, uses public entry points, parses offline on first use, and passes downstream RML integration.',
        requiredRuntimes: ['javascript', 'rust'],
        implementationEntryPoints: {
          javascript: ['js/package.json', 'js/scripts/run-issue-195-evidence.mjs'],
          rust: ['rust/Cargo.toml', 'js/scripts/run-issue-195-evidence.mjs'],
        },
        verifications: ['javascript', 'rust'].map((runtime) =>
          verification({
            requirementId: id,
            runtime,
            suffix: checkpoint,
            fixtureIds: [fixtureId],
            assertions: ASSERTION_PROFILES.deliveryPositive,
            checkpoint,
          }),
        ),
      }),
    );
  }
  return requirements;
}

function buildNativeHtmlNpmRequirements(fixtureCatalog) {
  fixtureCatalog['npm:html-readme'] = pinnedFixture('js/README.md', 'Parse HTML with source positions');
  fixtureCatalog['npm:native-html'] = pinnedFixture(
    'js/tests/downstream-native-html.test.js',
    'the public entry point parses the HTML fixture with the native grammar and preserves syntax and spans',
  );
  const scope = {
    language: 'JavaScript',
    version: 'Node.js >=22',
    edition: 'npm public ESM entry point',
    aliases: ['HTML'],
    extensions: ['.html'],
  };
  const declarations = [
    {
      id: 'I195-NPM-NATIVE-HTML-DOCUMENTATION',
      area: 'package-documentation',
      construct: 'native HTML public entry point and tree shape',
      expectedBehavior: 'The package README demonstrates the native HTML public entry point and how to read tag names, attributes, children, text, UTF-8 byte spans, and JavaScript string offsets.',
      entryPoints: ['js/README.md', 'js/src/index.js'],
      suffix: 'example',
      assertions: ['publicEntryPoint', 'tagAttributesChildrenTextAndSpans'],
    },
    {
      id: 'I195-NPM-NATIVE-HTML-NODE-MINIMUM',
      area: 'package-documentation',
      construct: 'minimum Node.js version',
      expectedBehavior: 'The JavaScript documentation states the same minimum Node.js version as the npm engine declaration.',
      entryPoints: ['js/README.md', 'js/package.json'],
      suffix: 'documentation',
      assertions: ['declaredEngineMatchesDocumentation'],
    },
    {
      id: 'I195-DELIVERY-NPM-NATIVE-HTML-PUBLISHED',
      area: 'package-delivery',
      construct: 'published native HTML npm package in lockstep with the Rust 1.0.0 release',
      version: 'npm and crates.io 1.0.0; Node.js >=22',
      expectedBehavior: 'The npm and crates.io packages are released from the same v1.0.0 commit, and an offline consumer of that exact npm artifact parses HTML with the native grammar through the public entry point.',
      entryPoints: ['js/scripts/release-publication.mjs', 'js/scripts/run-issue-195-consumer.mjs', 'js/scripts/run-issue-195-evidence.mjs'],
      suffix: 'release-delivery',
      checkpoint: 'release-delivery',
      fixture: 'npm:native-html',
      assertions: ['samePublishedRelease', 'installedNativeHtmlTreeAndSpans'],
    },
    {
      id: 'I195-DELIVERY-NPM-CURRENT-PUBLISHED',
      source: ISSUE_195_SOURCES.nativeHtmlLatest,
      area: 'package-delivery',
      construct: 'current npm release and public grammar APIs',
      expectedBehavior: 'The latest npm version and dependencies match the tagged manifest. A clean install passes npm audit, parses native HTML, parses and emits a recursive grammar and searches typed spans offline.',
      entryPoints: ['js/scripts/release-publication.mjs', 'js/scripts/run-issue-195-consumer.mjs', 'js/scripts/run-issue-195-evidence.mjs'],
      suffix: 'release-delivery',
      checkpoint: 'release-delivery',
      fixture: 'npm:native-html',
      assertions: ['samePublishedRelease', 'latestDependenciesMatch', 'auditClean', 'installedGrammarSurface'],
    },
  ];
  for (const [name, construct, assertion, expectedBehavior] of [
    ['JSON', 'located validation and conservative JSON repair', 'installedJsonValidationAndRecovery',
      'Locate schema violations in UTF-8, restrict repairs to permitted edits, reject missing evidence and check the emitted grammar.'],
    ['EXTRACTION', 'typed value extraction and grammar captures', 'installedValuesAndGrammarMatches',
      'Read a money range and capture both amounts and the currency inside free text with exact source intervals.'],
    ['QUOTES', 'typography-tolerant quote location', 'installedQuoteLocation',
      'Locate the original quote across whitespace and quote styles and reject changed numbers.'],
    ['MORPHOLOGY', 'Russian and English language identification and lemmas', 'installedLanguageAndLemmas',
      'Identify Russian and English sentences, analyze inflected nouns, reject ambiguous short input and inflect a counted noun.'],
  ]) {
    declarations.push({
      id: `I195-DELIVERY-NPM-TASK-${name}-PUBLISHED`,
      source: ISSUE_195_SOURCES.deterministicLanguageTasks,
      area: 'package-delivery', construct,
      expectedBehavior: 'Use the published package offline without another NLP dependency. ' + expectedBehavior,
      entryPoints: ['js/src/index.js', 'js/scripts/run-issue-195-consumer.mjs', 'js/scripts/run-issue-195-evidence.mjs'],
      suffix: 'release-delivery', checkpoint: 'release-delivery',
      fixture: 'npm:native-html', assertions: [assertion],
      aliases: [], extensions: [],
    });
  }
  return declarations.map(({ id, source = ISSUE_195_SOURCES.nativeHtmlNpm, area, construct, version = scope.version, expectedBehavior,
    entryPoints, suffix, assertions, fixture = 'npm:html-readme', checkpoint, aliases = scope.aliases, extensions = scope.extensions }) => requirement({
    id, source, area,
    scope: { ...scope, version, construct, aliases, extensions },
    expectedBehavior,
    requiredRuntimes: ['javascript'],
    implementationEntryPoints: { javascript: entryPoints },
    verifications: [verification({
      requirementId: id, runtime: 'javascript', suffix, fixtureIds: [fixture], assertions, checkpoint,
    })],
  }));
}

function buildGateRequirements(fixtureCatalog) {
  const faults = [
    'plain-text-parser-fallback',
    'lexical-parser-fallback',
    'removed-inventory-row-or-alias',
    'dropped-fields-trivia-or-spans',
    'stubbed-binding-resolution',
    'rename-capture-bug',
    'stale-structure-after-edit',
    'unsupported-translation-descriptor',
    'relabeled-source-translation',
    'skipped-test-or-job',
    'falsified-capability-declaration',
  ];
  return faults.map((fault) => {
    const id = `I195-GATE-FAULT-${fault}`;
    const fixtureId = `fault:${fault}`;
    fixtureCatalog[fixtureId] = fixtureEntry(
      'js/tests/issue-195-acceptance.test.js',
      `fault injection: ${fault}`,
      null,
    );
    return requirement({
      id,
      source: ISSUE_195_SOURCES.acceptanceGate,
      area: 'acceptance-gate-fault-injection',
      scope: {
        language: 'aggregate acceptance gate',
        version: 'manifest schema revision 1',
        edition: 'pre-merge acceptance checkpoint',
        construct: fault,
        aliases: [],
        extensions: [],
      },
      expectedBehavior:
        'Activating this known shortcut makes the aggregate acceptance result fail with the affected stable requirement ID and a reproducible reason.',
      requiredRuntimes: ['aggregate'],
      implementationEntryPoints: {
        aggregate: [
          'js/scripts/issue-195-acceptance-lib.mjs',
          'js/scripts/check-issue-195-acceptance.mjs',
        ],
      },
      verifications: [
        verification({
          requirementId: id,
          runtime: 'aggregate',
          suffix: 'mutation',
          fixtureIds: [fixtureId],
          assertions: ASSERTION_PROFILES.gateFaultInjection,
          kind: 'fault-injection',
          evidenceArtifact: `issue-195-results/gate-faults.json#${id.toLowerCase()}-aggregate-mutation`,
        }),
      ],
    });
  });
}

function buildDocumentTextRequirements(fixtureCatalog) {
  const cases = [
    ['PDF-BINARY', 'pdf', 'lossless PDF source and recovery', 'Keep NUL bytes clean in valid PDF input and identify concrete missing or error nodes for malformed input.', 'pdfBinaryAndRecoveryLinks'],
    ['PDF-FILTER', 'pdf', 'linked decoded content streams', 'Decode Flate content into operator links anchored to the encoded stream, with a configuration that leaves filtered content opaque.', 'pdfFlateProjectionAndOptOut'],
    ['PDF-ADDITIONAL-FILTERS', 'pdf', 'additional decoded content streams', 'Decode ASCIIHex, chained ASCII85 and Flate, and LZW content into linked operators.', 'pdfAsciiAndLzwProjection'],
    ['PDF-FONTS', 'pdf', 'Unicode show-text operators', 'Resolve page resources and project show-text operators in page and content order using ToUnicode and font Encoding differences.', 'pdfUnicodeInReadingOrder'],
    ['OPC-PARTS', 'docx', 'stored and deflated document parts', 'Preserve the complete OPC package and link its visible main, header, footer and footnote parts from stored and deflated ZIP payloads.', 'docxStoredAndDeflatedParts'],
    ['OPC-RELATIONSHIPS', 'docx', 'document package relationships', 'Link document package relationships and project visible text from relocated WordprocessingML parts.', 'docxProjectPartsThroughRelationships'],
    ['DOCX-TEXT', 'docx', 'WordprocessingML text', 'Project paragraph and run text with entities, tabs and line breaks from packages and unpacked WordprocessingML.', 'docxWordprocessingText'],
    ['HTML-TEXT', 'html', 'visible HTML text', 'Decode HTML named and numeric references, omit hidden markup, and respect block, bullet, whitespace and entity options.', 'htmlVisibleTextAndOptions'],
    ['TEXT-OFFSETS-PDF', 'pdf', 'PDF text offset map', 'Map UTF-8 output ranges to original PDF byte ranges and to decoded ranges for filtered streams.', 'documentTextByteOffsets'],
    ['TEXT-OFFSETS-DOCX', 'docx', 'DOCX text offset map', 'Map UTF-8 output ranges to original package byte ranges and decoded WordprocessingML part positions.', 'documentTextByteOffsets'],
    ['TEXT-OFFSETS-HTML', 'html', 'HTML text offset map', 'Map UTF-8 output ranges monotonically to the original HTML byte ranges including source character references.', 'documentTextByteOffsets'],
  ];
  const fixturePath = 'parity/fixtures/document-text.lino';
  const runtimes = ['javascript', 'rust'];
  const editions = {
    pdf: ['PDF', '1.7', 'ISO 32000-1'],
    docx: ['DOCX', 'ECMA-376', 'Open Packaging Conventions and WordprocessingML'],
    html: ['HTML', 'Living Standard', 'WHATWG named and numeric character references'],
  };
  return cases.map(([name, format, construct, expectedBehavior, assertion]) => {
    const id = `I195-DOCUMENT-${name}`;
    const fixtureId = `document-text:${format}`;
    const [language, version, edition] = editions[format];
    fixtureCatalog[fixtureId] ??= pinnedFixture(fixturePath, format);
    return requirement({
      id, source: ISSUE_195_SOURCES.documentText, area: 'document-text',
      scope: { language, version, edition, construct, aliases: [format], extensions: [`.${format}`] },
      expectedBehavior, requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/network.js', 'js/src/document-projection.js'],
        rust: ['rust/src/document_projection.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [assertion],
      })),
    });
  });
}

function buildVisibleTextRequirements(fixtureCatalog) {
  for (const key of ['visible', 'references']) {
    fixtureCatalog[`document-text:${key}`] = pinnedFixture('parity/fixtures/document-text.lino', key);
  }
  const runtimes = ['javascript', 'rust'];
  const html = { language: 'HTML', version: 'Living Standard', edition: 'WHATWG', aliases: ['html'], extensions: ['.html', '.htm'] };
  const markdown = { language: 'Markdown', version: '0.5.6', edition: 'Markdown block and inline grammar', aliases: ['markdown', 'md'], extensions: ['.md', '.markdown'] };
  return [
    ['REFERENCES', html, 'HTML character references', 'Decode every named HTML reference and numeric references across contiguous grammar leaves, retaining the original bytes.', 'htmlCharacterReferences', 'references'],
    ['HTML', html, 'inline HTML text', 'Merge inline HTML across formatting and references with configurable block, list and nonbreaking space selection.', 'htmlInlineText'],
    ['MARKDOWN', markdown, 'visible Markdown text', 'Project Markdown blocks, inline formatting, labels, code, HTML and character references through the document text API.', 'markdownVisibleText'],
    ['OFFSETS', markdown, 'visible text byte ranges', 'Preserve monotone source byte intervals for Markdown and equivalent HTML including original entity spellings.', 'visibleTextByteRanges'],
  ].map(([name, scope, construct, expectedBehavior, assertion, key = 'visible']) => {
    const fixtureId = `document-text:${key}`;
    const id = `I195-VISIBLE-TEXT-${name}`;
    return requirement({
      id, source: ISSUE_195_SOURCES.visibleText, area: 'document-text',
      scope: { ...scope, construct }, expectedBehavior, requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/network.js', 'js/src/document-projection.js', 'js/src/document-markup.js'],
        rust: ['rust/src/document_projection.rs', 'rust/src/document_markup.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [assertion],
      })),
    });
  });
}

function buildJsonRecoveryRequirements(fixtureCatalog) {
  const behaviors = {
    close: 'Close truncated strings and containers at missing delimiters, retaining the available value and reporting incomplete output.',
    comma: 'Remove only dangling commas witnessed by error nodes, including at the end of a truncated container.',
    fence: 'Remove supported Markdown JSON fences using original source spans, including when the contained value is incomplete.',
    extract: 'Recover the first JSON value from surrounding prose or subsequent values while preserving the selected source.',
    garbage: 'Remove trailing garbage after a parsed JSON value using the reported error span.',
    escape: 'Preserve malformed escape spellings and raw control characters as valid JSON string data.',
    schema: 'Report absent required properties with JSON Pointers and mark the result incomplete without supplying values.',
    repetition: 'Locate excessive repetitions in the original input and retain the selected bytes.',
    policy: 'Apply only allowed edits to concrete recovery nodes, refuse unsupported syntax, and pass valid input through byte for byte.',
  };
  const fixturePath = 'parity/fixtures/json-recovery.lino';
  const runtimes = ['javascript', 'rust'];
  return Object.entries(behaviors).map(([group, expectedBehavior]) => {
    const id = `I195-JSON-RECOVERY-${group.toUpperCase()}`;
    const fixtureId = `json-recovery:${group}`;
    fixtureCatalog[fixtureId] = pinnedFixture(fixturePath, `cases with group ${group}`);
    return requirement({
      id,
      source: ISSUE_195_SOURCES.jsonRecovery,
      area: 'structured-transformation',
      scope: { language: 'JSON', version: 'RFC 8259', edition: 'December 2017',
        construct: group, aliases: ['json'], extensions: ['.json'] },
      expectedBehavior,
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/json-recovery.js', 'js/src/data/json-recovery-decorators.lino', 'js/src/data/json-recovery-grammar.lino'],
        rust: ['rust/src/transform/json_recovery.rs', 'rust/src/data/json-recovery-decorators.lino', 'rust/src/data/json-recovery-grammar.lino'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id,
        runtime,
        suffix: 'behavior',
        fixtureIds: [fixtureId],
        assertions: ['jsonRecoveryReportMatches', 'jsonRecoveryEditsReplay'],
      })),
    });
  });
}

function buildLarkRegexRequirements(fixtureCatalog) {
  const cases = {
    matching: {
      expectedBehavior: 'Execute Lark regex terminals, including character classes, digit and whitespace shorthands and greedy repetition, on accepted and rejected inputs before and after Links and Lark round trips.',
      assertions: ['regexMatchesExpectedInputs', 'regexBehaviorSurvivesRoundTrip'],
    },
    flags: {
      expectedBehavior: 'Apply case-insensitive, dot-all and verbose regex modes, preserving the input language across Links and Lark round trips.',
      assertions: ['regexMatchesExpectedInputs', 'regexBehaviorSurvivesRoundTrip'],
    },
    errors: {
      expectedBehavior: 'Reject unsupported regex constructs and flags at import time with their UTF-8 byte offsets.',
      assertions: ['regexImportErrorHasLocation'],
    },
  };
  const fixturePath = 'parity/fixtures/lark-regular-expression-terminals.lino';
  const runtimes = ['javascript', 'rust'];
  return Object.entries(cases).map(([group, { expectedBehavior, assertions }]) => {
    const id = `I195-LARK-REGEX-${group.toUpperCase()}`;
    const fixtureId = `lark-regular-expression-terminals:${group}`;
    fixtureCatalog[fixtureId] = pinnedFixture(fixturePath, group);
    return requirement({
      id,
      source: ISSUE_195_SOURCES.larkRegexTerminals,
      area: 'grammar-importer',
      scope: { language: 'Lark', version: 'documented terminal syntax', edition: 'regex terminals',
        construct: group, aliases: ['lark'], extensions: ['.lark'] },
      expectedBehavior,
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/grammar-importers/lark.js', 'js/src/grammar-importers/lark-regular-expression.js'],
        rust: ['rust/src/grammar/import/lark.rs', 'rust/src/grammar/import/lark/regular_expression.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id,
        runtime,
        suffix: 'behavior',
        fixtureIds: [fixtureId],
        assertions,
      })),
    });
  });
}

function buildPestBuiltInRequirements(fixtureCatalog) {
  const cases = {
    ascii: 'Match all predefined ASCII ranges and allow an authored definition to shadow an ASCII rule.',
    unicode: 'Match Pest general categories, binary properties and scripts over Unicode scalars, including supplementary-plane characters. Allow an authored definition to shadow a Unicode rule.',
    boundaries: 'Match Pest NEWLINE in its documented order, consume one scalar with ANY, enforce SOI and EOI, and preserve case-insensitive literals.',
    trivia: 'Apply WHITESPACE and COMMENT at sequence and repetition gaps in Pest order, with inherited atomicity and explicit non-atomic overrides.',
    errors: 'Report one consistent import error for undefined references and identify unsupported Pest stack constructs during import.',
  };
  const fixturePath = 'parity/fixtures/pest-built-in-rules.lino';
  const runtimes = ['javascript', 'rust'];
  return Object.entries(cases).map(([group, expectedBehavior]) => {
    const id = `I195-PEST-BUILT-IN-RULES-${group.toUpperCase()}`;
    const fixtureId = `pest-built-in-rules:${group}`;
    fixtureCatalog[fixtureId] = pinnedFixture(fixturePath, group);
    return requirement({
      id,
      source: ISSUE_195_SOURCES.pestBuiltInRules,
      area: 'grammar-importer',
      scope: { language: 'Pest', version: '2.9.2', edition: 'Pest Book built-in rules and Unicode 18.0.0',
        construct: group, aliases: ['peg', 'pest'], extensions: ['.pest'] },
      expectedBehavior: group === 'errors' ? expectedBehavior : `${expectedBehavior} Preserve matching through Links and Pest round trips.`,
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/grammar-importers/pest.js', 'js/src/pest-built-ins.js', 'js/src/grammar-runtime/pest-rules.js'],
        rust: ['rust/src/grammar/import/pest.rs', 'rust/src/grammar/pest_built_ins.rs', 'rust/src/grammar/feature_runtime/load_pest_rules.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id,
        runtime,
        suffix: 'behavior',
        fixtureIds: [fixtureId],
        assertions: group === 'errors' ? ['pestImportReportsConsistentDiagnostics']
          : ['pestMatchesExpectedInputs', 'pestBehaviorSurvivesRoundTrip'],
      })),
    });
  });
}

function buildGrammarSearchRequirements(fixtureCatalog) {
  const cases = {
    spans: ['Find a selected rule in surrounding text, preserve exact spelling and absolute concrete trees, expose UTF-16 offsets in JavaScript and UTF-8 byte offsets in Rust, and preserve whole-input parsing.',
      ['grammarSearchSpansAndTrees', 'wholeInputParsingPreserved']],
    policy: ['Use leftmost-longest matching for generalized grammars and the first PEG result for ordered grammars. Support overlapping search, advance after empty matches and retain input context for assertions.',
      ['grammarSearchMatchPolicy']],
    boundaries: ['Optionally anchor matches at Unicode word boundaries, including supplementary-plane characters, marks, connector punctuation and join controls.',
      ['grammarSearchUnicodeBoundaries']],
    captures: ['Collect named concrete rule occurrences with exact source text and offsets, including repeated and absent captures.',
      ['grammarSearchNamedCaptures']],
    network: ['Compose grammar search with structural queries, preserving the selected links and local match spans.',
      ['grammarSearchUsesLinkQuery']],
  };
  const fixturePath = 'parity/fixtures/grammar-search.lino';
  const runtimes = ['javascript', 'rust'];
  return Object.entries(cases).map(([group, [expectedBehavior, assertions]]) => {
    const id = `I195-GRAMMAR-SEARCH-${group.toUpperCase()}`;
    const fixtureId = `grammar-search:${group}`;
    fixtureCatalog[fixtureId] = pinnedFixture(fixturePath, group);
    return requirement({
      id,
      source: ISSUE_195_SOURCES.grammarSearch,
      area: 'grammar-runtime',
      scope: { language: 'grammar runtime', version: group === 'boundaries' ? 'Unicode 18.0.0' : 'grammar search contract', edition: 'compiled grammar',
        construct: group, aliases: [], extensions: [] },
      expectedBehavior,
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/grammar-runtime.js', 'js/src/grammar-runtime/search.js'],
        rust: ['rust/src/grammar/feature_runtime/mod.rs', 'rust/src/grammar/feature_runtime/search.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id,
        runtime,
        suffix: 'behavior',
        fixtureIds: [fixtureId],
        assertions,
      })),
    });
  });
}

function buildRuntimeGrammarAvailabilityRequirements(fixtureCatalog) {
  const catalogFixture = 'runtime-grammars:catalog';
  const checkoutFixture = 'runtime-grammars:checkout';
  const inventory = 'parity/language-grammar-inventory.lino';
  fixtureCatalog[catalogFixture] = pinnedFixture(inventory, 'every catalog language and alias, including both Markdown components');
  fixtureCatalog[checkoutFixture] = pinnedFixture(inventory, 'source and grammar IDs for every tree-sitter-backed JavaScript default parser');
  const source = ISSUE_195_SOURCES.runtimeGrammarAvailability;
  const catalogScope = {
    language: 'language catalog', version: 'pinned catalog grammar versions',
    edition: 'default grammar components', construct: 'installed parser availability',
    aliases: [], extensions: [],
  };
  const availability = 'I195-DEFAULT-GRAMMAR-AVAILABILITY';
  const packageGrammars = 'I195-NPM-RUNTIME-GRAMMAR-PACKAGE';
  return [
    requirement({
      id: availability, source, area: 'parser-availability', scope: catalogScope,
      expectedBehavior: 'Report the availability of every registered default parser and its missing or invalid required components before accepting a document. Resolve catalog aliases and distinguish unknown languages.',
      requiredRuntimes: ['javascript', 'rust'],
      implementationEntryPoints: {
        javascript: ['js/src/programming-language-parser.js', 'js/src/index.js'],
        rust: ['rust/src/language_catalog.rs'],
      },
      verifications: ['javascript', 'rust'].map(runtime => verification({
        requirementId: availability, runtime, suffix: 'behavior', fixtureIds: [catalogFixture],
        assertions: ['catalogAvailabilityResolvesAliases', runtime === 'javascript'
          ? 'unavailableComponentsReportedBeforeParsing' : 'linkedDefaultGrammarsAvailable'],
      })),
    }),
    requirement({
      id: packageGrammars, source, area: 'runtime-grammar-assets',
      scope: { ...catalogScope, language: 'WebAssembly-backed catalog languages', construct: 'checkout provisioning and npm packaging' },
      expectedBehavior: 'The documented credential-free checkout command stages every pinned fallback grammar for lossless parsing. Npm packages include all of those runtime binaries for offline use.',
      requiredRuntimes: ['javascript'],
      implementationEntryPoints: {
        javascript: ['js/package.json', 'js/scripts/provision-runtime-grammars.mjs', 'js/src/grammar-asset-path.js', 'js/README.md'],
      },
      verifications: [verification({
        requirementId: packageGrammars, runtime: 'javascript', suffix: 'behavior', fixtureIds: [checkoutFixture],
        assertions: ['stagedGrammarsParseAndReconstruct', 'runtimeGrammarsIncludedInNpmPack'],
      })],
    }),
  ];
}

function buildPlaceholderVerificationRequirement(fixtureCatalog) {
  const id = 'I195-CI-PLACEHOLDER-VERIFICATION';
  const fixtureId = 'ci-placeholder-verification:workflow';
  const workflow = '.github/workflows/ci.yml';
  fixtureCatalog[fixtureId] = pinnedFixture(workflow, 'pre-merge verification for a root placeholder update');
  return requirement({
    id,
    source: ISSUE_195_SOURCES.placeholderVerification,
    area: 'continuous-integration',
    scope: { language: 'GitHub Actions', version: 'pull_request synchronize event', edition: 'pre-merge CI',
      construct: 'placeholder-only updates', aliases: [], extensions: ['.yml'] },
    expectedBehavior: 'Reuse successful CI for a pull request update limited to the root .gitkeep only when the current base and all other merge inputs match. Report that proof in the required check and run full verification when proof is unavailable.',
    requiredRuntimes: ['javascript'],
    implementationEntryPoints: { javascript: [workflow, 'js/scripts/select-placeholder-verification.mjs'] },
    verifications: [verification({
      requirementId: id,
      runtime: 'javascript',
      suffix: 'behavior',
      fixtureIds: [fixtureId],
      assertions: ['placeholderUsesVerifiedMerge', 'unverifiedUpdatesRunCompleteChecks'],
    })],
  });
}

export async function buildIssue195Manifest(root) {
  const inventoryPath = path.join(root, 'parity', 'language-grammar-inventory.json');
  const corpusPath = path.join(root, 'parity', 'fixtures', 'four-language-conformance.json');
  const registerPath = path.join(root, 'parity', 'issue-195-sources.json');
  const [inventoryText, corpusText, register, consumerMatrixText] = await Promise.all([
    readProjectFileBytes(inventoryPath),
    readProjectFileBytes(corpusPath),
    readProjectData(registerPath),
    readFile(path.join(root, CONSUMER_MATRIX), 'utf8'),
  ]);
  const inventory = readProjectData(inventoryPath);
  const fixtureCatalog = {};
  const requirements = [
    ...buildCstRequirements(inventory, fixtureCatalog),
    ...buildEmbeddedRequirements(inventory, fixtureCatalog),
    ...buildImporterRequirements(inventory, fixtureCatalog),
    ...buildFourLanguageCorpusRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildSemanticRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildTransformationRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildJsonRecoveryRequirements(fixtureCatalog),
    ...buildLarkRegexRequirements(fixtureCatalog),
    ...buildTranslationRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildCrossCuttingRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildValidationAndDeliveryRequirements(fixtureCatalog, inventory.extensionDispatch),
    ...buildNativeHtmlNpmRequirements(fixtureCatalog),
    ...buildGateRequirements(fixtureCatalog),
    ...buildCacheCleanupRequirements(fixtureCatalog, {
      requirement, verification, pinnedFixture, source: ISSUE_195_SOURCES.cacheCleanup,
    }),
    ...buildVisionRequirements(fixtureCatalog, {
      requirement, verification, pinnedFixture, source: ISSUE_195_SOURCES.repositoryDirective,
      sourceByRequirement: {
        ...Object.fromEntries(VISION_REQUIREMENTS.filter(({ sourceKey }) => sourceKey)
          .map(({ id, sourceKey }) => [id, ISSUE_195_SOURCES[sourceKey]])),
        ...Object.fromEntries(VISION_REQUIREMENTS.filter(({ id }) => id.startsWith('I195-GLOBAL-CONCEPT-'))
          .map(({ id }) => [id, ISSUE_195_SOURCES.globalConceptSpace])),
        'I195-GRAMMAR-NATURAL-LANGUAGE-REPRESENTATION': ISSUE_195_SOURCES.latestDeliveryAudit,
        'I195-STRING-TRIM-SEMANTICS': ISSUE_195_SOURCES.reverseStringSemantics,
        ...Object.fromEntries(['HERE-DOCUMENTS', 'INTERPOLATED-QUOTES', 'OFFSIDE-LAYOUT', 'FENCED-BLOCKS']
          .map((suffix) => [`I195-GRAMMAR-SCANNER-${suffix}`, ISSUE_195_SOURCES.latestDeliveryAudit])),
        'I195-DEPENDENCY-CURRENT-STABLE-DELIVERY': ISSUE_195_SOURCES.consolidatedChecklist,
        'I195-DOWNSTREAM-RML-PR184-AUDIT': ISSUE_195_SOURCES.consolidatedChecklist,
        'I195-DOWNSTREAM-TYPESCRIPT-TRANSLATIONS': ISSUE_195_SOURCES.consolidatedChecklist,
        // Re-classified to the post-merge checkpoint by the maintainer's CI decision.
        'I195-ACCEPTANCE-REQUIRED-MERGE-CHECK': ISSUE_195_SOURCES.greenPathAudit,
        'I195-ACCEPTANCE-PR-CHECKS-PASSABLE': ISSUE_195_SOURCES.greenPathAudit,
        // The resource audit asks for the native grammars one language at a time.
        'I195-GRAMMAR-NATIVE-JSON': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-INI': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-DIFF': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-CSV': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-JSON5': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-SCHEME': ISSUE_195_SOURCES.resourceAudit,
        'I195-GRAMMAR-NATIVE-RACKET': ISSUE_195_SOURCES.resourceAudit,
        // The green-path audit asks for recovery once, in the executor.
        'I195-GRAMMAR-NATIVE-RECOVERY': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-C': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-RUST': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-JAVASCRIPT': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-TYPESCRIPT': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-TSX': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-LEAN': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-ROCQ': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-JAVA': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-GO': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-REGEX': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-GRAPHQL': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-PROTO': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-MAKE': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-NATIVE-SOLIDITY': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-SHARED-CONCEPTS': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-CONCEPT-REUSE-REPORT': ISSUE_195_SOURCES.greenPathAudit,
        'I195-GRAMMAR-CONCEPT-TRANSLATION': ISSUE_195_SOURCES.greenPathAudit,
        'I195-NAMING-NATIVE-GRAMMARS': ISSUE_195_SOURCES.greenPathAudit,
        ...Object.fromEntries(VISION_REQUIREMENTS.filter(({ area }) => area === 'resource-limits')
          .map(({ id }) => [id, ISSUE_195_SOURCES.resourceAudit])),
        'I195-RESOURCE-BOUNDED-MEMORY-REGRESSIONS': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-SCANNER-DELIMITER-FAMILIES': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-SCANNER-COUNTED-DELIMITERS': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-LUA': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-HCL': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-R': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-ODIN': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-AGDA': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-HTML': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-SCANNER-STATE-SEMANTICS': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-XML': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-DTD': ISSUE_195_SOURCES.remainingScope,
        'I195-GRAMMAR-NATIVE-PYTHON': ISSUE_195_SOURCES.remainingScope,
        // The next-phase audit asks for JavaScript first, self-translation, decorators and bulk
        // grammar work; the audit of fe9b6ff1 makes the CI order and declared settling binding.
        ...Object.fromEntries(VISION_REQUIREMENTS.filter(({ area }) => area === 'javascript-first')
          .map(({ id }) => [id, ISSUE_195_SOURCES.nextPhaseAudit])),
        ...Object.fromEntries(VISION_REQUIREMENTS.filter(({ area }) => area === 'continuous-integration')
          .map(({ id }) => [id, ISSUE_195_SOURCES.remainingWorkAudit])),
        'I195-GRAMMAR-BULK-PIPELINE': ISSUE_195_SOURCES.nextPhaseAudit,
        'I195-GRAMMAR-DECLARED-SETTLING': ISSUE_195_SOURCES.remainingWorkAudit,
        // The audit of 6676c132 asks for the parse memory budget, the acceptance stages after
        // JavaScript, one gate error per skipped stage, real merging and carried = 0.
        ...Object.fromEntries(['I195-RESOURCE-PARSE-MEMORY-BUDGET', 'I195-CI-ACCEPTANCE-AFTER-JAVASCRIPT',
          'I195-CI-SKIPPED-STAGE-ONE-GATE-ERROR', 'I195-MERGE-REAL-RECONCILIATION', 'I195-SELF-TRANSLATION-CARRIED-ZERO']
          .map((id) => [id, ISSUE_195_SOURCES.recoveryAudit])),
        // The audit of c39470d0, re-posted to deliver it in bulk, makes every row that is still open work this PR delivers.
        ...Object.fromEntries(FINISH_THE_WORK_ROWS.map((id) => [id, ISSUE_195_SOURCES.bulkDeliveryRepost])),
      },
    }),
    buildPlaceholderVerificationRequirement(fixtureCatalog),
    ...buildPestBuiltInRequirements(fixtureCatalog),
    ...buildGrammarSearchRequirements(fixtureCatalog),
    ...buildRuntimeGrammarAvailabilityRequirements(fixtureCatalog),
    ...buildDocumentTextRequirements(fixtureCatalog),
    ...buildVisibleTextRequirements(fixtureCatalog),
    ...buildConceptSyntaxRequirements(fixtureCatalog),
    ...buildValueRequirements(fixtureCatalog),
    ...buildJsonSchemaRequirements(fixtureCatalog),
    ...buildSpanLookupRequirements(fixtureCatalog),
  ];
  const consumersByRow = downstreamByRow(parseConsumerMatrix(consumerMatrixText));
  for (const entry of requirements) {
    entry.traceability = traceabilityFor(entry, { fixtureCatalog, register, evidenceGroupFor, consumersByRow });
  }

  const digests = {
    'parity/language-grammar-inventory.json': sha256(inventoryText),
    'parity/fixtures/four-language-conformance.json': sha256(corpusText),
  };
  for (const fixture of Object.values(fixtureCatalog)) {
    if (fixture.path && !digests[fixture.path]) {
      try {
        digests[fixture.path] = sha256(readProjectFileBytes(path.join(root, fixture.path)));
      } catch {
        // The manifest keeps a null digest so the aggregate gate fails closed.
      }
    }
    if (fixture.path && digests[fixture.path]) fixture.sha256 = digests[fixture.path];
  }

  return {
    schemaVersion: ISSUE_195_MANIFEST_SCHEMA_VERSION,
    issue: 195,
    generatedBy: 'js/scripts/check-issue-195-acceptance.mjs --refresh-manifest',
    sources: ISSUE_195_SOURCES,
    checkpoints: {
      'pre-merge':
        'All implementation and candidate-artifact requirements must pass on the exact merge candidate. Every PR check must pass. A red check is a defect to fix now; unfinished requirements are work to implement, not a reason for red CI.',
      'post-merge':
        'Verification of state that only exists after merge (live default-branch rules) runs on main as a non-blocking report; a failure is fixed in a follow-up commit and never blocks a pull request.',
      'release-delivery':
        'Only verification that inherently requires published artifacts may run here; delivery remains incomplete until it passes.',
    },
    resultPolicy: {
      acceptedOutcome: 'passed',
      forbiddenOutcomes: ['missing', 'open', 'partial', 'unsupported', 'skipped', 'todo', 'xfail'],
      exactCommitRequired: true,
      positiveEvidenceRequired: true,
      capabilityDeclarationsAreNotEvidence: true,
    },
    fixtureCatalog,
    atomicRequirements: requirements.sort((left, right) => left.id.localeCompare(right.id)),
  };
}

function buildValueRequirements(fixtureCatalog) {
  const runtimes = ['javascript', 'rust'];
  return Object.entries({
    digits: 'Normalize decimal commas and grouped digits with ordinary, nonbreaking and narrow spaces, dots and commas.',
    words: 'Evaluate cardinal phrases and inflected forms including fractional Russian cardinals.',
    money: 'Normalize currency symbols, codes and scaled monetary bounds with shared or repeated units.',
    duration: 'Convert fractional years and counted units to months while preserving comparisons.',
    dates: 'Normalize calendar dates and named months at their written precision.',
    interval: 'Preserve both endpoints of closed and open calendar intervals.',
    ambiguity: 'Emit both the numeric range and partial date reading of the same ambiguous text.',
  }).map(([group, behavior]) => {
    const id = 'I195-VALUES-' + group.toUpperCase();
    const fixtureId = 'values:' + group;
    fixtureCatalog[fixtureId] = pinnedFixture('parity/fixtures/natural-language-values.lino', group);
    return requirement({
      id, source: ISSUE_195_SOURCES.naturalLanguageValues, area: 'natural-language-values',
      scope: { language: 'Natural language', version: '1', edition: 'Shared value grammar',
        aliases: ['English', 'Russian', 'French', 'Spanish'], extensions: ['.txt'], construct: group },
      expectedBehavior: behavior + ' Attach semantic links to exact source bytes.',
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/natural-language.js', 'js/src/natural-language-values.js'],
        rust: ['rust/src/natural_language.rs', 'rust/src/natural_language_values.rs'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [group],
      })),
    });
  });
}

function buildConceptSyntaxRequirements(fixtureCatalog) {
  const runtimes = ['javascript', 'rust'];
  return Object.entries({
    propagation: 'Propagate an edited subject through both English aliases and nested sentences, preserving Russian, repeated references and unrelated sentences. Apply edits to the relation, object and punctuation only where referenced.',
    compatibility: 'Preserve all twelve worked-example spellings and their order in the resolved mappings and reconstruct each seeded spelling.',
    references: 'Report the complete path with zero-based occurrence positions for both missing and cyclic references.',
    validation: 'Reject duplicate identities, ambiguous language aliases, incomplete or malformed spellings and unresolved unused definitions.',
  }).map(([group, expectedBehavior]) => {
    const id = 'I195-CONCEPT-SYNTAX-' + group.toUpperCase();
    const fixtureId = 'concept-syntax:' + group;
    fixtureCatalog[fixtureId] = pinnedFixture('parity/fixtures/concept-syntax.lino', group);
    return requirement({
      id, area: 'concept-syntax', expectedBehavior,
      source: group === 'validation' ? ISSUE_195_SOURCES.conceptSyntaxDelivery : ISSUE_195_SOURCES.conceptSyntax,
      scope: { language: 'Links Notation', version: '1', edition: 'Compound concept syntax',
        aliases: ['English', 'en', 'Russian', 'ru'], extensions: ['.lino'], construct: group },
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/concept-syntax.js', 'js/src/concept-ontology.js', 'js/src/data/concept-syntax.lino'],
        rust: ['rust/src/concept_ontology/syntax.rs', 'rust/src/concept_ontology.rs', 'rust/src/data/concept-syntax.lino'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [group],
      })),
    });
  });
}

function buildSpanLookupRequirements(fixtureCatalog) {
  const runtimes = ['javascript', 'rust'];
  return Object.entries({
    exact: 'Locate every overlapping original span under selected NFKC, whitespace, quote, dash, Russian yo, case and soft hyphen rules. Report only needed rules and preserve UTF-16 or UTF-8 offsets.',
    grapheme: 'With an explicit edit budget, find approximate spans and return minimum insert, delete and replace scripts in extended grapheme clusters.',
    word: 'Count changed word segments separately from typography and report both projected positions in each ordered edit.',
    overlap: 'Compare contiguous word n-grams and report every corresponding pair of original intervals, including repeated and overlapping occurrences.',
  }).map(([group, expectedBehavior]) => {
    const id = 'I195-SPAN-LOOKUP-' + group.toUpperCase();
    const fixtureId = 'span-lookup:' + group;
    fixtureCatalog[fixtureId] = pinnedFixture('parity/fixtures/span-lookup.lino', group);
    return requirement({
      id, area: 'span-lookup', expectedBehavior, source: ISSUE_195_SOURCES.spanLookup,
      scope: { language: 'Unicode text', version: '1', edition: 'Span lookup',
        aliases: [], extensions: [], construct: group },
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/span-lookup.js', 'js/src/data/span-lookup.lino'],
        rust: ['rust/src/span_lookup.rs', 'rust/src/data/span-lookup.lino'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [group],
      })),
    });
  });
}

function buildJsonSchemaRequirements(fixtureCatalog) {
  const runtimes = ['javascript', 'rust'];
  return Object.entries({
    values: 'Constrain JSON types, enumerations and constant values.',
    objects: 'Enforce property schemas, required names and additional property policies.',
    arrays: 'Enforce tuple prefixes, item schemas and array length bounds.',
    alternatives: 'Distinguish inclusive and exclusive schema alternatives.',
    references: 'Resolve local JSON Pointer references and recursive definitions.',
    patterns: 'Match string patterns with explicit anchor semantics.',
    formats: 'Check date, date-time, UUID and email strings.',
    numbers: 'Enforce inclusive and exclusive numeric bounds.',
    unsupported: 'Report unsupported keywords, invalid schemas and unresolved references.',
    locations: 'Report keywords, expected tokens, escaped pointers and original UTF-8 spans on concrete syntax links, including malformed and truncated input.',
    decoding: 'Emit constrained GBNF and Lark grammars from the same native grammar and check their document languages.',
    reverse: 'Recover provider schemas from linked grammars and finite sample languages.',
  }).map(([group, expectedBehavior]) => {
    const id = 'I195-JSON-SCHEMA-' + group.toUpperCase();
    const fixtureId = 'json-schema:' + group;
    fixtureCatalog[fixtureId] = pinnedFixture('parity/fixtures/json-schema.lino', group);
    return requirement({
      id, area: 'structured-transformation', expectedBehavior, source: ISSUE_195_SOURCES.jsonSchema,
      scope: { language: 'JSON Schema', version: '2020-12', edition: 'December 2020',
        aliases: ['json-schema'], extensions: ['.json'], construct: group },
      requiredRuntimes: runtimes,
      implementationEntryPoints: {
        javascript: ['js/src/json-schema.js', 'js/src/json-schema-grammar.js', 'js/src/data/json-schema-decorators.lino'],
        rust: ['rust/src/transform/json_schema.rs', 'rust/src/transform/json_schema/grammar.rs', 'rust/src/data/json-schema-decorators.lino'],
      },
      verifications: runtimes.map(runtime => verification({
        requirementId: id, runtime, suffix: 'behavior', fixtureIds: [fixtureId], assertions: [group],
      })),
    });
  });
}
