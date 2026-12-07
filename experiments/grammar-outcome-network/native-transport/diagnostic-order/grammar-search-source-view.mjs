import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readProjectData } from '../../../../js/scripts/project-data.mjs';

const recipePath = new URL('./grammar-search-source-successors.lino', import.meta.url);
const recipeSha256 = 'fe36e5a17ca0ffe5ae1a315e6a43236b458f9b0574fb297d0fb2717943887d2e';
const documentTextRecipePath = new URL('./grammar-search-document-text-source-successor.lino', import.meta.url);
const documentTextRecipeSha256 = 'eb7dec6b3dc1bbde5591f51bb74c0348987221686acd7a47ab1ca767166772ac';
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

export function restoreGrammarSearchSource(file, currentSource) {
  if (!recipes.has(file)) return null;
  const current = pin(currentSource);
  const recipe = searchSourceRecipe(file, current.sha256);
  if (!recipe) return null;
  assert.deepEqual(current, recipe.current);
  let predecessorSource = currentSource;
  let nextPosition = currentSource.length;
  for (const { position, insertedLength, removed } of [...recipe.edits].reverse()) {
    assert.ok(position >= 0 && insertedLength >= 0 && position + insertedLength <= nextPosition);
    predecessorSource = predecessorSource.slice(0, position)
      + removed + predecessorSource.slice(position + insertedLength);
    nextPosition = position;
  }
  assert.deepEqual(pin(predecessorSource), recipe.predecessor, 'complete pre-search source restoration');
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
      searchSourceRecipe(file, sha256) === documentTextRecipe.source) ? {
      crateRootRecipe: { revision: documentTextRecipe.revision, sha256: documentTextRecipeSha256 },
    } : {}),
  };
}
