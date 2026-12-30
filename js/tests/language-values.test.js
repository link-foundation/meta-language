import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LinkNetwork, LinkType } from '../src/index.js';
import { readProjectData } from '../scripts/project-data.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/natural-language-values.lino';
const fixture = readProjectData(new URL('../../' + fixtureFile, import.meta.url));

test('both packages ship the same value grammar', () => {
  const grammar = runtime => readFileSync(new URL('../../' + runtime + '/src/data/natural-language-values.lino', import.meta.url));
  assert.deepEqual(grammar('js'), grammar('rust'));
});

for (const [group, cases] of Object.entries(fixture)) {
  test('natural language values ' + group, context => {
    const prefix = '📌 Ж\n';
    for (const [language, phrase, term] of cases) {
      const network = LinkNetwork.parse(prefix + phrase + '!', language);
      const values = network.links().map(link => link.metadata()).filter(metadata =>
        metadata.linkType === LinkType.Semantic && metadata.term === term && metadata.language === language);
      assert.ok(values.some(({ span: { byteRange } }) => byteRange.start === Buffer.byteLength(prefix)
        && byteRange.end === Buffer.byteLength(prefix + phrase)), phrase + ' ' + term);
    }
    recordIssue195Observations({ requirementId: 'I195-VALUES-' + group.toUpperCase(), suffix: 'behavior',
      fixtureId: 'values:' + group, fixtureFile, assertions: [group], testName: context.name });
  });
}

test('preserve decimal and calendar readings and implicit scale coefficients', () => {
  for (const [language, phrase, term] of [
    ['English', '1.2345', 'value:number 1.2345'],
    ['English', '1.2345', 'value:date "2345-01"'],
    ['English', '$1.2345', 'value:money {"min":1.2345,"max":1.2345,"currency":"USD"}'],
    ['English', '1.2345 years', 'value:duration {"months":14.814}'],
    ['Russian', 'тысяча рублей', 'value:money {"min":1000,"max":1000,"currency":"RUB"}'],
    ['Russian', 'миллион рублей', 'value:money {"min":1000000,"max":1000000,"currency":"RUB"}'],
    ['Russian', 'тысяче', 'value:number 1000'],
    ['Russian', 'миллион тысяча пять', 'value:number 1001005'],
    ['English', 'zero thousand', 'value:number 0'],
    ['English', '0 million', 'value:number 0'],
  ]) {
    const network = LinkNetwork.parse(phrase, language);
    assert.ok(network.links().some(link => {
      const metadata = link.metadata();
      return metadata.linkType === LinkType.Semantic && metadata.term === term
        && metadata.span.byteRange.start === 0 && metadata.span.byteRange.end === Buffer.byteLength(phrase);
    }), phrase + ' ' + term);
  }
  for (const phrase of ['k', 'к', 'тыс.', 'млн.']) {
    const network = LinkNetwork.parse(phrase, 'Russian');
    assert.ok(!network.links().some(link => link.metadata().term?.startsWith('value:')), phrase);
  }
});

test('reject invalid calendar days and incompatible currency bounds', () => {
  for (const phrase of ['constructor __proto__', '2023-02-29', '31.04.2024', '$5–7 EUR', '5 ZZZ']) {
    const network = LinkNetwork.parse(phrase, 'English');
    const terms = network.links().map(link => link.metadata().term);
    assert.ok(!terms.some(term => /^value:(?:money|date)/u.test(term)), phrase);
  }
});
