
import {
  parseEmbeddedProgrammingLanguage,
  parseProgrammingLanguage,
} from './programming-language-parser.js';
import {
  ByteRange,
  Link,
  LinkFlags,
  LinkId,
  LinkMetadata,
  LinkType,
  NetworkProjection,
  ParseConfiguration,
  Point,
  SourceSpan,
  TriviaAttachmentPolicy,
  idKey,
} from './primitives.js';
import {
  LinkQuery,
  QueryIndex,
  QueryMatch,
  rejectPredicateHost,
  sourceTextPredicateHost,
} from './query.js';
import { decoratorSet } from './decorators.js';
import { LinkCliSubstitution, SubstitutionReport } from './substitution.js';
import { ReplacementReport, ReplacementRule, TextReplacement } from './transform.js';
import { EmbeddedRegion, detectEmbeddedRegions, detectEmbeddedRegionsInTree } from './regions.js';
import { annotateNaturalLanguage } from './natural-language.js';
import { formatLinoReadings, insertLinoSemantics, linoReading } from './lino-semantics.js';
import {
  decodeCanonicalStatements,
  decodeNamedStatements,
  encodeNetworkLino,
  hasMetaSublinks,
  hasNamedIdentities,
  parseLinoStatements,
} from './lino-serialization.js';
import { canonicalLanguageName, grammarProvenance } from './language-catalog.js';
import {
  acceptEmbeddedRegionSourceCoverage, readEmbeddedRegionAncestor,
  readEmbeddedRegionCharge, readEmbeddedRegionDefaultLimit,
  readEmbeddedRegionDiagnosticLimit, readEmbeddedRegionDiagnosticObserved,
  readEmbeddedRegionDisposition,
} from './translation/embedded-region-rules.js';
import { acceptNetworkProjection, acceptNetworkProjectionLink } from './network-projection-rules.js';
import { findEquivalentAnonymousLink, identifyLinkStructure } from './link-structure.js';
import { linkNetworkVocabulary, selfDescriptionRoots } from './self-description.js';
import {
  attachPdfDocumentText, decodeDocumentMarkup, documentByteString, documentText, isDocumentPackage,
  parseDocumentPackage,
} from './document-projection.js';
import { seedStatehoodWorkedExample } from './concept-ontology.js';
import {
  CONCEPT_RECORDS,
  FORMER_CONCEPT_ID_VOCABULARY,
  conceptRecord,
  currentConceptId,
  insertConceptRecord,
} from './concept-records.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
// The type-point prefix of an external concept identifier vocabulary, as in Rust.
const EXTERNAL_IDENTIFIER_VOCABULARY_PREFIX = 'external-identifier:';
const FORMER_EXTERNAL_IDENTIFIER_VOCABULARY_PREFIX = 'external-id:';

// Derived only for a synchronous bulk seeding call, then discarded even when
// it throws. The links remain authoritative, including their query order.
const BULK_SEMANTIC_PAIR_INDEXES = new WeakMap();

function insertSemanticPairIndexEntry(index, link) {
  const references = link.references(), metadata = link.metadata();
  if (metadata.linkType !== LinkType.Semantic || references.length !== 2) return;
  let seconds = index.get(idKey(references[0]));
  if (!seconds) index.set(idKey(references[0]), seconds = new Map());
  let terms = seconds.get(idKey(references[1]));
  if (!terms) seconds.set(idKey(references[1]), terms = new Map());
  let languages = terms.get(metadata.term);
  if (!languages) terms.set(metadata.term, languages = new Map());
  if (!languages.has(metadata.language)) languages.set(metadata.language, link.id());
}

function indexSemanticPairs(network) {
  const index = new Map();
  for (const link of network.links()) insertSemanticPairIndexEntry(index, link);
  return index;
}

function externalVocabularyFromTerm(term) {
  for (const prefix of [EXTERNAL_IDENTIFIER_VOCABULARY_PREFIX, FORMER_EXTERNAL_IDENTIFIER_VOCABULARY_PREFIX]) {
    if (term?.startsWith(prefix)) return term.slice(prefix.length);
  }
  return undefined;
}

export class LinkNetwork {
  #declaredNames;

  constructor() {
    this._links = new Map();
    this._nextId = 1;
    // Named points interned by exact term, as Rust's `terms` table.
    this._terms = new Map();
    // Cached concept syntax keyed by `concept\u0000language`.
    this._conceptSyntax = new Map();
  }

  /** Loads structural definitions and vocabulary from the packaged Links declarations. */
  static selfDescribing({ legacyArchive = false } = {}) {
    const network = new LinkNetwork();
    const roots = selfDescriptionRoots();
    for (const { term, linkType, references } of roots) {
      network.insertTypedPoint(linkType, term, legacyArchive ? `(${term}: ${references.join(' ')})` : undefined);
    }
    for (const { term, references } of roots) {
      const id = network.findTerm(term);
      const targets = references.map(name => network.findTerm(name));
      if (legacyArchive) network.insertRelation([id, ...targets]);
      else network.link(id).setReferences(targets);
    }
    if (!legacyArchive) {
      const groups = linkNetworkVocabulary().map(({ id: group, values }) => {
        const entries = values.map(({ id: name, values: tokens }) => {
          const entry = network.insertPoint(`${group} ${name}`);
          network.link(entry).setReferences(tokens.map(token => network.insertPoint(`vocabulary token ${token.id}`)));
          return entry;
        });
        const id = network.insertPoint(group);
        network.link(id).setReferences(entries);
        return id;
      });
      network.link(network.insertPoint('link network vocabulary')).setReferences(groups);
    }
    return network;
  }

  /** Returns the current display definitions from the self-description network. */
  selfDescriptionText() {
    const definitions = [];
    for (const { term } of selfDescriptionRoots()) {
      const id = this.findTerm(term);
      if (id === undefined) continue;
      const definition = this.definitionFor(id);
      if (definition !== undefined) definitions.push(`${definition}\n`);
      else {
        const references = this.link(id).references().map(reference => this.link(reference)?.metadata().term);
        if (references.length && references.every(reference => reference !== undefined)) {
          definitions.push(`(${term}: ${references.join(' ')})\n`);
        }
      }
    }
    return definitions.join('');
  }

  static parse(text, language, configuration = ParseConfiguration.default()) {
    if (canonicalLanguageName(language) === 'DOCX' && isDocumentPackage(text)) {
      return parseDocumentPackage(new LinkNetwork(), text, Buffer.from(text, 'latin1'), language);
    }
    return LinkNetwork._parseWithLinks(text, language, configuration).network;
  }

  /** Parses PDF, DOCX, UTF-8 HTML or Markdown from file bytes. */
  static parseDocumentBytes(bytes, language, configuration = ParseConfiguration.default()) {
    const format = canonicalLanguageName(language);
    if (format === 'HTML' || format === 'Markdown') {
      const network = LinkNetwork.parse(decodeDocumentMarkup(bytes), language, configuration);
      network.insertLink([], new LinkMetadata({ linkType: LinkType.Document, term: 'document text byte source', language }));
      return network;
    }
    const source = documentByteString(bytes);
    if (format === 'DOCX') return parseDocumentPackage(new LinkNetwork(), source, bytes, language);
    if (format === 'PDF') {
      const parsed = parseProgrammingLanguage(source, language, true);
      const { network } = LinkNetwork._parseWithLinks(source, language, configuration, parsed, true);
      network.insertLink([], new LinkMetadata({ linkType: LinkType.Document, term: 'document byte source', language }));
      return network;
    }
    throw new RangeError('document byte parsing supports PDF, DOCX, HTML and Markdown');
  }

  /**
   * Parses a LiNo document and returns `{ network, links }`: its network and
   * the ids of its top-level links in document order, as the official
   * links-notation parser lists them.
   */
  static parseLinksNotation(text, configuration = ParseConfiguration.default()) {
    return LinkNetwork._parseWithLinks(text, 'LiNo', configuration);
  }

  static _parseWithLinks(text, language, configuration, parsed = parseProgrammingLanguage(text, language), byteString = false) {
    if (!parsed) return { network: LinkNetwork.parseLosslessText(text, language, configuration), links: [] };
    const network = new LinkNetwork();
    const { root: document } = network._insertProgrammingLanguage(parsed, language, configuration);
    if (!byteString) network._attachEmbeddedRegions(document, text, language, configuration, parsed);
    if (parsed.canonical === 'PDF' && !parsed.tree.flags.hasError) {
      attachPdfDocumentText(network, document, text, configuration.decodeDocumentStreams !== false, parsed.pdfSource);
    }
    annotateNaturalLanguage(network, document, text, language);
    const links = parsed.canonical === 'LiNo' ? insertLinoSemantics(network, text, language) : [];
    return { network, links };
  }

  static parseLosslessText(text, language, configuration = ParseConfiguration.default()) {
    const network = new LinkNetwork();
    network._parseLosslessText(text, language, configuration);
    return network;
  }

  /** Stores arbitrary file bytes without requiring UTF-8 decoding. */
  static parseBytes(bytes, format) {
    const network = new LinkNetwork();
    network.insertTypedPoint(LinkType.Language, format);
    const source = Uint8Array.from(bytes);
    const chunkSize = 4096;
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      const chunk = source.slice(offset, offset + chunkSize);
      const span = new SourceSpan(
        new ByteRange(offset, offset + chunk.length),
        new Point(0, offset),
        new Point(0, offset + chunk.length),
      );
      const encoded = [...chunk].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      network.insertSourceToken(format, `bytes:${encoded}`, span);
    }
    return network;
  }

  static parseFluent(text, language, configuration = ParseConfiguration.default()) {
    return new FluentPipeline(LinkNetwork.parse(text, language, configuration));
  }

  static parseWithRegistry(
    registry,
    text,
    language,
    configuration = ParseConfiguration.default(),
  ) {
    return registry.parse(text, language, configuration);
  }

  static parse_with_registry(registry, text, language, configuration = ParseConfiguration.default()) {
    return LinkNetwork.parseWithRegistry(registry, text, language, configuration);
  }

  static fromLino(source) {
    const network = new LinkNetwork();
    if (network._insertCanonicalLino(source)) {
      return network;
    }
    const statements = parseLinoStatements(source);
    const named = hasNamedIdentities(statements);
    if (named || hasMetaSublinks(statements)) {
      // The lossless form written by `toLino` (and Rust's `to_lino`).
      for (const { id, references, metadata, registered, name } of (named
        ? decodeNamedStatements(statements) : decodeCanonicalStatements(statements))) {
        const linkId = network.insertLinkWithOptionalId(id, references, metadata);
        if (registered && metadata.term !== undefined) {
          network._terms.set(metadata.term, linkId);
        }
        if (name !== undefined) (network.#declaredNames ??= new Map()).set(name, linkId);
      }
      return network;
    }
    for (const parsed of statements) {
      network._insertParsedLinoLink(parsed);
    }
    return network;
  }

  insertLink(references = [], metadata = LinkMetadata.new()) {
    return this.insertLinkWithOptionalId(undefined, references, metadata);
  }

  /** Identifies a closed ordered link structure independently of its names and storage ids. */
  structuralIdentity(id) {
    return identifyLinkStructure(this, LinkId.from(id));
  }

  /** Finds an anonymous link with the given ordered structure. */
  findStructuralLink(references = [], linkType = LinkType.Dynamic) {
    if (!Object.values(LinkType).includes(linkType)) throw new TypeError('invalid structural link type');
    const normalized = Array.from(references, reference => LinkId.from(reference));
    const declared = new Set(Array.from(this.#declaredNames?.values() ?? [], id => id.asU64()));
    return findEquivalentAnonymousLink(this, normalized, linkType, declared);
  }

  /** Interns a closed anonymous structure, retaining named and sourced occurrences. */
  insertStructuralLink(references = [], linkType = LinkType.Dynamic) {
    const ordered = Array.from(references);
    return this.findStructuralLink(ordered, linkType)
      ?? this.insertLink(ordered, LinkMetadata.new().withLinkType(linkType));
  }

  insertLinkWithOptionalId(preferredId, references = [], metadata = LinkMetadata.new()) {
    const id = preferredId === undefined ? new LinkId(this._nextId) : LinkId.from(preferredId);
    const link = new Link(id, references, metadata);
    const numeric = id.asU64();
    this._nextId = Math.max(this._nextId, numeric + 1);
    this._links.set(numeric, link);
    return id;
  }

  insertDynamicLink(references = [], term = undefined) {
    const id = this.insertLink(
      references,
      LinkMetadata.new().withLinkType(LinkType.Dynamic).withTerm(term),
    );
    if (term !== undefined) {
      this._terms.set(term, id);
    }
    return id;
  }

  /**
   * Inserts a self-referencing named point, reusing the point already
   * interned for `term`. A supplied definition replaces the stored one.
   */
  insertTypedPoint(linkType, term, definition = undefined) {
    const existing = this._terms.get(term);
    if (existing !== undefined && this.link(existing)) {
      if (definition !== undefined) {
        const link = this.link(existing);
        link.setMetadata(link.metadata().withDefinition(definition));
      }
      return existing;
    }
    const id = this._allocateId();
    this._links.set(
      id.asU64(),
      new Link(
        id,
        [id],
        LinkMetadata.new()
          .withLinkType(linkType)
          .withTerm(term)
          .withNamed(true)
          .withDefinition(definition),
      ),
    );
    this._terms.set(term, id);
    return id;
  }

  insertPoint(term) {
    return this.insertTypedPoint(LinkType.Concept, term);
  }

  insertObject(term) {
    return this.insertTypedPoint(LinkType.Object, term);
  }

  insertField(term) {
    return this.insertTypedPoint(LinkType.Field, term);
  }

  /**
   * Inserts a labeled field relation `[parent, label, child]` whose label is
   * the shared Field point of `label`, as `insert_field` in
   * rust/src/link_network.rs.
   */
  insertFieldRelation(parent, label, child) {
    const labelLink = this.insertTypedPoint(LinkType.Field, label, 'A field label names a relation between links.');
    return this.insertLink([parent, labelLink, child], LinkMetadata.new().withLinkType(LinkType.Field));
  }

  /** Inserts a labeled relation whose label role is expressed by two self references. */
  insertStructuralFieldRelation(parent, label, child) {
    const source = LinkId.from(parent);
    const target = LinkId.from(child);
    const existing = this.findTerm(label);
    const labelLink = existing ?? this.insertTypedPoint(LinkType.Field, label);
    const point = this.link(labelLink);
    const references = point.references();
    if (point.metadata().linkType !== LinkType.Field || point.metadata().term !== label
      || references.length === 0 || references.length > 2 || !references.every(reference => reference.equals(labelLink))) {
      throw new TypeError(`name already identifies a different link: ${label}`);
    }
    if (references.length === 1) point.setReferences([labelLink, labelLink]);
    return this.insertLink([source, labelLink, target], LinkMetadata.new().withLinkType(LinkType.Field));
  }

  /**
   * The labeled field relations of the network as `{ link, parent, label, child }`,
   * reading the label from the term of the label link.
   */
  fieldRelations() {
    const relations = [];
    for (const link of this.links()) {
      if (link.metadata().linkType !== LinkType.Field) continue;
      const references = link.references();
      if (references.length !== 3) continue;
      const label = this.link(references[1])?.metadata().term;
      if (label === undefined) continue;
      relations.push({ link, parent: references[0], label, child: references[2] });
    }
    return relations;
  }

  insertRelation(references = [], term = undefined) {
    return this.insertLink(
      references,
      LinkMetadata.new().withLinkType(LinkType.Relation).withTerm(term),
    );
  }

  insertSourceToken(language, text, span = undefined, flags = LinkFlags.clean()) {
    return this.insertLink(
      [],
      LinkMetadata.new()
        .withLinkType(LinkType.SourceToken)
        .withLanguage(language)
        .withTerm(text)
        .withSpan(span)
        .withFlags(flags),
    );
  }

  insertSyntaxNode(language, term, children = [], metadata = {}) {
    return this.insertLink(
      children,
      LinkMetadata.new()
        .withLinkType(LinkType.Syntax)
        .withLanguage(language)
        .withTerm(term)
        .withNamed(metadata.named ?? true)
        .withSpan(metadata.span)
        .withFlags(metadata.flags ?? LinkFlags.clean()),
    );
  }

  /**
   * Interns a language-free concept by exact identifier. Case, diacritic or
   * sense-suffix changes are distinct identifiers and mint distinct concepts.
   */
  internConcept(exactId, definition = undefined) {
    return this.insertTypedPoint(LinkType.Concept, exactId, definition);
  }

  /**
   * Inserts a language-bound expression linked to a language-free concept and
   * returns the semantic mapping link `[concept, language]`.
   */
  insertConceptExpression(concept, language, expression) {
    const conceptLink =
      this.findTerm(concept) ??
      this.internConcept(concept, 'A language-free concept shared by exact interlingual id.');
    return this._insertConceptSyntaxMapping(conceptLink, concept, language, expression, true);
  }

  insertConceptMapping(concept, language, syntax) {
    return this.insertConceptExpression(concept, language, syntax);
  }

  /** Attaches an external vocabulary id to a concept without changing its id. */
  insertConceptAlias(conceptLink, vocabulary, externalId) {
    return this._insertConceptAliasLink(conceptLink, vocabulary, externalId)[0];
  }

  /** Reconstructs a concept using a target language syntax mapping. */
  reconstructConcept(concept, language) {
    return this._conceptSyntax.get(conceptSyntaxKey(concept, language));
  }

  /** Seeds the Hawaii statehood worked example shared with the Rust runtime. */
  seedStatehoodWorkedExample() {
    return seedStatehoodWorkedExample(this);
  }

  /**
   * Assigns the concept record named `nameOrRecord` (an identity, a former
   * name or a record): its concept link, definition, English phrase, source
   * aliases and former names. Returns the concept link id.
   */
  insertConceptRecord(nameOrRecord) {
    return insertConceptRecord(this, nameOrRecord).concept;
  }

  /** Assigns every concept record and returns the counts of concepts and links added. */
  seedConceptRecords() {
    const owned = !BULK_SEMANTIC_PAIR_INDEXES.has(this);
    if (owned) BULK_SEMANTIC_PAIR_INDEXES.set(this, indexSemanticPairs(this));
    try {
      let links = 0;
      for (const record of CONCEPT_RECORDS) links += insertConceptRecord(this, record).links;
      return { concepts: CONCEPT_RECORDS.length, links };
    } finally {
      if (owned) BULK_SEMANTIC_PAIR_INDEXES.delete(this);
    }
  }

  /**
   * Merges the concept, expression and alias links of the network `source`
   * into this one, as Rust's `import_concept_ontology`. A concept imported
   * under a former identity is renamed to its current identity and keeps the
   * former one as a meta-language alias, and a concept with a record is
   * assigned the record instead of the imported definition.
   */
  importConceptOntology(source) {
    const concepts = new Map();
    const report = { concepts: 0, assigned: 0, renamed: 0, aliasLinks: 0, syntaxMappings: 0 };
    for (const link of source.links()) {
      const metadata = link.metadata();
      if (metadata.linkType !== LinkType.Concept || metadata.term === undefined) continue;
      const id = currentConceptId(metadata.term);
      const record = conceptRecord(id);
      const concept = record
        ? insertConceptRecord(this, record).concept
        : this.internConcept(id, metadata.definition);
      if (record) report.assigned += 1;
      if (id !== metadata.term) {
        this._insertConceptAliasLink(concept, FORMER_CONCEPT_ID_VOCABULARY, metadata.term);
        report.renamed += 1;
      }
      concepts.set(link.id().asU64(), [concept, id]);
      report.concepts += 1;
    }
    for (const link of source.links()) {
      const metadata = link.metadata();
      const references = link.references();
      if (metadata.linkType !== LinkType.Semantic || references.length !== 2) continue;
      const target = concepts.get(references[0].asU64());
      const context = source.link(references[1])?.metadata();
      if (!target || !context || metadata.term === undefined) continue;
      if (context.linkType === LinkType.Language) {
        const language = metadata.language ?? context.term;
        if (language === undefined) continue;
        this._insertConceptSyntaxMapping(target[0], target[1], language, metadata.term, false);
        report.syntaxMappings += 1;
      } else if (context.linkType === LinkType.Type) {
        const vocabulary = metadata.language ?? externalVocabularyFromTerm(context.term);
        if (vocabulary === undefined) continue;
        this._insertConceptAliasLink(target[0], vocabulary, metadata.term);
        report.aliasLinks += 1;
      }
    }
    return report;
  }

  _insertConceptAliasLink(conceptLink, vocabulary, externalId) {
    const vocabularyLink = this.insertTypedPoint(
      LinkType.Type,
      `${EXTERNAL_IDENTIFIER_VOCABULARY_PREFIX}${vocabulary}`,
      'External concept identifier vocabulary.',
    );
    const existing = this._findSemanticPair(conceptLink, vocabularyLink, externalId, vocabulary);
    if (existing !== undefined) {
      return [existing, false];
    }
    const id = this.insertLink(
      [conceptLink, vocabularyLink],
      LinkMetadata.new()
        .withLinkType(LinkType.Semantic)
        .withNamed(true)
        .withTerm(externalId)
        .withLanguage(vocabulary),
    );
    const index = BULK_SEMANTIC_PAIR_INDEXES.get(this);
    if (index) insertSemanticPairIndexEntry(index, this.link(id));
    return [id, true];
  }

  _insertConceptSyntaxMapping(conceptLink, concept, language, syntax, updateReconstruction) {
    const languageLink = this.insertTypedPoint(LinkType.Language, language);
    const key = conceptSyntaxKey(concept, language);
    if (updateReconstruction || !this._conceptSyntax.has(key)) {
      this._conceptSyntax.set(key, syntax);
    }
    const existing = this._findSemanticPair(conceptLink, languageLink, syntax, language);
    if (existing !== undefined) {
      return existing;
    }
    const id = this.insertLink(
      [conceptLink, languageLink],
      LinkMetadata.new()
        .withLinkType(LinkType.Semantic)
        .withNamed(true)
        .withTerm(syntax)
        .withLanguage(language),
    );
    const index = BULK_SEMANTIC_PAIR_INDEXES.get(this);
    if (index) insertSemanticPairIndexEntry(index, this.link(id));
    return id;
  }

  _findSemanticPair(first, second, term, language) {
    const index = BULK_SEMANTIC_PAIR_INDEXES.get(this);
    if (index) return index.get(idKey(first))?.get(idKey(second))?.get(term)?.get(language);
    return this.links().find((link) => {
      const references = link.references();
      const metadata = link.metadata();
      return (
        metadata.linkType === LinkType.Semantic &&
        references.length === 2 &&
        references[0].equals(first) &&
        references[1].equals(second) &&
        metadata.term === term &&
        metadata.language === language
      );
    })?.id();
  }

  /**
   * The links-notation reading of the link `id` that `parseLinksNotation`
   * inserted: a reference is its name and a link is `[name or null,
   * ...values]`. A named link appearing as a value outside its own source (a
   * reference to it) reads as its name.
   */
  linksNotationReading(id) {
    return linoReading(this, id);
  }

  /**
   * The links-notation text of the links `ids`, one per line, which reads
   * back as the same links.
   */
  linksNotationText(ids) {
    return formatLinoReadings(ids.map((id) => linoReading(this, id)));
  }

  link(id) {
    return this._links.get(idKey(id));
  }

  links() {
    return [...this._links.values()].sort((left, right) => left.id().asU64() - right.id().asU64());
  }

  /**
   * Select original links in identifier order. The omitted selection keeps
   * concrete syntax; abstract syntax requires an explicit selection. References
   * still resolve against this complete source network, including excluded
   * source tokens and trivia. Returned links and metadata retain identity.
   */
  projectedLinks(projection = NetworkProjection.ConcreteSyntax) {
    if (typeof projection !== 'string' || !acceptNetworkProjection(projection)) {
      throw new TypeError('a network projection must be Lossless, ConcreteSyntax, AbstractSyntax or Semantic');
    }
    return this.links().filter(link => acceptNetworkProjectionLink(projection, link.metadata().linkType ?? ''));
  }

  projected_links(projection = NetworkProjection.ConcreteSyntax) {
    return this.projectedLinks(projection);
  }

  len() {
    return this._links.size;
  }

  deleteLink(id) {
    this._links.delete(idKey(id));
    for (const index of [this._terms, this.#declaredNames]) {
      for (const [term, termId] of index ?? []) if (idKey(termId) === idKey(id)) index.delete(term);
    }
  }

  setSpan(id, span) {
    const link = this.link(id);
    if (link) {
      link.setMetadata(link.metadata().withSpan(span));
    }
  }

  setFlags(id, flags) {
    const link = this.link(id);
    if (link) {
      link.setMetadata(link.metadata().withFlags(flags));
    }
  }

  setTerm(id, term) {
    const link = this.link(id);
    if (link) {
      link.setMetadata(link.metadata().withTerm(term));
    }
  }

  findTerm(term) {
    const interned = this.#declaredNames?.get(term) ?? this._terms.get(term);
    return interned !== undefined && this.link(interned) ? interned : undefined;
  }

  /** Finds the definition attached to a term link. */
  definitionFor(id) {
    return this.link(id)?.metadata().definition;
  }

  queryLinks(query) {
    const normalized = query instanceof LinkQuery ? query : new LinkQuery(query);
    return this.links().filter((link) => normalized.matchesMetadata(link.metadata()));
  }

  /**
   * Finds query matches, evaluating `#eq?`/`#not-eq?` against captured source
   * text like Rust's `LinkNetwork::find`. A query without an S-expression
   * pattern binds each matching link to the `match` capture.
   */
  find(query) {
    const normalized = query instanceof LinkQuery ? query : new LinkQuery(query);
    const matches = this.queryMatchesWith(
      normalized,
      sourceTextPredicateHost((network, linkId) => network.capturedText(linkId)),
    );
    if (!normalized.pattern) {
      for (const match of matches) {
        match.captures.set('match', match.linkId);
      }
    }
    return matches;
  }

  /** Structural matches with every predicate rejected, like Rust's `query_matches`. */
  queryMatches(query) {
    return this.queryMatchesWith(query, rejectPredicateHost);
  }

  /** Structural matches with host-evaluated predicates, like Rust's `query_matches_with`. */
  queryMatchesWith(query, predicateHost) {
    const normalized = query instanceof LinkQuery ? query : new LinkQuery(query);
    const index = new QueryIndex(this);
    const matches = [];
    for (const link of this.links()) {
      for (const captures of normalized.matchesInNetwork(this, link, predicateHost, index)) {
        matches.push(new QueryMatch(link.id(), captures));
      }
    }
    return matches;
  }

  /**
   * Replaces the captured text of every match. `options.decorators` holds
   * `transformation` decorators, which see each replacement as `{ capture,
   * old, new }`: setting `new` changes the text written, and `drop` leaves
   * the match as it is.
   */
  replace(matches, rule, options = {}) {
    const normalized = rule instanceof ReplacementRule
      ? rule
      : ReplacementRule.capturedText(rule.captureName, rule.replacementText);
    const decorators = decoratorSet(options.decorators);
    const replacements = [];

    for (const match of matches) {
      const captured = match.captures.get(normalized.captureName);
      if (!captured) {
        continue;
      }
      const oldText = this.capturedText(captured);
      const decorated = decorators.decorate('transformation', { capture: normalized.captureName, old: oldText, new: normalized.replacementText });
      if (decorated === null) {
        continue;
      }
      if (this._replaceCapturedText(captured, decorated.new)) {
        replacements.push(new TextReplacement(captured, oldText, decorated.new));
      }
    }

    return new ReplacementReport(replacements);
  }

  applySubstitution(rule) {
    const updated = [];
    for (const link of this.links()) {
      if (sameReferences(link.references(), rule.patternReferences)) {
        link.setReferences(rule.replacementReferences);
        updated.push(link.id());
      }
    }
    return new SubstitutionReport({ updated });
  }

  applyLinkCliSubstitutionText(source) {
    return LinkCliSubstitution.parse(source).apply(this);
  }

  /**
   * Serializes every link with its metadata, one statement per line, in the
   * byte-identical form Rust's `LinkNetwork::to_lino` writes.
   */
  toLino({ namedIdentifiers = false } = {}) {
    const registered = new Set([...this._terms.values()].map((id) => LinkId.from(id).asU64()));
    return encodeNetworkLino(this.links(), registered, namedIdentifiers, this.#declaredNames);
  }

  snapshot(version, provenance) {
    return new NetworkSnapshot(version, provenance, this.clone());
  }

  verifyFullMatch(region = undefined) {
    const issues = [];
    for (const link of this.links()) {
      const metadata = link.metadata();
      if (!metadata.flags.hasRecoveryIssue()) {
        continue;
      }
      if (region && metadata.span && !region.contains(metadata.span.byteRange)) {
        continue;
      }
      issues.push(new VerificationIssue(link.id(), metadata.flags));
    }
    return new VerificationReport(issues);
  }

  reconstructText() {
    const reconstructed = [];
    let coveredUntil = 0;
    for (const link of this._sourceTokenLinks().sort(sourceOrder)) {
      const metadata = link.metadata();
      if (metadata.flags.isMissing) continue;
      const range = metadata.span?.byteRange;
      if (range && range.start < coveredUntil) continue;
      reconstructed.push(metadata.term ?? '');
      if (range) coveredUntil = range.end;
    }
    return reconstructed.join('');
  }

  /** Projects document text with UTF-8 output offsets and source byte ranges. */
  visibleText(options = {}) {
    return documentText(this, options);
  }

  /** Returns mixed-language regions discovered and parsed into this network. */
  embeddedRegions() {
    return this.links()
      .filter((link) => link.metadata().linkType === LinkType.Region)
      .map((link) => new EmbeddedRegion(link.metadata().language, link.metadata().span));
  }

  embedded_regions() {
    return this.embeddedRegions();
  }

  /** Reconstructs bytes stored by `parseBytes` or `parseDocumentBytes` in source order. */
  reconstructBytes() {
    const source = this.links().find((link) => {
      const { linkType, term } = link.metadata();
      return linkType === LinkType.Document && ['document byte source', 'document package', 'document text byte source'].includes(term);
    })?.metadata().term;
    if (source === 'document text byte source') return encoder.encode(this.reconstructText());
    if (source) {
      return Uint8Array.from(this.reconstructText(), (character) => character.charCodeAt(0));
    }
    const result = [];
    for (const link of this._sourceTokenLinks().sort(sourceOrder)) {
      const term = link.metadata().term ?? '';
      if (!/^bytes:(?:[0-9a-f]{2})+$/i.test(term)) {
        continue;
      }
      for (let offset = 6; offset < term.length; offset += 2) {
        result.push(Number.parseInt(term.slice(offset, offset + 2), 16));
      }
    }
    return Uint8Array.from(result);
  }

  renderSource(language) {
    const rendered = [];
    let coveredUntil = 0;
    const tokens = this._sourceTokenLinks()
      .filter((link) => link.metadata().language === language && !link.metadata().flags.isMissing)
      .sort((left, right) => Number(!left.metadata().span) - Number(!right.metadata().span)
        || sourceOrder(left, right));
    for (const token of tokens) {
      const metadata = token.metadata();
      const range = metadata.span?.byteRange;
      if (range && !acceptEmbeddedRegionSourceCoverage(range.start, coveredUntil)) continue;
      rendered.push(metadata.term ?? '');
      if (range) coveredUntil = range.end;
    }
    return rendered.join('');
  }

  reconstructTextAsWithRules(targetLanguage, _configuration, rules) {
    return rules.render(targetLanguage, this);
  }

  intoFluent() {
    return new FluentPipeline(this);
  }

  clone() {
    const clone = new LinkNetwork();
    clone._nextId = this._nextId;
    clone._terms = new Map(this._terms);
    if (this.#declaredNames) clone.#declaredNames = new Map(this.#declaredNames);
    clone._conceptSyntax = new Map(this._conceptSyntax);
    for (const [key, link] of this._links) {
      clone._links.set(key, link.clone());
    }
    return clone;
  }

  capturedText(id) {
    const active = new Set();
    const chunks = [];
    const pending = [[idKey(id), false]];
    while (pending.length > 0) {
      const [current, leaving] = pending.pop();
      if (leaving) {
        active.delete(current);
        continue;
      }
      if (active.has(current)) continue;
      const link = this.link(current);
      if (!link) continue;
      if (link.metadata().linkType === LinkType.SourceToken) {
        chunks.push(link.metadata().term ?? '');
        continue;
      }
      active.add(current);
      pending.push([current, true]);
      const references = link.references();
      for (let index = references.length - 1; index >= 0; index -= 1) {
        pending.push([idKey(references[index]), false]);
      }
    }
    return chunks.join('');
  }

  _allocateId() {
    const id = new LinkId(this._nextId);
    this._nextId += 1;
    return id;
  }

  _insertParsedLinoLink(parsed) {
    const id = parsed.id === null ? undefined : LinkId.from(parsed.id);
    const references = parsed.values.map((value) => LinkId.from(value.id));
    this.insertLinkWithOptionalId(id, references, LinkMetadata.new().withLinkType(LinkType.Relation));
  }

  _insertCanonicalLino(source) {
    const lines = source
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return true;
    }

    const parsed = [];
    for (const line of lines) {
      const match = line.match(/^\((\d+)(?::\s*([0-9\s]+))?\)$/);
      if (!match) {
        return false;
      }
      const references = match[2]
        ? match[2]
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((value) => LinkId.from(value))
        : [];
      parsed.push({ id: LinkId.from(match[1]), references });
    }

    for (const link of parsed) {
      this.insertLinkWithOptionalId(
        link.id,
        link.references,
        LinkMetadata.new().withLinkType(
          link.references.length > 0 ? LinkType.Relation : LinkType.Concept,
        ),
      );
    }
    return true;
  }

  _parseLosslessText(text, language, configuration) {
    this.insertTypedPoint(LinkType.Language, language);
    const openParens = [];
    let byte = 0;
    let row = 0;
    let column = 0;

    for (const character of text) {
      const start = new Point(row, column);
      const bytes = encoder.encode(character).length;
      if (character === '\n') {
        row += 1;
        column = 0;
      } else {
        // Columns count UTF-8 bytes, as tree-sitter points do.
        column += bytes;
      }
      const span = new SourceSpan(new ByteRange(byte, byte + bytes), start, new Point(row, column));
      byte += bytes;

      const whitespace = /^\p{White_Space}$/u.test(character);
      let flags = LinkFlags.clean();
      if (whitespace) flags = flags.withExtra(true);
      let unmatchedClose = false;
      if (character === '(') {
        openParens.push(null);
      } else if (character === ')') {
        if (openParens.length === 0) unmatchedClose = true;
        else openParens.pop();
      }
      if (unmatchedClose) flags = flags.withError(true);

      const token = this.insertSourceToken(language, character, span, flags);
      if (character === '(') openParens[openParens.length - 1] = token;
    }

    const end = new Point(row, column);
    const missingSpan = new SourceSpan(new ByteRange(byte, byte), end, end);
    for (const token of openParens) {
      const link = this.link(token);
      link.setMetadata(link.metadata().withFlags(new LinkFlags({
        ...link.metadata().flags,
        hasError: true,
      })));
      this.insertSourceToken(language, ')', missingSpan, LinkFlags.clean().withMissing(true));
    }
  }


  _insertProgrammingLanguage(parsed, language, configuration, offset = undefined) {
    const languageLink = this.insertTypedPoint(LinkType.Language, language);
    // An embedded region (one with an offset) has its grammars recorded once
    // per language by _attachEmbeddedRegions.
    if (offset === undefined) this._recordGrammars(languageLink, language);
    const tokenIds = parsed.tokens.map((token) =>
      this.insertSourceToken(language, token.text, offsetSpan(token.span, offset), token.flags),
    );
    const context = {
      language,
      tokens: parsed.tokens,
      tokenIds,
      offset,
      triviaPolicy: configuration?.triviaAttachmentPolicy ?? TriviaAttachmentPolicy.Combined,
    };
    const insert = (node) => this._insertProgrammingTree(node, context);
    const leading = (parsed.leading ?? []).map(insert);
    const root = insert(parsed.tree);
    const trailing = (parsed.trailing ?? []).map(insert);
    // Whitespace before and after the grammar root belongs to no Syntax link, so
    // the root owns its trivia, as the Document does in rust/src/tree_sitter_adapter.rs.
    for (const node of [...(parsed.leading ?? []), ...(parsed.trailing ?? [])]) {
      this._attachExtraTrivia(root, node, context);
    }
    return { root, outer: [...leading, root, ...trailing] };
  }

  /**
   * Records the grammars that parse `language` by default as Grammar links
   * below its Language link: term `<id>@<version>`, definition
   * `sha256:<parser digest>`. Recording the same grammar twice is a no-op.
   */
  _recordGrammars(languageLink, language) {
    for (const grammar of grammarProvenance(language)) {
      const term = `${grammar.id}@${grammar.version}`;
      const recorded = this.links().some((link) =>
        link.metadata().linkType === LinkType.Grammar &&
        link.references().length === 1 &&
        link.references()[0].asU64() === languageLink.asU64() &&
        link.metadata().term === term);
      if (!recorded) {
        this.insertLink(
          [languageLink],
          LinkMetadata.new()
            .withLinkType(LinkType.Grammar)
            .withNamed(true)
            .withTerm(term)
            .withDefinition(`sha256:${grammar.parserSha256}`)
            .withLanguage(language),
        );
      }
    }
  }

  /** Grammars recorded for the languages this network parsed, in insertion order. */
  parseGrammars() {
    return this.links().flatMap((link) => {
      const metadata = link.metadata();
      if (metadata.linkType !== LinkType.Grammar || link.references().length !== 1) return [];
      const language = this.link(link.references()[0]);
      if (language?.metadata().linkType !== LinkType.Language) return [];
      const match = /^([^@]+)@(.+)$/u.exec(metadata.term ?? '');
      const digest = /^sha256:(.+)$/u.exec(metadata.definition ?? '');
      if (!match || !digest) return [];
      return [{
        language: language.metadata().term,
        id: match[1],
        version: match[2],
        parserSha256: digest[1],
      }];
    });
  }

  _insertProgrammingTree(node, context) {
    const { language, tokens, tokenIds, offset } = context;
    if (node.gap) {
      return tokenIds[node.tokenIndex];
    }
    if (node.tokenIndex !== undefined) {
      const token = tokens[node.tokenIndex];
      const syntax = this.insertSyntaxNode(language, node.term, [tokenIds[node.tokenIndex]], {
        named: token.named,
        span: offsetSpan(token.span, offset),
        flags: token.flags,
      });
      this._attachExtraTrivia(syntax, node, context);
      return syntax;
    }

    const children = node.children.map((child) => this._insertProgrammingTree(child, context));
    const syntax = this.insertSyntaxNode(language, node.term, children, {
      named: node.named,
      span: offsetSpan(node.span, offset),
      flags: node.flags,
    });
    for (const [index, child] of node.children.entries()) {
      if (child.gap) {
        this._attachExtraTrivia(syntax, child, context);
      }
      if (child.field) {
        this.insertFieldRelation(syntax, child.field, children[index]);
      }
    }
    return syntax;
  }

  /**
   * Attaches Trivia links to the source token of `node` when the grammar marks
   * it extra, with `owner` the Syntax link directly above the token, as
   * `attach_trivia` in rust/src/link_network.rs: a containment link
   * `[owner, token]`, a token link `[token]`, or both.
   */
  _attachExtraTrivia(owner, node, { tokens, tokenIds, offset, triviaPolicy }) {
    const token = tokens[node.tokenIndex];
    if (!token.flags?.isExtra) return;
    const trivia = (references, term) =>
      this.insertLink(
        references,
        LinkMetadata.new()
          .withLinkType(LinkType.Trivia)
          .withTerm(term)
          .withSpan(offsetSpan(token.span, offset))
          .withFlags(LinkFlags.clean().withExtra()),
      );
    const tokenId = tokenIds[node.tokenIndex];
    if (triviaPolicy !== TriviaAttachmentPolicy.TokenLink) {
      trivia([owner, tokenId], 'containment trivia');
    }
    if (triviaPolicy !== TriviaAttachmentPolicy.ContainmentLink) {
      trivia([tokenId], 'token trivia');
    }
  }

  _attachEmbeddedRegions(document, text, language, configuration, parsed) {
    const policy = configuration.regionDetectionPolicy ?? 'Both';
    const source = encoder.encode(text);
    const depthLimit = configuration.embeddedRegionDepthLimit ?? readEmbeddedRegionDefaultLimit('depth');
    const countLimit = configuration.embeddedRegionCountLimit ?? readEmbeddedRegionDefaultLimit('count');
    const byteLimit = configuration.embeddedRegionByteLimit ?? readEmbeddedRegionDefaultLimit('bytes');
    const languageIdentifiers = new Map([[parsed.canonical, 0]]);
    const parents = [-1], languages = [0], starts = [0], ends = [source.length];
    const frames = [{ parent: document, text, language, parsed, span: undefined, depth: 0 }];
    const recordedLanguages = new Set();
    let count = 0, bytes = 0;
    // FIFO: every original direct region and its CST is inserted before any
    // descendant. Ancestry lives in columns, not the JavaScript call stack.
    for (let position = 0; position < frames.length; position += 1) {
      const frame = frames[position];
      const host = frame.parsed.canonical;
      const regions = host === 'HTML' || host === 'Markdown'
        ? detectEmbeddedRegionsInTree(frame.parsed.tree, frame.text, host, policy)
        : detectEmbeddedRegions(frame.text, frame.language, policy);
      // The inserted Links own the CST now; consumed queue entries need only
      // their parent identity and absolute boundary for ancestry diagnostics.
      frame.parsed = null;
      frame.text = null;
      for (const region of regions) {
        const regionLanguage = region.language();
        const canonical = canonicalLanguageName(regionLanguage) ?? regionLanguage;
        if (!languageIdentifiers.has(canonical)) languageIdentifiers.set(canonical, languageIdentifiers.size);
        const selectedLanguage = languageIdentifiers.get(canonical);
        const span = offsetSpan(region.span(), frame.span);
        const { start, end } = span.byteRange;
        const depth = frame.depth + 1;
        const ancestor = readEmbeddedRegionAncestor(parents, languages, starts, ends,
          position, selectedLanguage, start, end);
        const disposition = readEmbeddedRegionDisposition(starts[position], ends[position],
          languages[position], selectedLanguage, start, end, ancestor,
          depth, count, bytes, depthLimit, countLimit, byteLimit,
          regionLanguage.toLowerCase() === String(frame.language).toLowerCase());
        // A nested host already has its Region boundary. The root's legacy
        // whole-buffer region is retained, without duplicating nested ones.
        if (disposition === 'reuseAttached') continue;
        const languageLink = this.insertTypedPoint(LinkType.Language, regionLanguage);
        const regionLink = this.insertLink(
          [frame.parent, languageLink],
          LinkMetadata.new().withLinkType(LinkType.Region).withNamed(true)
            .withTerm(`${regionLanguage} region`).withLanguage(regionLanguage).withSpan(span),
        );
        if (disposition === 'reuse') continue;
        if (disposition !== 'parse') {
          this._insertEmbeddedRegionDiagnostic(regionLink, regionLanguage, span, disposition, {
            depth, count, bytes,
            observed: readEmbeddedRegionDiagnosticObserved(disposition, depth, count, bytes, start, end),
            limit: readEmbeddedRegionDiagnosticLimit(disposition, depthLimit, countLimit, byteLimit),
            ancestor: ancestor >= 0 ? frames[ancestor].parent : undefined,
          });
          continue;
        }
        count = readEmbeddedRegionCharge(count, start, end, false);
        bytes = readEmbeddedRegionCharge(bytes, start, end, true);
        // Grammar provenance is recorded once per language over the traversal.
        const languageKey = languageLink.asU64();
        if (!recordedLanguages.has(languageKey)) {
          recordedLanguages.add(languageKey);
          this._recordGrammars(languageLink, regionLanguage);
        }
        const regionText = decoder.decode(source.subarray(start, end));
        const child = parseEmbeddedProgrammingLanguage(regionText, regionLanguage);
        if (!child) continue;
        const { outer } = this._insertProgrammingLanguage(child, regionLanguage, configuration, span);
        this.link(regionLink).setReferences([frame.parent, languageLink, ...outer]);
        frames.push({ parent: regionLink, text: regionText, language: regionLanguage,
          parsed: child, span, depth });
        parents.push(position); languages.push(selectedLanguage); starts.push(start); ends.push(end);
      }
    }
  }

  _insertEmbeddedRegionDiagnostic(region, language, span, reason, counters) {
    const diagnostic = this.insertLink([region], LinkMetadata.new()
      .withLinkType(LinkType.Relation).withTerm('embedded region diagnostic')
      .withLanguage(language).withDefinition(reason).withSpan(span).withFlags(LinkFlags.error()));
    for (const [label, value] of Object.entries({
      depth: counters.depth, 'region count': counters.count, 'child parse bytes': counters.bytes,
      observed: counters.observed, limit: counters.limit,
    })) {
      if (value < 0) continue;
      const scalar = this.insertLink([], LinkMetadata.new().withLinkType(LinkType.Object)
        .withTerm(String(value)).withDefinition('nonnegative integer'));
      this.insertFieldRelation(diagnostic, label, scalar);
    }
    if (counters.ancestor !== undefined) this.insertFieldRelation(diagnostic, 'ancestor', counters.ancestor);
    return diagnostic;
  }

  _sourceTokenLinks() {
    return this.links().filter((link) => link.metadata().linkType === LinkType.SourceToken);
  }


  _replaceCapturedText(id, replacementText) {
    const tokenLinks = this._capturedTokenLinks(id);
    if (tokenLinks.length === 0) {
      const link = this.link(id);
      if (!link) {
        return false;
      }
      link.setMetadata(link.metadata().withTerm(replacementText));
      return true;
    }

    tokenLinks[0].setMetadata(tokenLinks[0].metadata().withTerm(replacementText));
    for (const token of tokenLinks.slice(1)) {
      token.setMetadata(token.metadata().withTerm(''));
    }
    return true;
  }

  _capturedTokenLinks(id) {
    const link = this.link(id);
    if (!link) {
      return [];
    }
    if (link.metadata().linkType === LinkType.SourceToken) {
      return [link];
    }
    return link.references().flatMap((reference) => this._capturedTokenLinks(reference));
  }
}

export class NetworkSnapshot {
  constructor(version, provenance, network) {
    this._version = version;
    this._provenance = provenance;
    this._network = network;
  }

  version() {
    return this._version;
  }

  provenance() {
    return this._provenance;
  }

  network() {
    return this._network.clone();
  }
}

export class VerificationIssue {
  constructor(linkId, flags) {
    this.linkId = linkId;
    this.flags = flags;
  }
}

export class VerificationReport {
  constructor(issues = []) {
    this.issues = issues;
  }

  isClean() {
    return this.issues.length === 0;
  }
}

export class FluentPipeline {
  constructor(network) {
    this._network = network;
    this.matches = [];
    this._lastReport = ReplacementReport.empty();
  }

  find(query) {
    this.matches = this._network.find(query);
    return this;
  }

  replace(rule) {
    this._lastReport = this._network.replace(this.matches, rule);
    return this;
  }

  substitute(rule) {
    const report = this._network.applySubstitution(rule);
    this._lastReport = new ReplacementReport([], report);
    return this;
  }

  linkCliSubstitutionText(source) {
    const report = this._network.applyLinkCliSubstitutionText(source);
    this._lastReport = new ReplacementReport([], report);
    return this;
  }

  reconstruct() {
    return this._network.reconstructText();
  }

  serialize() {
    return this._network.toLino();
  }

  snapshot(version, provenance) {
    return this._network.snapshot(version, provenance);
  }

  translate(targetLanguage, configuration, rules) {
    return this._network.reconstructTextAsWithRules(targetLanguage, configuration, rules);
  }

  verify(region = undefined) {
    return this._network.verifyFullMatch(region);
  }

  lastReport() {
    return this._lastReport;
  }

  network() {
    return this._network;
  }

  intoNetwork() {
    return this._network;
  }
}

function conceptSyntaxKey(concept, language) {
  return `${concept}\u0000${language}`;
}

function sameReferences(left, right) {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((reference, index) => idKey(reference) === idKey(right[index]));
}

function sourceOrder(left, right) {
  const leftSpan = left.metadata().span;
  const rightSpan = right.metadata().span;
  if (leftSpan && rightSpan && leftSpan.byteRange.start !== rightSpan.byteRange.start) {
    return leftSpan.byteRange.start - rightSpan.byteRange.start;
  }
  return left.id().asU64() - right.id().asU64();
}

function offsetSpan(span, offset) {
  if (!span || !offset) return span;
  const baseByte = offset.byteRange.start;
  const basePoint = offset.start;
  const point = ({ row, column }) => new Point(
    basePoint.row + row,
    row === 0 ? basePoint.column + column : column,
  );
  return new SourceSpan(
    new ByteRange(baseByte + span.byteRange.start, baseByte + span.byteRange.end),
    point(span.start),
    point(span.end),
  );
}
