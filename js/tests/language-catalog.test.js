import { checkProjectData, readProjectData, resolveProjectDataPath } from '../scripts/project-data.mjs';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  buildLanguageCatalog,
  formatLanguageCatalog,
  nativeGrammarRustSource,
} from '../scripts/build-language-catalog.mjs';
import { nativeOracleBaseline, nativeOracleBaselineRustSource } from '../scripts/native-oracle-baselines.mjs';
import { GRAMMAR_LOCK } from '../src/programming-language-parser.js';
import {
  LANGUAGE_CATALOG,
  LinkNetwork,
  canonicalLanguageName,
  grammarProvenance,
  languageCandidatesForPath,
  languageEntry,
  languageForPath,
} from '../src/index.js';

const inventory = readProjectData(new URL('../../parity/language-grammar-inventory.json', import.meta.url));

test('native oracle tuples end with the identifier expected by both Rust macros', async () => {
  const generated = nativeOracleBaselineRustSource();
  const directory = new URL('../../rust/oracles/native-source-oracles/', import.meta.url);
  assert.equal(await readFile(new URL('baselines.rs', directory), 'utf8'), generated);
  const tuples = generated.split('    (\n').slice(1);
  assert.ok(tuples.length > 0);
  for (const tuple of tuples) assert.match(tuple, /\n        \w+_baseline\n    \),/u);
});

test('the Rust native grammar embedding is generated for every inventory entry', async () => {
  const generated = nativeGrammarRustSource(inventory);
  assert.equal(await readFile(resolveProjectDataPath(new URL('../../rust/src/data/native-grammar-texts.rs', import.meta.url)), 'utf8'), generated);
  const files = [...generated.matchAll(/include_str!\("([^"]+)"\)/gu)].map(([, file]) => file);
  assert.deepEqual(files, Object.values(inventory.nativeGrammars).map(({ grammar }) => `native-grammars/${grammar.split('/').pop()}`).sort());
  assert.throws(() => nativeGrammarRustSource({ nativeGrammars: { one: { grammar: 'one/a.lino' }, two: { grammar: 'two/a.lino' } } }), /unique/u);
});

test('language catalog is generated from the inventory and shipped identically to Rust', async () => {
  const catalog = buildLanguageCatalog(inventory, GRAMMAR_LOCK);
  const generated = formatLanguageCatalog(catalog);
  const javascriptCatalog = new URL('../src/data/language-catalog.json', import.meta.url);
  const shipped = await readFile(resolveProjectDataPath(javascriptCatalog), 'utf8');
  const rust = await readFile(
    resolveProjectDataPath(new URL('../../rust/src/data/language-catalog.json', import.meta.url)),
    'utf8',
  );
  assert.deepEqual(readProjectData(javascriptCatalog), JSON.parse(generated));
  assert.equal(checkProjectData(javascriptCatalog, catalog), true);
  assert.equal(rust, shipped);
  assert.deepEqual(
    LANGUAGE_CATALOG.languages.map(({ name }) => name),
    inventory.languages.map(({ name }) => name),
  );
});

test('the catalog keeps immutable sources, licenses, independent corpora and embedded paths', async () => {
  const registered = readProjectData(new URL('../../parity/grammars/sources.json', import.meta.url)).sources;
  for (const language of inventory.languages) {
    const entry = languageEntry(language.name);
    const sources = registered.filter((source) => source.native === language.nativeGrammar || (language.grammars ?? []).includes(source.language));
    assert.deepEqual(entry.grammarSources.map(({ id }) => id), sources.map(({ id }) => id), language.name);
    for (const [index, source] of sources.entries()) {
      const recorded = entry.grammarSources[index];
      for (const field of ['repository', 'revision', 'sha256', 'license', 'corpus', 'scanner', 'patch']) {
        assert.deepEqual(recorded[field], source[field], `${language.name} ${source.id} ${field}`);
      }
      if (source.licenseFile) {
        const bytes = await readFile(resolveProjectDataPath(new URL(`../../${source.licenseFile}`, import.meta.url)));
        assert.equal(recorded.licenseSha256, createHash('sha256').update(bytes).digest('hex'));
      }
    }
    assert.deepEqual(entry.embeddedLanguages, inventory.embeddedLanguagePaths
      .filter(({ host }) => host === language.name).flatMap(({ targets }) => targets));
  }
});

test('language editions remain separate from grammar releases and dialect boundaries', () => {
  const sample = structuredClone(inventory);
  const language = sample.languages.find(({ name }) => name === 'JavaScript');
  language.versions = ['specified language version'];
  language.editions = ['specified language edition'];
  language.dialects = ['specified language dialect'];
  const catalog = buildLanguageCatalog(sample, GRAMMAR_LOCK);
  const generated = catalog.languages.find(({ name }) => name === 'JavaScript');
  assert.deepEqual(generated.versions, language.versions);
  assert.deepEqual(generated.editions, language.editions);
  assert.deepEqual(generated.dialects, language.dialects);
  assert.equal(generated.grammars[0].version, inventory.nativeGrammars[language.nativeGrammar].version);
  generated.editions.push('consumer edit');
  assert.equal(language.editions.length, 1);
  assert.equal(catalog.languages.filter(({ family }) => family === 'sql').length,
    inventory.languages.filter(({ family }) => family === 'sql').length);
});

test('every inventory name and alias resolves case-insensitively to its language', () => {
  for (const language of inventory.languages) {
    for (const alias of [language.name, ...language.aliases]) {
      assert.equal(canonicalLanguageName(alias), language.name, alias);
      assert.equal(canonicalLanguageName(alias.toUpperCase()), language.name, alias);
      assert.equal(languageEntry(alias).name, language.name, alias);
    }
  }
  assert.equal(canonicalLanguageName('klingon'), undefined);
});

test('every registered extension dispatches to its language', () => {
  for (const language of inventory.languages) {
    for (const extension of inventory.extensionDispatch[language.name]) {
      const path = `src/Fixture${extension.toUpperCase()}`;
      assert.ok(languageCandidatesForPath(path).includes(language.name), `${language.name} ${extension}`);
      const owners = inventory.languages.filter(({ name }) =>
        inventory.extensionDispatch[name].includes(extension));
      // A shared suffix (every SQL dialect accepts .sql) selects the first
      // registered owner; a unique suffix selects its language exactly.
      assert.equal(languageForPath(path), owners[0].name, `${language.name} ${extension}`);
    }
  }
  assert.equal(languageForPath('schema.sql'), 'sql-ansi');
  assert.equal(languageForPath('schema.postgres.sql'), 'sql-postgres');
  assert.equal(languageForPath('proc.TSQL'), 'sql-server');
  assert.deepEqual(languageCandidatesForPath('q.sql'), [
    'sql-ansi',
    'sql-postgres',
    'sql-mysql',
    'sql-sqlite',
    'sql-server',
    'sql-oracle',
    'sql-bigquery',
    'sql-snowflake',
  ]);
  assert.equal(languageCandidatesForPath('q.mysql.sql')[0], 'sql-mysql');
  assert.equal(languageForPath('README'), undefined);
  assert.equal(languageForPath('archive.tar.gz'), undefined);
});

test('grammar provenance names the locked grammar versions and parser digests', async () => {
  for (const language of inventory.languages) {
    const provenance = grammarProvenance(language.name);
    assert.deepEqual(
      provenance.map(({ id }) => id),
      language.nativeGrammar
        ? [language.nativeGrammar]
        : [...(language.grammars ?? []), ...(language.builtinGrammar ? [language.builtinGrammar] : [])],
      language.name,
    );
    if (language.nativeGrammar) {
      // A native grammar is recorded with the digest of its Links Notation
      // text, and its tree-sitter grammars stay pinned as its oracles.
      const declared = inventory.nativeGrammars[language.nativeGrammar];
      const text = await readFile(resolveProjectDataPath(new URL(`../../${declared.grammar}`, import.meta.url)));
      assert.equal(provenance[0].version, declared.version);
      assert.equal(provenance[0].parserSha256, createHash('sha256').update(text).digest('hex'));
      const baseline = nativeOracleBaseline(provenance[0]);
      assert.deepEqual(
        languageEntry(language.name).oracleGrammars.map(({ id, version, parserSha256 }) => [id, version, parserSha256]),
        language.grammars.map((id) => {
          const { version, parserSha256 } = baseline?.grammar.id === id ? baseline.grammar : GRAMMAR_LOCK.grammars[id];
          return [id, version, parserSha256];
        }),
        language.name,
      );
      continue;
    }
    for (const grammar of provenance) {
      if (grammar.id === language.builtinGrammar) {
        // A built-in grammar is recorded with the digest of its specification.
        const declared = inventory.builtinGrammars[grammar.id];
        const specification = await readFile(resolveProjectDataPath(new URL(`../../${declared.specification}`, import.meta.url)));
        assert.equal(grammar.version, declared.version);
        assert.equal(grammar.parserSha256, createHash('sha256').update(specification).digest('hex'));
        continue;
      }
      const locked = GRAMMAR_LOCK.grammars[grammar.id];
      assert.equal(grammar.version, locked.version);
      assert.equal(grammar.parserSha256, locked.parserSha256);
    }
  }
});

test('the catalog ships each native grammar as the text the inventory declares', async () => {
  const ids = inventory.languages.filter(({ nativeGrammar }) => nativeGrammar).map(({ nativeGrammar }) => nativeGrammar);
  assert.deepEqual(Object.keys(LANGUAGE_CATALOG.nativeGrammars), Object.keys(inventory.nativeGrammars));
  const expectedIds = Object.keys(inventory.nativeGrammars).flatMap((id) => id === 'native-sql' ? Array(8).fill(id) : id === 'native-xml' ? Array(2).fill(id) : [id]);
  assert.deepEqual([...ids].sort(), expectedIds.sort());
  assert.deepEqual(inventory.languages.filter(({ nativeGrammar }) => nativeGrammar === 'native-sql').map(({ name }) => name).sort(),
    ['sql-ansi', 'sql-postgres', 'sql-mysql', 'sql-sqlite', 'sql-server', 'sql-oracle', 'sql-bigquery', 'sql-snowflake'].sort());
  assert.deepEqual(inventory.languages.filter(({ nativeGrammar }) => nativeGrammar === 'native-xml').map(({ name }) => name).sort(), ['DOCX', 'XML']);
  for (const [id, declared] of Object.entries(inventory.nativeGrammars)) {
    const shipped = LANGUAGE_CATALOG.nativeGrammars[id];
    const text = await readFile(resolveProjectDataPath(new URL(`../../${declared.grammar}`, import.meta.url)), 'utf8');
    assert.equal(await readFile(resolveProjectDataPath(new URL(`../src/data/${shipped.file}`, import.meta.url)), 'utf8'), text, id);
    assert.equal(await readFile(resolveProjectDataPath(new URL(`../../rust/src/data/${shipped.file}`, import.meta.url)), 'utf8'), text, id);
    assert.deepEqual(
      [shipped.hidden, shipped.anonymous, shipped.extras],
      [declared.hidden, declared.anonymous, declared.extras],
      id,
    );
  }
});

test('extension dispatch parses through the ordinary API with the dispatched grammar', () => {
  const source = 'fn main() {}\n';
  const network = LinkNetwork.parse(source, languageForPath('main.rs'));
  assert.equal(network.reconstructText(), source);
  assert.ok(network.links().some((link) => link.metadata().term === 'function_item'));
});

test('parsed networks record the grammar provenance of every language they parse', () => {
  for (const language of inventory.languages.filter(({ name }) => grammarProvenance(name).length)) {
    const network = LinkNetwork.parse(language.source, language.name);
    const recorded = network
      .parseGrammars()
      .filter((grammar) => grammar.language === language.name)
      .map(({ id, version, parserSha256 }) => ({ id, version, parserSha256 }));
    assert.deepEqual(recorded, grammarProvenance(language.name), language.name);
    assert.equal(network.reconstructText(), language.source, language.name);
  }
  const markdown = inventory.languages.find(({ name }) => name === 'Markdown');
  const network = LinkNetwork.parse(markdown.source, 'Markdown');
  const expected = ['Markdown', 'JavaScript', 'HTML'].flatMap((language) =>
    grammarProvenance(language).map((grammar) => ({ language, ...grammar })),
  );
  assert.deepEqual(network.parseGrammars(), expected);
  assert.deepEqual(
    LinkNetwork.parse('plain text\n', 'txt').parseGrammars(),
    grammarProvenance('txt').map((grammar) => ({ language: 'txt', ...grammar })),
  );
});
