# meta-language (JavaScript)

[![JavaScript](https://github.com/link-foundation/meta-language/actions/workflows/js.yml/badge.svg)](https://github.com/link-foundation/meta-language/actions/workflows/js.yml)
[![npm](https://img.shields.io/npm/v/meta-language?label=npm&style=flat)](https://www.npmjs.com/package/meta-language)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D22-blue.svg)](https://nodejs.org/)
[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](https://unlicense.org/)

JavaScript implementation of the `meta-language` links-network core. It is the
JavaScript half of the [meta-language](../README.md) multi-language project; the
Rust crate lives in [`../rust`](../rust).

The package mirrors the Rust operation families used by the parity registry:
parse, query, transform, substitute, serialize, snapshot, translate, and verify.
It is intentionally dependency-light and uses `links-notation` for LiNo and
link-cli-style substitution text. Grammars run on the package's own executor
([grammar feature union](../docs/grammar/feature-union.md)); `peggy` is only a
development dependency of the tests that compare against it.
Lossless source-token links can be addressed as `LinkType.Token`, matching the
Rust `LinkType::Token` name; `LinkType.SourceToken` remains available for
existing JavaScript callers.

Feature parity with the Rust crate is enforced by
[`../parity/language-features.lino`](../parity/language-features.lino) and the
`npm run check:parity` gate (see [Parity](#parity) below).

See [`../docs/translation-rules.md`](../docs/translation-rules.md) for recursive
rule evaluation, captures, variadic and optional templates, rendering contexts,
and target-language fallbacks.

The shared executable query-plan IR and registry-driven GraphQL and SQL
adapters are documented in [`../docs/query-plans.md`](../docs/query-plans.md).

The package registers lossless tree-sitter CST frontends for JavaScript, Rust,
Lean, Rocq/Coq, and the broader programming/data-language inventory, including
aliases, grammar diagnostics, UTF-8 spans, named fields, and ordered token
emission. The exact version profiles and the explicit boundary between
concrete syntax, opaque extensions, unavailable semantic layers, and the 12
unfinished fail-closed translation hooks are documented in
[`../docs/four-language-contracts.md`](../docs/four-language-contracts.md). The
full delivery checklist and remaining fallback paths are tracked in
[`../docs/issue-195-requirement-ledger.md`](../docs/issue-195-requirement-ledger.md).

## Usage

The package requires Node.js 22 or later.

### Parse from a Git checkout

From the repository root, install the JavaScript dependencies and provision the
pinned grammar binaries before parsing languages such as Markdown, YAML, and Kotlin.

```bash
cd js
npm ci --omit=dev --ignore-scripts
npm run provision:grammars
```

The command downloads and verifies the runtime binaries from public URLs and
stores them in Git-ignored paths. It can reuse a verified cache on later runs.
Release tarballs include the binaries for offline parsing.

Use `checkLanguageAvailability` with a catalog name or alias before accepting a
document. It reports grammar components that are missing, unreadable, or fail
the pinned digest check. For a list of unavailable languages in this process:

```js
import { LANGUAGE_CATALOG, checkLanguageAvailability } from './src/index.js';

const unavailable = LANGUAGE_CATALOG.languages
  .map(({ name }) => checkLanguageAvailability(name))
  .filter(({ available }) => !available);
console.log(unavailable);
```

The query checks the default grammar for each language. Query the language of
any separately selected embedded region as well.

### Parse an installed package

```js
import {
  LinkNetwork,
  LinkQuery,
  ParseConfiguration,
  ReplacementRule,
} from 'meta-language';

const network = LinkNetwork.parse(
  'const oldName = call(oldName);\n',
  'JavaScript',
  ParseConfiguration.default(),
);
const query = LinkQuery.fromSexpression(`
  (identifier) @target
  (#eq? @target "oldName")
`);

network.replace(
  network.find(query),
  ReplacementRule.capturedText('target', 'newName'),
);

console.log(network.reconstructText());
// const newName = call(newName);
```

### Read visible text and locate it in the source

```js
import { LinkNetwork } from 'meta-language';

const source = '<h2>Условия</h2><p>200&nbsp;000 <b>руб.</b></p>';
const network = LinkNetwork.parse(source, 'HTML');
const { text, map } = network.visibleText({ nbsp: 'space' });
// text === 'Условия\n200 000 руб.'
const start = Buffer.from(text).indexOf('200 000') + 3;
const span = map.find(({ textStart, textEnd }) => textStart <= start && start < textEnd);
console.log(Buffer.from(source).subarray(span.sourceStart, span.sourceEnd).toString()); // &nbsp;
```

Each interval is half-open. Use UTF-8 byte offsets for both strings. A search
in a JavaScript string returns UTF-16 indices, so convert a prefix with
`Buffer.byteLength(text.slice(0, index))`. For a match across inline elements,
select the overlapping intervals separately to preserve intervening tags.
A decoded entity owns its whole spelling. Inserted separators and bullets
can point to markup or an empty source interval.

HTML and Markdown default to `blockSeparator: '\n'`, `collapseWhitespace: true`,
`decodeEntities: true`, `nbsp: 'keep'` and `listBullet: ''`. Set `listBullet: '• '`
to prefix items. The projection omits comments, scripts, styles and templates.
Markdown retains link labels, image descriptions and code. The projection
uses source structure and does not compute CSS visibility.

For files, use `LinkNetwork.parseDocumentBytes(bytes, language).visibleText()`
with UTF-8 HTML or Markdown, PDF or DOCX. PDF and DOCX have format-specific
text rules. For compressed text, inspect `span.origin` for the stream or part
name and decoded byte interval. The source interval covers the encoded payload.

### Locate a quote or shared word sequence

```js
import { LinkNetwork, locate, wordNgramOverlap } from 'meta-language';

const network = new LinkNetwork();
network.insertSourceToken('Russian', '📌 5 лет в «Примере»');
const normalize = ['whitespace', 'quotes'];
const [hit] = locate(network, '5 лет в "Примере"', { normalize });
console.log(hit.start, hit.text, hit.normalizations); // 3, 5 лет в «Примере», ['whitespace', 'quotes']

const hits = locate(network, '6 лет в Примере', { maxEdits: 1, unit: 'word' });
console.log(hits.find(match => match.start === 3).edits);
console.log(wordNgramOverlap('5 лет в компании', 'за 5 лет', 2));
```

Offsets are half-open UTF-16 code unit positions, suitable for `String.slice`.
Use `{ normalize }` as the optional fourth argument to `wordNgramOverlap`.

The default search is literal and includes overlapping matches. Choose any of
`softHyphen`, `nfkc`, `whitespace`, `quotes`, `dashes`, `yo` and `case`.
The result reports the rules needed for each occurrence. An empty projection
has no matches. A positive edit budget returns all matching windows, including
shorter or longer alternatives. Edit positions count projected graphemes
(default) or words from zero within the match and fragment. Word comparison
ignores separators. Words contain letters, numbers, combining marks, connector
punctuation and internal apostrophes. Shared n-grams retain both original
spellings, including separators. Queries reject more than 100,000 results or
an edit band larger than 8,000,000 cells.

### Compose a sentence from concepts

Bind language aliases once. The sequence joins spellings verbatim, so the
punctuation belongs to the final literal.

```js
import { LinkNetwork, resolveConceptSyntax } from 'meta-language';

const syntax = resolveConceptSyntax(`languages:
  English en
sentence:
  sequence greeting punctuation
greeting:
  English Hello
punctuation:
  literal "!"
`);
const network = new LinkNetwork();
for (const [alias, text] of syntax.get('sentence')) {
  network.insertConceptExpression('sentence', alias, text);
}
console.log(network.reconstructConcept('sentence', 'en')); // Hello!
```

### Analyze and inflect words

```js
import { agreeWithNumber, analyzeMorphology, inflect } from 'meta-language';

const readings = analyzeMorphology('сервисы', 'ru');
const instrumental = inflect('сервис', { Case: 'Ins', Number: 'Plur' }, 'ru');
const quantity = agreeWithNumber('год', 5, 'ru');
// instrumental is 'сервисами' and quantity is 'лет'.
```

Natural-language parses attach the same readings to the original word spans.
See the [morphology example](../examples/natural-language-morphology.mjs) for
an end-to-end Russian parse.

### Generate and validate JSON with a schema

```js
import { emitGbnf, emitJsonSchema, emitLark, importJsonSchema, validateJson } from 'meta-language';

const schema = {
  type: 'object', required: ['status', 'evidence'], additionalProperties: false,
  properties: { status: { enum: ['met', 'unknown'] }, evidence: { type: 'string' } },
};
const grammar = importJsonSchema(schema);
const gbnf = emitGbnf(grammar).source;
const lark = emitLark(grammar).source;
const providerSchema = emitJsonSchema(grammar);
const result = validateJson('{"status":"partial","evidence":"five ye', schema);
for (const { keyword, pointer, link, expected } of result.errors) {
  console.log(keyword, pointer, result.network.link(link).metadata().span, expected);
}
```

The enum error points to `/status`. The missing quote at `/evidence` has a
zero-width span at the end of the input. All ranges count original UTF-8
bytes. Use `result.valid` to check syntax and schema together.

The draft 2020-12 subset covers types, constants, enums, properties, required
names, additional properties, tuple prefixes, array items and lengths, local
references through `$defs`, alternatives, numeric bounds, regular patterns,
dates, date-times, UUIDs and email addresses. Unknown keywords throw.
Decoding uses canonical spellings for literals and bounded decimals. Objects
with more than eight declared fields use declaration order to limit grammar
size. Patterns support groups, character classes, repetitions, alternatives
and outer anchors. Decoding rejects unsupported intersections and ambiguous
`oneOf` branches that it cannot separate. Validation counts matching branches.
Reverse conversion accepts unchanged schema grammars and finite JSON sample
languages of up to 4096 alternatives.

### Recover malformed JSON

```js
import { recoverJson } from 'meta-language';

const result = recoverJson('{"status":"met"', {
  allow: ['closeOpenContainers'],
  schema: { required: ['status', 'evidence'] },
});
// result.text is '{"status":"met"}' and result.complete is false.
// result.issues identifies the missing property at '/evidence'.
```

All six repairs are enabled by default. An empty `allow` array gives
diagnostics without edits. Each edit gives a half-open span in the original
UTF-8 bytes and includes the removed and inserted text. On unrecovered syntax,
the report preserves the input, returns a null value and gives its location
in `issues`. Recovery checks missing properties through local references
and reports each missing pointer once. An unresolved reference leaves
`complete` false with an `unsupportedSchema` issue. Always run
`validateJson(result.text, schema)` before using a repaired value. A
syntactically complete response can still violate an enum or type constraint.

## Identify a natural language

```js
import { identifyLanguage } from 'meta-language';

const { language, candidates, spans } = identifyLanguage(
  'Hawaii is a state. Привет как дела!',
  { threshold: 0.1 },
);
```

`language` is the verdict or `null` for unknown. `candidates` ranks language
names with heuristic confidence scores from zero to one. `spans` reports the
same fields for each script run, with half-open UTF-8 byte offsets `start` and
`end`. The inclusive threshold defaults to `0.1` and must be in `[0, 1]`.
Runs with fewer than three letters such as `Да` are unknown when they require
trigram evidence. Han and Bengali can be recognized by script alone. The
complete scoring and sampling policy is in the [vision](../docs/vision.md#natural-language-identification).

## Check controlled language

```js
import { checkControlledLanguage, loadControlledLanguageProfile } from 'meta-language';

const profile = loadControlledLanguageProfile('ru');
const findings = checkControlledLanguage(
  'Кандидат обладает релевантным опытом, который был получен в ходе реализации проектов',
  profile,
);
// forbidden-word at bytes 34–56, with replacement «нужным»
// active-voice at bytes 86–107, with guidance to use the active voice
```

The English (`en`) and Russian (`ru`) profiles provide example vocabularies and
configurable writing rules. To use your own vocabulary, pass a profile object
or load one from Links Notation with `parseControlledLanguageProfile`. Use
`checkControlledLanguageWithMorphology` to supply contextual readings, with
one array of analyses for each word in the sentence. An empty array uses the
profile's readings for that word.

Each finding has a rule ID, half-open UTF-8 byte offsets, a message, and a
replacement when the profile supplies one. A CI check can fail when the
returned array is nonempty. The [vision](../docs/vision.md#controlled-language-checking)
describes the rule model.

### Parse HTML with source positions

`LinkNetwork.parse(source, 'HTML')` returns the HTML concrete syntax tree as a
`LinkNetwork`. The native grammar is identified by `native-html` in
`network.parseGrammars()`. npm version `0.46.0` predates this grammar. To try it
from a checkout containing the grammar, run `npm ci --prefix js` and import from
`./js/src/index.js` in a script at the repository root.

```js
import { LinkNetwork, LinkType } from 'meta-language';

const source = '<article lang="fr">été <em>🙂</em></article>';
const network = LinkNetwork.parse(source, 'HTML');
if (!network.parseGrammars().some(({ id }) => id === 'native-html')) {
  throw new Error('This package version needs the native HTML grammar');
}

const isHtmlNode = (link) => {
  const { linkType, language, named } = link.metadata();
  return linkType === LinkType.Syntax && language === 'HTML' && named;
};
const children = (link) => link.references().map((id) => network.link(id)).filter(isHtmlNode);
const kind = (link) => link.metadata().term;
const raw = (link) => network.capturedText(link.id());

const document = network.links().filter(isHtmlNode).find((link) => kind(link) === 'document');
const article = children(document).find((link) => kind(link) === 'element');
const opening = children(article).find((link) => kind(link) === 'start_tag');
const tag = raw(children(opening).find((link) => kind(link) === 'tag_name'));
const attributes = children(opening).filter((link) => kind(link) === 'attribute').map(raw);
const content = children(article).filter((link) => ['text', 'element'].includes(kind(link)));
console.log(tag, attributes, content.map(raw));
// article [ 'lang="fr"' ] [ 'été', '<em>🙂</em>' ]

const { start, end } = content[0].metadata().span.byteRange;
const bytes = Buffer.from(source, 'utf8');
const toStringOffset = (offset) => bytes.subarray(0, offset).toString('utf8').length;
console.log([start, end], [toStringOffset(start), toStringOffset(end)]);
// [ 19, 24 ] [ 19, 22 ]
```

Each node is a `Link` with `id()`, ordered `references()` to child link IDs,
and `metadata()`. The metadata gives the node kind as `term`, the `language`,
whether it is `named`, recovery `flags`, and its `span`. Resolve each child
with `network.link(id)`. Named children of `document` include elements and
other top-level syntax. An ordinary `element` has a `start_tag`, ordered content,
and an `end_tag` when one is present. Void elements can have just a `start_tag`.
An `attribute` has an `attribute_name` and, if assigned, an `attribute_value`
or a `quoted_attribute_value` that can contain an inner `attribute_value`.
Traverse nested elements in the same way. The tree can also contain
`script_element`, `style_element`, `raw_text`, `entity` and `comment` nodes.

`span.byteRange` uses half-open UTF-8 byte offsets. `span.start` and `span.end`
each contain a zero-based `row` and UTF-8 byte `column`. Convert byte boundaries
to UTF-16 code-unit offsets before using `source.slice()`, as shown above.
`capturedText(id)` returns the original spelling within a selected node's span,
including entity spelling and attribute quotes when applicable. Named-child
traversal omits punctuation and some whitespace. Use `network.reconstructText()`
for the complete source and `network.verifyFullMatch().isClean()` to check for
parse and recovery issues before importing the document.

## Command line

The package installs a `meta-language` command whose `grammar` subcommand
imports, validates, converts, merges, renames, exports and round-trips grammars.
It prints the same output and exits with the same status as the Rust
`meta-language grammar` command:

```bash
npx meta-language grammar formats
npx meta-language grammar convert --from pest --to ebnf message.pest
npx meta-language grammar merge --source bnf:message.bnf --source ebnf:message.ebnf
npx meta-language grammar round-trip --from abnf --accept "1+2" --reject "1+x" sum.abnf
```

The same commands are available as a library through `runGrammarCommand(args,
{ readFile })`, and the steps behind them as `grammarImporter`,
`grammarEmitter`, `validateGrammar`, `renderNativeGrammar` and
`parseNativeGrammar`. `meta-language grammar help` lists every command.

`renderGrammarLinks` writes indented Links under one `grammar-document:` root.
`parseGrammarLinks` accepts both that document and flat records. For older
readers, use `renderFlatGrammarLinks` or `renderGrammarLinks(grammar, { flat: true })`.

`checkGrammarReverseConversion(source, { importGrammar, emitGrammar, accepts,
rejects })` checks the cycle source grammar -> native links -> exported grammar
-> native links. The emitter only sees the grammar read back from
`renderFlatGrammarLinks`, and the re-imported export must keep every rule, kind,
definition and documentation comment and give the same answers on the accept
and reject samples. For an exact copy of the source, `importGrammarLossless(source,
format)` also returns a layout (definition texts, comments and spacing) that
`renderGrammarLayoutLinks` writes as links. `emitGrammarLossless(grammar,
layout)` then rebuilds the source byte for byte and writes only changed or new
rules fresh.

`lowerGrammar(grammar, format)` writes a grammar in a notation that cannot
express all of it (abnf, antlr, bnf, ebnf, gbnf, lark, pest or
tree-sitter-json). Each construct the target cannot write moves into a helper
rule encoded in constructs it can write. For example, an optional item becomes a
choice with the empty expression and a repetition becomes a recursive rule. The
result has two parts: the executable text, which the target's own importer
reads back, and reconstruction metadata as links. The metadata names every
helper, its construct, whether its encoding is exact or approximate and the
original expression, plus every rename, kind and documentation the target does
not keep. `reconstructGrammar(executable, metadata)` rebuilds the original from
both parts. `checkGrammarLowering(grammar, format, { accepts, rejects })`
reports every emission note, every executable that does not read back, every
feature the reconstruction lost and every sample an exact lowering disagrees
on.

`translateProgram(source, from, to)` carries every Lean and Rocq theorem as a
proof obligation in `semantics.obligations`. The obligation names the source
theorem and the target declaration that states it, so a false restatement is
rejected by the source kernel and by every target. Into Lean and Rocq the
obligation is discharged by the target kernel itself (`discharge:
'target-kernel'`). The emitted proof has no `sorry`, `admit` or axiom, and
`#print axioms` or `Print Assumptions` shows it closed without an axiom of the
translation or of another kernel. Into JavaScript and Rust a theorem is a
bounded check (`discharge: 'source-kernel'`, `check: 'bounded'`), not a proof.
Run with `--ml-check-theorems`, the program prints `theorem <name>: holds on the
bounded domain` or fails, and the proof stays with the source kernel. A
statement that holds on the bounded domain but not in general therefore passes
the check while every kernel rejects it.

## Parity

Every feature in [`../parity/language-features.lino`](../parity/language-features.lino)
must be implemented in both Rust and JavaScript. `npm run check:parity` validates
the manifest, confirms each cell's evidence files exist, and asserts the
JavaScript `API_OPERATIONS` registry covers every operation family and API style.
The same check runs in both `js.yml` and `rust.yml`, so a change to one language
that is not mirrored in the other fails CI.

## Development

```bash
npm ci
npm test
npm run check:parity
npm pack --dry-run
```

### Read normalized values

```js
import { LinkNetwork, LinkType } from 'meta-language';

const network = LinkNetwork.parse('Опыт — 3,5 года', 'Russian');
for (const link of network.links()) {
  const { linkType, term, span } = link.metadata();
  if (linkType === LinkType.Semantic && term?.startsWith('value:')) {
    const split = term.indexOf(' ');
    console.log(term.slice(6, split), JSON.parse(term.slice(split + 1)), span.byteRange);
  }
}
```

The duration covers `3,5 года` and contains `{"months":42}`. The number
`3,5` also has a reading. Byte ranges are half-open UTF-8 offsets.
Keep all readings for a span when the source is ambiguous.
