import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readProjectData } from '../scripts/project-data.mjs';
import {
  DecoratorSet, compileGrammar, emitAbnf, emitAntlr, emitBnf, emitEbnf, emitGbnf, emitJsonSchema, emitLark,
  emitPest, emitTreeSitterJson, importGbnf, importJsonSchema,
  importLark, parseGrammarLinks, renderGrammarLinks, validateJson,
} from '../src/index.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/json-schema.lino';
const { cases, locations, unsupported, reverse } = readProjectData(new URL('../../' + fixtureFile, import.meta.url));

function verify(group, run) {
  test('JSON Schema ' + group, context => {
    run();
    recordIssue195Observations({
      requirementId: 'I195-JSON-SCHEMA-' + group.toUpperCase(), suffix: 'behavior',
      fixtureId: 'json-schema:' + group, fixtureFile, assertions: [group], testName: context.name,
    });
  });
}

for (const group of new Set(cases.map(item => item.group))) {
  verify(group, () => {
    for (const { schema, accept, reject } of cases.filter(item => item.group === group)) {
      const grammar = importJsonSchema(schema);
      assert.deepEqual(grammar.undefinedNonterminals(), []);
      assert.deepEqual(emitJsonSchema(parseGrammarLinks(renderGrammarLinks(grammar))), schema);
      if (group === 'decoding') {
        for (const emit of [emitBnf, emitEbnf]) {
          // These notations enumerate individual characters and bound that expansion.
          assert.throws(() => emit(grammar), /CharRange expands/u);
          assert.ok(emit(importJsonSchema(schema.properties.status)).source.length);
        }
        for (const emit of [emitAbnf, emitAntlr, emitPest, emitTreeSitterJson]) {
          assert.ok(emit(grammar).source.length, emit.name);
        }
      }
      const parsers = [grammar, importGbnf(emitGbnf(grammar).source), importLark(emitLark(grammar).source)].map(item => compileGrammar(item));
      for (const [valid, inputs] of [[true, accept], [false, reject]]) {
        for (const text of inputs) {
          assert.equal(validateJson(text, schema).valid, valid, 'validation ' + text);
          for (const [index, parser] of parsers.entries()) {
            assert.equal(parser.parseTree(text).ok, valid, ['native', 'GBNF', 'Lark'][index] + ' ' + text);
          }
        }
      }
    }
  });
}

verify('locations', () => {
  for (const { text, schema, errors } of locations) {
    const result = validateJson(text, schema);
    assert.equal(result.network.reconstructText(), text);
    assert.equal(result.valid, false);
    assert.equal(result.errors.length, errors.length, JSON.stringify(result.errors));
    for (const [index, { keyword, pointer, start, end, token }] of errors.entries()) {
      const issue = result.errors[index];
      assert.equal(issue.keyword, keyword, text);
      assert.equal(issue.pointer, pointer, text);
      assert.deepEqual(issue.span, { start, end }, text);
      assert.ok(issue.expected.includes(token), text);
      assert.deepEqual({ ...result.network.link(issue.link).metadata().span.byteRange }, { start, end });
    }
  }
});

verify('unsupported', () => {
  for (const schema of unsupported) {
    assert.throws(() => importJsonSchema(schema), /unsupported/u);
    assert.throws(() => validateJson('null', schema), /unsupported/u);
  }
});

verify('reverse', () => {
  assert.deepEqual(emitJsonSchema(importGbnf(reverse.source)), reverse.expected);
  assert.deepEqual(emitJsonSchema(importGbnf(reverse.bounded.source)), reverse.bounded.expected);
  assert.throws(() => emitJsonSchema(importGbnf(reverse.large)), /large sample language/u);
  const grammar = importJsonSchema(cases[0].schema);
  grammar.rules.delete('start');
  assert.throws(() => emitJsonSchema(grammar), /modified/u);
});

test('JSON Schema uses the same vocabulary and keyword decorators in both packages', () => {
  const source = readFileSync(new URL('../src/data/json-schema-decorators.lino', import.meta.url), 'utf8');
  // Rust requires percent-encoded keyword values even when JavaScript can read the raw text.
  assert.deepEqual(DecoratorSet.fromLino(source).toLino().split('\n').sort(), source.split('\n').sort());
  for (const file of ['json-schema-grammar.lino', 'json-schema-decorators.lino']) {
    assert.deepEqual(readFileSync(new URL('../src/data/' + file, import.meta.url)),
      readFileSync(new URL('../../rust/src/data/' + file, import.meta.url)));
  }
});

test('decoding cannot move property or prefix declarations across schema boundaries', () => {
  for (const [type, limit, declarations, text] of [
    ['object', { additionalProperties: false }, { properties: { x: true } }, '{"x":1}'],
    ['array', { items: false }, { prefixItems: [true] }, '[1]'],
  ]) {
    for (const [target, sibling] of [[limit, declarations], [declarations, limit]]) {
      for (const branch of [
        { $defs: { target }, $ref: '#/$defs/target' }, { anyOf: [target] }, { oneOf: [target] },
      ]) {
        const schema = { type, ...branch, ...sibling };
        assert.equal(validateJson(text, schema).valid, false);
        assert.throws(() => importJsonSchema(schema), /unsupported.*intersecting/u);
      }
    }
    const schema = { type, $defs: { target: { ...limit, ...declarations } }, $ref: '#/$defs/target' };
    assert.equal(compileGrammar(importJsonSchema(schema)).parseTree(text).ok, true);
  }
});
