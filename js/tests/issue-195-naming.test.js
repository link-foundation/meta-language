// The readable-naming check (docs/vision.md#readable-english-names): every
// canonical name the sources define has a concept record, every record is an
// unabbreviated English noun phrase (concepts) or verb phrase (operations)
// checked against WordNet 3.1, and a mutation that introduces an abbreviation,
// an ambiguity, a semantic duplicate or an unrecorded name fails the gate.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { areSynonyms, loadWordNet, partsOfSpeech } from '../scripts/english-vocabulary.mjs';
import {
  checkConceptRecords,
  checkInventoryCoverage,
  checkNamingFixtures,
  checkRepositoryNames,
  checkSourceDescriptions,
  extractNameInventory,
  FORMER_NAME_TABLES,
  NAME_INVENTORIES,
  NAMING_FIXTURES,
  nameProblems,
} from '../scripts/issue-195-naming.mjs';
import { nativeLintCaptureSources, nativeRepairNamingSources, restoreAutomatedTranslationPauseSource } from '../scripts/automated-translation-pause-source-history.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';
import { ciIntegrationHistoryPath, ciIntegrationParents, restoreCiIntegrationSource } from '../scripts/ci-integration-source-history.mjs';
import { dependencyWorkflowHistoryPath, restoreDependencyWorkflowSource } from '../scripts/dependency-workflow-source-history.mjs';
import { restoreNamingSource, extractOwnCodebaseHistoricalNames, readOwnCodebaseHistoricalNamingPolicy } from '../scripts/own-codebase-baseline-naming-history.mjs';
import { readProjectData } from '../scripts/project-data.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const wordnet = loadWordNet();
const { fixtures } = readProjectData(new URL(`../../${NAMING_FIXTURES}`, import.meta.url));
// Use the same complete current plus certified historical source inventory as the normal naming driver.
const currentNames = extractNameInventory(root);
const historicalNames = extractOwnCodebaseHistoricalNames(root, NAME_INVENTORIES);
const repository = checkRepositoryNames(root, wordnet, { names: [...currentNames, ...historicalNames] });
const { vocabulary } = repository;
const context = { wordnet, vocabulary };

function observe(assertions, testName) {
  recordIssue195Observations({
    requirementId: 'I195-NAMING-CI-ENFORCEMENT',
    suffix: 'behavior',
    fixtureId: 'planned:repository-directive:i195-naming-ci-enforcement',
    fixtureFile: NAMING_FIXTURES,
    assertions,
    testName,
    runtime: 'tooling',
  });
}

const record = (id) => structuredClone(repository.records.find((candidate) => candidate.id === id));
const kindsOf = (problems) => [...new Set(problems.map((problem) => problem.kind))].sort();
// Mutations change only records or names. Keep the complete source evidence and
// use the same production validators for each changed snapshot.
const mutated = ({ records = repository.records, names = repository.names }) => [
  ...checkConceptRecords(records, context),
  ...checkSourceDescriptions(records, repository.descriptions),
  ...checkInventoryCoverage(records, repository.exemptions, names, context, repository.formers),
];

test('the vocabulary is WordNet 3.1 plus registered technical terms, not a letter pattern', () => {
  assert.equal(wordnet.source, 'WordNet 3.1 (wordnet-db)');
  assert.ok(wordnet.lemmas.noun.size > 100_000);
  assert.deepEqual(partsOfSpeech(wordnet, 'repetitions'), ['noun']);
  assert.deepEqual(partsOfSpeech(wordnet, 'frobnicator'), []);
  assert.ok(areSynonyms(wordnet, 'argument', 'parameter', 'noun'));
  assert.equal(areSynonyms(wordnet, 'loop', 'branch', 'noun'), false);
  // Every technical term is outside WordNet in the part of speech it registers
  // and cites the reference that defines it.
  for (const [word, term] of vocabulary.technicalTerms) {
    assert.ok(term.partsOfSpeech.some((part) => !partsOfSpeech(wordnet, word).includes(part)), word);
    assert.match(term.source, /\S/u, word);
    assert.match(term.definition, /^\p{Lu}.*\.$/u, word);
  }
  // Letters-only words outside the vocabulary are rejected.
  assert.deepEqual(kindsOf(nameProblems('xyzzy_rule', context)), ['vocabulary']);
  assert.deepEqual(kindsOf(mutated({ names: [...repository.names, { inventory: 'inferred rule names', file: 'rust/src/grammar/inference/advisor.rs', name: 'frobnicated_value', record: null }] })), ['vocabulary']);
  observe(['vocabularyChecked'], 'the vocabulary is WordNet 3.1 plus registered technical terms, not a letter pattern');
});

test('the positive and negative naming fixtures are judged as they expect', () => {
  assert.deepEqual(checkNamingFixtures(fixtures, context), []);
  const expected = new Set(fixtures.flatMap((fixture) => fixture.expected));
  for (const kind of ['record', 'vocabulary', 'abbreviation', 'phrase-role', 'ambiguous', 'duplicate']) assert.ok(expected.has(kind), kind);
  assert.ok(fixtures.some((fixture) => fixture.expected.length === 0));
  // A fixture judged differently than it expects is itself a problem.
  const [accepted] = fixtures.filter((fixture) => fixture.expected.length === 0);
  assert.equal(checkNamingFixtures([{ ...accepted, expected: ['abbreviation'] }], context)[0].kind, 'fixture');
});

test('concepts must be noun phrases and operations verb phrases', () => {
  for (const concept of repository.records.filter(({ role }) => role === 'concept')) assert.ok(concept.phrase.length > 0, concept.id);
  assert.ok(repository.records.some(({ role }) => role === 'operation'));
  const problems = mutated({
    records: [
      ...repository.records,
      { ...record('loop'), id: 'grammar.parse-quickly', phrase: 'parse quickly', definition: 'Parsing done fast.' },
      { ...record('operation.parse'), id: 'operation.parser', phrase: 'parser', definition: 'A program that parses text.' },
    ],
  }).filter((problem) => problem.kind === 'phrase-role');
  assert.deepEqual(problems.map((problem) => problem.id).sort(), ['grammar.parse-quickly', 'operation.parser']);
  observe(['phraseRoleChecked'], 'concepts must be noun phrases and operations verb phrases');
});

test('an abbreviation fails the gate, including one WordNet lists with another meaning', () => {
  for (const abbreviation of ['char', 'ref', 'id', 'min', 'max']) {
    assert.ok(partsOfSpeech(wordnet, abbreviation).length > 0, `${abbreviation} is a WordNet lemma`);
    assert.ok(vocabulary.abbreviations.has(abbreviation), abbreviation);
  }
  const renamed = repository.records.map((candidate) =>
    candidate.id === 'grammar.character-class' ? { ...candidate, id: 'grammar.char-class', phrase: 'char class' } : candidate);
  const problems = mutated({ records: renamed });
  assert.ok(problems.some((problem) => problem.kind === 'abbreviation' && problem.id === 'grammar.char-class'));
  // Inferred rule names are generated at run time; their words are checked too.
  const inferred = mutated({ names: [...repository.names, { inventory: 'inferred rule names', file: 'rust/src/grammar/inference/advisor.rs', name: 'seq_2', record: null }] });
  assert.deepEqual(inferred.map((problem) => problem.message), ['rust/src/grammar/inference/advisor.rs (inferred rule names) seq_2: "seq" abbreviates "sequence"']);
  const ambiguous = nameProblems('program::mod', context);
  assert.match(ambiguous[0].message, /an ambiguous abbreviation/u);
  observe(['abbreviationsRejected'], 'an abbreviation fails the gate, including one WordNet lists with another meaning');
});

test('a phrase naming two concepts or an identity reusing a former name fails the gate', () => {
  const second = { ...record('grammar.string'), id: 'text.strings', phrase: 'strings', definition: 'A sequence of characters in a document.', sourceAliases: [], formerNames: [] };
  const inflected = mutated({ records: [...repository.records, second] }).filter((problem) => problem.kind === 'ambiguous');
  assert.deepEqual(inflected.map((problem) => problem.message), ['text.strings: "strings" also names grammar.string; each phrase names one concept']);
  const former = { ...record('grammar.sequence'), id: 'sequence', definition: 'An ordered list of things.', formerNames: [] };
  const problems = checkConceptRecords([...repository.records, former], context);
  assert.deepEqual(problems.map((problem) => problem.message), [
    'sequence: "sequence" also names grammar.sequence; each phrase names one concept',
    'sequence: the identity is a former name of sequential-composition',
  ]);
  observe(['ambiguousNamesRejected'], 'a phrase naming two concepts or an identity reusing a former name fails the gate');
});

test('a repeated identity, definition, synonym or representation name fails the gate', () => {
  const duplicates = (extra) => checkConceptRecords([...repository.records, ...extra], context).filter((problem) => problem.kind === 'duplicate');
  assert.equal(duplicates([record('loop')])[0].message, 'loop: the identity is recorded twice');
  assert.equal(duplicates([{ ...record('loop'), id: 'program.cycle', phrase: 'cycle' }])[0].message, 'program.cycle: has the definition of loop; one concept has one name');
  // A semantic duplicate: WordNet lists "token" and "item" in one noun synset.
  const token = { ...record('grammar.item'), id: 'grammar.token', phrase: 'token', definition: 'A rule for one lexical unit.' };
  assert.match(duplicates([token])[0].message, /grammar\.token: "token" is a synonym of "item" \(grammar\.item\)/u);
  // The committed records state why the synonyms they keep name different concepts.
  const withoutDistinction = repository.records.map((candidate) => (candidate.id === 'parameter' ? { ...candidate, distinctFrom: [] } : candidate));
  assert.match(checkConceptRecords(withoutDistinction, context).map((problem) => problem.message).join('\n'), /argument: "argument" is a synonym of "parameter"/u);
  const renamed = { ...record('grammar.value.string'), id: 'grammar.value.text', phrase: 'text' };
  assert.match(duplicates([renamed])[0].message, /names the concept grammar\.string "text" instead of "string"/u);
  observe(['duplicatesRejected'], 'a repeated identity, definition, synonym or representation name fails the gate');
});

test('every name the sources define has a concept record and every record is used', () => {
  assert.deepEqual(repository.problems, []);
  const inventories = new Set(repository.names.map(({ inventory }) => inventory));
  assert.deepEqual([...inventories].sort(), [...new Set(NAME_INVENTORIES.map(({ inventory }) => inventory))].sort());
  assert.equal(new Set(repository.formers.map(({ table }) => table)).size, FORMER_NAME_TABLES.length);
  // Every described inventory describes each name it defines.
  const { descriptions } = repository;
  const exempt = (name) => repository.exemptions.some(({ pattern }) => new RegExp(pattern, 'u').test(name));
  for (const inventory of new Set(descriptions.map((entry) => entry.inventory))) {
    const files = new Set(descriptions.filter((entry) => entry.inventory === inventory).map((entry) => entry.file));
    const defined = new Set(currentNames.filter((entry) => entry.inventory === inventory && files.has(entry.file) && !exempt(entry.name)).map((entry) => entry.name));
    const described = new Set(descriptions.filter((entry) => entry.inventory === inventory).map((entry) => entry.name));
    assert.deepEqual([...described].sort(), [...defined].sort(), inventory);
  }
  // A source name without a record, a record without a source name, a former
  // name the record does not list and a source definition changed in the record
  // each fail the gate.
  const unrecordedNames = [...repository.names, { inventory: 'grammar constructs', file: 'rust/src/grammar/fidelity.rs', name: 'word-boundary', record: 'grammar.word-boundary' }];
  const unrecorded = mutated({ names: unrecordedNames });
  assert.deepEqual(unrecorded.map((problem) => problem.message), ['rust/src/grammar/fidelity.rs (grammar constructs) defines word-boundary without a concept record']);
  assert.deepEqual(unrecorded, checkRepositoryNames(root, wordnet, { names: unrecordedNames }).problems,
    'the source snapshot and repository entry point reject the same unrecorded name');
  const unused = mutated({ records: [...repository.records, { ...record('loop'), id: 'program.iteration-count', phrase: 'iteration count', definition: 'How many times a loop body runs.' }] });
  assert.deepEqual(unused.map((problem) => problem.message), ['program.iteration-count: no inventory defines the recorded name']);
  const forgotten = repository.records.map((candidate) => (candidate.id === 'block-quote' ? { ...candidate, formerNames: [] } : candidate));
  assert.deepEqual(mutated({ records: forgotten }).map((problem) => problem.message), ['js/src/data/link-network-vocabulary.lino (FORMER_CONCEPT_IDS) decodes blockquote as block-quote, but block-quote does not list it as a former name']);
  const redefined = repository.records.map((candidate) => (candidate.id === 'loop' ? { ...candidate, definition: 'A cycle.' } : candidate));
  assert.match(mutated({ records: redefined }).map((problem) => problem.message).join('\n'), /loop: the definition differs from rust\/src\/concept_ontology\.rs/u);
  const stillUsed = mutated({ names: [...repository.names, { inventory: 'grammar constructs', file: 'rust/src/grammar/fidelity.rs', name: 'blockquote', record: 'grammar.blockquote' }] });
  assert.match(stillUsed.map((problem) => problem.message).join('\n'), /still uses blockquote, a former name of block-quote/u);
  observe(['fullInventoryCovered'], 'every name the sources define has a concept record and every record is used');
});


test('the normal naming source profile retains every actual current name and both complete certified historical owners', () => {
  const policy = readOwnCodebaseHistoricalNamingPolicy();
  assert.equal(policy.views.length, 2);
  assert.equal(historicalNames.slice(0,2).length,2,'both original certified owners remain first');
  const dependencyNames = historicalNames.filter(row => row.sourceView.archive === dependencyWorkflowHistoryPath);
  assert.ok(dependencyNames.length > 0);
  const precedingCount = 2 + policy.additionalSourceViews.views.reduce((count, view) => count + view.names.length, 0);
  const precedingNames = historicalNames.slice(0, precedingCount);
  const integrationNames = historicalNames.filter(row => row.sourceView.archive === ciIntegrationHistoryPath);
  assert.ok(integrationNames.length > 0);
  const remainingNames = historicalNames.slice(precedingCount + dependencyNames.length, historicalNames.length - integrationNames.length);
  const releaseRevision = '8fd7c884ecf8467fd85b6fd8b7db465b0e9b0a18';
  const releaseNames = remainingNames.filter(({ sourceView }) => sourceView.revision === releaseRevision);
  // The 3.2.0 release profile changed the complete fixture source bytes.
  // Check all five original identities against the authenticated release.
  for (const [file, names] of [
    ['js/scripts/generate-modern-javascript-array-parity-fixtures.mjs', [
      'build retained modern array parity fixture with array classification reference identity and binding identifier model source',
      'evaluate array classification reference identity and binding identifier model module twenty nine source original identity source body',
    ]],
    ['js/tests/support/modern-javascript-array-parity.js', [
      'validate retained modern array fixture with array classification reference identity and binding identifier model source',
      'run retained modern array parity assertions with array classification reference identity and binding identifier model source',
      'evaluate array classification reference identity and binding identifier model module forty six source assert modern array identity translation',
    ]],
  ]) {
    const inventory = 'B70 physical field source view names for ' + file;
    const entry = NAME_INVENTORIES.find((candidate) => candidate.inventory === inventory && candidate.files.includes(file));
    assert.ok(entry, inventory);
    const current = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const original = restoreAutomatedTranslationPauseSource(current, file, releaseRevision);
    assert.notEqual(original, current, file);
    const originalNames = new Set(entry.extract(original, file));
    for (const name of names) {
      assert.ok(originalNames.has(name), name);
      assert.ok(releaseNames.some((row) => row.inventory === inventory && row.file === file
        && row.name === name && row.record === entry.recordOf(name)), name);
    }
  }
  const pauseNames = remainingNames.filter(({ file, sourceView }) =>
    !nativeRepairNamingSources.includes(file) && !nativeLintCaptureSources.includes(file)
    && sourceView.revision !== releaseRevision);
  const repairedNames = remainingNames.filter(({ file }) => nativeRepairNamingSources.includes(file));
  const lintCaptureNames = remainingNames.filter(({ file }) => nativeLintCaptureSources.includes(file));
  assert.equal(precedingNames.length, precedingCount);
  const originalPauseNames = pauseNames.filter(({ inventory, file, name }) => {
    const entry = NAME_INVENTORIES.find(candidate => candidate.inventory === inventory && candidate.files.includes(file));
    const checkout = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const parent = restoreCiIntegrationSource(checkout, file, 'translationPause');
    return !entry.extract(parent, file).includes(name);
  });
  assert.equal(originalPauseNames.length, 68, 'every certified pre-pause source owner remains present');
  assert.ok(repairedNames.length >= 327, 'all replaced naming witnesses have a certified source view');
  assert.deepEqual([...new Set(repairedNames.map(({ file }) => file))].sort(), [...nativeRepairNamingSources].sort());
  assert.equal(lintCaptureNames.length, 17, 'every naming witness from the three lint captures remains present');
  assert.deepEqual([...new Set(lintCaptureNames.map(({ file }) => file))].sort(), [...nativeLintCaptureSources].sort());
  assert.equal(releaseNames.length, 5, 'all original release definitions retain their identities');
  assert.deepEqual(historicalNames, [...precedingNames, ...dependencyNames, ...remainingNames, ...integrationNames]);
  assert.deepEqual(remainingNames, [...pauseNames, ...repairedNames, ...lintCaptureNames, ...releaseNames], 'native repair, lint capture and release source views are appended');
  assert.deepEqual(repository.names, [...currentNames, ...historicalNames]);
  assert.deepEqual(repository.names.slice(0, currentNames.length), currentNames);
  for (const view of policy.views) {
    const checkout = readFileSync(new URL(`../../${view.file}`, import.meta.url), 'utf8');
    const actual = restoreNamingSource(checkout, view.file, view.current);
    assert.equal(Buffer.byteLength(actual), view.current.bytes);
    assert.equal(createHash('sha256').update(actual).digest('hex'), view.current.sha256,
      `${view.file} retains its complete independently pinned actual current source`);
    const rows = precedingNames.filter((row) => row.inventory === view.inventory && row.file === view.file);
    assert.deepEqual(rows.map(({ name, record }) => ({ name, record })), view.names);
    for (const row of rows) {
      assert.equal(row.sourceView.kind, 'complete certified historical source');
      assert.equal(row.sourceView.revision, policy.revision);
      assert.equal(row.sourceView.path, view.file);
      assert.ok(row.sourceView.bytes > 0);
      assert.match(row.sourceView.sha256, /^[a-f0-9]{64}$/u);
      assert.equal(currentNames.some((current) => current.inventory === row.inventory && current.file === row.file && current.name === row.name), false,
        'a certified historical owner is kept separate from actual current source names');
    }
  }
  for(const view of policy.additionalSourceViews.views){
    const source=policy.additionalSourceViews.sources.find(row=>row.file===view.file&&row.predecessor.revision===view.revision);
    const rows=precedingNames.filter(row=>row.inventory===view.inventory&&row.file===view.file&&row.sourceView.revision===view.revision);
    assert.deepEqual(rows.map(({name,record})=>({name,record})),view.names);
    for(const row of rows){assert.equal(row.sourceView.revision,view.revision);assert.equal(row.sourceView.sha256,source.predecessor.sha256);assert.equal(row.sourceView.bytes,source.predecessor.bytes);}
  }
  for (const row of dependencyNames) {
    const current = readFileSync(new URL(`../../${row.file}`, import.meta.url), 'utf8');
    const predecessor = restoreDependencyWorkflowSource(current, row.file);
    const entry = NAME_INVENTORIES.find(entry => entry.inventory === row.inventory);
    assert.notEqual(predecessor, current);
    assert.ok(entry.extract(predecessor, row.file).includes(row.name));
    assert.equal(entry.extract(current, row.file).includes(row.name), false);
    assert.equal(entry.recordOf(row.name), row.record);
    assert.equal(restoreDependencyWorkflowSource(current + '\n# unknown edit', row.file), current + '\n# unknown edit');
  }
  const rawProfileSource = 'experiments/original-link-complete-table-projection/raw-native-observations.mjs';
  const rawProfileRecord = 'repository.read-selected-raw-emission-profile';
  const rawProfileName = 'read selected raw emission profile';
  assert.ok(dependencyNames.some(row => row.file === rawProfileSource && row.record === rawProfileRecord &&
    row.name === rawProfileName && row.inventory === `B64 authenticated raw emission source names for ${rawProfileSource}`));
  assert.ok(currentNames.some(row => row.file === rawProfileSource && row.record === rawProfileRecord &&
    row.name === rawProfileName && row.inventory === `B70 physical field source view names for ${rawProfileSource}`));
  for (const {file, inventory, name, record, sourceView} of integrationNames) {
    const current = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const parent = ['dependencies', 'translationPause'].find(key => ciIntegrationParents[key] === sourceView.revision);
    assert.ok(parent, file);
    const original = restoreCiIntegrationSource(current, file, parent);
    const entry = NAME_INVENTORIES.find(item => item.inventory === inventory && item.files.includes(file));
    assert.notEqual(original, current);
    assert.equal(sourceView.sha256, createHash('sha256').update(original).digest('hex'));
    assert.equal(sourceView.bytes, Buffer.byteLength(original));
    assert.ok(entry.extract(original, file).includes(name));
    assert.equal(entry.extract(current, file).includes(name), false);
    assert.equal(entry.recordOf(name), record);
  }
  for (const rows of Map.groupBy(remainingNames, ({ inventory }) => inventory).values()) {
    const [{ inventory, file, sourceView }] = rows;
    const entries = NAME_INVENTORIES.filter(entry => entry.inventory === inventory && entry.files.includes(file));
    assert.equal(entries.length, 1, inventory);
    const [entry] = entries;
    const checkout = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const previous = restoreAutomatedTranslationPauseSource(checkout, file, sourceView.revision);
    assert.notEqual(previous, checkout, file);
    const activeNames = new Set(entry.extract(checkout, file));
    const expected = [...new Set(entry.extract(previous, file))].filter(name => !activeNames.has(name));
    assert.deepEqual(rows.map(({ name, record }) => ({ name, record })),
      expected.map(name => ({ name, record: entry.recordOf(name) })), inventory);
    for (const row of rows) {
      assert.equal(row.file, file);
      assert.deepEqual(row.sourceView, sourceView);
    }
    assert.equal(sourceView.archive, 'parity/self-translation/automated-translation-pause-source-history.lino');
    assert.equal(sourceView.path, file);
    assert.equal(sourceView.bytes, Buffer.byteLength(previous));
    assert.equal(sourceView.sha256, createHash('sha256').update(previous).digest('hex'));
  }
  const changed = structuredClone(historicalNames); changed[0].sourceView.path = 'unregistered/source.rs';
  assert.notDeepEqual(changed, historicalNames);
  assert.deepEqual(extractOwnCodebaseHistoricalNames(root, NAME_INVENTORIES), historicalNames,
    'caller mutations cannot change independently verified complete original source membership');
});
