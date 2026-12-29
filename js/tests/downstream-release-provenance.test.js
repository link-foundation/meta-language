import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyLatestDependencies, verifyPublishedNativeHtml, verifyReleaseProvenance } from '../scripts/release-publication.mjs';

const release = {
  name: 'meta-language',
  version: '1.0.0',
  commit: 'a'.repeat(40),
  npmTarball: 'https://registry.npmjs.org/meta-language/-/meta-language-1.0.0.tgz',
  npmGitHead: 'a'.repeat(40),
};

function crateArchive(git = { sha1: release.commit }) {
  const directory = mkdtempSync(path.join(tmpdir(), 'meta-language-release-test-'));
  const member = 'meta-language-1.0.0/.cargo_vcs_info.json';
  try {
    mkdirSync(path.join(directory, 'meta-language-1.0.0'));
    writeFileSync(path.join(directory, member), JSON.stringify({ git }));
    return execFileSync('tar', ['-czf', '-', '-C', directory, member]);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function registryDownload(archive) {
  return {
    crateChecksum: createHash('sha256').update(archive).digest('hex'),
    fetchImpl: async (url) => {
      assert.equal(url, 'https://static.crates.io/crates/meta-language/meta-language-1.0.0.crate');
      return new Response(archive);
    },
  };
}

test('release preflight verifies the exact crate checksum and commit before npm exists', async () => {
  const { crateChecksum, fetchImpl } = registryDownload(crateArchive());
  const state = { ...release, alreadyPublished: false, crateChecksum, npmTarball: null, npmGitHead: null };
  await verifyReleaseProvenance(state, { fetchImpl });
  await assert.rejects(verifyReleaseProvenance({ ...state, crateChecksum: 'b'.repeat(64) }, { fetchImpl }),
    /crate does not match its registry checksum/u);
  await assert.rejects(verifyReleaseProvenance({ ...state, commit: 'c'.repeat(40) }, { fetchImpl }),
    new RegExp(`crate records commit ${release.commit}, expected ${'c'.repeat(40)}\\. Use a new version for both packages to release this commit\\.`, 'u'));

  const dirty = registryDownload(crateArchive({ sha1: release.commit, dirty: true }));
  await assert.rejects(verifyReleaseProvenance({ ...state, crateChecksum: dirty.crateChecksum }, dirty),
    /crate does not record a clean Git checkout/u);

  const invalid = registryDownload(Buffer.from('not a tar archive'));
  await assert.rejects(verifyReleaseProvenance({ ...state, crateChecksum: invalid.crateChecksum }, invalid),
    /crate has no readable Git provenance/u);
});

test('a published npm package must identify the tagged commit and official registry artifact', async () => {
  const { crateChecksum, fetchImpl } = registryDownload(crateArchive());
  const state = { ...release, alreadyPublished: true, crateChecksum };
  await verifyReleaseProvenance(state, { fetchImpl });
  for (const npmGitHead of ['c'.repeat(40), null]) {
    await assert.rejects(verifyReleaseProvenance({ ...state, npmGitHead }, { fetchImpl }),
      /published npm meta-language@1\.0\.0 records commit/u);
  }
  await assert.rejects(verifyReleaseProvenance({ ...state, npmTarball: 'https://example.com/package.tgz' }, { fetchImpl }),
    /npm returned an unexpected registry tarball/u);
});

const manifest = { name: release.name, version: release.version, dependencies: { 'links-notation': '^0.35.1' } };

test('a stale latest tag, changed dependencies or a vulnerable install fails release verification', async () => {
  for (const change of [{ version: '0.46.0' }, { dependencies: { peggy: '5.1.0' } }]) {
    await assert.rejects(verifyLatestDependencies(manifest, () => JSON.stringify({ ...manifest, ...change })),
      /npm latest differs/u);
  }
  await assert.rejects(verifyLatestDependencies(manifest, ([command]) => {
    if (command === 'view') return JSON.stringify(manifest);
    throw new Error('npm audit failed');
  }), /npm audit failed/u);
});

test('the published HTML smoke installs an exact registry version and verifies the lockfile', async () => {
  const { name, version, npmTarball } = release;
  const npmIntegrity = 'sha512-registry-integrity';
  const state = { ...release, npmIntegrity };
  const installed = { version, resolved: npmTarball, integrity: npmIntegrity };
  const mismatches = [{ version: '1.0.1' }, { resolved: 'https://example.com/package.tgz' }, { integrity: 'sha512-different-integrity' }];

  for (const mismatch of [null, ...mismatches]) {
    let directory;
    let smokeRuns = 0;
    const verification = verifyPublishedNativeHtml(state, {
      manifest,
      run(command, args, options) {
        if (command === 'npm' && args[0] === 'view') {
          assert.equal(options.cwd, directory);
          assert.deepEqual(args, ['view', `${name}@latest`, 'version', 'dependencies', '--json', '--prefer-online',
            '--registry', 'https://registry.npmjs.org']);
          return JSON.stringify(manifest);
        }
        if (command === 'npm' && args[0] === 'audit') {
          assert.equal(options.cwd, directory);
          assert.deepEqual(args, ['audit', '--omit=dev', '--audit-level=low', '--registry', 'https://registry.npmjs.org']);
          return;
        }
        if (command === 'npm') {
          directory = options.cwd;
          assert.deepEqual(args, [
            'install', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', path.join(directory, 'npm-cache'),
            '--registry', 'https://registry.npmjs.org', `${name}@${version}`,
          ]);
          assert.deepEqual(JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')), { private: true });
          writeFileSync(path.join(directory, 'package-lock.json'), JSON.stringify({
            packages: { [`node_modules/${name}`]: { ...installed, ...mismatch } },
          }));
          return;
        }
        smokeRuns++;
        assert.equal(command, process.execPath);
        assert.equal(options.cwd, directory);
        assert.deepEqual(options.env, {});
        assert.equal(args[0], '--import');
        assert.equal(path.basename(args[1]), 'deny-consumer-network.mjs');
        assert.deepEqual(args.slice(2), ['--test', path.join(directory, 'native-html.test.mjs')]);
        assert.equal(existsSync(args[3]), true);
      },
    });
    if (mismatch) {
      await assert.rejects(verification, /did not install the registry artifact/u);
    } else {
      await verification;
    }
    assert.equal(smokeRuns, mismatch ? 0 : 1);
    assert.equal(existsSync(directory), false);
  }
});

test('the publisher reuses verified package grammars without launching a compiler under npm 12', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/js.yml', import.meta.url), 'utf8');
  const [checks, publish] = workflow.split('\n  publish:\n');
  const pack = checks.slice(checks.indexOf('\n  test:\n'));
  const upload = pack.indexOf('name: npm-package-grammars');
  assert.ok(upload > pack.indexOf('--all --materialize') && upload < pack.indexOf('--clean-materialized'));
  assert.match(pack, /uses: actions\/upload-artifact@v\d+\s+with:\s+name: npm-package-grammars/u);
  for (const directory of ['js/oracles/grammars', 'js/src/vendor/grammars']) {
    assert.ok(pack.includes(`${directory}/*.wasm.gz`));
  }
  assert.match(publish, /uses: actions\/download-artifact@v\d+\s+with:\s+name: npm-package-grammars\s+path: .external-grammars\/js/u);
  const steps = ['--preflight', 'name: npm-package-grammars', '--group wasm --check',
    '--group wasm --materialize', 'prepare-npm-auth.mjs', 'npm publish --provenance', '--published'];
  let previous = -1;
  for (const step of steps) {
    const position = publish.indexOf(step);
    assert.ok(position > previous, step);
    previous = position;
  }
});
