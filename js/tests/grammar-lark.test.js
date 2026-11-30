// JavaScript twins of rust/tests/unit/grammar_import_lark.rs and
// rust/tests/integration/grammar_import_lark.rs, with the same expectations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { readProjectData } from '../scripts/project-data.mjs';
import { deserializeGrammar, serializeGrammar } from '../src/grammar.js';
import { emitLark } from '../src/grammar-emitters/lark.js';
import { GrammarImportError } from '../src/grammar-importers/common.js';
import { importLark } from '../src/grammar-importers/lark.js';
import { parseGrammarLinks, renderGrammarLinks } from '../src/grammar-links.js';
import { checkGrammarRoundTrip } from '../src/grammar-round-trip.js';
import { createGrammarParser } from '../src/grammar-runtime.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';
import { renderGrammarRule } from './support/render-grammar-expression.js';

const covering = readFileSync(
  new URL('../../rust/tests/fixtures/grammar/lark/covering.lark', import.meta.url),
  'utf8',
);
const fixtureFile = 'parity/fixtures/lark-regular-expression-terminals.lino';
const regexTerminals = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

for (const group of ['matching', 'flags']) {
  test(`Lark regex terminal ${group} survives Links and Lark round trips`, (context) => {
    for (const { grammar, accept, reject } of regexTerminals[group]) {
      const imported = importLark(grammar);
      const restored = parseGrammarLinks(renderGrammarLinks(imported));
      assert.deepEqual(restored.normalized(), imported.normalized(), grammar);
      const { source } = emitLark(restored);
      const reimported = importLark(source);
      assert.equal(emitLark(reimported).source, source, grammar);
      for (const candidate of [imported, restored, reimported]) {
        const parser = createGrammarParser(candidate);
        for (const [expected, inputs] of [[true, accept], [false, reject]]) {
          for (const input of inputs) {
            assert.equal(parser.parseTree(input).ok, expected, `${grammar}: ${JSON.stringify(input)}`);
          }
        }
      }
    }
    recordIssue195Observations({
      requirementId: `I195-LARK-REGEX-${group.toUpperCase()}`,
      suffix: 'behavior',
      fixtureId: `lark-regular-expression-terminals:${group}`,
      fixtureFile,
      assertions: ['regexMatchesExpectedInputs', 'regexBehaviorSurvivesRoundTrip'],
      testName: context.name,
    });
  });
}

test('Lark regex terminal survives a mutated round trip', () => {
  const report = checkGrammarRoundTrip('start: /\\d+/', {
    importGrammar: importLark, emitGrammar: emitLark, accepts: ['123'], rejects: ['\\d+'],
  });
  assert.deepEqual(report.failures, []);
});

test('Lark refuses unsupported regex constructs at their UTF-8 byte offsets', (context) => {
  for (const { grammar, byte, message } of regexTerminals.errors) {
    assert.throws(() => importLark(grammar), (error) =>
      error instanceof GrammarImportError && error.format === 'lark'
      && error.message.includes(message) && error.message.endsWith(`at byte ${byte}`), grammar);
  }
  recordIssue195Observations({
    requirementId: 'I195-LARK-REGEX-ERRORS',
    suffix: 'behavior',
    fixtureId: 'lark-regular-expression-terminals:errors',
    fixtureFile,
    assertions: ['regexImportErrorHasLocation'],
    testName: context.name,
  });
});

test('Lark emitter checks retained regex spelling against the executable expression', () => {
  const grammar = importLark('start: /abc/i');
  grammar.startRule().expression.item.item = { kind: 'literal', value: 'other' };
  assert.throws(() => emitLark(grammar), /regex source does not describe the current terminal/);
});

test('imports covering lark fixture', () => {
  const grammar = importLark(covering);

  assert.equal(grammar.sourceFormat, 'lark');
  assert.equal(grammar.startRule()?.name, 'start');
  assert.deepEqual(
    grammar.ruleNames(),
    ['start', 'item', 'trailer', 'WORD', 'NUMBER', 'WS', '_ignore'],
  );
  assert.equal(grammar.rule('start').kind, 'normal');
  assert.equal(grammar.rule('item').kind, 'silent');
  assert.equal(grammar.ruleDocs.get('item'), 'inline');
  assert.equal(grammar.rule('WORD').kind, 'token');
  assert.equal(grammar.ruleDocs.get('_ignore'), '%ignore');

  assert.deepEqual(grammar.rule('start').expression, {
    kind: 'seq',
    items: [
      { kind: 'ref', name: 'item' },
      {
        kind: 'repeat0',
        item: {
          kind: 'seq',
          items: [{ kind: 'literal', value: ',' }, { kind: 'ref', name: 'item' }],
        },
      },
      { kind: 'optional', item: { kind: 'ref', name: 'trailer' } },
    ],
  });
  assert.deepEqual(grammar.rule('item').expression, {
    kind: 'choice',
    items: [
      { kind: 'ref', name: 'WORD' },
      { kind: 'repeat', item: { kind: 'ref', name: 'NUMBER' }, min: 2, max: 2 },
    ],
    ordered: false,
  });
  assert.deepEqual(grammar.rule('WORD').expression, {
    kind: 'charClass',
    items: [{ kind: 'range', start: 'A', end: 'Z' }],
    negated: false,
  });
  assert.deepEqual(grammar.rule('trailer').expression, {
    kind: 'token',
    item: {
      kind: 'capture',
      label: 'Lark regular expression /[a-z]+/',
      item: {
        kind: 'repeat1',
        item: { kind: 'charClass', items: [{ kind: 'range', start: 'a', end: 'z' }], negated: false },
      },
    },
  });
  assert.deepEqual(grammar.undefinedNonterminals(), []);

  // The runtime-neutral rendering used by the shared parity fixtures.
  assert.equal(
    renderGrammarRule(grammar.rule('start')),
    'normal seq(ref(item), repeat0(seq(literal(","), ref(item))), optional(ref(trailer)))',
  );
});

test('prefers conventional start rule over first lark rule', () => {
  const grammar = importLark(`
other: "x"
start: other
`);

  assert.equal(grammar.startRule()?.name, 'start');
});

test('malformed lark reports parse error', () => {
  assert.throws(() => importLark('start: [unterminated'), (error) =>
    error instanceof GrammarImportError && error.kind === 'parse' && error.format === 'lark');
});

test('unresolved lark import reports unsupported error', () => {
  assert.throws(() => importLark('%import common.WS'), (error) =>
    error instanceof GrammarImportError &&
    error.kind === 'unsupported' &&
    error.format === 'lark' &&
    error.construct === '%import');
});

// JavaScript has no links encoder for grammars; the serialized grammar
// document is its round-trip representation.
test('imported lark grammar survives serialization round trip', () => {
  const grammar = importLark(covering);

  const restored = deserializeGrammar(serializeGrammar(grammar));

  assert.deepEqual(restored.normalized(), grammar.normalized());
});
