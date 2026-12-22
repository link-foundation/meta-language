import assert from 'node:assert/strict';
import test from 'node:test';

import { readProjectData } from '../scripts/project-data.mjs';
import { emitPest } from '../src/grammar-emitters/pest.js';
import { GrammarImportError } from '../src/grammar-importers/common.js';
import { importPest } from '../src/grammar-importers/pest.js';
import { parseGrammarLinks, renderGrammarLinks } from '../src/grammar-links.js';
import { createGrammarParser } from '../src/grammar-runtime.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/pest-built-in-rules.lino';
const fixtures = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

for (const group of ['ascii', 'unicode', 'boundaries', 'trivia']) {
  test(`Pest ${group} behavior survives Links and Pest round trips`, (context) => {
    for (const { grammar, accept, reject } of fixtures[group]) {
      const imported = importPest(grammar);
      assert.deepEqual(imported.undefinedNonterminals(), [], grammar);
      const restored = parseGrammarLinks(renderGrammarLinks(imported));
      assert.deepEqual(restored.normalized(), imported.normalized(), grammar);
      const reimported = importPest(emitPest(restored).source);
      assert.deepEqual(reimported.normalized(), imported.normalized(), grammar);
      for (const candidate of [imported, restored, reimported]) {
        const parser = createGrammarParser(candidate);
        for (const [expected, inputs] of [[true, accept], [false, reject]]) {
          for (const input of inputs) {
            assert.equal(parser.parseTree(input).ok, expected, `${grammar}, input ${JSON.stringify(input)}`);
          }
        }
      }
    }
    recordIssue195Observations({
      requirementId: `I195-PEST-BUILT-IN-RULES-${group.toUpperCase()}`,
      suffix: 'behavior',
      fixtureId: `pest-built-in-rules:${group}`,
      fixtureFile,
      assertions: ['pestMatchesExpectedInputs', 'pestBehaviorSurvivesRoundTrip'],
      testName: context.name,
    });
  });
}

test('Pest reports unknown rules and unsupported stack constructs during import', (context) => {
  for (const { grammar, message } of fixtures.errors) {
    const stack = message.startsWith('unsupported construct ');
    const detail = stack ? message.slice('unsupported construct '.length) : message;
    assert.throws(() => importPest(grammar), (error) =>
      error instanceof GrammarImportError && error.format === 'peg'
      && error.kind === (stack ? 'unsupported' : 'parse')
      && error.message === `peg import ${stack ? 'unsupported construct' : 'parse error'}: ${detail}`, grammar);
  }
  recordIssue195Observations({
    requirementId: 'I195-PEST-BUILT-IN-RULES-ERRORS',
    suffix: 'behavior',
    fixtureId: 'pest-built-in-rules:errors',
    fixtureFile,
    assertions: ['pestImportReportsConsistentDiagnostics'],
    testName: context.name,
  });
});
