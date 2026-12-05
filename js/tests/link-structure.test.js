import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LinkNetwork, LinkQuery, LinkType, SubstitutionRule, decodeStructuredDataLinks, encodeStructuredDataLinks, readStructuredDataLino } from 'meta-language';
import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/link-structure.lino';
const fixture = readFileSync(new URL(`../../${fixtureFile}`, import.meta.url), 'utf8');

if (process.env.GITHUB_ACTIONS === 'true' && !process.env.ISSUE_195_OBSERVATION_FILE) {
  const previousCommit = process.env.ISSUE_195_COMMIT;
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: new URL('../../', import.meta.url), encoding: 'utf8',
  }).trim();
  const directory = mkdtempSync(join(tmpdir(), 'meta-language-link-structure-'));
  const observations = join(directory, 'observations.lino');
  process.env.ISSUE_195_COMMIT = commit;
  process.env.ISSUE_195_OBSERVATION_FILE = observations;
  after(() => {
    try {
      if (existsSync(observations)) {
        for (const record of readFileSync(observations, 'utf8').trimEnd().split('\n')) {
          console.log(`Link structure observation: ${Buffer.from(`${record}\n`).toString('base64')}`);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      delete process.env.ISSUE_195_OBSERVATION_FILE;
      if (previousCommit === undefined) delete process.env.ISSUE_195_COMMIT;
      else process.env.ISSUE_195_COMMIT = previousCommit;
    }
  });
}

function observe(section, testName, file = fixtureFile) {
  recordIssue195Observations({
    requirementId: `I195-LINK-STRUCTURE-${section.toUpperCase()}`,
    suffix: 'behavior', fixtureId: `link-structure:${section}`, fixtureFile: file,
    assertions: [`linkStructure${section[0].toUpperCase()}${section.slice(1)}`], testName,
  });
}

test('ordered bisimulation ignores names, storage order and equivalent unfoldings', ({ name }) => {
  const graph = LinkNetwork.fromLino(fixture);
  const identity = name => graph.structuralIdentity(graph.findTerm(name));
  assert.equal(identity('Type'), 'link structure 1 [["relation",0,0]]');
  for (const name of ['first', 'second', 'тип']) assert.equal(identity(name), identity('Type'));
  assert.equal(identity('left'), 'link structure 1 [["relation",1,0],["concept"]]');
  assert.equal(identity('right'), 'link structure 1 [["relation",0,1],["concept"]]');
  assert.notEqual(identity('mixed'), identity('Type'));
  const reordered = LinkNetwork.fromLino(fixture.trimEnd().split('\n').reverse().join('\n'));
  assert.equal(reordered.structuralIdentity(reordered.findTerm('left')), identity('left'));
  assert.equal(reordered.structuralIdentity(reordered.findTerm('Type')), identity('Type'));
  observe('identity', name);
});

test('structural insertion reuses bisimilar anonymous links and respects mutations', ({ name }) => {
  const graph = LinkNetwork.fromLino(fixture);
  const type = graph.findTerm('Type');
  const first = graph.findTerm('first');
  const leaf = graph.findTerm('leaf');
  graph.insertRelation([1000]);
  const before = graph.len();
  assert.equal(graph.findStructuralLink([type], LinkType.Relation), undefined);
  assert.equal(graph.len(), before);
  const edge = graph.insertStructuralLink([type], LinkType.Relation);
  assert.ok(graph.findStructuralLink([first], LinkType.Relation).equals(edge));
  assert.equal(graph.insertStructuralLink([first], LinkType.Relation).asU64(), edge.asU64());
  assert.equal(graph.len(), before + 1);
  assert.notEqual(graph.insertStructuralLink([first], LinkType.Dynamic).asU64(), edge.asU64());
  const identity = graph.structuralIdentity(edge);
  graph.applySubstitution(new SubstitutionRule([type], [leaf]));
  assert.notEqual(graph.structuralIdentity(edge), identity);
  assert.equal(graph.findStructuralLink([first], LinkType.Relation), undefined);
  assert.notEqual(graph.insertStructuralLink([first], LinkType.Relation).asU64(), edge.asU64());
  assert.throws(() => graph.structuralIdentity(1000), /unresolved link reference 1000/);
  const beforeFailure = graph.toLino();
  assert.throws(() => graph.insertStructuralLink([1000]), /unresolved link reference 1000/);
  assert.equal(graph.toLino(), beforeFailure);
  const declared = LinkNetwork.fromLino('(1: 1 (meta: (t: concept)))\n(named: 1 (meta: (t: relation)))\n');
  assert.equal(declared.findStructuralLink([1], LinkType.Relation), undefined);
  assert.notEqual(declared.insertStructuralLink([1], LinkType.Relation).asU64(), declared.findTerm('named').asU64());
  observe('insertion', name);
});

test('named Links notation preserves cycles, registration and numeric references', ({ name }) => {
  const graph = LinkNetwork.fromLino(fixture);
  const text = graph.toLino({ namedIdentifiers: true });
  assert.match(text, /^\(Type: Type Type \(meta:/m);
  assert.match(text, /^\(mixed: Type 1 \(meta:/m);
  assert.match(text, /^\(~%D1%82%D0%B8%D0%BF: /m);
  const reloaded = LinkNetwork.fromLino(text);
  for (const name of ['Type', 'leaf', 'mixed', 'тип']) {
    assert.equal(reloaded.structuralIdentity(reloaded.findTerm(name)), graph.structuralIdentity(graph.findTerm(name)));
  }
  assert.equal(reloaded.link(reloaded.findTerm('mixed')).references()[1].asU64(), 1);
  const numeric = graph.toLino();
  assert.equal(LinkNetwork.fromLino(numeric).toLino(), numeric);
  assert.throws(() => LinkNetwork.fromLino('same: same\nsame: same same\n'), /duplicate link id/);
  assert.throws(() => LinkNetwork.fromLino('root: missing\n'), /unresolved link name/);
  assert.throws(() => LinkNetwork.fromLino('root: 9007199254740991.1\n'), /invalid link id/);
  const escapedNumber = LinkNetwork.fromLino('~9007199254740991.1: ~9007199254740991.1\n');
  assert.equal(escapedNumber.findTerm('9007199254740991.1').asU64(), 1);
  assert.match(escapedNumber.toLino({ namedIdentifiers: true }), /^\(~9007199254740991\.1:/u);
  const labeled = LinkNetwork.fromLino('(Root: Root (meta: (t: relation) (n: 0) (term: display)))\n');
  assert.equal(labeled.link(labeled.findTerm('Root')).metadata().term, 'display');
  assert.equal(LinkNetwork.fromLino(labeled.toLino({ namedIdentifiers: true })).findTerm('Root').asU64(), 1);
  const colliding = LinkNetwork.fromLino('Root: Root\n(8: (meta: (t: concept) (n: 1) (term: Root) (reg: 1)))\n');
  assert.equal(colliding.findTerm('Root').asU64(), 1);
  colliding.setTerm(colliding.findTerm('Root'), 'new display');
  const renamed = LinkNetwork.fromLino(colliding.toLino({ namedIdentifiers: true }));
  assert.equal(renamed.findTerm('Root').asU64(), 1);
  assert.equal(renamed.link(renamed.findTerm('Root')).metadata().term, 'new display');
  const numericArchive = colliding.toLino();
  assert.ok(numericArchive.startsWith('(1: 1 (meta: (t: relation) (n: 1) (term: new%20display) (declared-name: Root)))\n'));
  const archived = LinkNetwork.fromLino(numericArchive);
  assert.equal(archived.findTerm('Root').asU64(), 1);
  assert.equal(archived.link(archived.findTerm('Root')).metadata().term, 'new display');
  assert.equal(archived.link(8).metadata().term, 'Root');
  assert.equal(archived.toLino(), numericArchive);
  assert.throws(() => LinkNetwork.fromLino(
    '(1: (meta: (declared-name: Root)))\n(8: (meta: (declared-name: Root)))\n',
  ), /duplicate declared name/);
  assert.throws(() => LinkNetwork.fromLino(
    '(1: (meta: (declared-name: Root)))\n(1: (meta: (n: 0)))\n',
  ), /duplicate link id/);
  observe('names', name);
});

test('finite query and substitution patterns can match and change cyclic links', ({ name }) => {
  const graph = LinkNetwork.fromLino(fixture);
  const first = graph.findTerm('first');
  const second = graph.findTerm('second');
  const leaf = graph.findTerm('leaf');
  const type = graph.findTerm('Type');
  assert.ok(graph.find(LinkQuery.byType(LinkType.Relation)).some(match => match.linkId.equals(first)));
  assert.equal(graph.capturedText(type), '');
  const token = graph.insertSourceToken('test', 'x');
  const source = graph.insertRelation([type, token, second, token]);
  assert.equal(graph.capturedText(source), 'xx');
  const report = graph.applySubstitution(new SubstitutionRule([first, first], [leaf, first]));
  assert.deepEqual(report.updated().map(id => id.asU64()), [second.asU64()]);
  assert.notEqual(graph.structuralIdentity(first), graph.structuralIdentity(type));
  observe('cycles', name);
});

test('self-description loads the packaged Links declarations in both runtimes', ({ name }) => {
  assert.ok(LinkNetwork.fromLino(fixture).findTerm('Type'));
  const packaged = runtime => readFileSync(new URL(`../../${runtime}/src/data/self-description.lino`, import.meta.url), 'utf8');
  assert.equal(packaged('js'), packaged('rust'));
  const bootstrap = LinkNetwork.selfDescribing({ legacyArchive: true });
  const type = bootstrap.findTerm('Type');
  const references = bootstrap.links().find(link => link.metadata().linkType === LinkType.Relation
    && link.references()[0].equals(type)).references();
  assert.deepEqual(references.map(id => id.asU64()), [type, type, type].map(id => id.asU64()));
  assert.match(bootstrap.selfDescriptionText(), /^\(Type: Type Type\)$/m);
  const restored = LinkNetwork.fromLino(bootstrap.toLino({ namedIdentifiers: true }));
  assert.equal(restored.selfDescriptionText(), bootstrap.selfDescriptionText());
  const structural = LinkNetwork.selfDescribing();
  const root = structural.link(structural.findTerm('Type'));
  assert.equal(root.references().length, 2);
  assert.ok(root.references().every(reference => reference.equals(root.id())));
  assert.equal(root.metadata().definition, undefined);
  assert.equal(structural.selfDescriptionText(), bootstrap.selfDescriptionText());
  observe('bootstrap', name);
});

test('the bootstrap vocabulary links groups, entries and their tokens', ({ name }) => {
  assert.ok(LinkNetwork.fromLino(fixture).findTerm('Type'));
  const packaged = runtime => readFileSync(new URL(`../../${runtime}/src/data/link-network-vocabulary.lino`, import.meta.url), 'utf8');
  assert.equal(packaged('js'), packaged('rust'));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/generate-link-network-vocabulary.mjs', import.meta.url)), '--check']);
  const graph = LinkNetwork.selfDescribing();
  const terms = id => graph.link(id).references().map(reference => graph.link(reference).metadata().term);
  const expected = new Map([
    ['link-types Dynamic', ['link', 'Link']], ['metadata-fields definition', ['def']], ['parse-status is-extra', ['8']],
    ['projection-names ConcreteSyntax', ['concrete syntax']], ['translation-rule-vocabulary rule-term', ['translation-rule']],
    ['former-concept-identifiers grammar.empty', ['grammar.empty-expression']],
  ]);
  assert.deepEqual(terms(graph.findTerm('link network vocabulary')), [...expected.keys()].map(entry => entry.split(' ')[0]));
  for (const [entry, tokens] of expected) assert.deepEqual(terms(graph.findTerm(entry)), tokens.map(token => `vocabulary token ${token}`));
  observe('vocabulary', name);
});

test('structural field roles use references on the label and relation', ({ name }) => {
  const graph = LinkNetwork.fromLino(fixture);
  const parent = graph.findTerm('Type');
  const child = graph.findTerm('leaf');
  const id = graph.insertStructuralFieldRelation(parent, 'example field', child);
  const [first, labelId, last] = graph.link(id).references();
  assert.ok(first.equals(parent) && last.equals(child));
  const label = graph.link(labelId);
  assert.ok(label.references().every(reference => reference.equals(labelId)));
  assert.equal(label.references().length, 2);
  assert.equal(label.metadata().definition, undefined);
  const before = graph.toLino();
  assert.throws(() => graph.insertStructuralFieldRelation(parent, 'Type', child), /already identifies a different link/);
  assert.equal(graph.toLino(), before);
  observe('fields', name);
});

test('structural scalar values round trip exact bits and code units', ({ name }) => {
  const file = 'parity/fixtures/structural-scalars.lino';
  const archive = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  const value = { leaf: [true, false, null, -0, Number.MIN_VALUE, 1.25, '', 'λ\ud800'] };
  const { network, root } = encodeStructuredDataLinks(value, { structuralScalars: true });
  assert.ok(network.links().every(link => link.metadata().definition === undefined));
  assert.deepEqual(decodeStructuredDataLinks(network, root), value);
  assert.equal(network.toLino(), archive);
  assert.deepEqual(readStructuredDataLino(archive), value);
  const empty = encodeStructuredDataLinks('', { structuralScalars: true, depthLimit: 1 });
  assert.equal(decodeStructuredDataLinks(empty.network, empty.root, { depthLimit: 1 }), '');
  assert.throws(() => encodeStructuredDataLinks('x', { structuralScalars: true, depthLimit: 1 }), /depth resource limit/);
  const one = network.links().find(link => link.metadata().term === 'binary digit' && link.references().length);
  one.setReferences([one.id()]);
  assert.throws(() => decodeStructuredDataLinks(network, root), /structural cycle/);
  observe('scalars', name, file);
});
