# Rechecking the language tasks against the package a consumer receives

[Issue 245](https://github.com/link-foundation/meta-language/issues/245) describes
four tasks a consumer should be able to run with one npm dependency. By the
[December review request](https://github.com/link-foundation/meta-language/pull/246#issuecomment-8223336151),
the fourteen issues were closed and their implementations had reached
[main at 3.5.0](https://github.com/link-foundation/meta-language/commit/0af35a22498fa1943ed5de5cacfa7c8bd01cc241).
The registry still served 0.46.0. This review separates source behavior, a
clean candidate install, and a verified public release. The
[vision](../../../../../../docs/vision.md) defines the shared behavior.

## What to reproduce

Use Node.js 22 or newer. The [checkout instructions](../../../../../../js/README.md#parse-from-a-git-checkout)
describe how to obtain the pinned grammars. From the repository root, a
focused source check runs the same public entry point as the installed test.

```sh
node --import ./js/tests/support/deny-consumer-network.mjs --test js/tests/downstream-native-html.test.js
npm view meta-language@latest version dependencies gitHead --json
```

The first command uses package self-resolution in a checkout. CI also copies
this test into an isolated project after installing the candidate or published
tarball. The runner checks the artifact integrity, direct dependencies and
offline execution. Four separate delivery assertions cover a located enum
error and permitted repair, a Russian money range with captures, a quote
with changed typography and a negative numeric control, and English and
Russian identification and lemmas. The release check additionally requires
the matching tag and crate, npm dependency metadata, and a clean audit.

## Requirement and regression index

Tests below are in `js/tests/`. The links identify the implementations present
at the reviewed baseline. Each row describes what to check, including the
follow-up cases in [PR 246](https://github.com/link-foundation/meta-language/pull/246).

| Issue and baseline PR | Required behavior | Focused checks |
| --- | --- | --- |
| #230 · [251](https://github.com/link-foundation/meta-language/pull/251) | Public native HTML tree, attributes and byte spans, documented Node minimum, recursive parsing, emission, network search, release provenance and audited latest dependencies without the obsolete Peggy chain | `downstream-native-html-documentation`, `downstream-native-html`, `downstream-release-provenance`, `prepare-npm-auth` |
| #232 · [247](https://github.com/link-foundation/meta-language/pull/247) | English and Russian abbreviations, numbers, initials, sentence endings and original spans | `native-text-grammars`, `natural-language` |
| #233 · [255](https://github.com/link-foundation/meta-language/pull/255) | Lark regular-expression semantics, flags, round trips and located rejections | `grammar-lark` |
| #234 · [263](https://github.com/link-foundation/meta-language/pull/263) | Pest built-ins, whitespace and comments, atomic rules, undefined rules | `grammar-pest-built-ins` |
| #235 · [266](https://github.com/link-foundation/meta-language/pull/266) | Search at successive positions, Unicode boundaries, named captures, typed network queries and original coordinates | `grammar-search`, `downstream-native-html` |
| #236 · [268](https://github.com/link-foundation/meta-language/pull/268) | Lazy morphology, scored alternatives, suffix prediction, lemma and feature links, inflection and number agreement | `language-morphology`. The generator imports pinned Russian category facts from [meta-ontology](https://github.com/link-foundation/meta-ontology) as [requested](https://github.com/link-foundation/meta-language/issues/236#issuecomment-7493983747). |
| #237 · [253](https://github.com/link-foundation/meta-language/pull/253) | Public ranked identification, confidence threshold, short inputs, Cyrillic rejection and mixed script spans | `language-identification` |
| #238 · [277](https://github.com/link-foundation/meta-language/pull/277) | Visible HTML, Markdown and DOCX, entities, hidden runs, breaks, optional bullets and source maps | `grammar-document-text` |
| #239 · [264](https://github.com/link-foundation/meta-language/pull/264) | Binary PDF streams, located syntax errors, filters, font mappings and reading order, linked ZIP parts and WordprocessingML | `grammar-document-text` covers saved font restoration, repeated form expansion, stored and deflated parts and hidden text |
| #240 · [282](https://github.com/link-foundation/meta-language/pull/282) | Import and emit schemas and decoding grammars, constrain fields and arrays, references, alternatives, numeric and string constraints, locate malformed and schema-invalid input, reject unsupported intersections | `grammar-json-schema`, `downstream-native-html` |
| #241 · [254](https://github.com/link-foundation/meta-language/pull/254) | Six permitted syntax repairs with replayable edits, truncation and repetition reports, missing fields through references and additional property schemas | `error-recovery-json`, including unresolved references on scalar values |
| #242 · [278](https://github.com/link-foundation/meta-language/pull/278) | Typed numbers, inflected words, currencies, ranges, durations, dates and open intervals with source links and competing readings | `language-values` retains both readings of `1.2345` and distinguishes an implicit coefficient from zero |
| #243 · [283](https://github.com/link-foundation/meta-language/pull/283) | Normalized quote location, budgeted word and grapheme edits, shared word sequences and source offsets for case expansions such as Straße and STRASSE | `language-span-lookup`, `downstream-native-html` |
| #244 · [265](https://github.com/link-foundation/meta-language/pull/265) | Check availability in advance, verify downloaded assets and include them in offline packages | `grammar-availability` in CI and round trips for Markdown, YAML, Kotlin and Swift in `downstream-native-html` |

## Integration and security review

The old draft and main implemented the same tasks independently. The merge
keeps the main implementations and their registered tests. It excludes the
draft's scratch Git object store and superseded workflow changes. The
[translation pause](https://github.com/link-foundation/meta-language/pull/246#issuecomment-7084153784)
and [platform request](https://github.com/link-foundation/meta-language/pull/246#issuecomment-7127833773)
are reflected in [PR 250](https://github.com/link-foundation/meta-language/pull/250)
and the current opt-in jobs. Native compilation, full parity and installed
package checks run in CI. A source test cannot establish those results.

The repeated PDF form test uses two nested forms and at most 100 calls per
level. It exercises the document-wide traversal limit without large inputs.
Recovery uses own-property lookups for names such as `__proto__`. An unknown
npm error body can contain a reflected credential or a workflow command.
The release probe now prints only recognized diagnostics and the HTTP status.

## Release evidence from December 30, 2026

* [Main CI](https://github.com/link-foundation/meta-language/actions/runs/52630590880)
  passed for the merge that preceded the 3.5.0 tag.
* The [scheduled audit](https://github.com/link-foundation/meta-language/actions/runs/52300003496/job/161744279662)
  reported six outdated pins at log lines 1535–1546. Lines 1625–1627
  show the scope check failing without the 0.34.0 PEG grammar. The refresh
  must stage both reference grammars and clean them up even on failure.
  The dependency tests exercise both paths. The updated pins are Links
  Notation 0.36.0, tree-sitter-swift 0.7.6, flate2 1.2.0 and cc 1.16.0.
* [crates.io](https://crates.io/crates/meta-language/3.5.0) lists 3.5.0.
  The [npm job](https://github.com/link-foundation/meta-language/actions/runs/52646304492/job/162934522943)
  reached token exchange. Lines 406–417 show the repository, tag and
  workflow claims and npm's HTTP 404. The npm query returned 0.46.0,
  links-notation 0.13.0 and peggy 5.1.0. An npm package owner must verify
  the [trusted publisher settings](../../../../../../docs/ci-cd/npm-trusted-publishing.md#trusted-publisher-settings-on-npmjscom)
  before a tagged release can provide registry evidence. The original
  [1.0.0 tag predates native HTML](../../../../../../docs/ci-cd/npm-trusted-publishing.md#publishing-versions-that-were-missed).
  A newer matching release cannot satisfy the separate historical 1.0.0 row.

## Published-artifact coverage

The [first tooling run](https://github.com/link-foundation/meta-language/actions/runs/52787550755/job/163394166139)
reported 19 verifications where the test expected 15 at lines 1028–1045.
The four additional rows use the same installed test module but have distinct
assertions and identities. The evidence producer test now requires all four
by name in the npm group, alongside every existing verification. It also
checks uniqueness and the complete set of delivery groups. This check covers
routing only. The consumer must still execute the assertions on the release.

The [parity check](https://github.com/link-foundation/meta-language/actions/runs/52787550755/job/163394166669)
at lines 799–805 found the JavaScript span fixture generator in the Rust
evidence list. Both runtimes still consume the same data and run their own
assertions. Only the JavaScript side cites the fixture generator.

The [bulk grammar job](https://github.com/link-foundation/meta-language/actions/runs/52787550755/job/163394162625)
could not fetch the locked dependencies at line 599. The missing Markdown
source reports at lines 610, 627 and 644 followed that failure. Regenerating
the workspace lock after the flate2 update added sirocco 0.4.3 and
adler32furious 0.1.2. Both checksums match the crates.io index. The inventory
records both dependencies. The native diagnostic fixtures cover the resulting
lock before and after the patch version change.
