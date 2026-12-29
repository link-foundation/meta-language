import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LinkNetwork, locate, wordNgramOverlap } from '../src/index.js';
import { readProjectData } from '../scripts/project-data.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/span-lookup.lino';
const fixtures = readProjectData(new URL('../../' + fixtureFile, import.meta.url));

function interval(prefix, text) {
  return { start: prefix.length, end: prefix.length + text.length, text };
}

for (const [group, cases] of Object.entries(fixtures)) {
  test('span lookup ' + group, context => {
    for (const item of cases) {
      const { source, fragment, left, right, n, expected } = item;
      if (group === 'overlap') {
        assert.deepEqual(wordNgramOverlap(left, right, n, item), expected.map(([a, b, c, d]) =>
          ({ left: interval(a, b), right: interval(c, d) })));
      } else {
        const network = LinkNetwork.parseLosslessText(source, 'Russian');
        assert.deepEqual(locate(network, fragment, item), expected.map(([before, text, normalizations, edits]) => ({
          ...interval(before, text), normalizations,
          edits: edits.map(([operation, sourceIndex, fragmentIndex, from, to]) =>
            ({ operation, sourceIndex, fragmentIndex, from, to })),
        })), source);
        assert.equal(network.reconstructText(), source);
      }
    }
    recordIssue195Observations({
      requirementId: 'I195-SPAN-LOOKUP-' + group.toUpperCase(), suffix: 'behavior',
      fixtureId: 'span-lookup:' + group, fixtureFile, assertions: [group], testName: context.name,
    });
  });
}

test('the published packages use the same lookup rules', () => {
  const rules = path => readFileSync(new URL(path + '/src/data/span-lookup.lino', import.meta.url));
  assert.deepEqual(rules('..'), rules('../../rust'));
});

test('Russian annotations preserve the literal source and offsets', () => {
  const source = 'Опыт работы — 5 лет в «Примере», ведущий инженер.';
  const fragment = '5 лет в "Примере", ведущий инженер';
  assert.equal(source.indexOf(fragment), -1);
  const network = LinkNetwork.parse(source, 'Russian');
  assert.deepEqual(locate(network, fragment), []);
  assert.deepEqual(locate(network, fragment, { normalize: ['quotes', 'whitespace'] }), [{
    ...interval('Опыт работы — ', '5 лет в «Примере», ведущий инженер'),
    normalizations: ['whitespace', 'quotes'], edits: [],
  }]);
  assert.equal(network.reconstructText(), source);
});

test('lookup includes source tokens inserted without spans', () => {
  const network = new LinkNetwork();
  network.insertSourceToken('Russian', '📌 5 лет в ');
  network.insertSourceToken('Russian', '«Примере»');
  assert.deepEqual(locate(network, 'лет в "Примере"', { normalize: ['quotes'] }), [
    { ...interval('📌 5 ', 'лет в «Примере»'), normalizations: ['quotes'], edits: [] },
  ]);
});

test('reject invalid lookup options and excessive edit bands', () => {
  const network = new LinkNetwork();
  network.insertSourceToken('English', 'word');
  for (const options of [{ normalize: ['unknown'] }, { unit: 'byte' }, { maxEdits: -1 },
    { maxEdits: 1.5 }, { maxEdits: Number.MAX_SAFE_INTEGER }]) {
    assert.throws(() => locate(network, 'word', options));
  }
  assert.throws(() => wordNgramOverlap('', '', 0), RangeError);
});

test('minimum scripts reproduce every admissible window for small strings', () => {
  // Independent unbanded distance oracle. Include repetitions and ambiguous alignments.
  function distance(a, b) {
    if (!a || !b) return a.length + b.length;
    if (a[0] === b[0]) return distance(a.slice(1), b.slice(1));
    return 1 + Math.min(distance(a.slice(1), b), distance(a, b.slice(1)), distance(a.slice(1), b.slice(1)));
  }
  for (const source of ['aba', 'aabb', 'baaab']) {
    const network = LinkNetwork.parseLosslessText(source, 'English');
    for (const fragment of ['a', 'ab', 'bbb', 'abba']) {
      for (const maxEdits of [1, 2]) {
        const hits = locate(network, fragment, { maxEdits });
        const expected = [];
        for (let start = 0; start < source.length; start++) {
          for (let end = start + 1; end <= source.length; end++) {
            const cost = distance(source.slice(start, end), fragment);
            if (cost <= maxEdits) expected.push([start, end, cost]);
          }
        }
        assert.deepEqual(hits.map(hit => [hit.start, hit.end, hit.edits.length]), expected);
        for (const { text, edits } of hits) {
          let output = '';
          let offset = 0;
          for (const edit of edits) {
            output += text.slice(offset, edit.sourceIndex);
            assert.equal(output.length, edit.fragmentIndex);
            assert.ok(text.startsWith(edit.from, edit.sourceIndex));
            offset = edit.sourceIndex + edit.from.length;
            output += edit.to;
          }
          assert.equal(output + text.slice(offset), fragment);
        }
      }
    }
  }
});
