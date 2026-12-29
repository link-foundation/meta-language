# How a spelling change gets lost in a sentence

[Issue 279](https://github.com/link-foundation/meta-language/issues/279) and
[the follow-up](https://github.com/link-foundation/meta-language/issues/279#issuecomment-8079139872)
connect a small edit to release readiness for Universal Translator. This study
records the starting conditions for [PR 281](https://github.com/link-foundation/meta-language/pull/281).
[The vision](../../../../../../docs/vision.md) governs the architecture.

## Observations

At the initial draft, GitHub returned one issue comment and empty lists for
PR conversation comments, inline comments and reviews. [Source data](sources.lino)
records the revisions, related PR heads and observations. Body hashes cover
the exact UTF-8 bytes of each decoded REST API `body`, including original line
endings. To repeat the inventory, read the issue and PR, then paginate
`issues/279/comments`, `issues/281/comments`, `pulls/281/comments` and
`pulls/281/reviews` under the repository API. Later edits can change this snapshot.

At [7166153c](https://github.com/link-foundation/meta-language/blob/7166153c/js/src/concept-ontology.js#L5-L55),
the three concepts have twelve independent rows. The English subject occurs
four times across the long and short labels in the entity and proposition.
I isolated the three exported arrays from lines 5–24 and changed the first
English subject. Loading that fragment with Node 26.15.1 yielded the following
pairs of subject and proposition.

| Language | Subject | Proposition |
| --- | --- | --- |
| English | Hawaiʻi | Hawaii is a state. |
| en | Hawaii | Hawaii is a state. |

This experiment isolates the declaration error before network insertion.
The three loops insert their inputs independently. A consumer that rebuilds
the sentence before seeding has to know every parent of every changed term.
Changing registry configuration in [issue 58](https://github.com/link-foundation/meta-language/issues/58)
would still leave the four independent occurrences in source.

[Rust](https://github.com/link-foundation/meta-language/blob/7166153c/rust/src/concept_ontology.rs#L189-L208)
duplicates the same rows. Its seed report counts mappings, and the
[naming inventory](https://github.com/link-foundation/meta-language/blob/7166153c/js/scripts/issue-195-naming.mjs#L1414-L1432)
reads literal tuples from source. A renderer can therefore produce the right
sentence and still break the inventory. Preserve the aliases and their order
through that boundary. The Rust observation here is a source inspection.

## Requirements and verification plan

The first five rows follow the issue. The remaining rows track the follow-up
and the [recursive question review](https://github.com/link-foundation/universal-translator/pull/82#issuecomment-8077518609).
Each check describes what would establish the requirement.

| Requirement | Proposed change | Check |
| --- | --- | --- |
| One editable spelling per language | Bind English/en and Russian/ru once. Resolve canonical spellings before projecting aliases. | Edit English Q782 once. Read each label back from the network. |
| Ordered subject, relation, object and punctuation | Put four references in one shared Links sequence. Keep surrounding spaces on the localized relation and the period on a literal node. | Compare exact UTF-8 output for both languages. Check the packaged sources agree. |
| One general traversal in each engine | Index declarations before expansion. Memoize finished definitions within one resolution. Append their values on every occurrence. | Use a forward reference, a nested report, a repeated greeting and an independent sentence. Confirm the Russian text and unrelated output survive the English edit. |
| Missing references and their paths | Validate the whole document, including unused definitions. Track active edges and zero-based argument positions. | Require the path `report[0] -> introduction[1] -> absent`. Replace the last target with `report` and require a cycle diagnosis. |
| Compatibility | Materialize the three legacy tables, keep existing concept IDs and seed API, and preserve language order. | Compare all twelve entries with independent expectations and verify seeded reconstruction, mapping counts and naming checks. |
| Apply meta-ontology's recursive model | Keep named targets stable across spelling edits and expose order in the source. Distinguish literal leaves, definitions and ordered references. | Exercise repeated positions, absent spellings, ambiguous aliases, duplicate definitions and malformed arity in both packages. |
| Apply Universal Translator's data and validation practices | Write nested Links, reuse relation names as references and check definition uniqueness. Keep sentence-specific decisions in data. | Parse and resolve the example and fixture together. Check that the generic resolver handles entirely different names. |
| Refresh all dependencies | Inventory direct and locked dependencies in each package and tool workspace, compare with active registry versions, refresh manifests and locks together and record any remaining constraints. | Check actual selected versions, dependency audits and clean installations. Retain historical version controls and verify the new profile independently. |
| Fix release-blocking failures, warnings and incorrect gate decisions | Separate each failing producer from aggregate checks. Inspect live metadata separately from reproducible PR inputs. | Exercise both failing and passing controls, require all expected jobs, inspect warnings and verify registry artifacts against the tested commit. |
| Support downstream use | Ship the shared document and public resolver through both package boundaries. Keep default-feature-free Rust consumers in scope. | Install the candidate packages in CI, execute a consumer round trip, then check the matching released versions and actual downstream adoption. |
| Research and delivery | Keep data, online comparisons, requirements and analysis with this PR in one session. The comment allows up to three parallel low-effort GPT 6.3 Astra agents. | Review the diff and the checks on the final head. Distinguish the initial observations here from the PR's execution record. |

## Design choices from related work

[Meta-ontology 34](https://github.com/link-foundation/meta-ontology/pull/34)
records each reference occurrence and reports unresolved targets with child
positions. Its [core definitions](https://github.com/link-foundation/meta-ontology/blob/b29d7fef760c217770b412da047f6de869d30d9e/data/concepts/core.lino)
connect link and reference in both directions. Walking a graph can visit each
definition once while retaining both edges. Rendering a finite sentence
requires a terminal value. An active back edge has no finite expansion under
plain concatenation. A second edge to a completed greeting must still print
that greeting again. Even an acyclic graph can double its output on each
level. Bound expanded bytes as well as graph size and traversal depth, following
the [concept view precedent](https://github.com/link-foundation/meta-language/blob/7166153c/js/src/concept-views.js#L16-L28).

[Universal Translator 82](https://github.com/link-foundation/universal-translator/pull/82)
reports preserving 106 outputs when it introduced its
[question graph](https://github.com/link-foundation/universal-translator/blob/19c157e1155bc417a6f9ed1c72530fc70311a8c1/data/translation/questions.lino).
Its [natural syntax](https://github.com/link-foundation/universal-translator/blob/19c157e1155bc417a6f9ed1c72530fc70311a8c1/data/ontology/natural-syntax.lino)
uses ordered sequences with literal and reference operands. A changed subject
in a nested report exercises the same dependency chain. Its capture, choice
and reverse recognition features would need additional semantics beyond
deterministic concatenation. [PR 91](https://github.com/link-foundation/universal-translator/pull/91)
was a draft at inspection.

The [follow-up review](https://github.com/link-foundation/universal-translator/pull/82#issuecomment-8077977517)
and [Links Notation 519](https://github.com/link-foundation/links-notation/issues/519)
explain why parsing alone misses duplicate global definitions. The
[reference resolver](https://github.com/link-foundation/links-notation/blob/4f0c4bf957a27cdb2704c16e1d7beeccc50308dd/docs/reference-graphs.md)
keeps undefined names as nodes. A syntax reader must determine which operands
are concept references and require those targets to exist. Treating every
leaf as a required definition would reject ordinary literal text.

Project Fluent's [message references](https://projectfluent.org/fluent/guide/references.html)
and [parameterized terms](https://projectfluent.org/fluent/guide/terms.html)
offer another approach to shared spellings. Parameters could express case
or agreement where a single spelling no longer suffices. For this example
the existing Links readers already support ordered references, with no
additional message format to synchronize. This follows the shared-data
approach of [indented grammars](https://github.com/link-foundation/meta-language/pull/272)
and [natural values](https://github.com/link-foundation/meta-language/pull/278),
while retaining the concept identity and count conventions of
[PR 33](https://github.com/link-foundation/meta-language/pull/33) and
[PR 131](https://github.com/link-foundation/meta-language/pull/131).

## Release investigation

[JavaScript run 51328975605](https://github.com/link-foundation/meta-language/actions/runs/51328975605)
on the base commit predates this PR. The failed jobs show separate causes.

| Job log | Observation and repair criterion |
| --- | --- |
| [Tooling 3](https://github.com/link-foundation/meta-language/actions/runs/51328975605/job/158571028259) | The native diagnostic manifest and lock snapshot differed. Review the exact input changes and retain the earlier authenticated profile. |
| [Grammar 5](https://github.com/link-foundation/meta-language/actions/runs/51328975605/job/158571028511) | The JavaScript dependency check rejected 3.2.1. Add coverage for the reviewed bytes and keep the altered-byte refusal. |
| [Tooling 1](https://github.com/link-foundation/meta-language/actions/runs/51328975605/job/158571028656) | The scope test found a stale manifest. The original array owner assertion lacked a 3.2.1 profile. Check both causes independently. |
| [Contracts](https://github.com/link-foundation/meta-language/actions/runs/51328975605/job/158587501367) | The manifest was stale, issue 197 changed timestamp with a matching reported hash, a PR 249 merge comment lacked classification, and the live PR 196 description triggered a premature closure check. Reconcile sources and preserve detection of actual closing instructions. |
| [Package](https://github.com/link-foundation/meta-language/actions/runs/51328975605/job/158593132581) | This aggregate reflected failed groups. Keep propagation and verify every expected producer on the new head. |

[Meta-ontology 31](https://github.com/link-foundation/meta-ontology/pull/31)
provides a useful release comparison with independent lock audits, checks for
unexpectedly skipped jobs, preflight access checks and artifact verification.
[Universal Translator's Cargo manifest](https://github.com/link-foundation/universal-translator/blob/19c157e1155bc417a6f9ed1c72530fc70311a8c1/Cargo.toml)
pins meta-language exactly to 3.2.1 with default features disabled.
Its [JavaScript package](https://github.com/link-foundation/universal-translator/blob/19c157e1155bc417a6f9ed1c72530fc70311a8c1/package.json)
includes vendored grammar assets. A new release therefore needs an explicit
consumer version update and a separate check of the JavaScript integration.
This study establishes the original drift and the baseline failure modes.
Candidate parity, publication and downstream adoption require evidence from
their respective runs.

## Findings during implementation

The initial [PR run](https://github.com/link-foundation/meta-language/actions/runs/52009098228)
also surfaced a transport failure. Requests for the Agda, TOML, C++ and XML
oracles at `33ef0fd779316f56084652cde036872f26bda0c5` returned HTTP 503.
The checkout contained the corresponding blobs. A full clone can therefore
read the same path at that revision after transient failures. A mismatched
digest or oversized response still fails. The cache tests use an isolated
Git repository and simulated responses to exercise both outcomes.

The dependency audit found a difference between the direct package report
and the installed dependency tree. Peggy 5.1.1 requires
`@peggyjs/from-mem` 4.0.0 exactly. The registry reported 4.0.2 while
`npm outdated` reported no direct updates. The repository's lockfile test
reproduced the discrepancy. A development dependency override selects 4.0.2,
which uses verkit 0.5.0. The parser generation, source map, CLI and grammar
compatibility tests exercise the updated installation. The runtime dependency
on Links Notation 0.35.0 retains the 0.34.0 grammar bytes. The migration job
also runs against both earlier parser implementations.

The C#, MATLAB and PHP exact crate pins moved to 0.25.1, 1.3.6 and 0.26.0
respectively. The grammar builder derived the new parser and WebAssembly
digests from the locked crate sources with Tree-sitter CLI 0.27.3. The
previous digests remain in the asset history so the cache can identify an
authentic earlier artifact during an upgrade.

The [first run with these pins](https://github.com/link-foundation/meta-language/actions/runs/52014048642/job/160823560783)
found a stale concrete syntax tree in the MATLAB positive case at log line
666. The 1.3.5 oracle exposed the newline at UTF-8 bytes 47–48 after
`end` as row 26. The [1.3.6 grammar](https://github.com/acristoffers/tree-sitter-matlab/blob/057bdcc339a102c17e6fe33573e098fa46ffd49e/grammar.js#L85-L98)
allows a statement to follow a closed function without a separator. Its
parser returns the assignment at byte 48 as row 26. Line 709 also identified
the old C# and PHP symbol tables. Reproduce the three expectations with
`node js/scripts/generate-default-cst-expectations.mjs --language 'C#' --language MATLAB --language PHP`
after provisioning the three grammar assets. Compare the positive and
recovery source digests and require exact text reconstruction, including
the newline. The public network checks use the independently parsed trees.

The [runner check](https://github.com/link-foundation/meta-language/actions/runs/52014048642/job/160823560468)
at line 793 stopped before the deliberately altered probe reached validation.
The publication record needed the exact edits to the release checks and
their tests. Regenerating it retains the original sources and their inverse.
The [inventory order check](https://github.com/link-foundation/meta-language/actions/runs/52014048642/job/160823560694)
at line 1294 found two new `proc-macro2` identities in the positions of
their predecessors. Moving them to the end preserved all 872 current
records, compared by identity, and both certified historical inventories.

The [package job](https://github.com/link-foundation/meta-language/actions/runs/52014048642/job/160835882894)
reported the deprecated Secretlint preset package in both the install
command and the npm warning. [Secretlint 15.3.0](https://github.com/secretlint/secretlint/blob/v15.3.0/docs/rules/preset-recommend.md)
includes the recommended rules in core. Keeping the rule identifier in
`.secretlintrc.json` and removing the redundant install in both workflows
leaves 871 active dependencies. The package regression test checks the rule,
ignore file and file selection for each scan.

The [Rust lint job](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160872127373)
ran [Rust 1.101.0](https://github.com/rust-lang/rust/releases/tag/1.101.0)
at line 862. Lines 1509 and 1536 identify the two redundant crate visibility
qualifiers in the new private ontology module. Its public package exports
remain explicit in `lib.rs`. Line 1833 identifies a conditional in the
JavaScript emitter. Short-circuit evaluation keeps the fallible role lookup
conditional on scoped bindings.

The other 74 diagnostics between lines 1521 and 2881 cover 23 generated
files. The [review script](../../../../../../experiments/issue-279/review-native-styles.mjs)
reads the archived job log and the corresponding Git blobs. It records 55
constant negative-one fallbacks and 19 predicates in the existing Links
decorator format. The generators verify the complete source and each old
span before applying the edits. The compiler style tests check the operands
and output. No lint levels changed.

[Fresh merge](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874250496)
reported a semantic merge conflict at line 1666. The failing command was
Clippy at lines 1210 and 1222 with the same visibility findings. The
native test command passed at line 1661 and the base was already an
ancestor of the head. The helper now reports both revisions and directs
readers to the failed command. The workflow test executes the diagnostic
for success and failure without assuming a separate run on the head.

On December 27 the GitHub release check compared all 24 release sources
in the inventory. [Rust 1.101.0](https://github.com/rust-lang/rust/releases/tag/1.101.0)
is available on the toolchain action. The dependency refresh and post-merge
report select it explicitly. The pre-merge and delivery checks keep 1.99.1,
the newest release within the native assertion profile. The retained array
case lists 1.101.0 separately and still accepts 1.100.1. The existing major
action references cover [Codecov 7.2.0](https://github.com/codecov/codecov-action/releases/tag/v7.2.0)
and [install-action 2.91.10](https://github.com/taiki-e/install-action/releases/tag/v2.91.10).
Only the checked inventory facts changed for those actions.

The [downstream package test](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160853643506)
verified every portable grammar and license at lines 1096–1097. A local
checkout without the full external asset cache stops at Agda. The
[clean consumer](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160871696738)
also passed. Its log at line 450 records a Buffer deprecation inside
[download-artifact v8.0.2](https://github.com/actions/download-artifact/releases/tag/v8.0.2).
The digest verified at line 452. This upstream warning does not block
delivery and remains visible.
Lines 466–474 show that the delivery check used the clean npm consumer's
own lock and verified all 871 items at the current or newest compatible release.

[Fresh merge shard 6](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874250439)
ran the grammar round trip in a separate harness finishing at 94.76 seconds.
Lines 1545, 1585–1587 and 1616–1618 identify seven tests over a minute.
The merge CLI test runs each command through both the library and a new
process. It reached the one-minute mark at 00:33:12 UTC and was still running
when the 20-minute job deadline cancelled the executable at line 1629.
[Sibling shard 14](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874250513)
completed in 12 minutes 41 seconds. Both belonged to the same original
eight-way partition. Moving the four earlier tests to shard 14 lets the
remaining three start sooner. The [recorded assignments](../../../../../../parity/fixtures/fresh-merge-deadline-2026-12-27.lino)
include the exact names, log lines and cancellation annotations. The
mock harness test rejects the former selection and checks each original
partition against the combined outcomes of its two children. Native
timing is measured separately in CI.

The native number retention test exposed a historical mismatch. The
publication step originally generated the runner at `d1232503f`. The
translation pause and operating system selection subsequently changed
it. The publication generator now verifies the certified predecessor
against every original byte and leaves later scheduling edits in place.
A mutation deleting the live publication call fails to recover the
predecessor. The receipt, seal and execution tests also exercise the live
runner through the existing mock harness.

[Rust grammar shard 8](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874251430)
ran 606 unit tests successfully at line 2470 but failed to provision R and
regex at lines 675–676. Line 51 records a checkout depth of one. The pinned
historical blobs were absent locally. I compared GitHub's raw contents API
at `33ef0fd779316f56084652cde036872f26bda0c5` to the local Git blobs for
both inputs. Their SHA-256 digests matched.

| Input | SHA-256 of both copies |
| --- | --- |
| `js/oracles/grammars/r.wasm.gz` | `b064c4989c43b63cf0f7cf129fa98bb34cfa946dd0c26d618d3021bc6914181a` |
| `js/oracles/grammars/regex.wasm.gz` | `b344fc624d19535908950a56cea12ba11b1fafb591823d3796dd848e761b3485` |

The missing-blob regression supplies a 503 for each raw request and
authenticates the exact path, revision and response format of the contents
request. It also checks retry exhaustion, incorrect bytes and oversized
responses before accepting a verified archive. The extra route uses no
credentials and does not fetch repository history.

The [job inventory](https://github.com/link-foundation/meta-language/actions/runs/52023407560)
also explains why the grammar shard ran 606 tests. Of 30 Rust test jobs,
26 provisioned the grammar inputs, configured their partitions and passed.
In all four other jobs, provisioning failed and GitHub skipped partition
configuration. Cargo used the logical suite filters alone. This repeated
work and unintentionally enabled opt-in translation tests during the
[#248 pause](https://github.com/link-foundation/meta-language/issues/248).

* [Remaining shard 1](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874251613)
  lost TypeScript at line 682. It ran all 516 tests in that logical
  unit suite at line 1843 and hit the job deadline at line 4025.
  [Another remaining shard](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874251731)
  lost CSS at line 676 and ran the same suite. Lines 2578–2592 report
  the opt-in sibling assertion's uncovered 3.2.1 profile, missing Clippy
  and the typed adapter's unknown `collectionSize` variant.
* [Translation](https://github.com/link-foundation/meta-language/actions/runs/52023407560/job/160874251914)
  lost Rust and Elm inputs at lines 676–677. With automated translation
  set to false at line 697, the unconfigured command nevertheless ran
  the whole-helper ASCII translation case and overflowed its stack at
  lines 2013–2014.

The workflow regression failed on the original configuration step. It
requires configuration even after earlier failures and checks that Cargo
requires a successful configuration. Provisioning errors still fail the
job. This retains all existing test selectors, commands, opt-in tests and
timeouts. The accidental executions supply no evidence of passing opt-in
translation and those separate translator limitations remain observable
when enabled.

### JavaScript tooling costs

The [third tooling job](https://github.com/link-foundation/meta-language/actions/runs/52037263242/job/160898278586)
reported 488270, 601665, 515835 and 594801 milliseconds at line 1750.
The existing 600000 millisecond scheduling check failed locally with the
same values. Changing the workflow structure test invalidated its exact
source match. Repricing its whole file at the median rate estimated
167384 milliseconds for a test previously measured at 40624. Charging
the previous duration plus the median cost of added bytes gives the four
partitions observed totals of 524293, 565616, 547327 and 563335 milliseconds.
The new synthetic test isolates this distinction with a same-size edit
and a three-byte addition. Other suites keep their scheduling policies.

[Shard 2](https://github.com/link-foundation/meta-language/actions/runs/52037263242/job/160898278410)
and [shard 4](https://github.com/link-foundation/meta-language/actions/runs/52037263242/job/160898278433)
reached the job deadline at lines 1275 and 1785. Their isolated batches
alone took 658 and 669 seconds. Three workflow readers on shard 4 spent
55–57 seconds each loading the same archives at lines 1358, 1364 and
1515. Six more readers now share the existing process for workflow history.
The test lists all 22 allowed files and requires every file exactly once.

The stage receipt test on shard 2 took 306 seconds at line 1191. It reads
eight historical snapshots repeatedly to exercise independent corruption
checks. A private cache now holds at most eight decoded snapshots of up to
6 MiB of input each. Every call still reads and hashes the Git bytes and
compares a fresh normalized clone. The tests still corrupt both early and
late reads. All four jobs keep their 15-minute deadlines.

### A dependency release during the consumer check

All four JavaScript tooling jobs passed on [96b0fd339](https://github.com/link-foundation/meta-language/actions/runs/52041837736).
[Shard 2](https://github.com/link-foundation/meta-language/actions/runs/52041837736/job/160912729434)
reported 89.91 seconds for the stage receipt test at line 1064. The
[Clippy job](https://github.com/link-foundation/meta-language/actions/runs/52041837736/job/160926163880)
reached the test harness and reported an unnecessary closure at line 1516.
The morphology assertion now checks the empty feature list directly
and still requires membership whenever the expected feature is present.

The run started at 02:03:58 UTC on December 27. Links Notation 0.35.1
appeared in [npm](https://registry.npmjs.org/links-notation) at 02:32:50
and the [Cargo index](https://index.crates.io/li/nk/links-notation) at
02:34:42. The [clean consumer](https://github.com/link-foundation/meta-language/actions/runs/52041837736/job/160926304196)
installed dependencies at 02:47. Its [crate tree](https://github.com/link-foundation/meta-language/actions/runs/52041837736/artifacts/17950558455)
records 0.35.1 at line 113. The npm consumer failed its exact agreement
check at job log line 469. That log omitted the selected npm version.
The delivery check at line 483 allows newer compatible releases and
passed on all 871 entries. It cannot establish exact agreement.

The manifests and all three locks now select 0.35.1. Failures report both
the expected and installed npm values. The migration job still tests
0.33.0, 0.34.0 and 0.35.0. The grammar and generated parser for the
two 0.35 releases have identical SHA-256 digests.

| File | Digest |
| --- | --- |
| `src/grammar.pegjs` | `2317e64337faddca401e6c43bb9a199d580c76b94893c67f0fb537819384dff9` |
| `src/parser-generated.js` | `c1e7716a86dd5b8ec71b30459a0a76b7a540c62e31c76c4642ba695b597bc666` |

The publication regression pairs the previously reviewed npm manifest
with the newer lock. The verifier must reject the combination even
though each file belongs to an accepted package profile.
