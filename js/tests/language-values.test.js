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

test('reject invalid calendar days and incompatible currency bounds', () => {
  for (const phrase of ['constructor __proto__', '2023-02-29', '31.04.2024', '$5–7 EUR', '5 ZZZ']) {
    const network = LinkNetwork.parse(phrase, 'English');
    const terms = network.links().map(link => link.metadata().term);
    assert.ok(!terms.some(term => /^value:(?:money|date)/u.test(term)), phrase);
  }
});
