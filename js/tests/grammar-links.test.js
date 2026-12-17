import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { compileGrammar, parseGrammarLinks, renderFlatGrammarLinks, renderGrammarLinks } from '../src/index.js';

test('a sole named grammar document wraps the original records', () => {
  const flat = '(grammar (start s))\n(rule s normal (literal x))\n';
  const document = 'grammar-document:\n  grammar\n    start s\n  rule s normal\n    literal x\n';
  assert.equal(renderGrammarLinks(parseGrammarLinks(flat)), document);
  assert.equal(parseGrammarLinks(document).startRule().name, 's');
  assert.equal(renderGrammarLinks(parseGrammarLinks(document), { flat: true }), flat);
  for (const malformed of [document + document, flat + document, document + flat,
    document.replace('grammar-document', 'other'), document.replace('start s', 'start absent')]) {
    assert.throws(() => parseGrammarLinks(malformed), /links:/u);
  }
});

test('mixed words, singleton operations and UTF-8 bytes survive executable document replay', () => {
  const flat = '(grammar (start s))\n(scanner foo (tokens bar) (operations))\n'
    + '(rule s normal (seq (literal %C3%A9) any (literal x)))\n';
  const document = 'grammar-document:\n  grammar\n    start s\n  scanner foo\n    tokens bar\n    (operations)\n'
    + '  rule s normal\n    seq (literal %C3%A9) any\n      literal x\n';
  const original = parseGrammarLinks(flat);
  assert.equal(renderGrammarLinks(original), document);
  const restored = parseGrammarLinks(document);
  assert.equal(renderFlatGrammarLinks(restored), flat);
  const parser = compileGrammar(restored);
  const result = parser.parseTree('é!x');
  assert.equal(result.ok, true);
  assert.equal(result.tree.end, 4);
  assert.deepEqual(result.tree, compileGrammar(original).parseTree('é!x').tree);
  assert.equal(parser.parseTree('é!y').ok, false);
});

test('shipped native grammars retain every record through indented Links', () => {
  const directory = new URL('../../parity/grammars/native/', import.meta.url);
  const files = readdirSync(directory).filter(name => name.endsWith('.lino'));
  assert.ok(files.length > 0);
  for (const name of files) {
    const flat = readFileSync(new URL(name, directory), 'utf8');
    const document = renderGrammarLinks(parseGrammarLinks(flat));
    assert.equal(renderFlatGrammarLinks(parseGrammarLinks(document)), flat, name);
  }
});
