# npm Trusted Publishing

`main` publishes the crate and the npm package from the same merged commit:

1. `auto-release` (or `manual-release`) in `.github/workflows/rust.yml` bumps the
   version, tags the release commit `v<version>`, publishes the crate to crates.io
   and creates the GitHub release.
2. It then dispatches `.github/workflows/js.yml` on that tag
   (`gh workflow run js.yml --ref "v$RELEASE_VERSION"`). The tagged commit is the
   one the crate came from, even when `main` has moved on in the meantime.
3. The `Publish npm Package` job of `js.yml` publishes `meta-language` with
   `npm publish --provenance` using OIDC trusted publishing. No npm token is
   needed once the trusted publisher below is configured.

## Trusted publisher settings on npmjs.com

On npmjs.com open **meta-language → Settings → Trusted Publisher**, choose
**GitHub Actions** and enter exactly:

| Field | Value |
|-------|-------|
| Organization or user | `link-foundation` |
| Repository | `meta-language` |
| Workflow filename | `js.yml` |
| Environment name | *(leave empty)* |
| Allowed actions | Enable direct publishing with `npm publish` |

- The workflow filename is the bare filename. Do not enter the path
  `.github/workflows/js.yml`. npm compares the field with the workflow in the
  `workflow_ref` OIDC claim of the run, which here is
  `link-foundation/meta-language/.github/workflows/js.yml@refs/tags/v<version>`.
- Leave the environment empty, because the publish job declares no `environment:`.
  If an environment is added to the job later, enter the same name here.
- The dispatching workflow (`rust.yml`) is not the publisher. npm only sees
  `js.yml`, which is the workflow that runs `npm publish`.
- Direct publishing must be allowed. Permission to stage a package alone does
  not authorize the workflow's `npm publish` command. See the
  [npm settings reference](https://docs.npmjs.com/trusted-publishers/#for-github-actions).
- After the first trusted publish succeeds, **Publishing access** can be set to
  *Require two-factor authentication and disallow tokens*. The `NPM_TOKEN`
  secret is then no longer used.

The workflow side already meets npm's requirements, and
`js/tests/prepare-npm-auth.test.js` and `js/tests/package-release.test.js`
check it:

- The publish job has `permissions: id-token: write` and runs on a
  GitHub-hosted runner.
- npm 12 is installed before publishing. Trusted publishing needs npm 11.5.1 or
  later and Node.js 22.14.0 or later. The job uses Node.js 26.15.1.
- The `repository.url` in `js/package.json` is
  `git+https://github.com/link-foundation/meta-language.git`, the repository that
  provenance names.
- `js/scripts/prepare-npm-auth.mjs` removes the placeholder `_authToken` that
  `actions/setup-node` writes. Otherwise npm would skip the OIDC exchange
  ([troubleshooting](troubleshooting.md#npm-publishing-fails-with-e404-or-eneedauth)).

## Verifying the exchange

npm treats a refused exchange as "no credential" and reports only `ENEEDAUTH`.
The step **Verify the trusted-publisher exchange** therefore runs
`node scripts/prepare-npm-auth.mjs --verify-exchange` before `npm publish`, and
the step:

1. requests a GitHub OIDC token with audience `npm:registry.npmjs.org`;
2. prints the claims npm matches (`repository`, `workflow_ref`, `ref`,
   `event_name`, `environment`). These claims contain no credential;
3. posts the token to
   `https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/meta-language`,
   which is the exchange `npm publish` performs, and discards the resulting
   token;
4. reports the HTTP status, recognized registry diagnostics and the settings
   table above if the exchange fails. Unrecognized response bodies are
   withheld because they can contain credentials or workflow commands.

## Publishing versions that were missed

Recover a missing npm artifact from its existing release tag after verifying
that the tag contains the intended JavaScript sources, package inputs, and
publish workflow:

```bash
gh workflow run js.yml --ref "v$RELEASE_VERSION" -f release_version="$RELEASE_VERSION"
```

A dispatch uses the workflow stored on the tag. The JavaScript Package job
saves its verified grammar binaries for the publisher. Before staging them,
the publisher checks the compressed and decoded files against the tagged
manifest. This keeps compiler installation out of the npm 12 publish job.

### Recovering v3.5.1

On January 2, 2027, the [maintainer](https://github.com/link-foundation/meta-language/issues/285#issuecomment-8294728210)
found the matching publisher marked **Expired** and recreated it with the
settings above. The [second attempt](https://github.com/link-foundation/meta-language/actions/runs/52839117483/job/164814393953)
published `meta-language@3.5.1` before verification timed out. The
[third attempt](https://github.com/link-foundation/meta-language/actions/runs/52839117483/job/164817402916)
skipped upload and received matching metadata in a one-element array.
Use `npm install --ignore-scripts --save-exact meta-language@3.5.1` for this
distribution. npm returned E404 for `meta-language@1.0.0` on that date.

The published [Rust 1.0.0 release](https://github.com/link-foundation/meta-language/releases/tag/v1.0.0)
uses commit `a79782093cae3b33606483ac9f3e1d05faf36de0`, which preceded
the [native HTML grammar](https://github.com/link-foundation/meta-language/commit/5f723fc41).
Replaying that release can only recover its original package contents. A
matched release containing native HTML in both packages requires a new tag
whose commit includes the grammar. [Issue #230](https://github.com/link-foundation/meta-language/issues/230)

## Verifying a published release

`js/scripts/release-publication.mjs` rejects publishing from a branch or a
different commit. It checks the tag, requested version, npm manifest, both
lockfile version fields and crate manifest before authentication. The preflight
downloads the non-yanked crate, checks its registry SHA-256 and requires
`.cargo_vcs_info.json` to record a clean checkout of the release commit. Only an
npm HTTP 404 establishes that the npm artifact is absent. Authentication, network
and server failures stop publication. After publishing, the workflow waits for
npm to serve the same version and checks that its `gitHead` matches the release
commit. Version metadata and the tarball can each return a cached 404 for five
minutes. Each gets up to 15 checks, waiting 5, 10, 20 and then 30 seconds
between attempts, for up to 365 seconds of waits per resource. Set
`NODE_DEBUG=release-publication` to trace retries. Other errors fail immediately.

It installs the exact registry tarball in a fresh consumer, verifies
the installed version and integrity, and checks that
`npm view meta-language@latest version dependencies` matches the tagged
manifest. The verifier accepts a single object or a one-element array containing
that object. Empty or ambiguous results fail before the audit.
The consumer runs `npm audit --omit=dev --audit-level=low`, then
disables network access for the public API tests. These cover native HTML,
recursive grammar parsing and emission, typed span search, and offline parsing
of Markdown, YAML, Kotlin and Swift. They also exercise schema validation and
repair, money extraction, quote lookup and Russian and English language
identification and morphology.

An already published version runs this verification without requesting a
publish credential. Registry presence alone does not establish the downstream
delivery requirements. The post-merge evidence jobs must still install and
test the published artifacts.

A retry on an old tag uses its original verifier. To check the current npm
release with a corrected verifier, dispatch the read-only job from the ref
containing the correction. For example, while 3.5.1 is latest, after merge run

```bash
gh workflow run js.yml --ref main -f verify_published_only=true -f release_version=3.5.1
```

The job compares the published artifacts with the manifest and commit from
`v3.5.1`. It has read-only access, runs the audit and offline tests, and skips
the publish job. A newer latest version will fail the comparison.

## Reference

- [npm trusted publishers](https://docs.npmjs.com/trusted-publishers)
- [npm trusted publishing with OIDC is generally available](https://github.blog/changelog/2025-07-31-npm-trusted-publishing-with-oidc-is-generally-available/)
- [Troubleshooting: npm publishing fails with E404 or ENEEDAUTH](troubleshooting.md#npm-publishing-fails-with-e404-or-eneedauth)
