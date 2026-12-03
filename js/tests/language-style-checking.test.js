import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  checkControlledLanguage,
  checkControlledLanguageWithMorphology,
  loadControlledLanguageProfile,
  parseControlledLanguageProfile,
  structuredDataToLino,
} from 'meta-language';
import { readProjectData } from '../scripts/project-data.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/controlled-language.lino';
const fixture = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

function observe(section, testName) {
  recordIssue195Observations({
    requirementId: `I195-CONTROLLED-LANGUAGE-${section.toUpperCase()}`,
    suffix: 'behavior', fixtureId: `controlled-language:${section}`, fixtureFile,
    assertions: [`controlledLanguage${section[0].toUpperCase()}${section.slice(1)}`], testName,
  });
}

test('the package loads and validates shared Links profiles', ({ name }) => {
  for (const [file, alias, language] of [['english', 'en', 'English'], ['russian', 'ru', 'Russian']]) {
    const packaged = (runtime) => readFileSync(new URL(`../../${runtime}/src/data/controlled-language-${file}.lino`, import.meta.url), 'utf8');
    assert.equal(packaged('js'), packaged('rust'));
    const profile = loadControlledLanguageProfile(alias);
    assert.equal(profile.language, language);
    assert.deepEqual(profile, parseControlledLanguageProfile(packaged('js')));
    profile.rules.maximumSentenceWords = 1;
    assert.equal(loadControlledLanguageProfile(alias).rules.maximumSentenceWords, 20);
  }
  assert.deepEqual(parseControlledLanguageProfile(structuredDataToLino(fixture.customProfile)), fixture.customProfile);
  assert.throws(() => loadControlledLanguageProfile('French'));
  for (const maximumSentenceWords of [0, -1, 1.5, 2 ** 53]) {
    const profile = { ...fixture.customProfile, rules: { ...fixture.customProfile.rules, maximumSentenceWords } };
    assert.throws(() => parseControlledLanguageProfile(structuredDataToLino(profile)));
  }
  assert.throws(() => parseControlledLanguageProfile('unrecognized format'));
  const profile = loadControlledLanguageProfile('en');
  const malformedProfile = { ...profile, forbidden: [{ lemma: 'word', replacement: '\uD800' }] };
  assert.throws(() => parseControlledLanguageProfile(structuredDataToLino(malformedProfile)));
  assert.throws(() => checkControlledLanguage('word.', malformedProfile));
  assert.throws(() => checkControlledLanguage('\0', profile));
  assert.throws(() => checkControlledLanguage('\uD800', profile));
  assert.throws(() => checkControlledLanguageWithMorphology('Open it.', profile, () => []));
  assert.throws(() => checkControlledLanguageWithMorphology('Open it.', profile, () => [[{ lemma: 'open', partOfSpeech: 'invalid' }], []]));
  observe('profile', name);
});

for (const section of ['vocabulary', 'sentence', 'voice', 'instruction', 'noun', 'diagnostics']) {
  test(`controlled language checks ${section} against the shared fixture`, ({ name }) => {
    const cases = fixture.cases.filter((entry) => entry.section === section);
    assert.ok(cases.length);
    for (const { source, language, rules, analyses, expected } of cases) {
      const profile = language === 'custom' ? fixture.customProfile : loadControlledLanguageProfile(language);
      const configured = { ...profile, rules: { ...profile.rules, ...rules } };
      const bytes = Buffer.from(source);
      const check = () => analyses ? checkControlledLanguageWithMorphology(source, configured, (words) =>
        words.map(({ text, start, end }) => {
          assert.equal(bytes.subarray(start, end).toString(), text);
          return analyses[text] ?? [];
        })) : checkControlledLanguage(source, configured);
      const result = check();
      assert.deepEqual(result.map((diagnostic) => ({
        ...diagnostic, text: bytes.subarray(diagnostic.start, diagnostic.end).toString(),
      })), expected, source);
      if (section === 'diagnostics') assert.deepEqual(check(), result);
    }
    observe(section, name);
  });
}
