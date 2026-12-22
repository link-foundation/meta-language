import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { LinkNetwork, agreeWithNumber, analyzeMorphology, inflect } from 'meta-language';
import { readProjectData } from '../scripts/project-data.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/natural-language-morphology.lino';
const fixture = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

function observe(section, assertion, testName) {
  recordIssue195Observations({
    requirementId: `I195-MORPHOLOGY-${section.toUpperCase()}`,
    fixtureId: `natural-language-morphology:${section}`,
    suffix: 'behavior', fixtureFile, assertions: [assertion], testName,
  });
}

function readingTerms(reading) {
  return [
    `lemma:${reading.lemma}`, `upos:${reading.upos}`,
    ...(reading.features.length ? reading.features : ['_']).map((feature) => `ufeat:${feature}`),
    `morphology-score:${reading.score}`, `morphology-source:${reading.source}`,
  ];
}

test('morphology links preserve lossless word spans and group complete analyses', ({ name }) => {
  for (const { language, source, forms } of fixture.documents) {
    const network = LinkNetwork.parse(source, language);
    assert.equal(network.reconstructText(), source);
    assert.ok(network.verifyFullMatch().isClean());
    const words = network.links().filter((link) => link.metadata().term?.startsWith('form:'));
    assert.deepEqual(words.map((link) => link.metadata().term.slice(5)), forms.map(([surface]) => surface));
    const bytes = Buffer.from(source);
    for (const [index, [surface, lemma]] of forms.entries()) {
      const form = words[index];
      const { start, end } = form.metadata().span.byteRange;
      assert.equal(bytes.subarray(start, end).toString(), surface);
      const readings = form.references().map((id) => network.link(id))
        .filter((link) => link.metadata().term === 'morphology reading');
      if (lemma === null) {
        assert.equal(readings.length, 0);
        continue;
      }
      const expected = analyzeMorphology(surface, language);
      assert.ok(expected.some((reading) => reading.lemma === lemma), surface);
      assert.deepEqual(readings.map((reading) => reading.references().map((id) => {
        const { term, span } = network.link(id).metadata();
        assert.deepEqual(span.byteRange, form.metadata().span.byteRange);
        return term;
      })), expected.map(readingTerms));
    }
  }
  observe('links', 'wordsCarryLocatedMorphologyLinks', name);
});

test('dictionary morphology covers every catalog target', ({ name }) => {
  for (const [language, surface, lemma, upos, feature] of fixture.vocabulary) {
    const readings = analyzeMorphology(surface, language);
    assert.ok(readings.some((reading) =>
      reading.lemma === lemma && reading.upos === upos && reading.source === 'dictionary' &&
      (feature === null ? reading.features.length === 0 : reading.features.includes(feature))), language);
  }
  observe('vocabulary', 'catalogWordsHaveDictionaryReadings', name);
});

test('dictionary morphology keeps separately scored ambiguous readings', ({ name }) => {
  assert.deepEqual(analyzeMorphology('сервисы', 'ru'), fixture.alternatives);
  const readings = analyzeMorphology('сервисы', 'Russian');
  readings[0].features.pop();
  assert.deepEqual(analyzeMorphology('сервисы', 'ru'), fixture.alternatives);
  observe('alternatives', 'ambiguousAnalysesRemainScoredAndSeparate', name);
});

test('productive suffix predictions and unknown tokens have explicit evidence', ({ name }) => {
  for (const [surface, lemma, upos, feature, evidence] of fixture.predictions) {
    const readings = analyzeMorphology(surface, 'ru');
    if (upos === null) assert.deepEqual(readings, []);
    else {
      assert.ok(readings.some((reading) => reading.lemma === lemma && reading.upos === upos &&
        reading.source === evidence && (feature === null || reading.features.includes(feature))), surface);
      assert.ok(readings.every((reading) => evidence === 'unknown' ? reading.score === 0 : reading.score > 0));
    }
  }
  assert.deepEqual(analyzeMorphology('два слова', 'ru'), []);
  assert.deepEqual(analyzeMorphology('слово\n', 'ru'), []);
  observe('suffix', 'unknownVocabularyUsesProductiveSuffixEvidence', name);
});

test('inflection returns attested and productive forms for requested features', ({ name }) => {
  for (const [language, lemma, features, expected] of fixture.inflections) {
    assert.equal(inflect(lemma, Object.fromEntries(features), language), expected ?? undefined, lemma);
  }
  assert.equal(inflect('сервис', { Case: 'Ins', Number: 'Plur' }), 'сервисами');
  assert.equal(inflect('два слова', { Number: 'Plur' }, 'ru'), undefined);
  observe('inflection', 'inflectionUsesRequestedFeatures', name);
});

test('number agreement handles Russian endings, teens, signs, and fractions', ({ name }) => {
  for (const [language, lemma, number, expected] of fixture.quantities) {
    assert.equal(agreeWithNumber(lemma, number, language), expected, `${number} ${lemma}`);
  }
  for (const number of [NaN, Infinity, -(2 ** 53)]) {
    assert.equal(agreeWithNumber('год', number), undefined);
  }
  observe('agreement', 'numberAgreementMatchesCardinalQuantity', name);
});

test('the installed JavaScript API opens only the language used and reuses it', ({ name }) => {
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const paths = [];
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (String(file).includes('/data/natural-language-morphology/')) {
        paths.push(String(file).split('/').at(-1));
      }
      return read(file, ...args);
    };
    syncBuiltinESMExports();
    const { analyzeMorphology, inflect } = await import('meta-language');
    assert.deepEqual(paths, []);
    analyzeMorphology('１２', 'fr');
    assert.deepEqual(paths, []);
    analyzeMorphology('children', 'en');
    inflect('child', { Number: 'Plur' }, 'English');
    assert.deepEqual(paths, ['en.lino.gz', 'en-suffixes.lino.gz']);
    analyzeMorphology('chevaux', 'fr');
    assert.deepEqual(paths, ['en.lino.gz', 'en-suffixes.lino.gz', 'fr.lino.gz', 'fr-suffixes.lino.gz']);
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: new URL('../', import.meta.url), stdio: 'pipe',
  });
  observe('lazy', 'dataLoadedOnlyOnFirstUseOfSelectedLanguage', name);
});

test('both packages ship the same attributed language profiles', ({ name }) => {
  for (const [language] of fixture.vocabulary) {
    for (const label of [language, `${language}-suffixes`]) {
      const read = (runtime) => readFileSync(new URL(
        `../../${runtime}/src/data/natural-language-morphology/${label}.lino.gz`, import.meta.url));
      const javascript = read('js');
      assert.deepEqual(javascript, read('rust'), label);
      const links = gunzipSync(javascript).toString('utf8');
      assert.match(links, /contributors, CC BY(?:-SA)? [34]\.0/u);
      if (language === 'ru') assert.match(links, /meta-ontology contributors, Unlicense/u);
    }
  }
  assert.ok(analyzeMorphology('маму', 'ru').some(({ lemma, upos, features }) =>
    lemma === 'мама' && upos === 'NOUN' && features.includes('Case=Acc')));
  observe('data', 'packagesCarryIdenticalAttributedMorphology', name);
});
