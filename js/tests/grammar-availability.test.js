import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { readProjectData } from '../scripts/project-data.mjs';
import { LANGUAGE_CATALOG, LinkNetwork, checkLanguageAvailability } from '../src/index.js';
import { loadedGrammarIds } from '../src/programming-language-parser.js';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/language-grammar-inventory.lino';
const inventory = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));
const fallbackLanguages = inventory.languages.filter(({ javascript }) =>
  javascript.backend.startsWith('tree-sitter-'));
const javascriptDirectory = fileURLToPath(new URL('../', import.meta.url));

test.before(() => {
  execSync('npm run provision:grammars', { cwd: javascriptDirectory, encoding: 'utf8' });
});

test('default grammar availability reports missing and corrupt assets before parsing', context => {
  const grammarFiles = new Set(fallbackLanguages.flatMap(({ grammars }) =>
    grammars.map(id => `${id}.wasm.gz`)));
  const earlierRead = fs.readFileSync;
  let visibleMarkdown = false;
  let corruptYaml = false;
  const interceptedRead = context.mock.method(fs, 'readFileSync', (file, ...options) => {
    const name = basename(file instanceof URL ? fileURLToPath(file) : String(file));
    if (name === 'yaml.wasm.gz' && corruptYaml) return Buffer.from('not a gzip file');
    if (grammarFiles.has(name) && !(name === 'markdown.wasm.gz' && visibleMarkdown)) {
      throw Object.assign(new Error('missing fixture grammar'), { code: 'ENOENT' });
    }
    return earlierRead(file, ...options);
  });
  syncBuiltinESMExports();
  context.after(() => {
    interceptedRead.mock.restore();
    syncBuiltinESMExports();
  });

  const expected = new Map(fallbackLanguages.map(({ name, grammars }) => [name, grammars]));
  for (const { name, aliases } of LANGUAGE_CATALOG.languages) {
    const unavailableGrammarIds = expected.get(name) ?? [];
    for (const alias of [name, ...aliases]) {
      assert.deepEqual(checkLanguageAvailability(alias.toUpperCase()), {
        name, available: unavailableGrammarIds.length === 0, unavailableGrammarIds,
      });
    }
  }
  assert.equal(checkLanguageAvailability('unknown-grammar'), undefined);
  assert.throws(() => LinkNetwork.parse('key: value\n', 'YAML'), /npm run provision:grammars/u);

  visibleMarkdown = true;
  assert.deepEqual(checkLanguageAvailability('md'), {
    name: 'Markdown', available: false, unavailableGrammarIds: ['markdown_inline'],
  });
  corruptYaml = true;
  assert.equal(checkLanguageAvailability('yaml').available, false);
  assert.throws(() => LinkNetwork.parse('key: value\n', 'YAML'), { code: 'Z_DATA_ERROR' });
  assert.deepEqual(loadedGrammarIds(), []);

  recordIssue195Observations({
    requirementId: 'I195-DEFAULT-GRAMMAR-AVAILABILITY', suffix: 'behavior',
    fixtureId: 'runtime-grammars:catalog', fixtureFile,
    assertions: ['catalogAvailabilityResolvesAliases', 'unavailableComponentsReportedBeforeParsing'],
    testName: context.name,
  });
});

test('checkout provisioning stages every fallback grammar for parsing and packing', context => {
  const packedFiles = new Set(JSON.parse(execSync('npm pack --dry-run --json --ignore-scripts', {
    cwd: javascriptDirectory, encoding: 'utf8',
  }))[0].files.map(({ path }) => path));

  for (const { name, grammars, source } of fallbackLanguages) {
    assert.deepEqual(checkLanguageAvailability(name), { name, available: true, unavailableGrammarIds: [] });
    const network = LinkNetwork.parse(source, name);
    assert.equal(network.verifyFullMatch().isClean(), true, name);
    assert.equal(network.reconstructText(), source, name);
    for (const id of grammars) assert.ok(packedFiles.has(`src/vendor/grammars/${id}.wasm.gz`), id);
  }
  assert.ok([...packedFiles].every(path => !path.startsWith('oracles/')));

  recordIssue195Observations({
    requirementId: 'I195-NPM-RUNTIME-GRAMMAR-PACKAGE', suffix: 'behavior',
    fixtureId: 'runtime-grammars:checkout', fixtureFile,
    assertions: ['stagedGrammarsParseAndReconstruct', 'runtimeGrammarsIncludedInNpmPack'],
    testName: context.name,
  });
});
