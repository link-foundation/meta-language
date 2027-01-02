#!/usr/bin/env node
// Publication checks run only in js.yml's standalone release/tag dispatch.
// A registry outage is a failure, never evidence that a version is unpublished.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { debuglog, isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Same compressed package limit as rust/scripts/check-crate-size.rs.
const maximumCrateBytes = 10 * 1024 * 1024;
const registryUserAgent = 'meta-language release verification (https://github.com/link-foundation/meta-language)';
const debug = debuglog('release-publication');

export function releaseIdentity({ packageJson, packageLock, cargoManifest, env, commit }) {
  const section = /^\[package\]\s*\n([^]*?)(?=^\[|$(?![^]))/mu.exec(cargoManifest)?.[1] ?? '';
  const cargoName = /^name\s*=\s*"([^"]+)"/mu.exec(section)?.[1];
  const cargoVersion = /^version\s*=\s*"([^"]+)"/mu.exec(section)?.[1];
  const { name, version } = packageJson;
  if (name !== 'meta-language' || cargoName !== name || packageLock.name !== name || packageLock.packages?.['']?.name !== name) {
    throw new Error('the npm package, lockfile and crate must all name meta-language');
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version) ||
      [cargoVersion, packageLock.version, packageLock.packages?.['']?.version].some((value) => value !== version)) {
    throw new Error('the npm package, both lockfile versions and crate must have the same release version');
  }
  const tag = `v${version}`;
  if (!['release', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) || env.GITHUB_REF !== `refs/tags/${tag}`) {
    throw new Error(`publication must run from the matching release tag refs/tags/${tag}, not ${env.GITHUB_REF ?? 'an unspecified ref'}`);
  }
  if ((env.GITHUB_EVENT_NAME === 'release' && env.RELEASE_TAG !== tag) ||
      (env.RELEASE_TAG && env.RELEASE_TAG !== tag) ||
      (env.REQUESTED_VERSION && env.REQUESTED_VERSION !== version)) {
    throw new Error(`the release event and requested version must match ${tag}`);
  }
  if (!/^[a-f0-9]{40}$/u.test(commit) || commit !== env.GITHUB_SHA) {
    throw new Error('the checked out commit must match the workflow release commit');
  }
  return { name, version, tag, commit };
}

async function registryJson(url, { fetchImpl, allowAbsent = false }) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': registryUserAgent },
    signal: AbortSignal.timeout(15_000),
  });
  if (allowAbsent && response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`${url} lookup failed (HTTP ${response.status}). Verify registry access before retrying this release tag.`);
  }
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid metadata object');
    return data;
  } catch {
    throw new Error(`${url} returned invalid registry metadata`);
  }
}

export async function releaseRegistryState(identity, { fetchImpl = fetch } = {}) {
  const { name, version } = identity;
  // The crate must already exist: rust.yml publishes and waits for it before
  // dispatching the npm publisher on the same release tag.
  const crate = await registryJson(`https://crates.io/api/v1/crates/${name}/${version}`, { fetchImpl });
  const checksum = crate.version?.checksum;
  if (crate.version?.num !== version || crate.version?.yanked !== false || !/^[a-f0-9]{64}$/u.test(checksum ?? '')) {
    throw new Error(`crates.io must serve the non-yanked ${name}@${version} with its checksum before npm publication`);
  }
  const npm = await registryJson(`https://registry.npmjs.org/${name}/${version}`, { fetchImpl, allowAbsent: true });
  if (npm && (npm.name !== name || npm.version !== version || !npm.dist?.integrity || !npm.dist?.tarball)) {
    throw new Error(`npm returned inconsistent artifact metadata for ${name}@${version}`);
  }
  return {
    ...identity, crateChecksum: checksum, alreadyPublished: npm !== null,
    npmIntegrity: npm?.dist.integrity ?? null,
    ...(npm && { npmTarball: npm.dist.tarball, npmGitHead: npm.gitHead ?? null }),
  };
}

function verifyTarballUrl({ name, version, npmTarball }) {
  if (npmTarball !== `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`) {
    throw new Error(`npm returned an unexpected registry tarball for ${name}@${version}`);
  }
}

export async function verifyReleaseProvenance(state, { fetchImpl = fetch } = {}) {
  const { name, version, commit, crateChecksum, alreadyPublished, npmGitHead } = state;
  const archiveName = `${name}-${version}`;
  if (alreadyPublished) {
    verifyTarballUrl(state);
    if (npmGitHead !== commit) {
      throw new Error(`the published npm ${name}@${version} records commit ${npmGitHead ?? '(missing)'}, expected ${commit}`);
    }
  }
  const archive = await fetchImpl(`https://static.crates.io/crates/${name}/${archiveName}.crate`, {
    headers: { 'User-Agent': registryUserAgent },
    signal: AbortSignal.timeout(30_000),
  });
  if (!archive.ok || !archive.body) {
    throw new Error(`could not download the published ${name}@${version} crate (HTTP ${archive.status})`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of archive.body) {
    bytes += chunk.byteLength;
    if (bytes > maximumCrateBytes) throw new Error('the published crate exceeds the 10 MiB package limit');
    chunks.push(chunk);
  }
  const contents = Buffer.concat(chunks, bytes);
  if (createHash('sha256').update(contents).digest('hex') !== crateChecksum) {
    throw new Error(`the published ${name}@${version} crate does not match its registry checksum`);
  }
  let git;
  try {
    const vcsInfo = execFileSync('tar', ['-xzOf', '-', `${archiveName}/.cargo_vcs_info.json`], {
      input: contents, encoding: 'utf8', maxBuffer: 4096, stdio: ['pipe', 'pipe', 'pipe'],
    });
    git = JSON.parse(vcsInfo)?.git;
  } catch (cause) {
    throw new Error(`the published ${name}@${version} crate has no readable Git provenance`, { cause });
  }
  if (git?.sha1 !== commit) {
    throw new Error(`the published ${name}@${version} crate records commit ${git?.sha1 ?? '(missing)'}, expected ${commit}. Use a new version for both packages to release this commit.`);
  }
  if (git.dirty !== undefined && git.dirty !== false) {
    throw new Error(`the published ${name}@${version} crate does not record a clean Git checkout`);
  }
}

// Both the version and its tarball can independently cache a 404 for 300 seconds.
// Allow 365 seconds of waits per resource. Only an explicit absence is retryable.
async function waitForPublication(resource, lookup, { attempts = 15, delay = sleep }) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await lookup();
    if (result !== null) return result;
    if (attempt + 1 < attempts) {
      const milliseconds = Math.min(5_000 * 2 ** attempt, 30_000);
      debug('%s returned 404 on check %d of %d, retrying in %d ms', resource, attempt + 1, attempts, milliseconds);
      await delay(milliseconds);
    }
  }
  throw new Error(`npm does not serve ${resource} after ${attempts} registry checks`);
}

export async function verifyPublishedRelease(identity, options = {}) {
  return waitForPublication(`${identity.name}@${identity.version}`, async () => {
    const state = await releaseRegistryState(identity, options);
    return state.alreadyPublished ? state : null;
  }, options);
}

export async function verifyLatestDependencies(manifest, runNpm) {
  const registry = ['--registry', 'https://registry.npmjs.org'];
  const response = JSON.parse(await runNpm([
    'view', `${manifest.name}@latest`, 'version', 'dependencies', '--json', '--prefer-online', ...registry,
  ]));
  const records = Array.isArray(response) ? response : [response];
  const [latest] = records;
  if (records.length !== 1 || !latest || typeof latest !== 'object' || Array.isArray(latest)) {
    throw new Error('npm view must return exactly one latest package record');
  }
  if (latest.version !== manifest.version || !isDeepStrictEqual(latest.dependencies, manifest.dependencies)) {
    throw new Error(`npm latest differs from the tagged package manifest: ${JSON.stringify(latest)}`);
  }
  await runNpm(['audit', '--omit=dev', '--audit-level=low', ...registry]);
  return latest;
}

export async function verifyPublishedNativeHtml(state, {
  run = execFileSync, manifest = JSON.parse(readFileSync(path.join(root, 'js/package.json'), 'utf8')),
  fetchImpl = fetch, attempts, delay,
} = {}) {
  const { name, version, npmIntegrity, npmTarball } = state;
  verifyTarballUrl(state);
  await waitForPublication(`the tarball for ${name}@${version}`, async () => {
    // Probe the same GET as npm, without downloading a second copy of the archive.
    const response = await fetchImpl(npmTarball, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    await response.body?.cancel();
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`npm tarball lookup failed (HTTP ${response.status})`);
    return true;
  }, { attempts, delay });
  const directory = await mkdtemp(path.join(tmpdir(), 'meta-language-published-html-'));
  try {
    await writeFile(path.join(directory, 'package.json'), '{"private":true}\n');
    run('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund',
      '--cache', path.join(directory, 'npm-cache'), '--registry', 'https://registry.npmjs.org', `${name}@${version}`,
    ], { cwd: directory, stdio: 'inherit' });
    const lock = JSON.parse(readFileSync(path.join(directory, 'package-lock.json'), 'utf8'));
    const installed = lock.packages?.[`node_modules/${name}`];
    if (installed?.version !== version || installed.resolved !== npmTarball || installed.integrity !== npmIntegrity) {
      throw new Error(`the clean HTML consumer did not install the registry artifact for ${name}@${version}`);
    }
    await verifyLatestDependencies(manifest, (args) => run('npm', args, {
      cwd: directory, encoding: 'utf8', stdio: args[0] === 'view' ? 'pipe' : 'inherit',
    }));
    const fixture = path.join(directory, 'native-html.test.mjs');
    await copyFile(new URL('../tests/downstream-native-html.test.js', import.meta.url), fixture);
    const networkGuard = fileURLToPath(new URL('../tests/support/deny-consumer-network.mjs', import.meta.url));
    run(process.execPath, ['--import', networkGuard, '--test', fixture], {
      cwd: directory, env: {}, stdio: 'inherit',
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const identity = releaseIdentity({
      packageJson: JSON.parse(readFileSync(path.join(root, 'js/package.json'), 'utf8')),
      packageLock: JSON.parse(readFileSync(path.join(root, 'js/package-lock.json'), 'utf8')),
      cargoManifest: readFileSync(path.join(root, 'rust/Cargo.toml'), 'utf8'),
      env: process.env,
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    });
    const mode = process.argv[2];
    if (!['--identity', '--preflight', '--published'].includes(mode)) throw new Error('usage: release-publication.mjs --identity | --preflight | --published');
    const state = mode === '--identity' ? identity : mode === '--preflight'
      ? await releaseRegistryState(identity) : await verifyPublishedRelease(identity);
    if (mode !== '--identity') await verifyReleaseProvenance(state);
    if (mode === '--published') await verifyPublishedNativeHtml(state);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `name=${identity.name}\nversion=${identity.version}\n`);
      if (state.alreadyPublished !== undefined) appendFileSync(process.env.GITHUB_OUTPUT, `already_published=${state.alreadyPublished}\n`);
    }
    console.log(JSON.stringify(state, null, 2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
