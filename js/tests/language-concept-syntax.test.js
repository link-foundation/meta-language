import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveReferences, Parser } from 'links-notation';

import * as language from '../src/index.js';
import {
  HAWAII_ENTITY_SYNTAX,
  STATEHOOD_PROPOSITION_SYNTAX,
  UNITED_STATES_STATE_SYNTAX,
} from '../src/concept-ontology.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const data = 'src/data/concept-syntax.lino';
const source = read('js/' + data);
const fixtureFile = 'parity/fixtures/concept-syntax.lino';
const example = source + read(fixtureFile);

function record(group, context) {
  recordIssue195Observations({
    requirementId: 'I195-CONCEPT-SYNTAX-' + group.toUpperCase(), suffix: 'behavior',
    fixtureId: 'concept-syntax:' + group, fixtureFile, assertions: [group], testName: context.name,
  });
}

test('one spelling edit reaches both aliases and nested sentences without changing other sentences', context => {
  const syntax = language.resolveConceptSyntax(example.replace('English Hawaii', 'English "Hawaiʻi Island"'));
  assert.deepEqual(syntax.get('Q782'), [
    ['English', 'Hawaiʻi Island'], ['en', 'Hawaiʻi Island'], ['Russian', 'Гавайи'], ['ru', 'Гавайи'],
  ]);
  const network = new language.LinkNetwork();
  for (const [name, entries] of syntax) {
    for (const [alias, text] of entries) network.insertConceptExpression(name, alias, text);
  }
  for (const alias of ['English', 'en']) {
    assert.equal(network.reconstructConcept('statehood', alias), 'Hawaiʻi Island is a state.');
    assert.equal(network.reconstructConcept('report', alias), 'News: Hawaiʻi Island is a state.');
    assert.equal(network.reconstructConcept('unrelated', alias), 'Hello.');
    assert.equal(network.reconstructConcept('echo', alias), 'Hello Hello');
  }
  for (const alias of ['Russian', 'ru']) {
    assert.equal(network.reconstructConcept('statehood', alias), 'Гавайи это штат.');
    assert.equal(network.reconstructConcept('report', alias), 'Новости: Гавайи это штат.');
    assert.equal(network.reconstructConcept('unrelated', alias), 'Привет.');
    assert.equal(network.reconstructConcept('echo', alias), 'Привет Привет');
  }
  const question = language.resolveConceptSyntax(example
    .replace('English " is a "', 'English " became a "')
    .replace('English state', 'English "US state"')
    .replace('literal "."', 'literal "?"'));
  assert.deepEqual(question.get('report'), [
    ['English', 'News: Hawaii became a US state?'], ['en', 'News: Hawaii became a US state?'],
    ['Russian', 'Новости: Гавайи это штат?'], ['ru', 'Новости: Гавайи это штат?'],
  ]);
  assert.equal(question.get('unrelated')[1][1], 'Hello?');
  assert.equal(question.get('echo')[1][1], 'Hello Hello');
  record('propagation', context);
});

test('both packages preserve all worked-example mappings, in order', context => {
  assert.equal(read('rust/' + data), source);
  resolveReferences(new Parser({ comments: false }).parse(example));
  const syntax = language.resolveConceptSyntax(example);
  const network = new language.LinkNetwork();
  network.seedStatehoodWorkedExample();
  for (const [name, legacy, english, russian] of [
    ['statehood', STATEHOOD_PROPOSITION_SYNTAX, 'Hawaii is a state.', 'Гавайи это штат.'],
    ['Q782', HAWAII_ENTITY_SYNTAX, 'Hawaii', 'Гавайи'],
    ['Q35657', UNITED_STATES_STATE_SYNTAX, 'state', 'штат'],
  ]) {
    const expected = [['English', english], ['en', english], ['Russian', russian], ['ru', russian]];
    assert.deepEqual(legacy, expected);
    assert.deepEqual(syntax.get(name), expected);
    for (const [alias, text] of expected) assert.equal(network.reconstructConcept(name, alias), text);
  }
  record('compatibility', context);
});

test('unknown and cyclic references include the ordered occurrence path', context => {
  const path = 'report[0] -> introduction[1] -> ';
  for (const [target, reason] of [['absent', 'unknown reference'], ['report', 'cycle']]) {
    const invalid = example.replace(/introduction:\n  English .*\n  Russian .*/u,
      'introduction:\n  sequence greeting ' + target);
    assert.throws(() => language.resolveConceptSyntax(invalid), {
      message: 'concept syntax: ' + reason + ' at ' + path + target,
    });
  }
  record('references', context);
});

test('reject duplicate identities, ambiguous aliases, missing spellings and malformed leaves', context => {
  for (const invalid of [
    example + 'Q782:\n  literal duplicate\n', example.replace('Russian ru', 'Russian en'),
    example.replace('  Russian Гавайи\n', ''), example.replace('English Hawaii', 'English Hawaii extra'),
    example.replace('literal "."', 'literal "." "."'), example.replace('Russian Гавайи', 'English Гавайи'),
    example + 'unused:\n  sequence unknown\n',
  ]) assert.throws(() => language.resolveConceptSyntax(invalid), /concept syntax/u);
  record('validation', context);
});
