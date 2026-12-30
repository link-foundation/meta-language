import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readProjectData } from '../../../../js/scripts/project-data.mjs';
import { readOutcomeCrateRootSourcePair } from './crate-root-source-view.mjs';

const recipePath = new URL('./grammar-search-source-successors.lino', import.meta.url);
const recipeSha256 = 'fe36e5a17ca0ffe5ae1a315e6a43236b458f9b0574fb297d0fb2717943887d2e';
const documentTextRecipePath = new URL('./grammar-search-document-text-source-successor.lino', import.meta.url);
const documentTextRecipeSha256 = 'eb7dec6b3dc1bbde5591f51bb74c0348987221686acd7a47ab1ca767166772ac';
const grammarDocumentCrateRoot = { bytes: 21908, sha256: 'bb5629c33eff04c5f8dcac750c6d1ad02917c85836ae1fd7b5e8dc681793cb36' };
const morphologyCrateRoot = { bytes: 21881, sha256: '2cf184100abf1604899fe0245d8500abdde3ce9ef8d75bed50d5c62d2998a3b3' };
const pin = (source) => ({
  bytes: Buffer.byteLength(source),
  sha256: createHash('sha256').update(source).digest('hex'),
});
assert.equal(pin(readFileSync(recipePath)).sha256, recipeSha256);
const { schemaVersion, revision, sources } = readProjectData(recipePath);
assert.equal(schemaVersion, 1);
const recipes = new Map(sources.map((source) => [source.file, source]));
assert.equal(recipes.size, 3);
assert.equal(pin(readFileSync(documentTextRecipePath)).sha256, documentTextRecipeSha256);
const documentTextRecipe = readProjectData(documentTextRecipePath);
assert.equal(documentTextRecipe.schemaVersion, 1);
assert.equal(documentTextRecipe.source.file, 'rust/src/lib.rs');

function searchSourceRecipe(file, sha256) {
  const documentTextSource = documentTextRecipe.source;
  if (file === documentTextSource.file && sha256 === documentTextSource.current.sha256) return documentTextSource;
  const recipe = recipes.get(file);
  return recipe?.current.sha256 === sha256 ? recipe : null;
}

function withoutMorphology(source) {
  return source.replace(/^mod natural_language_morphology;\n/mu, '')
    .replace(/^pub use natural_language_morphology::\{\n    MorphologyReading, agree_with_number, analyze_morphology, inflect,\n\};\n/mu, '');
}

export function restoreGrammarSearchSource(file, currentSource) {
  if (!recipes.has(file)) return null;
  const current = pin(currentSource);
  let predecessorSource = currentSource;
  if (file === documentTextRecipe.source.file && current.sha256 === '0a05490d79442ede9b2f972ce647a3103997abccef5edb5db36fcb62978d5851') {
    predecessorSource = predecessorSource.replace('mod span_lookup;\n', '').replace(
      `pub use span_lookup::{
    EditUnit, LocateOptions, LocatedSpan, SpanEdit, SpanNormalization, TextInterval, WordOverlap,
    locate, word_ngram_overlap,
};
`, '',
    );
    assert.equal(pin(predecessorSource).sha256, 'a69be7a574b76221b5720713145355dffa0d2695315e1d5a6a35e540fbf93819', 'complete crate root before the span lookup exports');
  }
  if (file === documentTextRecipe.source.file && pin(predecessorSource).sha256 === 'a69be7a574b76221b5720713145355dffa0d2695315e1d5a6a35e540fbf93819') {
    predecessorSource = predecessorSource.replace(
      `pub use concept_ontology::{
    ConceptOntologyImportReport, ConceptOntologySeedReport, ConceptRecordSeedReport, ConceptSyntax,
    ConceptViews, FORMER_CONCEPT_ID_VOCABULARY, FORMER_CONCEPT_IDS, create_concept_views,
    current_concept_id, read_concept_ontology, read_concept_taxonomy, resolve_concept_syntax,
};`,
      `pub use concept_ontology::{
    ConceptOntologyImportReport, ConceptOntologySeedReport, ConceptRecordSeedReport, ConceptViews,
    FORMER_CONCEPT_ID_VOCABULARY, FORMER_CONCEPT_IDS, create_concept_views, current_concept_id,
    read_concept_ontology, read_concept_taxonomy,
};`,
    );
    assert.equal(pin(predecessorSource).sha256, '6d2499dcd29b6d2466060e53c72ab46a30aaabbf3466221100c9d957be27f3b5', 'complete crate root before the concept syntax exports');
  }
  if (file === documentTextRecipe.source.file && pin(predecessorSource).sha256 === '6d2499dcd29b6d2466060e53c72ab46a30aaabbf3466221100c9d957be27f3b5') {
    predecessorSource = predecessorSource
      .replace('#[allow(clippy::float_cmp)]\nmod lino_reference_literal_rules;\n', '')
      .replace('/// The Links Notation types and parser version used by this crate.\npub use links_notation;\n', '');
    assert.deepEqual(pin(predecessorSource), grammarDocumentCrateRoot, 'complete crate root before Links Notation migration');
  }
  if (file === documentTextRecipe.source.file && pin(predecessorSource).sha256 === grammarDocumentCrateRoot.sha256) {
    assert.deepEqual(pin(predecessorSource), grammarDocumentCrateRoot);
    predecessorSource = predecessorSource.replace(
      'render_flat_grammar_links, render_grammar_layout_links,\n    render_grammar_links, render_links_expression,',
      'render_grammar_layout_links, render_grammar_links,\n    render_links_expression,',
    );
    assert.deepEqual(pin(predecessorSource), morphologyCrateRoot, 'complete crate root before the flat grammar writer export');
  }
  const morphologicallyExtended = file === documentTextRecipe.source.file && pin(predecessorSource).sha256 === morphologyCrateRoot.sha256;
  if (morphologicallyExtended) {
    assert.deepEqual(pin(predecessorSource), morphologyCrateRoot);
    predecessorSource = withoutMorphology(predecessorSource);
    assert.deepEqual(pin(predecessorSource), documentTextRecipe.source.current, 'complete pre-morphology crate root restoration');
  }
  const searchSource = pin(predecessorSource);
  const recipe = searchSourceRecipe(file, searchSource.sha256);
  if (!recipe) return null;
  assert.deepEqual(searchSource, recipe.current);
  let nextPosition = predecessorSource.length;
  for (const { position, insertedLength, removed } of [...recipe.edits].reverse()) {
    assert.ok(position >= 0 && insertedLength >= 0 && position + insertedLength <= nextPosition);
    predecessorSource = predecessorSource.slice(0, position)
      + removed + predecessorSource.slice(position + insertedLength);
    nextPosition = position;
  }
  assert.deepEqual(pin(predecessorSource), recipe.predecessor, 'complete pre-search source restoration');
  if (morphologicallyExtended) {
    const extendedPredecessor = readOutcomeCrateRootSourcePair().successor.source;
    assert.equal(withoutMorphology(extendedPredecessor), predecessorSource, 'the authenticated morphology additions leave the prior complete search inverse intact');
    predecessorSource = extendedPredecessor;
  }
  return { file, currentSource, predecessorSource };
}

export function finalizeGrammarSearchSourceView(predecessorView, successors) {
  assert.equal(predecessorView.schemaVersion, 4);
  assert.deepEqual(successors.map(({ file }) => file), [...recipes.keys()]);
  const currentPins = structuredClone(predecessorView.currentPins);
  for (const successor of successors) {
    const restored = restoreGrammarSearchSource(successor.file, successor.currentSource);
    assert.deepEqual(successor, restored, 'exact grammar search successor and inverse');
    const currentPin = currentPins.find(({ file }) => file === successor.file);
    assert.deepEqual(currentPin, { file: successor.file, ...pin(restored.predecessorSource) });
    Object.assign(currentPin, pin(restored.currentSource));
  }
  return {
    schemaVersion: 5,
    profile: 'complete grammar search source succession 1',
    historicalPins: structuredClone(predecessorView.historicalPins),
    currentPins,
    predecessorView,
    grammarSearchSuccessors: structuredClone(successors),
    recipe: { revision, sha256: recipeSha256 },
    ...(currentPins.some(({ file, sha256 }) =>
      searchSourceRecipe(file, sha256) === documentTextRecipe.source
      || (file === documentTextRecipe.source.file && [morphologyCrateRoot.sha256, grammarDocumentCrateRoot.sha256].includes(sha256))) ? {
      crateRootRecipe: { revision: documentTextRecipe.revision, sha256: documentTextRecipeSha256 },
    } : {}),
  };
}
