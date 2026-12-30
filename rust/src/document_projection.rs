use std::collections::BTreeMap;

use crate::builtin_grammar::GrammarNode;
use crate::document_formatting::opc::{
    main_part_name, package_relationships, read_document_package,
};
use crate::document_markup::{
    project_html, project_markdown, project_wordprocessing_markup, read_document_relationships,
};
use crate::language_catalog::language_entry;
use crate::line_index::LineIndex;
use crate::native_grammar_parser::{NativeNode, parse_native};
use crate::pdf_document_text::read_pdf_document_text;
use crate::{
    ByteRange, LinkFlags, LinkId, LinkMetadata, LinkNetwork, LinkType, ParseConfiguration, Point,
    SourceSpan,
};

const SEGMENT: &str = "document text segment";
const ORIGIN: &str = "document text origin";
pub const BINARY_SOURCE: &str = "document byte source";
pub const UTF8_SOURCE: &str = "document text byte source";
pub const PACKAGE: &str = "document package";

/// Options for visible HTML and Markdown text. PDF and DOCX apply their document text rules.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DocumentTextOptions<'a> {
    /// Collapse whitespace between visible words.
    pub collapse_whitespace: bool,
    /// Decode visible character references.
    pub decode_entities: bool,
    /// Replace nonbreaking spaces with regular spaces.
    pub replace_nonbreaking_spaces: bool,
    /// Text inserted between blocks and at line breaks.
    pub block_separator: &'a str,
    /// Optional text before each list item.
    pub list_bullet: &'a str,
}

impl Default for DocumentTextOptions<'_> {
    fn default() -> Self {
        Self {
            collapse_whitespace: true,
            decode_entities: true,
            replace_nonbreaking_spaces: false,
            block_separator: "\n",
            list_bullet: "",
        }
    }
}

/// A range in a decoded PDF stream or a `WordprocessingML` part.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DocumentTextOrigin {
    /// The decoded stream kind or the path of a package part.
    pub name: String,
    /// First byte in the decoded source.
    pub start: usize,
    /// Byte after the decoded source range.
    pub end: usize,
}

/// Maps one visible output range to a range in the original document.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DocumentTextMapping {
    /// First UTF-8 output byte.
    pub text_start: usize,
    /// Byte after the UTF-8 output range.
    pub text_end: usize,
    /// First byte in the original source.
    pub source_start: usize,
    /// Byte after the original source range.
    pub source_end: usize,
    /// Optional decoded coordinates inside a PDF stream or package part.
    pub origin: Option<DocumentTextOrigin>,
}

/// Visible document text and the source of each output segment.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DocumentText {
    /// Projected text.
    pub text: String,
    /// Source mappings in UTF-8 output order.
    pub map: Vec<DocumentTextMapping>,
}

#[derive(Clone)]
pub struct TextSegment {
    pub text: String,
    pub source: ByteRange,
    pub origin: Option<DocumentTextOrigin>,
    pub encoded: Option<ByteRange>,
}

impl TextSegment {
    pub(crate) fn new(text: impl Into<String>, source: ByteRange) -> Self {
        Self {
            text: text.into(),
            source,
            origin: None,
            encoded: None,
        }
    }
}

impl LinkNetwork {
    /// Parses PDF, DOCX, UTF-8 HTML or Markdown with offsets in the original file bytes.
    ///
    /// An unsupported language or invalid UTF-8 in a markup byte source returns
    /// an error. Syntax errors in supported documents are represented by links.
    pub fn parse_document_bytes(
        bytes: &[u8],
        language: &str,
        configuration: ParseConfiguration,
    ) -> Result<Self, &'static str> {
        let format = language_entry(language).map(|entry| entry.name.as_str());
        let (mut network, source) = match format {
            Some("HTML" | "Markdown") => {
                let text = std::str::from_utf8(bytes).map_err(|_| match format {
                    Some("HTML") => "HTML bytes must be UTF-8",
                    _ => "Markdown bytes must be UTF-8",
                })?;
                (Self::parse(text, language, configuration), UTF8_SOURCE)
            }
            Some("PDF") => {
                let text = byte_string(bytes);
                (
                    crate::pdf_parser::parse_bytes(&text, language, configuration),
                    BINARY_SOURCE,
                )
            }
            Some("DOCX") => return Ok(parse_document_package(bytes, language)),
            _ => return Err("document byte parsing supports PDF, DOCX, HTML and Markdown"),
        };
        network.insert_link(
            [],
            LinkMetadata::new()
                .with_link_type(LinkType::Document)
                .with_term(source)
                .with_language(language),
        );
        Ok(network)
    }

    /// Projects visible PDF, DOCX, HTML or Markdown text with UTF-8 output offsets.
    #[must_use]
    pub fn visible_text(&self, options: DocumentTextOptions<'_>) -> DocumentText {
        let mut segments: Vec<_> = self
            .links()
            .filter_map(|link| {
                let metadata = link.metadata();
                if metadata.link_type() != Some(LinkType::Semantic)
                    || metadata.term() != Some(SEGMENT)
                {
                    return None;
                }
                let mut segment =
                    TextSegment::new(metadata.definition()?, metadata.span()?.byte_range());
                segment.origin = link
                    .references()
                    .iter()
                    .filter_map(|id| self.link(*id))
                    .find_map(|link| {
                        let metadata = link.metadata();
                        if metadata.term() == Some(ORIGIN) {
                            let range = metadata.span()?.byte_range();
                            Some(DocumentTextOrigin {
                                name: metadata.definition()?.to_owned(),
                                start: range.start(),
                                end: range.end(),
                            })
                        } else {
                            None
                        }
                    });
                Some(segment)
            })
            .collect();

        if segments.is_empty()
            && let Some((language, _)) = self.parse_grammars().first()
            && let Some(entry) = language_entry(language)
            && matches!(entry.name.as_str(), "HTML" | "DOCX" | "Markdown")
        {
            let source = self.reconstruct_text();
            segments = if entry.name == "Markdown" {
                project_markdown(self, &source, options)
            } else if entry.name == "HTML" {
                project_html(&parse_native("native-html", &source), &source, options)
            } else {
                project_wordprocessing_markup(&parse_native("native-xml", &source), &source)
            };
        }

        let mut projection = DocumentText::default();
        for segment in segments
            .into_iter()
            .filter(|segment| !segment.text.is_empty())
        {
            let start = projection.text.len();
            projection.text.push_str(&segment.text);
            projection.map.push(DocumentTextMapping {
                text_start: start,
                text_end: projection.text.len(),
                source_start: segment.source.start(),
                source_end: segment.source.end(),
                origin: segment.origin,
            });
        }
        projection
    }
}

pub fn parse_document_package(bytes: &[u8], language: &str) -> LinkNetwork {
    let source = byte_string(bytes);
    let mut network = LinkNetwork::self_describing_archive();
    let language_link = network.insert_typed_point(language, LinkType::Language, None);
    let span = byte_span(ByteRange::new(0, bytes.len()));
    let archive = network.insert_link(
        [language_link],
        LinkMetadata::new()
            .with_link_type(LinkType::Document)
            .with_named(true)
            .with_term(PACKAGE)
            .with_language(language)
            .with_span(span),
    );
    let raw = network.insert_link(
        [archive],
        LinkMetadata::new()
            .with_link_type(LinkType::Token)
            .with_term(source)
            .with_language(language)
            .with_span(span),
    );
    let invalid = |network: &mut LinkNetwork| {
        network.insert_link(
            [archive, raw],
            semantic("ERROR", span)
                .with_definition("Invalid or unsupported OPC ZIP package")
                .with_language(language)
                .with_flags(LinkFlags::error()),
        );
    };
    let Some(parts) = read_document_package(bytes) else {
        invalid(&mut network);
        return network;
    };
    let (root_relationships, package_entries) = package_relationships(&parts);
    let main = main_part_name(&package_entries);
    if !parts.iter().any(|part| part.name == main) {
        invalid(&mut network);
        return network;
    }
    let document_relationship_name = match main.rsplit_once('/') {
        Some((parent, name)) => format!("{parent}/_rels/{name}.rels"),
        None => format!("_rels/{main}.rels"),
    };
    let related_part = parts
        .iter()
        .find(|part| part.name == document_relationship_name);
    let document_entries = related_part.map_or_else(Vec::new, |part| {
        read_document_relationships(&part.text, main)
    });
    let mut ranks = BTreeMap::from([(main, 0)]);
    for entry in &document_entries {
        if let Some(rank) = text_part_rank(entry.kind) {
            ranks.entry(entry.target.as_str()).or_insert(rank);
        }
    }
    if related_part.is_none() && main == "word/document.xml" {
        for part in &parts {
            if let Some(rank) = conventional_part_rank(part.name) {
                ranks.insert(part.name, rank);
            }
        }
    }
    let mut source_links = BTreeMap::new();
    for part in &parts {
        let range = ByteRange::new(part.start, part.end);
        let id = network.insert_link(
            [archive, raw],
            semantic("document part", byte_span(range))
                .with_definition(part.name)
                .with_language(language),
        );
        source_links.insert(part.name, id);
    }
    for (owner, part, entries) in [
        (archive, root_relationships, package_entries.as_slice()),
        (
            source_links[main],
            related_part,
            document_entries.as_slice(),
        ),
    ] {
        if let Some(part) = part {
            for entry in entries {
                if let Some(&target) = source_links.get(entry.target.as_str()) {
                    network.insert_link(
                        [owner, target, source_links[part.name]],
                        semantic(
                            "document part relationship",
                            byte_span(ByteRange::new(part.start, part.end)),
                        )
                        .with_definition(entry.kind)
                        .with_language(language),
                    );
                }
            }
        }
    }
    let mut contents: Vec<_> = parts
        .iter()
        .filter_map(|part| ranks.get(part.name).map(|rank| (rank, part)))
        .collect();
    contents.sort_by_key(|(rank, part)| (**rank, part.name));

    let mut have_text = false;
    for (_, part) in contents {
        let id = source_links[part.name];
        let root = parse_native("native-xml", &part.text);
        let whole = ByteRange::new(part.start, part.end);
        if root.has_error {
            network.insert_link(
                [id],
                semantic("ERROR", byte_span(whole))
                    .with_definition("Malformed WordprocessingML part")
                    .with_language(language)
                    .with_flags(LinkFlags::error()),
            );
            continue;
        }
        let coordinates = ByteCoordinates::new(&part.text, false);
        insert_markup_tree(&mut network, Some(id), &root, &coordinates);
        let segments = project_wordprocessing_markup(&root, &part.text);
        if segments.is_empty() {
            continue;
        }
        if have_text {
            insert_segment(
                &mut network,
                id,
                "DOCX",
                TextSegment::new("\n", ByteRange::new(part.start, part.start)),
                byte_span,
            );
        }
        for mut segment in segments {
            segment.origin = Some(DocumentTextOrigin {
                name: part.name.to_owned(),
                start: segment.source.start(),
                end: segment.source.end(),
            });
            segment.source = if let Some(text_start) = part.text_start {
                ByteRange::new(
                    text_start + segment.source.start(),
                    text_start + segment.source.end(),
                )
            } else {
                whole
            };
            insert_segment(&mut network, id, "DOCX", segment, byte_span);
        }
        have_text = true;
    }
    network
}

const fn text_part_rank(kind: &str) -> Option<u8> {
    match kind.as_bytes() {
        b"header" => Some(1),
        b"footer" => Some(2),
        b"footnotes" | b"endnotes" => Some(3),
        _ => None,
    }
}

fn conventional_part_rank(name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    let name = name.strip_prefix("word/")?.strip_suffix(".xml")?;
    if name.contains('/') {
        return None;
    }
    match name {
        name if name.starts_with("header") => Some(1),
        name if name.starts_with("footer") => Some(2),
        name if name.starts_with("footnotes") || name.starts_with("endnotes") => Some(3),
        _ => None,
    }
}

fn semantic(term: &str, span: SourceSpan) -> LinkMetadata {
    LinkMetadata::new()
        .with_link_type(LinkType::Semantic)
        .with_term(term)
        .with_named(true)
        .with_span(span)
}

fn insert_segment(
    network: &mut LinkNetwork,
    source: LinkId,
    language: &str,
    segment: TextSegment,
    span: impl FnOnce(ByteRange) -> SourceSpan,
) {
    let mut references = vec![source];
    if let Some(origin) = segment.origin {
        references.push(
            network.insert_link(
                [source],
                semantic(ORIGIN, byte_span(ByteRange::new(origin.start, origin.end)))
                    .with_definition(origin.name),
            ),
        );
    }
    network.insert_dynamic_link(
        &references,
        semantic(SEGMENT, span(segment.source))
            .with_definition(segment.text)
            .with_language(language),
    );
}

fn insert_markup_tree(
    network: &mut LinkNetwork,
    parent: Option<LinkId>,
    node: &NativeNode,
    coordinates: &ByteCoordinates<'_>,
) -> LinkId {
    let mut references: Vec<_> = parent.into_iter().collect();
    let start = references.len();
    let span = coordinates.span(ByteRange::new(node.start, node.end));
    let mut metadata = semantic(&node.term, span);
    if node.children.is_empty() {
        metadata = metadata.with_definition(&coordinates.text[node.start..node.end]);
    }
    for (child, _) in &node.children {
        references.push(insert_markup_tree(network, None, child, coordinates));
    }
    let id = network.insert_dynamic_link(&references, metadata);
    for ((_, field), child) in node.children.iter().zip(&references[start..]) {
        if let Some(field) = field {
            network.insert_field(id, field, *child);
        }
    }
    id
}

fn insert_pdf_tree(
    network: &mut LinkNetwork,
    parent: Option<LinkId>,
    node: &GrammarNode,
    coordinates: &ByteCoordinates<'_>,
) -> LinkId {
    let mut references: Vec<_> = parent.into_iter().collect();
    let start = references.len();
    let span = coordinates.span(ByteRange::new(node.start, node.end));
    let mut metadata = semantic(node.term, span);
    if node.children.is_empty() {
        metadata = metadata.with_definition(&coordinates.text[node.start..node.end]);
    }
    for child in &node.children {
        references.push(insert_pdf_tree(network, None, child, coordinates));
    }
    let id = network.insert_dynamic_link(&references, metadata);
    for (child, reference) in node.children.iter().zip(&references[start..]) {
        if let Some(field) = child.field {
            network.insert_field(id, field, *reference);
        }
    }
    id
}

pub fn attach_pdf_document_text(
    network: &mut LinkNetwork,
    document: LinkId,
    file: &GrammarNode,
    coordinates: &ByteCoordinates<'_>,
    decode: bool,
) {
    let projection = read_pdf_document_text(coordinates.text, file, decode);
    if projection.streams.is_empty() && projection.segments.is_empty() {
        return;
    }
    let originals: BTreeMap<_, _> = network
        .links()
        .filter_map(|link| {
            let metadata = link.metadata();
            if metadata.link_type() == Some(LinkType::Syntax)
                && matches!(metadata.term(), Some("stream_data" | "content_stream"))
            {
                Some((metadata.span()?.byte_range().start(), link.id()))
            } else {
                None
            }
        })
        .collect();
    let source = |range: ByteRange| {
        originals
            .get(&coordinates.source_offset(range.start()))
            .copied()
            .unwrap_or(document)
    };
    for derived in projection.streams {
        let derived_coordinates = ByteCoordinates::new(&derived.text, true);
        insert_pdf_tree(
            network,
            Some(source(derived.source)),
            &derived.tree,
            &derived_coordinates,
        );
    }
    for segment in projection.segments {
        let original = segment.encoded.map_or(document, source);
        insert_segment(network, original, "PDF", segment, |range| {
            coordinates.span(range)
        });
    }
}

pub fn byte_string(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

const fn byte_span(range: ByteRange) -> SourceSpan {
    SourceSpan::new(
        range,
        Point::new(0, range.start()),
        Point::new(0, range.end()),
    )
}

/// Projects internal UTF-8 positions to original file bytes on a binary plane.
pub struct ByteCoordinates<'a> {
    text: &'a str,
    lines: LineIndex,
    checkpoints: Vec<usize>,
}

impl<'a> ByteCoordinates<'a> {
    const INTERVAL: usize = 64;

    pub(crate) fn new(text: &'a str, binary: bool) -> Self {
        let checkpoints = if binary {
            text.char_indices()
                .step_by(Self::INTERVAL)
                .map(|(offset, _)| offset)
                .collect()
        } else {
            Vec::new()
        };
        Self {
            text,
            lines: LineIndex::new(text),
            checkpoints,
        }
    }

    pub(crate) fn source_offset(&self, offset: usize) -> usize {
        let index = self.checkpoints.partition_point(|&known| known <= offset);
        if index == 0 {
            return offset;
        }
        (index - 1) * Self::INTERVAL
            + self.text[self.checkpoints[index - 1]..offset]
                .chars()
                .count()
    }

    pub(crate) fn text_offset(&self, offset: usize) -> Option<usize> {
        let index = (offset / Self::INTERVAL).min(self.checkpoints.len().saturating_sub(1));
        let start = self.checkpoints.get(index).copied().unwrap_or(0);
        self.text[start..]
            .char_indices()
            .map(|(index, _)| start + index)
            .chain(std::iter::once(self.text.len()))
            .nth(offset - index * Self::INTERVAL)
    }

    pub(crate) fn span(&self, range: ByteRange) -> SourceSpan {
        let point = |offset| {
            let point = self.lines.byte_point(offset);
            Point::new(
                point.row(),
                self.source_offset(offset) - self.source_offset(offset - point.column()),
            )
        };
        SourceSpan::new(
            ByteRange::new(
                self.source_offset(range.start()),
                self.source_offset(range.end()),
            ),
            point(range.start()),
            point(range.end()),
        )
    }
}
