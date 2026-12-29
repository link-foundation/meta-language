import assert from 'node:assert/strict';
import test from 'node:test';
import { ByteRange, Point, SourceSpan, createGrammarParser, importEbnf, importPest, LinkFlags, LinkNetwork, LinkQuery, LinkType, parseGrammarLinks, renderSyntaxTree } from '../src/index.js';
import { readProjectData } from '../scripts/project-data.mjs';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/grammar-search.lino';
const fixtures = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

const assertions = {
  spans: ['grammarSearchSpansAndTrees', 'wholeInputParsingPreserved'],
  policy: ['grammarSearchMatchPolicy'],
  boundaries: ['grammarSearchUnicodeBoundaries'],
  captures: ['grammarSearchNamedCaptures'],
  network: ['grammarSearchUsesLinkQuery'],
};

function bytesOf(source, { start, end, text }) {
  assert.equal(source.slice(start, end), text);
  return [Buffer.byteLength(source.slice(0, start)), Buffer.byteLength(source.slice(0, end)), text];
}

for (const [group, cases] of Object.entries(fixtures)) {
  test(`grammar search ${group}`, context => {
    for (const { grammar, format, source, options, expected, accepted, captured, spanned, missingSuffix, foreignSuffix, repeatedToken } of cases) {
      const readGrammar = format === 'pest' ? importPest : format === 'links' ? parseGrammarLinks : importEbnf;
      const parser = createGrammarParser(readGrammar(grammar));
      let hits;
      if (group === 'network') {
        const network = new LinkNetwork();
        const sourceSpan = (start, end) => new SourceSpan(new ByteRange(start, end), new Point(0, start), new Point(0, end));
        const span = spanned ? sourceSpan(1, Buffer.byteLength(source) + 1) : undefined;
        if (spanned) {
          network.insertSourceToken('Markdown', '!', sourceSpan(0, 1));
          network.insertSourceToken('Markdown', ' '.repeat(Buffer.byteLength(source)), span);
        }
        const token = network.insertSourceToken('Markdown', source, span);
        network.insertSourceToken('HTML', '(от)');
        const children = [token];
        if (repeatedToken) children.push(token);
        if (missingSuffix !== undefined) {
          children.push(network.insertSourceToken('Markdown', missingSuffix, undefined, LinkFlags.clean().withMissing(true)));
        }
        if (foreignSuffix !== undefined) children.push(network.insertSourceToken('HTML', foreignSuffix));
        const linkId = options.capture ? network.insertSyntaxNode('Markdown', 'paragraph', children, { span }) : token;
        if (options.capture) network.insertSyntaxNode('Markdown', 'document', [linkId]);
        const query = (options.capture ? LinkQuery.fromSexpression('(document (paragraph) @body)')
          : LinkQuery.byType(LinkType.SourceToken)).withLanguage('Markdown');
        const found = parser.findAllInNetwork(network, query, options);
        assert.deepEqual(found.map(hit => hit.linkId), expected.map(() => linkId));
        hits = found.map(hit => hit.matched);
      } else {
        hits = parser.findAll(source, options);
      }
      assert.deepEqual(hits.map(hit => bytesOf(source, hit)), expected, source);
      if (accepted) {
        assert.equal(parser.parseTree(source).ok, false);
        for (const phrase of accepted) assert.equal(parser.parseTree(phrase).ok, true);
        hits.forEach(({ tree }, index) => {
          assert.deepEqual([tree.start, tree.end], expected[index].slice(0, 2));
          assert.match(renderSyntaxTree(tree), /^\(price /u);
        });
      }
      if (captured) {
        assert.deepEqual(hits.map(hit => Object.fromEntries(Object.entries(hit.captures)
          .map(([name, spans]) => [name, spans.map(span => bytesOf(source, span))]))), captured);
      }
    }
    recordIssue195Observations({
      requirementId: `I195-GRAMMAR-SEARCH-${group.toUpperCase()}`,
      suffix: 'behavior',
      fixtureId: `grammar-search:${group}`,
      fixtureFile,
      assertions: assertions[group],
      testName: context.name,
    });
  });
}

test('grammar search fails explicitly when the specified rule or budget is unavailable', () => {
  const parser = createGrammarParser(importEbnf('start = "a" ;'));
  assert.throws(() => parser.findAll('', { rule: 'missing' }), { reason: 'reference' });
  assert.throws(() => parser.findAll('', { captures: ['missing'] }), { reason: 'reference' });
  assert.throws(() => parser.findAll('aaaa', { stepLimit: 4 }), { reason: 'stepLimit' });
  assert.throws(() => parser.findAll('a', { memoryLimit: 0 }), { reason: 'memoryBudget' });
});
