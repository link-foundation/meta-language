use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::Arc;

use links_notation::LiNo;

use crate::configuration::ParseConfiguration;
use crate::embedded_region_parser;
use crate::language_catalog::{GrammarProvenance, grammar_provenance};
use crate::language_parser::{BuiltInLanguageParser, LanguageParser};
use crate::language_profile::LanguageProfile;
use crate::link_flags::LinkFlags;
use crate::mixed_regions::EmbeddedRegion;
use crate::natural_language::annotate_natural_language;
pub use crate::network_projection::NetworkProjection;
use crate::query::{LinkQuery, QueryMatch, QueryPredicateHost, RejectPredicateHost};
use crate::self_description::{
    definition_expression, link_network_vocabulary, self_description_roots,
};
use crate::source::{ByteRange, Point, SourceSpan};
use crate::substitution::{
    SubstitutionBindings, SubstitutionReport, SubstitutionRule, VariableSubstitutionRule,
};

mod structure;
mod trivia;
mod verification;
pub(crate) mod vocabulary;
/// Stable identifier for a link inside a [`LinkNetwork`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct LinkId(pub(crate) u64);

impl LinkId {
    /// Builds a link identifier from its numeric representation.
    #[must_use]
    pub const fn from_u64(value: u64) -> Self {
        Self(value)
    }

    /// Returns the numeric identifier.
    #[must_use]
    pub const fn as_u64(self) -> u64 {
        self.0
    }
}

impl fmt::Display for LinkId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

/// Coarse role for a link in the meta-language network.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum LinkType {
    Link,
    Reference,
    Relation,
    Language,
    Grammar,
    Type,
    Concept,
    Syntax,
    Field,
    Trivia,
    Token,
    Document,
    Semantic,
    Region,
    Object,
}

impl fmt::Display for LinkType {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(vocabulary::link_type_token(*self))
    }
}

/// Metadata carried by a link.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LinkMetadata {
    link_type: Option<LinkType>,
    named: bool,
    term: Option<Arc<str>>,
    definition: Option<Arc<str>>,
    language: Option<Arc<str>>,
    span: Option<SourceSpan>,
    flags: LinkFlags,
}

impl LinkMetadata {
    /// Creates empty metadata.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns metadata with a link type.
    #[must_use]
    pub const fn with_link_type(mut self, link_type: LinkType) -> Self {
        self.link_type = Some(link_type);
        self
    }

    /// Returns metadata with the named flag set.
    #[must_use]
    pub const fn with_named(mut self, named: bool) -> Self {
        self.named = named;
        self
    }

    /// Returns metadata with a term label.
    #[must_use]
    pub fn with_term(mut self, term: impl Into<String>) -> Self {
        self.term = Some(Arc::from(term.into()));
        self
    }

    /// Returns metadata with a self-description definition.
    #[must_use]
    pub fn with_definition(mut self, definition: impl Into<String>) -> Self {
        self.definition = Some(Arc::from(definition.into()));
        self
    }

    /// Returns metadata with a language label.
    #[must_use]
    pub fn with_language(mut self, language: impl Into<String>) -> Self {
        self.language = Some(Arc::from(language.into()));
        self
    }

    /// Returns metadata with a source span.
    #[must_use]
    pub const fn with_span(mut self, span: SourceSpan) -> Self {
        self.span = Some(span);
        self
    }

    /// Returns metadata with parse status flags.
    #[must_use]
    pub const fn with_flags(mut self, flags: LinkFlags) -> Self {
        self.flags = flags;
        self
    }

    /// Link type, when known.
    #[must_use]
    pub const fn link_type(&self) -> Option<LinkType> {
        self.link_type
    }

    /// Whether this link is named.
    #[must_use]
    pub const fn is_named(&self) -> bool {
        self.named
    }

    /// Term label attached to this link.
    #[must_use]
    pub fn term(&self) -> Option<&str> {
        self.term.as_deref()
    }

    /// Self-description definition attached to this link.
    #[must_use]
    pub fn definition(&self) -> Option<&str> {
        self.definition.as_deref()
    }

    /// Language label attached to this link.
    #[must_use]
    pub fn language(&self) -> Option<&str> {
        self.language.as_deref()
    }

    /// Source span attached to this link.
    #[must_use]
    pub const fn span(&self) -> Option<SourceSpan> {
        self.span
    }

    /// Parse status flags attached to this link.
    #[must_use]
    pub const fn flags(&self) -> LinkFlags {
        self.flags
    }
}

/// A link is an n-tuple of references to other links.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub(crate) id: LinkId,
    pub(crate) references: Arc<[LinkId]>,
    pub(crate) metadata: LinkMetadata,
}

impl Link {
    /// Link identifier.
    #[must_use]
    pub const fn id(&self) -> LinkId {
        self.id
    }

    /// Ordered references carried by this link.
    #[must_use]
    pub fn references(&self) -> &[LinkId] {
        &self.references
    }

    /// Metadata carried by this link.
    #[must_use]
    pub const fn metadata(&self) -> &LinkMetadata {
        &self.metadata
    }

    const fn metadata_mut(&mut self) -> &mut LinkMetadata {
        &mut self.metadata
    }
}

/// Mutable links network for CST, AST, semantic, and self-description links.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkNetwork {
    pub(crate) next_id: u64,
    pub(crate) links: BTreeMap<LinkId, Arc<Link>>,
    pub(crate) terms: BTreeMap<Arc<str>, LinkId>,
    pub(crate) declared_names: BTreeMap<Arc<str>, LinkId>,
    pub(crate) concept_syntax: BTreeMap<(Arc<str>, Arc<str>), Arc<str>>,
    pub(crate) strings: BTreeSet<Arc<str>>,
}

impl Default for LinkNetwork {
    fn default() -> Self {
        Self::new()
    }
}

impl LinkNetwork {
    /// Creates an empty links network.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            next_id: 1,
            links: BTreeMap::new(),
            terms: BTreeMap::new(),
            declared_names: BTreeMap::new(),
            concept_syntax: BTreeMap::new(),
            strings: BTreeSet::new(),
        }
    }

    /// Loads the point and definition-relation layout for existing numeric archives.
    #[must_use]
    pub fn self_describing_archive() -> Self {
        Self::seed_self_description(false)
    }

    /// Loads structural root definitions and the shared wire vocabulary as links.
    #[must_use]
    pub fn self_describing() -> Self {
        let mut network = Self::seed_self_description(true);
        let mut groups = Vec::new();
        for declaration in link_network_vocabulary() {
            let LiNo::Link {
                id: Some(group),
                values,
            } = declaration
            else {
                panic!("a vocabulary group must be identified");
            };
            let mut entries = Vec::new();
            for entry in values {
                let LiNo::Link {
                    id: Some(name),
                    values,
                } = entry
                else {
                    panic!("a vocabulary entry must be identified");
                };
                let id = network.insert_point(&format!("{group} {name}"));
                let tokens: Vec<_> = values
                    .into_iter()
                    .map(|value| {
                        let LiNo::Ref(token) = value else {
                            panic!("a vocabulary token must be a reference");
                        };
                        network.insert_point(&format!("vocabulary token {token}"))
                    })
                    .collect();
                network.set_references(id, &tokens);
                entries.push(id);
            }
            let id = network.insert_point(&group);
            network.set_references(id, &entries);
            groups.push(id);
        }
        let id = network.insert_point("link network vocabulary");
        network.set_references(id, &groups);
        network
    }

    fn seed_self_description(structural: bool) -> Self {
        let mut network = Self::new();
        let roots = self_description_roots();
        for root in roots {
            let definition =
                (!structural).then(|| definition_expression(&root.term, &root.references));
            network.insert_typed_point(&root.term, root.link_type, definition.as_deref());
        }

        for root in roots {
            let mut references = Vec::with_capacity(root.references.len() + 1);
            let id = network
                .find_term(&root.term)
                .expect("seeded self-description root exists");
            if !structural {
                references.push(id);
            }
            for reference in &root.references {
                references.push(
                    network
                        .find_term(reference)
                        .expect("seeded self-description reference exists"),
                );
            }

            if structural {
                network.set_references(id, &references);
            } else {
                network.insert_dynamic_link(
                    &references,
                    LinkMetadata::new().with_link_type(LinkType::Relation),
                );
            }
        }

        network
    }

    /// Serializes the seeded self-description roots as LiNo-style definition lines.
    #[must_use]
    pub fn self_description_text(&self) -> String {
        let mut output = String::new();
        for root in self_description_roots() {
            let Some(id) = self.find_term(&root.term) else {
                continue;
            };
            if let Some(definition) = self.definition_for(id) {
                output.push_str(definition);
            } else if let Some(link) = self.link(id) {
                let references = link
                    .references()
                    .iter()
                    .map(|reference| self.link(*reference)?.metadata().term().map(str::to_owned))
                    .collect::<Option<Vec<_>>>();
                let Some(references) = references.filter(|references| !references.is_empty())
                else {
                    continue;
                };
                output.push_str(&definition_expression(&root.term, &references));
            } else {
                continue;
            }
            output.push('\n');
        }
        output
    }

    /// Parses plain source text into a lossless token network.
    ///
    /// This is the default parse operation. It is lossless by construction; use
    /// [`LinkNetwork::projected_links`] when a lower-level view should be
    /// stripped away for CST, AST, or semantic-only work.
    #[must_use]
    pub fn parse(text: &str, language: &str, configuration: ParseConfiguration) -> Self {
        let mut network = BuiltInLanguageParser.parse_source(text, language, configuration);
        if text.contains('\0') {
            let retained = network.reconstruct_text();
            if text.starts_with(&retained) && retained.len() < text.len() {
                let span = SourceSpan::new(
                    ByteRange::new(retained.len(), text.len()),
                    end_point_for_text(&retained),
                    end_point_for_text(text),
                );
                network.insert_link(
                    [],
                    LinkMetadata::new()
                        .with_link_type(LinkType::Token)
                        .with_named(false)
                        .with_term(&text[retained.len()..])
                        .with_language(language)
                        .with_span(span)
                        .with_flags(LinkFlags::error()),
                );
            }
            let malformed_root = network
                .links()
                .filter(|link| {
                    link.metadata().link_type() == Some(LinkType::Syntax)
                        && link
                            .metadata()
                            .span()
                            .is_some_and(|span| span.byte_range().start() == 0)
                })
                .max_by_key(|link| {
                    link.metadata()
                        .span()
                        .map_or(0, |span| span.byte_range().end())
                })
                .map(Link::id);
            if let Some(root) = malformed_root {
                // NUL is prohibited input: the root reports that it contains an
                // error without relabeling the grammar's own nodes as ERROR.
                let flags = network
                    .link(root)
                    .map_or_else(LinkFlags::clean, |link| link.metadata().flags());
                network.set_flags(root, flags.with_containing_error());
                network.set_span(
                    root,
                    SourceSpan::new(
                        ByteRange::new(0, text.len()),
                        Point::new(0, 0),
                        end_point_for_text(text),
                    ),
                );
            }
        }
        if let Some(profile) = configuration.profile().and_then(LanguageProfile::builtin) {
            profile.declare_in(&mut network);
        }
        network
    }

    /// Parses plain source text into a lossless token network.
    ///
    /// This parser boundary preserves source spans, trivia links, recovery
    /// markers, and mixed-region metadata behind the same network
    /// representation.
    #[must_use]
    pub fn parse_lossless_text(
        text: &str,
        language: &str,
        configuration: ParseConfiguration,
    ) -> Self {
        let (mut network, document) = Self::new_parse_document(text, language);

        let mut row = 0;
        let mut column = 0;
        let mut open_parentheses = Vec::new();
        for (start, character) in text.char_indices() {
            let start_point = Point::new(row, column);
            let end = start + character.len_utf8();
            if character == '\n' {
                row += 1;
                column = 0;
            } else {
                // Columns count UTF-8 bytes, as tree-sitter points do.
                column += character.len_utf8();
            }
            let end_point = Point::new(row, column);
            let span = SourceSpan::new(ByteRange::new(start, end), start_point, end_point);
            let mut metadata = LinkMetadata::new()
                .with_link_type(LinkType::Token)
                .with_named(!character.is_whitespace())
                .with_term(character.to_string())
                .with_language(language)
                .with_span(span);

            if character.is_whitespace() {
                metadata = metadata.with_flags(LinkFlags::extra());
            }

            let token = network.insert_link([document], metadata);
            match character {
                '(' => open_parentheses.push(token),
                ')' if open_parentheses.pop().is_none() => {
                    network.set_flags(token, LinkFlags::error());
                }
                _ => {}
            }
            if character.is_whitespace() {
                network.attach_trivia(
                    document,
                    token,
                    span,
                    configuration.trivia_attachment_policy(),
                );
            }
        }

        let missing_span = SourceSpan::new(
            ByteRange::new(text.len(), text.len()),
            end_point_for_text(text),
            end_point_for_text(text),
        );
        for open_parenthesis in open_parentheses {
            network.set_flags(open_parenthesis, LinkFlags::containing_error());
            network.insert_link(
                [document],
                LinkMetadata::new()
                    .with_link_type(LinkType::Token)
                    .with_named(false)
                    .with_term(")")
                    .with_language(language)
                    .with_span(missing_span)
                    .with_flags(LinkFlags::missing()),
            );
        }

        network.attach_embedded_regions(document, text, language, configuration);
        annotate_natural_language(&mut network, document, text, language, configuration);

        network
    }

    pub(crate) fn new_parse_document(text: &str, language: &str) -> (Self, LinkId) {
        let mut network = Self::self_describing_archive();
        let language_link = network.insert_typed_point(language, LinkType::Language, None);
        network.record_grammars(language_link, language);
        let document_span = SourceSpan::new(
            ByteRange::new(0, text.len()),
            Point::new(0, 0),
            end_point_for_text(text),
        );
        let document = network.insert_link(
            [language_link],
            LinkMetadata::new()
                .with_link_type(LinkType::Document)
                .with_named(true)
                .with_term(format!("{language} document"))
                .with_language(language)
                .with_span(document_span),
        );
        (network, document)
    }

    /// Number of links in the network.
    #[must_use]
    pub fn len(&self) -> usize {
        self.links.len()
    }

    /// Whether the network contains no links.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.links.is_empty()
    }

    /// Number of network handles sharing one immutable link allocation.
    #[must_use]
    pub fn shared_link_count(&self, id: LinkId) -> Option<usize> {
        self.links.get(&id).map(Arc::strong_count)
    }

    /// Number of internal handles sharing an interned string value.
    #[must_use]
    pub fn interned_string_count(&self, value: &str) -> Option<usize> {
        self.strings.get(value).map(Arc::strong_count)
    }

    /// Iterates over links in identifier order.
    pub fn links(&self) -> impl Iterator<Item = &Link> {
        self.links.values().map(Arc::as_ref)
    }

    /// Iterates over original links included in the explicitly selected view.
    ///
    /// Identifiers, references and metadata retain their source identities.
    /// Resolve references against this complete network, including concrete
    /// tokens and trivia omitted from the abstract view. The source is unchanged.
    pub fn projected_links(&self, projection: NetworkProjection) -> impl Iterator<Item = &Link> {
        self.links().filter(move |link| projection.includes(link))
    }

    /// Reconstructs source text from non-missing token links ordered by span.
    #[must_use]
    pub fn reconstruct_text(&self) -> String {
        let mut tokens = self
            .links()
            .filter(|link| link.metadata().link_type() == Some(LinkType::Token))
            .filter(|link| !link.metadata().flags().is_missing())
            .filter_map(|link| {
                Some((
                    link.metadata().span()?.byte_range(),
                    link.id().as_u64(),
                    link.metadata().term()?.to_string(),
                ))
            })
            .collect::<Vec<_>>();

        tokens.sort_by_key(|(range, id, _term)| (range.start(), *id));
        let mut reconstructed = String::new();
        let mut covered_until = 0;
        for (range, _id, term) in tokens {
            if range.start() < covered_until {
                continue;
            }
            reconstructed.push_str(&term);
            covered_until = range.end();
        }
        reconstructed
    }

    /// Returns embedded mixed-language regions discovered during parse.
    #[must_use]
    pub fn embedded_regions(&self) -> Vec<EmbeddedRegion> {
        self.links()
            .filter(|link| link.metadata().link_type() == Some(LinkType::Region))
            .filter_map(|link| {
                Some(EmbeddedRegion::new(
                    link.metadata().language()?.to_string(),
                    link.metadata().span()?,
                ))
            })
            .collect()
    }

    /// Returns links matching a structural query.
    #[must_use]
    pub fn query_links(&self, query: &LinkQuery) -> Vec<&Link> {
        self.query_matches(query)
            .into_iter()
            .filter_map(|query_match| self.link(query_match.link_id()))
            .collect()
    }

    /// Returns query matches with capture bindings.
    #[must_use]
    pub fn query_matches(&self, query: &LinkQuery) -> Vec<QueryMatch> {
        self.query_matches_with(query, &RejectPredicateHost)
    }

    /// Returns query matches with host-evaluated predicate support.
    #[must_use]
    pub fn query_matches_with(
        &self,
        query: &LinkQuery,
        predicate_host: &impl QueryPredicateHost,
    ) -> Vec<QueryMatch> {
        self.links()
            .flat_map(|link| query.matches_in_network(self, link, predicate_host))
            .collect()
    }

    /// Inserts a self-referential point link for a term.
    pub fn insert_point(&mut self, term: &str) -> LinkId {
        self.insert_typed_point(term, LinkType::Concept, None)
    }

    /// Inserts an object-identity point link.
    pub fn insert_object(&mut self, term: &str) -> LinkId {
        self.insert_typed_point(term, LinkType::Object, None)
    }

    /// Inserts a relation link with source span metadata.
    pub fn insert_relation<const N: usize>(
        &mut self,
        references: [LinkId; N],
        link_type: LinkType,
        span: SourceSpan,
    ) -> LinkId {
        self.insert_link(
            references,
            LinkMetadata::new()
                .with_link_type(link_type)
                .with_span(span),
        )
    }

    /// Inserts a labeled field relation as a regular link.
    pub fn insert_field(&mut self, parent: LinkId, label: &str, child: LinkId) -> LinkId {
        let label_link = self.insert_typed_point(
            label,
            LinkType::Field,
            Some("A field label names a relation between links."),
        );
        self.insert_link(
            [parent, label_link, child],
            LinkMetadata::new().with_link_type(LinkType::Field),
        )
    }

    /// Inserts a labeled relation whose label role is expressed by two self references.
    ///
    /// # Errors
    ///
    /// Returns an error when the label name already identifies a different link.
    pub fn insert_structural_field(
        &mut self,
        parent: LinkId,
        label: &str,
        child: LinkId,
    ) -> Result<LinkId, String> {
        let label_link = self
            .find_term(label)
            .unwrap_or_else(|| self.insert_typed_point(label, LinkType::Field, None));
        let point = self
            .link(label_link)
            .ok_or_else(|| format!("missing field label: {label}"))?;
        let references = point.references();
        if point.metadata().link_type() != Some(LinkType::Field)
            || point.metadata().term() != Some(label)
            || references.is_empty()
            || references.len() > 2
            || !references.iter().all(|&reference| reference == label_link)
        {
            return Err(format!("name already identifies a different link: {label}"));
        }
        if references.len() == 1 {
            self.set_references(label_link, &[label_link, label_link]);
        }
        Ok(self.insert_link(
            [parent, label_link, child],
            LinkMetadata::new().with_link_type(LinkType::Field),
        ))
    }

    /// Inserts a link from references and metadata.
    pub fn insert_link<const N: usize>(
        &mut self,
        references: [LinkId; N],
        metadata: LinkMetadata,
    ) -> LinkId {
        let id = self.allocate_id();
        let metadata = self.intern_metadata(metadata);
        self.links.insert(
            id,
            Arc::new(Link {
                id,
                references: Arc::from(references.to_vec()),
                metadata,
            }),
        );
        id
    }

    /// Reconstructs a concept using a target language syntax mapping.
    #[must_use]
    pub fn reconstruct_concept(&self, concept: &str, language: &str) -> Option<&str> {
        let key = (Arc::<str>::from(concept), Arc::<str>::from(language));
        self.concept_syntax.get(&key).map(Arc::as_ref)
    }

    /// Applies a match-and-substitute rule over exact reference lists.
    pub fn apply_substitution(&mut self, rule: &SubstitutionRule) -> SubstitutionReport {
        let mut report = SubstitutionReport::default();

        if rule.pattern().is_empty() {
            if !rule.replacement().is_empty() {
                let created = self.insert_dynamic_link(
                    rule.replacement(),
                    LinkMetadata::new().with_link_type(LinkType::Relation),
                );
                report.created.push(created);
            }
            return report;
        }

        let matched = self
            .links()
            .filter(|link| link.references() == rule.pattern())
            .map(Link::id)
            .collect::<Vec<_>>();

        if rule.replacement().is_empty() {
            for id in matched {
                if self.links.remove(&id).is_some() {
                    report.deleted.push(id);
                }
            }
            return report;
        }

        for id in matched {
            if let Some(link) = self.links.get_mut(&id) {
                Arc::make_mut(link).references = Arc::from(rule.replacement().to_vec());
                report.updated.push(id);
            }
        }

        report
    }

    /// Applies a match-and-substitute rule with link-cli-style variables.
    pub fn apply_variable_substitution(
        &mut self,
        rule: &VariableSubstitutionRule,
    ) -> SubstitutionReport {
        let mut report = SubstitutionReport::default();

        if rule.pattern().is_empty() {
            let bindings = SubstitutionBindings::default();
            if let Some(references) = bindings.resolve_values(rule.replacement())
                && !references.is_empty()
            {
                let created = self.insert_dynamic_link(
                    &references,
                    LinkMetadata::new().with_link_type(LinkType::Relation),
                );
                report.created.push(created);
                report.bindings.push(bindings);
            }
            return report;
        }

        let matched = self
            .links()
            .filter_map(|link| rule.match_link(link).map(|bindings| (link.id(), bindings)))
            .collect::<Vec<_>>();

        if rule.replacement().is_empty() {
            for (id, bindings) in matched {
                if self.links.remove(&id).is_some() {
                    report.deleted.push(id);
                    report.bindings.push(bindings);
                }
            }
            return report;
        }

        for (id, bindings) in matched {
            let Some(references) = bindings.resolve_values(rule.replacement()) else {
                continue;
            };
            if let Some(link) = self.links.get_mut(&id) {
                Arc::make_mut(link).references = Arc::from(references);
                report.updated.push(id);
                report.bindings.push(bindings);
            }
        }

        report
    }

    /// Returns a link by id.
    #[must_use]
    pub fn link(&self, id: LinkId) -> Option<&Link> {
        self.links.get(&id).map(Arc::as_ref)
    }

    /// Records the grammars that parse `language` by default as Grammar links
    /// below its Language link: term `<id>@<version>`, definition
    /// `sha256:<parser digest>`. Recording the same grammar twice is a no-op.
    pub(crate) fn record_grammars(&mut self, language_link: LinkId, language: &str) {
        for grammar in grammar_provenance(language) {
            let term = format!("{}@{}", grammar.id, grammar.version);
            let recorded = self.links().any(|link| {
                link.metadata().link_type() == Some(LinkType::Grammar)
                    && link.references() == [language_link]
                    && link.metadata().term() == Some(term.as_str())
            });
            if !recorded {
                self.insert_link(
                    [language_link],
                    LinkMetadata::new()
                        .with_link_type(LinkType::Grammar)
                        .with_named(true)
                        .with_term(term)
                        .with_definition(format!("sha256:{}", grammar.parser_sha256))
                        .with_language(language),
                );
            }
        }
    }

    /// Grammars recorded for the languages this network parsed, in insertion
    /// order, as `(language, grammar)` pairs.
    #[must_use]
    pub fn parse_grammars(&self) -> Vec<(String, GrammarProvenance)> {
        self.links()
            .filter(|link| link.metadata().link_type() == Some(LinkType::Grammar))
            .filter_map(|link| {
                let [language_link] = link.references() else {
                    return None;
                };
                let language = self.link(*language_link)?;
                if language.metadata().link_type() != Some(LinkType::Language) {
                    return None;
                }
                let (id, version) = link.metadata().term()?.split_once('@')?;
                let parser_sha256 = link.metadata().definition()?.strip_prefix("sha256:")?;
                Some((
                    language.metadata().term()?.to_string(),
                    GrammarProvenance {
                        id: id.to_string(),
                        version: version.to_string(),
                        parser_sha256: parser_sha256.to_string(),
                    },
                ))
            })
            .collect()
    }

    /// Finds a self-description or named term link.
    #[must_use]
    pub fn find_term(&self, term: &str) -> Option<LinkId> {
        self.declared_names
            .get(term)
            .filter(|id| self.links.contains_key(*id))
            .or_else(|| self.terms.get(term))
            .copied()
    }

    /// Finds the definition attached to a term link.
    #[must_use]
    pub fn definition_for(&self, id: LinkId) -> Option<&str> {
        self.link(id).and_then(|link| link.metadata().definition())
    }

    /// Sets a source span on an existing link.
    pub fn set_span(&mut self, id: LinkId, span: SourceSpan) -> bool {
        let Some(link) = self.links.get_mut(&id) else {
            return false;
        };
        Arc::make_mut(link).metadata_mut().span = Some(span);
        true
    }

    /// Sets parse flags on an existing link.
    pub fn set_flags(&mut self, id: LinkId, flags: LinkFlags) -> bool {
        let Some(link) = self.links.get_mut(&id) else {
            return false;
        };
        Arc::make_mut(link).metadata_mut().flags = flags;
        true
    }

    pub(crate) fn set_term(&mut self, id: LinkId, term: impl Into<String>) -> bool {
        let term = self.intern_arc(Arc::from(term.into()));
        let Some(link) = self.links.get_mut(&id) else {
            return false;
        };
        Arc::make_mut(link).metadata_mut().term = Some(term);
        true
    }

    pub(crate) fn insert_typed_point(
        &mut self,
        term: &str,
        link_type: LinkType,
        definition: Option<&str>,
    ) -> LinkId {
        let definition = definition.map(|definition| self.intern_arc(Arc::from(definition)));
        if let Some(id) = self.terms.get(term).copied() {
            if let Some(definition) = definition
                && let Some(link) = self.links.get_mut(&id)
            {
                Arc::make_mut(link).metadata_mut().definition = Some(definition);
            }
            return id;
        }

        let id = self.allocate_id();
        let term = self.intern_arc(Arc::from(term));
        let mut metadata = LinkMetadata::new()
            .with_link_type(link_type)
            .with_named(true);
        metadata.term = Some(Arc::clone(&term));
        if let Some(definition) = definition {
            metadata.definition = Some(definition);
        }
        self.links.insert(
            id,
            Arc::new(Link {
                id,
                references: Arc::from(vec![id]),
                metadata,
            }),
        );
        self.terms.insert(term, id);
        id
    }

    pub(crate) fn cache_concept_syntax(
        &mut self,
        concept: &str,
        language: &str,
        syntax: &str,
        update_reconstruction: bool,
    ) {
        let concept = self.intern_arc(Arc::from(concept));
        let language = self.intern_arc(Arc::from(language));
        let syntax = self.intern_arc(Arc::from(syntax));

        if update_reconstruction
            || !self
                .concept_syntax
                .contains_key(&(Arc::clone(&concept), Arc::clone(&language)))
        {
            self.concept_syntax.insert((concept, language), syntax);
        }
    }

    /// Inserts a link whose reference count is known only at run time.
    ///
    /// This is the slice-based counterpart to [`Self::insert_link`], whose
    /// array parameter is convenient when the arity is known at compile time.
    pub fn insert_dynamic_link(&mut self, references: &[LinkId], metadata: LinkMetadata) -> LinkId {
        let id = self.allocate_id();
        let metadata = self.intern_metadata(metadata);
        let term = metadata.term.clone();
        self.links.insert(
            id,
            Arc::new(Link {
                id,
                references: Arc::from(references.to_vec()),
                metadata,
            }),
        );
        if let Some(term) = term {
            self.terms.insert(term, id);
        }
        id
    }

    pub(crate) fn set_references(&mut self, id: LinkId, references: &[LinkId]) -> bool {
        let Some(link) = self.links.get_mut(&id) else {
            return false;
        };
        Arc::make_mut(link).references = Arc::from(references.to_vec());
        true
    }

    pub(crate) fn attach_embedded_regions(
        &mut self,
        document: LinkId,
        text: &str,
        language: &str,
        configuration: ParseConfiguration,
    ) {
        embedded_region_parser::attach_embedded_regions(
            self,
            document,
            text,
            language,
            configuration,
        );
    }

    fn intern_metadata(&mut self, mut metadata: LinkMetadata) -> LinkMetadata {
        metadata.term = metadata.term.map(|value| self.intern_arc(value));
        metadata.definition = metadata.definition.map(|value| self.intern_arc(value));
        metadata.language = metadata.language.map(|value| self.intern_arc(value));
        metadata
    }

    fn intern_arc(&mut self, value: Arc<str>) -> Arc<str> {
        if let Some(interned) = self.strings.get(value.as_ref()) {
            return Arc::clone(interned);
        }

        self.strings.insert(Arc::clone(&value));
        value
    }

    const fn allocate_id(&mut self) -> LinkId {
        let id = LinkId(self.next_id);
        self.next_id += 1;
        id
    }
}

fn end_point_for_text(text: &str) -> Point {
    let mut row = 0;
    let mut column = 0;
    for character in text.chars() {
        if character == '\n' {
            row += 1;
            column = 0;
        } else {
            column += character.len_utf8();
        }
    }
    Point::new(row, column)
}
