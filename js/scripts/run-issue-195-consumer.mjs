#!/usr/bin/env node
// Installs exact npm and crate candidate artifacts into clean consumers on the
// current platform, parses the shared consumer corpus offline through public
// entry points only, and writes a platform report. The issue 195 evidence
// runner turns these reports into package-delivery execution records, and CI
// runs this script on every supported platform against the same artifacts.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyLatestDependencies } from './release-publication.mjs';
import { deliveryAssertions } from './issue-195-delivery.mjs';
import { readProjectData, readProjectFileBytes, writeProjectData } from './project-data.mjs';
import { consumeWorkloadWireData } from './workload-wire-data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const corpusPath = path.resolve(option('--corpus', path.join(root, 'parity/fixtures/issue-195-evidence.json')));
const tarball = path.resolve(required('--npm-tarball'));
const crate = path.resolve(required('--crate'));
const workDirectory = path.resolve(required('--work-dir'));
const output = path.resolve(required('--out'));
const corpus = readProjectData(corpusPath);
const translationPaused = process.env.META_LANGUAGE_AUTOMATED_TRANSLATION === 'false';
const platform = `${process.platform}-${process.arch}`;
const corpusWirePath = path.join(workDirectory, 'consumer-inputs.wire.json');
const checkDependencyUpgrade = process.argv.includes('--dependency-upgrade');

// Crates that open network connections; none may be a normal dependency of
// the parse path the consumer exercises.
const NETWORK_CRATES = new Set([
  'async-std', 'attohttpc', 'curl', 'h2', 'hyper', 'isahc', 'mio', 'native-tls',
  'openssl', 'reqwest', 'rustls', 'socket2', 'surf', 'tokio', 'ureq',
]);
const NETWORK_APIS = /\bstd::net\b|\bTcpStream\b|\bTcpListener\b|\bUdpSocket\b|\bToSocketAddrs\b/u;

const logs = [];

async function main() {
  await rm(workDirectory, { recursive: true, force: true });
  await mkdir(workDirectory, { recursive: true });
  // The installed probe programs retain their JSON wire contract; their input
  // is a temporary projection of the authenticated linked fixture.
  const activeCorpus = translationPaused
    ? { ...corpus, delivery: { ...corpus.delivery, translations: [] } }
    : corpus;
  await writeFile(corpusWirePath, `${JSON.stringify(activeCorpus)}\n`);
  const report = {
    schemaVersion: 1,
    platform,
    corpusSha256: sha256(readProjectFileBytes(corpusPath)),
    node: process.version,
    npm: await npmConsumer(),
    crate: await crateConsumer(),
    logs,
  };
  report.agreement = agreement(report.npm.observations, report.crate.observations);
  if (translationPaused) report.translationChecks = 'paused';
  await mkdir(path.dirname(output), { recursive: true });
  writeProjectData(output, report);
  console.log(`issue-195 consumer: wrote ${platform} report to ${output}`);
  if (checkDependencyUpgrade) {
    const npm = report.npm.dependencyUpgrade;
    const { currentLinks, current } = report.crate.dependencyUpgrade;
    if (npm.linksNotation !== npm.expectedLinksNotation || npm.declaration !== npm.expectedDeclaration
      || npm.localOverrides.length !== 0) {
      throw new Error('npm consumer did not resolve the audited Links Notation dependency: ' + JSON.stringify(npm));
    }
    for (const { patch, linksNotation, treeSitter } of current) {
      if (linksNotation.join() !== currentLinks || treeSitter.join() !== patch) {
        throw new Error(`crate consumer did not resolve one Links Notation ${currentLinks} and one Tree-sitter ${patch}`);
      }
    }
  }
  if (translationPaused) {
    const assertions = deliveryAssertions(report, ['npm', 'crate'], {
      npm: report.npm.checksum.expectedSha256,
      crate: report.crate.checksum.expectedSha256,
    }, { corpus: activeCorpus, corpusSha256: report.corpusSha256, version: report.npm.version });
    const failed = Object.entries(assertions).filter(([, passed]) => !passed).map(([name]) => name);
    if (failed.length > 0) throw new Error(`clean consumer checks failed: ${failed.join(', ')}`);
  }
}

async function npmConsumer() {
  const directory = path.join(workDirectory, 'npm-consumer');
  const cache = path.join(workDirectory, 'npm-cache');
  const bytes = await readFile(tarball);
  const checksum = {
    artifact: path.basename(tarball),
    sha256: sha256(bytes),
    expectedSha256: await expectedChecksum(tarball),
  };
  await mkdir(directory, { recursive: true });
  const clean = {
    consumerWasEmpty: (await readdir(directory)).length === 0,
    freshCache: !existsSync(cache),
  };
  await writeFile(path.join(directory, 'package.json'), `${JSON.stringify({
    name: 'issue-195-npm-consumer',
    private: true,
    type: 'module',
  }, null, 2)}\n`);
  const environment = { ...childEnvironment(), npm_config_cache: cache, npm_config_update_notifier: 'false' };
  await run('npm-install', 'npm', [
    'install', '--ignore-scripts', '--no-audit', '--no-fund', tarball,
  ], { cwd: directory, env: environment });
  const lock = JSON.parse(await readFile(path.join(directory, 'package-lock.json'), 'utf8'));
  const installed = lock.packages?.['node_modules/meta-language'] ?? {};
  const installedPackage = JSON.parse(
    await readFile(path.join(directory, 'node_modules/meta-language/package.json'), 'utf8'),
  );
  clean.resolvedFromArtifact = typeof installed.resolved === 'string' && installed.resolved.startsWith('file:');
  clean.onlyArtifactIsDirectDependency =
    JSON.stringify(Object.keys(lock.packages?.['']?.dependencies ?? {})) === '["meta-language"]';
  checksum.installedIntegrity = installed.integrity ?? null;
  checksum.expectedIntegrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  await copyFile(new URL('../tests/support/deny-consumer-network.mjs', import.meta.url),
    path.join(directory, 'deny-network.mjs'));
  await writeFile(path.join(directory, 'consumer.mjs'), NPM_CONSUMER);
  const observationPath = path.join(directory, 'observations.wire.json');
  const offlineEnvironment = { ...environment, NODE_OPTIONS: '' };
  await run('npm-consumer', process.execPath, [
    '--import', './deny-network.mjs', 'consumer.mjs', corpusWirePath, observationPath,
  ], { cwd: directory, env: offlineEnvironment });
  const nativeHtmlFixture = await readFile(path.join(root, 'js/tests/downstream-native-html.test.js'));
  await writeFile(path.join(directory, 'native-html.test.mjs'), nativeHtmlFixture);
  await run('npm-native-html', process.execPath, [
    '--import', './deny-network.mjs', '--test', 'native-html.test.mjs',
  ], { cwd: directory, env: offlineEnvironment });
  const observed = await consumeWorkloadWireData(observationPath, path.join(directory, 'observations.lino'));
  const consumerPackage = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  if (checkDependencyUpgrade || process.argv.includes('--release-tools')) await exerciseReleaseTools(environment, installedPackage.version);
  const dependencyUpgrade = checkDependencyUpgrade ? observeNpmDependencyUpgrade(lock, installedPackage, consumerPackage) : undefined;
  if (checkDependencyUpgrade && process.argv.includes('--published')) {
    const manifest = JSON.parse(await readFile(path.join(root, 'js/package.json'), 'utf8'));
    dependencyUpgrade.latest = await verifyLatestDependencies(manifest, (args) =>
      run(`npm-${args[0]}`, 'npm', args, { cwd: directory, env: environment }));
  }
  return {
    version: installedPackage.version,
    checksum,
    clean,
    publicEntryPoints: observed.publicEntryPoints,
    offline: observed.offline,
    observations: observed.observations,
    nativeHtmlFixtureSha256: sha256(nativeHtmlFixture),
    ...(dependencyUpgrade && { dependencyUpgrade }),
  };
}

// Keep the codec compatibility probe separate from the override-free clean
// install. command-stream 3.4.0 still selects meta-language ^0.46.0, so bind
// only that edge to the candidate and verify Node actually loads the candidate.
async function exerciseReleaseTools(environment, version) {
  const directory = path.join(workDirectory, 'release-tools');
  await mkdir(directory);
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({
    private: true,
    type: 'module',
    dependencies: {
      'command-stream': '3.4.0',
      'lino-arguments': '0.4.1',
      'meta-language': `file:${tarball}`,
    },
    overrides: { 'command-stream': { 'meta-language': '$meta-language' } },
  }));
  await run('release-tools-install', 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: directory, env: environment });
  await writeFile(path.join(directory, '.lenv'), 'RELEASE_NAME: from-file\nRETRY_COUNT: 3\n');
  await writeFile(path.join(directory, 'probe.mjs'), `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { $ } from 'command-stream';
    import { makeConfig } from 'lino-arguments';
    const require = createRequire(import.meta.url);
    const lock = require('./package-lock.json');
    assert.deepEqual(Object.keys(lock.packages).filter(key => key.endsWith('/meta-language')),
      ['node_modules/meta-language']);
    assert.equal(require('./node_modules/meta-language/package.json').version, process.argv[2]);
    const result = await $\`echo "release tools ready"\`.run({ capture: true });
    assert.equal(result.code, 0);
    assert.equal(result.stdout.trim(), 'release tools ready');
    const config = makeConfig({
      cwd: process.cwd(), env: { values: {}, autoMap: true },
      argv: ['node', 'release.js', '--release-name', 'from-cli'],
      yargs: ({ yargs }) => yargs.option('release-name', { type: 'string' })
        .option('retry-count', { type: 'number' }),
    });
    assert.equal(config.releaseName, 'from-cli');
    assert.equal(config.retryCount, 3);
  `);
  await run('release-tools', process.execPath, ['probe.mjs', version],
    { cwd: directory, env: { ...environment, NODE_OPTIONS: '' } });
}

function observeNpmDependencyUpgrade(lock, installedPackage, consumerPackage) {
  const packageLock = readProjectData(path.join(root, 'js/package-lock.json'), { format: 'json' });
  return {
    linksNotation: lock.packages?.['node_modules/links-notation']?.version ?? null,
    expectedLinksNotation: packageLock.packages['node_modules/links-notation'].version,
    declaration: installedPackage.dependencies?.['links-notation'] ?? null,
    expectedDeclaration: packageLock.packages[''].dependencies['links-notation'],
    localOverrides: Object.keys(consumerPackage.overrides ?? {}),
  };
}

async function crateConsumer() {
  const directory = path.join(workDirectory, 'crate-consumer');
  const extracted = path.join(workDirectory, 'crate-source');
  const target = path.join(workDirectory, 'crate-target');
  const checksum = {
    artifact: path.basename(crate),
    sha256: sha256(await readFile(crate)),
    expectedSha256: await expectedChecksum(crate),
  };
  await mkdir(path.join(directory, 'src'), { recursive: true });
  await mkdir(extracted, { recursive: true });
  const clean = {
    consumerWasEmpty: (await readdir(directory)).join() === 'src' &&
      (await readdir(path.join(directory, 'src'))).length === 0,
    freshTargetDirectory: !existsSync(target),
  };
  await extractCrate(await readFile(crate), extracted);
  const crateSource = path.join(extracted, path.basename(crate).replace(/\.crate$/u, ''));
  const manifest = await readFile(path.join(crateSource, 'Cargo.toml'), 'utf8');
  const version = /^version = "([^"]+)"/mu.exec(manifest)?.[1] ?? null;
  const sourceInformation = path.join(crateSource, '.cargo_vcs_info.json');
  const crateGit = existsSync(sourceInformation)
    ? JSON.parse(await readFile(sourceInformation, 'utf8')).git
    : null;
  const gitRevision = crateGit?.sha1 ?? null;
  await writeFile(path.join(directory, 'Cargo.toml'), [
    '[package]',
    'name = "issue-195-crate-consumer"',
    'version = "0.0.0"',
    'edition = "2024"',
    '',
    '[dependencies]',
    `meta-language = { path = ${JSON.stringify(crateSource.split(path.sep).join('/'))}, default-features = false }`,
    'serde_json = "1"',
    '',
  ].join('\n'));
  await writeFile(path.join(directory, 'src/main.rs'), CRATE_CONSUMER);
  const environment = { ...childEnvironment(), CARGO_TARGET_DIR: target };
  await run('crate-fetch', 'cargo', ['fetch'], { cwd: directory, env: environment });
  const offlineEnvironment = {
    ...environment,
    CARGO_NET_OFFLINE: 'true',
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    NO_PROXY: '',
    no_proxy: '',
  };
  await run('crate-build', 'cargo', ['build', '--offline', '--quiet'], {
    cwd: directory,
    env: offlineEnvironment,
  });
  const tree = await run('crate-tree', 'cargo', [
    'tree', '--offline', '-e', 'normal', '--prefix', 'none', '--format', '{p}',
  ], { cwd: directory, env: offlineEnvironment });
  const dependencies = [...new Set(tree.split(/\r?\n/u).map((line) => line.split(' ')[0]).filter(Boolean))];
  const lock = await readFile(path.join(directory, 'Cargo.lock'), 'utf8');
  const lockEntry = /\[\[package\]\]\nname = "meta-language"\nversion = "([^"]+)"\n(source = [^\n]+\n)?/u.exec(lock);
  clean.resolvedFromArtifact = Boolean(lockEntry) && !lockEntry[2] && lockEntry[1] === version;
  await mkdir(path.join(directory, 'examples'), { recursive: true });
  await writeFile(
    path.join(directory, 'examples/private_path.rs'),
    `#[allow(unused_imports)]\nuse ${corpus.delivery.privateRustPath} as _;\nfn main() {}\n`,
  );
  const privateCheck = await run('crate-private-path', 'cargo', [
    'check', '--offline', '--quiet', '--example', 'private_path',
  ], { cwd: directory, env: offlineEnvironment, expectFailure: true });
  const privatePathRejected = /error\[E0603\]/u.test(privateCheck);
  const observationPath = path.join(directory, 'observations.wire.json');
  const binary = path.join(target, 'debug', `issue-195-crate-consumer${process.platform === 'win32' ? '.exe' : ''}`);
  await run('crate-consumer', binary, [corpusWirePath, observationPath], {
    cwd: directory,
    env: offlineEnvironment,
  });
  const observed = await consumeWorkloadWireData(observationPath, path.join(directory, 'observations.lino'));
  const sources = await rustSources(path.join(crateSource, 'src'));
  const dependencyUpgrade = checkDependencyUpgrade ? await observeCrateDependencyUpgrade(crateSource, environment) : undefined;
  return {
    version,
    gitRevision,
    gitCheckoutClean: gitRevision !== null && (crateGit.dirty === undefined || crateGit.dirty === false),
    checksum,
    clean,
    publicEntryPoints: { ...observed.publicEntryPoints, privatePathRejected },
    offline: {
      builtOffline: true,
      ranWithNetworkDisabledEnvironment: true,
      networkDependencies: dependencies.filter((name) => NETWORK_CRATES.has(name)),
      networkApiFiles: sources
        .filter(({ text }) => NETWORK_APIS.test(text))
        .map(({ file }) => path.relative(crateSource, file).split(path.sep).join('/')),
    },
    observations: observed.observations,
    ...(dependencyUpgrade && { dependencyUpgrade }),
  };
}

async function observeCrateDependencyUpgrade(crateSource, env) {
  const lock = await readFile(path.join(root, 'rust/Cargo.lock'), 'utf8');
  const currentLinks = /^name = "links-notation"\nversion = "([^"]+)"/mu.exec(lock)[1];
  const currentTree = /^name = "tree-sitter"\nversion = "([^"]+)"/mu.exec(lock)[1];
  const treeSitterPatches = [...new Set(['0.27.0', '0.27.1', currentTree])];
  const sourcePath = JSON.stringify(crateSource.split(path.sep).join('/'));

  async function resolve(label, dependencies, source) {
    const directory = path.join(workDirectory, `crate-dependency-consumer-${label}`);
    await mkdir(path.join(directory, 'src'), { recursive: true });
    await writeFile(path.join(directory, 'Cargo.toml'), [
      '[package]', 'name = "dependency-consumer"', 'version = "0.0.0"', 'edition = "2024"',
      '[dependencies]', ...dependencies, '',
    ].join('\n'));
    await writeFile(path.join(directory, 'src/main.rs'), source ?? 'fn main() {}\n');
    const graph = await run(`dependency-consumer-tree-${label}`, 'cargo', [
      'tree', '-e', 'normal', '--prefix', 'none', '--format', '{p}',
    ], { cwd: directory, env });
    if (source) await run(`dependency-consumer-type-${label}`, 'cargo', ['check', '--locked', '--quiet'], { cwd: directory, env });
    const versions = (name) => [...new Set([...graph.matchAll(new RegExp(`^${name} v(\\S+)`, 'gmu'))]
      .map(([, version]) => version))].sort();
    return { linksNotation: versions('links-notation'), treeSitter: versions('tree-sitter') };
  }

  const source = `fn main() {
    let value: meta_language::links_notation::LiNo<String> =
        links_notation::parse_lino_to_links("x").unwrap().remove(0);
    assert_eq!(meta_language::links_notation::format_links(&[value]), "x");
    let _parser = tree_sitter::Parser::new();
}\n`;
  const current = [];
  for (const patch of treeSitterPatches) {
    const versions = await resolve(patch, [
      `meta-language = { path = ${sourcePath}, default-features = false }`,
      `links-notation = "=${currentLinks}"`,
      `tree-sitter = "=${patch}"`,
    ], source);
    current.push({ patch, ...versions });
  }
  const historical = await resolve('links-notation-0.22', [
    `meta-language = { path = ${sourcePath} }`,
    'links-notation = "0.22"',
  ]);
  return { currentLinks, treeSitterPatches, current, historical };
}

function agreement(left, right) {
  const sections = translationPaused ? ['parses', 'programs'] : ['parses', 'programs', 'translations'];
  const mismatches = sections.filter((section) =>
    canonical(left?.[section]) !== canonical(right?.[section]));
  return { sections, mismatches };
}

// Extracts a gzip tar archive without an external `tar`, whose flavour and
// drive-letter handling differ across the supported platforms.
async function extractCrate(bytes, destination) {
  const archive = gunzipSync(bytes);
  let longName = null;
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/su, '');
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1) || '0';
    const body = archive.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/su, '');
      continue;
    }
    if (type === 'x') {
      longName = /\d+ path=([^\n]*)\n/u.exec(body.toString('utf8'))?.[1] ?? longName;
      continue;
    }
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    const target = path.resolve(destination, name);
    if (!target.startsWith(path.resolve(destination) + path.sep)) {
      throw new Error(`crate entry escapes the extraction directory: ${name}`);
    }
    if (type === '5') {
      await mkdir(target, { recursive: true });
    } else if (type === '0' || type === '7') {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, body);
    } else if (type !== 'g') {
      throw new Error(`unsupported crate archive entry type ${type} for ${name}`);
    }
  }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

async function rustSources(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await rustSources(file));
    else if (entry.name.endsWith('.rs')) files.push({ file, text: await readFile(file, 'utf8') });
  }
  return files;
}

async function expectedChecksum(artifact) {
  const text = await readFile(`${artifact}.sha256`, 'utf8');
  const [digest, name] = text.trim().split(/\s+/u);
  if (name !== path.basename(artifact)) {
    throw new Error(`checksum file names ${name}, expected ${path.basename(artifact)}`);
  }
  return digest;
}

/**
 * The parent environment as a plain object. Windows names are case-insensitive, so a copy can
 * hold both `PATH` and `Path`, and a child such as `cmd.exe` then sees only one of them; the
 * search path is merged into a single `PATH` so every command stays resolvable.
 */
function childEnvironment() {
  const environment = { ...process.env };
  if (process.platform !== 'win32') return environment;
  const names = Object.keys(environment).filter((name) => name.toUpperCase() === 'PATH');
  const entries = names.flatMap((name) => environment[name].split(path.delimiter)).filter(Boolean);
  for (const name of names) delete environment[name];
  environment.PATH = [...new Set(entries)].join(path.delimiter);
  return environment;
}

async function run(label, command, args, { cwd = workDirectory, env = childEnvironment(), expectFailure = false } = {}) {
  const logPath = path.join(workDirectory, `${label}.log`);
  const rendered = [command, ...args].join(' ');
  const { code, stdout, stderr } = await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: process.platform === 'win32' && ['npm', 'cargo'].includes(command),
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.once('error', reject);
    child.once('close', (exit) => resolve({
      code: exit,
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'),
    }));
  });
  await writeFile(logPath, `command: ${rendered}\ncwd: ${cwd}\n\n${stdout}\n${stderr}\nexit: ${code}\n`);
  logs.push({ label, command: rendered, log: logPath, exit: code });
  if (expectFailure) {
    if (code === 0) throw new Error(`${label} unexpectedly succeeded; see ${logPath}`);
    return `${stdout}\n${stderr}`;
  }
  if (code !== 0) {
    // The work directory is discarded with the runner, so the failure must carry its own output.
    const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-40).join('\n');
    throw new Error(`${label} failed with exit ${code}; see ${logPath}\n${tail}`);
  }
  return stdout;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

function required(name) {
  const value = option(name, undefined);
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

const QUESTION = JSON.stringify(`languages:
  English en
question:
  sequence subject mark
subject:
  English Hawaii
mark:
  literal "?"
`);

const NPM_CONSUMER = `import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as api from 'meta-language';

assert.deepEqual(api.resolveConceptSyntax(${QUESTION}).get('question'), [
  ['English', 'Hawaii?'], ['en', 'Hawaii?'],
]);
const [corpusPath, outputPath] = process.argv.slice(2);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
const { LinkNetwork, LinkType, analyzeProgram, constructProgram, translateProgram, decodeProgramTranslation, readTranslationProvenance } = api;
let privatePathRejected = false;
try {
  await import(corpus.delivery.privateJavaScriptPath);
} catch (error) {
  privatePathRejected = error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
}
const compare = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const parses = corpus.delivery.consumerCorpus.map(({ language, source, requiredTerm }) => {
  const network = LinkNetwork.parse(source, language);
  const rows = network.links()
    .map((link) => link.metadata())
    .filter((metadata) => metadata.linkType === LinkType.Syntax && metadata.span)
    .map(({ term, named, span, flags }) => \`\${term} \${named ? 1 : 0} \${span.byteRange.start}-\${span.byteRange.end} \${flags.isError ? 'E' : ''}\${flags.isMissing ? 'M' : ''}\${flags.isExtra ? 'X' : ''}\`)
    .sort(compare);
  return {
    language,
    clean: network.verifyFullMatch().isClean(),
    reconstructs: network.reconstructText() === source,
    requiredTermPresent: rows.some((row) => row.startsWith(\`\${requiredTerm} \`)),
    rows,
  };
});
const programs = corpus.delivery.programs.map(({ language, source }) => ({
  language,
  bindings: analyzeProgram(source, language).bindings.map(({ name, kind }) => \`\${name}:\${kind}\`).sort(compare),
  emitted: constructProgram(source, language).emit() === source,
}));
const translations = corpus.delivery.translations.map(({ source, sourceLanguage, targetLanguage }) => {
  const translated = translateProgram(source, sourceLanguage, targetLanguage);
  // A semantic translation names its source by provenance; anything else carries it in an envelope.
  const semantic = translated.contract.support === 'semantic-translation';
  const provenance = semantic ? readTranslationProvenance(translated.code, targetLanguage) : null;
  return {
    sourceLanguage,
    targetLanguage,
    code: translated.code,
    decodes: !semantic && decodeProgramTranslation(translated.code, targetLanguage).source === source,
    provenance: provenance && { ...provenance },
  };
});
const networkAttempts = [...(globalThis.__issue195NetworkAttempts ?? ['guard missing'])];
let guardRejectsNetwork = false;
try {
  await fetch('http://127.0.0.1:9/');
} catch (error) {
  guardRejectsNetwork = /network access is disabled/u.test(error.message);
}
writeFileSync(outputPath, JSON.stringify({
  publicEntryPoints: {
    used: corpus.delivery.publicEntryPoints.javascript.filter((name) => api[name] !== undefined),
    privatePathRejected,
  },
  offline: { networkAttempts, guardRejectsNetwork },
  observations: { parses, programs, translations },
}, null, 2));
`;

const CRATE_CONSUMER = `use meta_language::{
    analyze_program, construct_program, decode_program_translation, read_translation_provenance,
    translate_program, LinkNetwork, LinkType, ParseConfiguration, ProgramProjectContext,
    TranslationSupport,
};
use serde_json::{json, Value};

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().expect("corpus string")
}

fn main() {
    let syntax = meta_language::resolve_concept_syntax(${QUESTION}).expect("concept syntax");
    assert_eq!(syntax["question"], [
        ("English".to_owned(), "Hawaii?".to_owned()),
        ("en".to_owned(), "Hawaii?".to_owned()),
    ]);
    let arguments: Vec<String> = std::env::args().collect();
    let corpus: Value =
        serde_json::from_str(&std::fs::read_to_string(&arguments[1]).expect("corpus")).expect("json");
    let delivery = &corpus["delivery"];
    let parses: Vec<Value> = delivery["consumerCorpus"]
        .as_array()
        .expect("consumer corpus")
        .iter()
        .map(|case| {
            let source = text(case, "source");
            let network = LinkNetwork::parse(source, text(case, "language"), ParseConfiguration::default());
            let mut rows: Vec<String> = network
                .links()
                .map(|link| link.metadata())
                .filter(|metadata| metadata.link_type() == Some(LinkType::Syntax))
                .filter_map(|metadata| {
                    let span = metadata.span()?;
                    let range = span.byte_range();
                    let flags = metadata.flags();
                    Some(format!(
                        "{} {} {}-{} {}{}{}",
                        metadata.term().unwrap_or_default(),
                        u8::from(metadata.is_named()),
                        range.start(),
                        range.end(),
                        if flags.is_error() { "E" } else { "" },
                        if flags.is_missing() { "M" } else { "" },
                        if flags.is_extra() { "X" } else { "" },
                    ))
                })
                .collect();
            rows.sort();
            let required = format!("{} ", text(case, "requiredTerm"));
            json!({
                "language": text(case, "language"),
                "clean": network.verify_full_match(None).is_clean(),
                "reconstructs": network.reconstruct_text() == source,
                "requiredTermPresent": rows.iter().any(|row| row.starts_with(&required)),
                "rows": rows,
            })
        })
        .collect();
    let programs: Vec<Value> = delivery["programs"]
        .as_array()
        .expect("programs")
        .iter()
        .map(|case| {
            let source = text(case, "source");
            let language = text(case, "language");
            let program = analyze_program(source, language, ProgramProjectContext::default())
                .expect("analyze");
            let mut bindings: Vec<String> = program
                .bindings()
                .iter()
                .map(|binding| format!("{}:{}", binding.name(), binding.kind()))
                .collect();
            bindings.sort();
            let emitted = construct_program(source, language, ProgramProjectContext::default())
                .expect("construct")
                .emit();
            json!({ "language": language, "bindings": bindings, "emitted": emitted == source })
        })
        .collect();
    let translations: Vec<Value> = delivery["translations"]
        .as_array()
        .expect("translations")
        .iter()
        .map(|case| {
            let source = text(case, "source");
            let target = text(case, "targetLanguage");
            let translated =
                translate_program(source, text(case, "sourceLanguage"), target).expect("translate");
            // A semantic translation names its source by provenance; anything else carries it in an envelope.
            let semantic = translated.contract().support == TranslationSupport::SemanticTranslation;
            let provenance = if semantic {
                let provenance = read_translation_provenance(translated.code(), target).expect("provenance");
                json!({
                    "sourceLanguage": provenance.source_language,
                    "sourceSha256": provenance.source_sha256,
                    "sourceBytes": provenance.source_bytes,
                })
            } else {
                Value::Null
            };
            let decodes = !semantic
                && decode_program_translation(translated.code(), target).expect("decode").source() == source;
            json!({
                "sourceLanguage": text(case, "sourceLanguage"),
                "targetLanguage": target,
                "code": translated.code(),
                "decodes": decodes,
                "provenance": provenance,
            })
        })
        .collect();
    let report = json!({
        "publicEntryPoints": {
            "used": delivery["publicEntryPoints"]["rust"],
        },
        "observations": { "parses": parses, "programs": programs, "translations": translations },
    });
    std::fs::write(&arguments[2], serde_json::to_string_pretty(&report).expect("report"))
        .expect("write report");
}
`;

try {
  await main();
} finally {
  await rm(corpusWirePath, { force: true });
}
