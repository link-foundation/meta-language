use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

use crate::document_character_rules::{character_map, read_rules, word};
use crate::document_projection::{DocumentTextOptions, TextSegment};
use crate::native_grammar_parser::{NativeNode, parse_native};
use crate::tree_sitter_adapter::trim_gap_whitespace;
use crate::{ByteRange, LinkNetwork, LinkType};

struct MarkupRules {
    hidden: BTreeSet<String>,
    blocks: BTreeSet<String>,
    markdown_blocks: BTreeSet<String>,
    markdown_labels: BTreeSet<String>,
    markdown_hidden: BTreeSet<String>,
    entities: BTreeMap<String, String>,
    replacements: BTreeMap<u32, char>,
}

fn markup_rules() -> &'static MarkupRules {
    static RULES: OnceLock<MarkupRules> = OnceLock::new();
    RULES.get_or_init(|| {
        let data = read_rules(include_str!("data/document-markup-rules.lino"));
        let names = |key| data[key].iter().map(|row| word(row).to_owned()).collect();
        MarkupRules {
            hidden: names("hidden"),
            blocks: names("blocks"),
            markdown_blocks: names("markdownBlocks"),
            markdown_labels: names("markdownLabels"),
            markdown_hidden: names("markdownHidden"),
            entities: character_map(&data["entities"]),
            replacements: character_map(&data["numericReplacements"])
                .into_iter()
                .map(|(key, text)| {
                    (
                        key.parse().expect("numeric HTML reference"),
                        text.chars().next().expect("Unicode replacement"),
                    )
                })
                .collect(),
        }
    })
}

pub fn project_html(
    root: &NativeNode,
    source: &str,
    options: DocumentTextOptions<'_>,
) -> Vec<TextSegment> {
    let mut projection = MarkupProjection::new(source, options);
    projection.visit(root);
    projection.result
}

struct MarkupProjection<'a, 'options> {
    source: &'a str,
    options: DocumentTextOptions<'options>,
    rules: &'static MarkupRules,
    result: Vec<TextSegment>,
    pending: Option<TextSegment>,
    line_break: bool,
    after_bullet: bool,
}

impl<'a, 'options> MarkupProjection<'a, 'options> {
    fn new(source: &'a str, options: DocumentTextOptions<'options>) -> Self {
        Self {
            source,
            options,
            rules: markup_rules(),
            result: Vec::new(),
            pending: None,
            line_break: false,
            after_bullet: false,
        }
    }

    fn boundary(&mut self, range: ByteRange, explicit: bool) {
        if self.result.is_empty() || self.after_bullet {
            return;
        }
        if self.line_break {
            if !explicit {
                return;
            }
            self.result.extend(self.pending.take());
        }
        self.pending = Some(TextSegment::new(self.options.block_separator, range));
        self.line_break = explicit;
    }

    fn append(&mut self, text: &str, range: ByteRange) {
        self.result.extend(self.pending.take());
        self.result.push(TextSegment::new(text, range));
        self.line_break = false;
        self.after_bullet = false;
    }

    fn emit(&mut self, text: &str, range: ByteRange, collapse: bool) {
        if text.is_empty() {
            return;
        }
        let replaced;
        let text = if self.options.replace_nonbreaking_spaces && text.contains('\u{a0}') {
            // Account for literal byte ranges before normalizing the space.
            if text.len() > 2 && text.len() == range.end() - range.start() {
                let mut offset = 0;
                for (index, space) in text.match_indices('\u{a0}') {
                    let start = range.start() + index;
                    self.emit(
                        &text[offset..index],
                        ByteRange::new(range.start() + offset, start),
                        collapse,
                    );
                    self.emit(" ", ByteRange::new(start, start + space.len()), collapse);
                    offset = index + space.len();
                }
                self.emit(
                    &text[offset..],
                    ByteRange::new(range.start() + offset, range.end()),
                    collapse,
                );
                return;
            }
            replaced = text.replace('\u{a0}', " ");
            &replaced
        } else {
            text
        };
        if !collapse {
            self.append(text, range);
            return;
        }
        let literal = text.len() == range.end() - range.start();
        let mut start = 0;
        while start < text.len() {
            let white = html_space(text.as_bytes()[start]);
            let end = start
                + text.as_bytes()[start..]
                    .iter()
                    .position(|&byte| html_space(byte) != white)
                    .unwrap_or(text.len() - start);
            let piece = if literal {
                ByteRange::new(range.start() + start, range.start() + end)
            } else {
                range
            };
            if white {
                if self.pending.is_none() && !self.result.is_empty() && !self.after_bullet {
                    self.pending = Some(TextSegment::new(" ", piece));
                }
            } else {
                self.append(&text[start..end], piece);
            }
            start = end;
        }
    }

    fn visit(&mut self, node: &NativeNode) {
        match node.term.as_str() {
            "document" => self.children(node),
            "element" => {
                let Some(start) = child(node, &["start_tag", "self_closing_tag"]) else {
                    return;
                };
                let tag = child(start, &["tag_name"])
                    .map_or("", |name| read(name, self.source))
                    .to_ascii_lowercase();
                if self.rules.hidden.contains(&tag) {
                    return;
                }
                let block = self.rules.blocks.contains(&tag);
                if tag == "br" || block {
                    self.boundary(range(start), tag == "br");
                }
                if tag == "li" && !self.options.list_bullet.is_empty() {
                    self.emit(self.options.list_bullet, range(start), false);
                    self.after_bullet = true;
                }
                self.children(node);
                if tag == "li" {
                    self.after_bullet = false;
                }
                if block {
                    self.boundary(
                        child(node, &["end_tag"])
                            .map_or_else(|| ByteRange::new(node.end, node.end), range),
                        false,
                    );
                }
            }
            "text" | "whitespace" | "entity" => self.text(range(node)),
            _ => {}
        }
    }

    fn children(&mut self, node: &NativeNode) {
        if node.children.is_empty() {
            return;
        }
        // The native tree omits whitespace trivia that the JavaScript tree
        // exposes as children. Retain its ranges between visible nodes.
        let mut covered_until = node.start;
        let mut children = node.children.iter().peekable();
        while let Some((child, _)) = children.next() {
            self.emit_gap_whitespace(covered_until, child.start);
            // The grammar can end an entity before digits or a long suffix.
            if self.options.decode_entities
                && child.term == "entity"
                && !read(child, self.source).ends_with(';')
                && let Some((next, _)) =
                    children.next_if(|(next, _)| next.term == "text" && child.end == next.start)
            {
                self.text(ByteRange::new(child.start, next.end));
                covered_until = next.end;
                continue;
            }
            self.visit(child);
            covered_until = covered_until.max(child.end);
        }
        self.emit_gap_whitespace(covered_until, node.end);
    }

    fn emit_gap_whitespace(&mut self, start: usize, end: usize) {
        if start >= end {
            return;
        }
        let gap = &self.source[start..end];
        let (leading_end, trailing_start) = trim_gap_whitespace(gap);
        let collapse = self.options.collapse_whitespace;
        self.emit(
            &gap[..leading_end],
            ByteRange::new(start, start + leading_end),
            collapse,
        );
        self.emit(
            &gap[trailing_start..],
            ByteRange::new(start + trailing_start, end),
            collapse,
        );
    }

    fn text(&mut self, span: ByteRange) {
        let raw = &self.source[span.start()..span.end()];
        let collapse = self.options.collapse_whitespace;
        if !self.options.decode_entities {
            self.emit(raw, span, collapse);
            return;
        }
        let mut offset = 0;
        let mut search = 0;
        while let Some(relative) = raw[search..].find('&') {
            let start = search + relative;
            let Some((length, text)) = html_reference(&raw[start..], self.rules) else {
                search = start + 1;
                continue;
            };
            self.emit(
                &raw[offset..start],
                ByteRange::new(span.start() + offset, span.start() + start),
                collapse,
            );
            offset = start + length;
            search = offset;
            self.emit(
                &text,
                ByteRange::new(span.start() + start, span.start() + offset),
                collapse,
            );
        }
        self.emit(
            &raw[offset..],
            ByteRange::new(span.start() + offset, span.end()),
            collapse,
        );
    }
}

fn html_reference(raw: &str, rules: &MarkupRules) -> Option<(usize, String)> {
    if let Some(number) = raw.strip_prefix("&#") {
        let (digits, radix, prefix) = number
            .strip_prefix(['x', 'X'])
            .map_or((number, 10, 2), |number| (number, 16, 3));
        let end = digits
            .bytes()
            .take_while(|byte| {
                if radix == 16 {
                    byte.is_ascii_hexdigit()
                } else {
                    byte.is_ascii_digit()
                }
            })
            .count();
        if end == 0 {
            return None;
        }
        let value = u32::from_str_radix(&digits[..end], radix).unwrap_or(u32::MAX);
        let scalar = rules
            .replacements
            .get(&value)
            .copied()
            .unwrap_or_else(|| numeric_scalar(value));
        return Some((
            prefix + end + usize::from(digits.as_bytes().get(end) == Some(&b';')),
            scalar.to_string(),
        ));
    }
    let bytes = raw.as_bytes();
    let end = 1 + bytes[1..]
        .iter()
        .take(32)
        .take_while(|byte| byte.is_ascii_alphanumeric())
        .count();
    let end = (end + usize::from(bytes.get(end) == Some(&b';'))).min(33);
    (2..=end).rev().find_map(|length| {
        rules
            .entities
            .get(&raw[..length])
            .map(|text| (length, text.clone()))
    })
}

const fn html_space(byte: u8) -> bool {
    matches!(byte, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')
}

fn numeric_scalar(value: u32) -> char {
    char::from_u32(value)
        .filter(|&value| value != '\0')
        .unwrap_or('\u{fffd}')
}

pub struct DocumentRelationship<'a> {
    pub kind: &'a str,
    pub target: String,
}

pub fn read_document_relationships<'a>(
    source: &'a str,
    owner: &str,
) -> Vec<DocumentRelationship<'a>> {
    let root = parse_native("native-xml", source);
    if root.has_error {
        return Vec::new();
    }
    let Some(element) = child(&root, &["element"]) else {
        return Vec::new();
    };
    if xml_tag(element).and_then(|tag| xml_local_name(tag, source)) != Some("Relationships") {
        return Vec::new();
    }
    let Some(content) = child(element, &["content"]) else {
        return Vec::new();
    };
    content
        .children
        .iter()
        .filter_map(|(node, _)| relationship(xml_tag(node)?, source, owner))
        .collect()
}

fn relationship<'a>(
    tag: &NativeNode,
    source: &'a str,
    owner: &str,
) -> Option<DocumentRelationship<'a>> {
    if xml_local_name(tag, source)? != "Relationship" {
        return None;
    }
    let attribute = |name| {
        tag.children
            .iter()
            .filter(|(node, _)| node.term == "Attribute")
            .find_map(|(attribute, _)| {
                if read(child(attribute, &["Name"])?, source) == name {
                    let quoted = read(child(attribute, &["AttValue"])?, source);
                    quoted.get(1..quoted.len().checked_sub(1)?)
                } else {
                    None
                }
            })
    };
    let relationship_type = attribute("Type")?;
    let kind = relationship_type
        .strip_prefix("http://schemas.openxmlformats.org/officeDocument/2006/relationships/")
        .or_else(|| {
            relationship_type
                .strip_prefix("http://purl.oclc.org/ooxml/officeDocument/relationships/")
        })?;
    if kind.contains('/') || kind.is_empty() || attribute("TargetMode") == Some("External") {
        return None;
    }
    let target = attribute("Target")?;
    let target = target
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&apos;", "'")
        .replace("&quot;", "\"")
        .replace("&amp;", "&");
    if target.is_empty() || target.contains([':', '?', '#', '\\']) {
        return None;
    }
    let (mut pieces, target) = target.strip_prefix('/').map_or_else(
        || {
            let parent = owner.rsplit_once('/').map_or("", |(parent, _)| parent);
            (
                parent.split('/').filter(|part| !part.is_empty()).collect(),
                target.as_str(),
            )
        },
        |absolute| (Vec::new(), absolute),
    );
    for piece in target.split('/') {
        match piece {
            ".." => {
                pieces.pop()?;
            }
            "" | "." => {}
            name => pieces.push(name),
        }
    }
    (!pieces.is_empty()).then(|| DocumentRelationship {
        kind,
        target: pieces.join("/"),
    })
}

fn xml_tag(node: &NativeNode) -> Option<&NativeNode> {
    child(node, &["STag", "EmptyElemTag"])
}

fn xml_local_name<'a>(tag: &NativeNode, source: &'a str) -> Option<&'a str> {
    read(child(tag, &["Name"])?, source).rsplit(':').next()
}

pub fn project_wordprocessing_markup(root: &NativeNode, source: &str) -> Vec<TextSegment> {
    let mut projection = WordprocessingProjection {
        source,
        result: Vec::new(),
        paragraph: None,
        hidden_run: false,
    };
    projection.visit(root, &BTreeMap::new(), &WordContext::default());
    projection.result
}

struct WordprocessingProjection<'a> {
    source: &'a str,
    result: Vec<TextSegment>,
    paragraph: Option<ByteRange>,
    hidden_run: bool,
}

#[derive(Default)]
struct WordContext {
    paragraph: bool,
    run: bool,
    parent: RunParent,
}

#[derive(Default)]
enum RunParent {
    #[default]
    Other,
    Text,
    Properties,
}

fn word_namespace(namespace: Option<&str>) -> bool {
    matches!(
        namespace,
        Some(
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                | "http://purl.oclc.org/ooxml/wordprocessingml/main"
        )
    )
}

impl<'source> WordprocessingProjection<'source> {
    fn emit(&mut self, text: &str, range: ByteRange) {
        if !text.is_empty() {
            if let Some(paragraph) = self.paragraph.take().filter(|_| !self.result.is_empty()) {
                self.result.push(TextSegment::new("\n", paragraph));
            }
            self.result.push(TextSegment::new(text, range));
        }
    }

    fn visit(
        &mut self,
        node: &NativeNode,
        namespaces: &BTreeMap<&'source str, &'source str>,
        context: &WordContext,
    ) {
        match node.term.as_str() {
            "element" => self.element(node, namespaces, context),
            "document" | "content" => {
                for (child, _) in &node.children {
                    self.visit(child, namespaces, context);
                }
            }
            _ if matches!(context.parent, RunParent::Text) => {
                let raw = read(node, self.source);
                match node.term.as_str() {
                    "CharData" => self.emit(raw, range(node)),
                    "CDSect" => {
                        if let Some(text) = raw
                            .strip_prefix("<![CDATA[")
                            .and_then(|raw| raw.strip_suffix("]]>"))
                        {
                            self.emit(text, ByteRange::new(node.start + 9, node.end - 3));
                        }
                    }
                    "EntityRef" | "CharRef" => self.emit(&xml_reference(raw), range(node)),
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn element(
        &mut self,
        node: &NativeNode,
        namespaces: &BTreeMap<&'source str, &'source str>,
        context: &WordContext,
    ) {
        let Some(tag) = child(node, &["STag", "EmptyElemTag"]) else {
            return;
        };
        let Some(name) = child(tag, &["Name"]) else {
            return;
        };
        let mut updated = None;
        for (attribute, _) in tag
            .children
            .iter()
            .filter(|(child, _)| child.term == "Attribute")
        {
            if let (Some(key), Some(value)) =
                (child(attribute, &["Name"]), child(attribute, &["AttValue"]))
            {
                let key = read(key, self.source);
                let prefix = if key == "xmlns" {
                    Some("")
                } else {
                    key.strip_prefix("xmlns:")
                };
                let raw = read(value, self.source);
                if let Some(prefix) = prefix
                    && let Some(value) = raw.get(1..raw.len().saturating_sub(1))
                {
                    updated
                        .get_or_insert_with(|| namespaces.clone())
                        .insert(prefix, value);
                }
            }
        }
        let namespaces = updated.as_ref().unwrap_or(namespaces);
        let spelling = read(name, self.source);
        let (prefix, local) = spelling.split_once(':').unwrap_or(("", spelling));
        let namespace = namespaces.get(prefix).copied();
        let local = if word_namespace(namespace) { local } else { "" };
        if matches!(local, "del" | "moveFrom") {
            return;
        }
        if local == "p" && !self.result.is_empty() {
            self.paragraph = Some(range(tag));
        }
        let paragraph = context.paragraph || local == "p";
        let run = if local == "r" {
            self.hidden_run = false;
            paragraph
        } else {
            context.run
        };
        if matches!(context.parent, RunParent::Properties) && local == "vanish" {
            let setting = tag.children.iter().find_map(|(attribute, _)| {
                let key = read(child(attribute, &["Name"])?, self.source);
                let (prefix, name) = key.split_once(':')?;
                if name != "val" || !word_namespace(namespaces.get(prefix).copied()) {
                    return None;
                }
                let raw = read(child(attribute, &["AttValue"])?, self.source);
                raw.get(1..raw.len().saturating_sub(1))
            });
            self.hidden_run = !matches!(setting, Some("0" | "false" | "off"));
        }
        if run && self.hidden_run {
            return;
        }
        if run {
            match local {
                "tab" => self.emit("\t", range(tag)),
                "br" | "cr" => self.emit("\n", range(tag)),
                _ => {}
            }
        }
        if let Some(content) = child(node, &["content"]) {
            self.visit(
                content,
                namespaces,
                &WordContext {
                    paragraph,
                    run,
                    parent: match local {
                        "t" if run => RunParent::Text,
                        "rPr" if run => RunParent::Properties,
                        _ => RunParent::Other,
                    },
                },
            );
        }
    }
}

fn xml_reference(raw: &str) -> std::borrow::Cow<'_, str> {
    let text = match raw {
        "&amp;" => "&",
        "&lt;" => "<",
        "&gt;" => ">",
        "&apos;" => "'",
        "&quot;" => "\"",
        _ => {
            if let Some(value) = raw
                .strip_prefix("&#")
                .and_then(|value| value.strip_suffix(';'))
            {
                let (digits, radix) = value
                    .strip_prefix('x')
                    .map_or((value, 10), |digits| (digits, 16));
                if let Ok(value) = u32::from_str_radix(digits, radix) {
                    return numeric_scalar(value).to_string().into();
                }
            }
            raw
        }
    };
    text.into()
}

fn child<'a>(node: &'a NativeNode, terms: &[&str]) -> Option<&'a NativeNode> {
    node.children
        .iter()
        .map(|(child, _)| child)
        .find(|child| terms.contains(&child.term.as_str()))
}

const fn range(node: &NativeNode) -> ByteRange {
    ByteRange::new(node.start, node.end)
}

fn read<'a>(node: &NativeNode, source: &'a str) -> &'a str {
    source.get(node.start..node.end).unwrap_or("")
}

// Native syntax and gap tokens reference their parents in source order.
// Only descend from the Markdown document, excluding overlapping embeddings.
pub fn project_markdown(
    network: &LinkNetwork,
    source: &str,
    options: DocumentTextOptions<'_>,
) -> Vec<TextSegment> {
    let mut projection = MarkupProjection::new(source, options);
    let rules = projection.rules;
    let mut parents = BTreeMap::new();
    let mut suppressed = Vec::new();
    let mut marker = None;
    let mut quote_end = 0;
    let mut skip_space = None;
    let mut heading_end = 0;
    let mut closing = 0;
    for link in network.links() {
        let metadata = link.metadata();
        let Some(span) = metadata.span() else {
            continue;
        };
        let term = metadata.term().unwrap_or_default();
        if metadata.link_type() == Some(LinkType::Syntax)
            && term == "document"
            && metadata.language().is_some_and(|language| {
                language.eq_ignore_ascii_case("markdown") || language.eq_ignore_ascii_case("md")
            })
            && parents.is_empty()
        {
            parents.insert(link.id(), (false, false));
            continue;
        }
        let Some(&(inline, labels_only)) = link.references().first().and_then(|id| parents.get(id))
        else {
            continue;
        };
        if labels_only && !matches!(term, "link_text" | "image_description") {
            continue;
        }
        let range = span.byte_range();
        let start = range.start();
        let Some(raw) = source.get(start..range.end()) else {
            continue;
        };
        let collapse = options.collapse_whitespace;
        if metadata.link_type() == Some(LinkType::Token) {
            if inline && suppressed.is_empty() {
                let from =
                    start + usize::from(skip_space == Some(start) && raw.starts_with([' ', '\t']));
                let to = if start < heading_end {
                    range.end().min(closing)
                } else {
                    range.end()
                };
                if from < to {
                    projection.emit(&source[from..to], ByteRange::new(from, to), collapse);
                }
            }
            continue;
        }
        if metadata.link_type() != Some(LinkType::Syntax) || rules.markdown_hidden.contains(term) {
            continue;
        }
        // Inline parsing can leave a quote continuation or closing heading
        // sequence as ordinary punctuation. Restrict both to their block.
        match term {
            "block_quote" => quote_end = quote_end.max(range.end()),
            ">" if start < quote_end
                && source[..start]
                    .trim_end_matches([' ', '\t'])
                    .ends_with('\n') =>
            {
                skip_space = Some(range.end());
                continue;
            }
            "atx_heading" => {
                heading_end = range.end();
                closing = heading_end;
            }
            "inline" if start < heading_end => {
                let trimmed = raw.trim_end_matches([' ', '\t']);
                let prefix = trimmed.trim_end_matches('#');
                if prefix.len() < trimmed.len()
                    && (prefix.is_empty() || prefix.ends_with([' ', '\t']))
                {
                    closing = start + prefix.trim_end_matches([' ', '\t']).len();
                }
            }
            _ => {}
        }
        if term == "html_tag" {
            let tag = raw.trim_start_matches('<');
            let name = tag
                .trim_start_matches('/')
                .split([' ', '\t', '\n', '\r', '/', '>'])
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            if rules.hidden.contains(&name) {
                if !tag.starts_with('/') {
                    suppressed.push(name);
                } else if suppressed.last() == Some(&name) {
                    suppressed.pop();
                }
            } else if suppressed.is_empty() && (name == "br" || rules.blocks.contains(&name)) {
                projection.boundary(range, name == "br");
            }
            continue;
        }
        if term.starts_with("list_marker_") {
            marker = Some(range);
            continue;
        }
        let block = rules.markdown_blocks.contains(term);
        if block && suppressed.is_empty() {
            projection.boundary(
                marker.unwrap_or_else(|| ByteRange::new(start, start)),
                false,
            );
            if let Some(bullet) = marker.take() {
                projection.emit(options.list_bullet, bullet, false);
            }
        }
        match term {
            "html_block" if suppressed.is_empty() => {
                for part in project_html(&parse_native("native-html", raw), raw, options) {
                    let original =
                        ByteRange::new(start + part.source.start(), start + part.source.end());
                    projection.emit(&part.text, original, false);
                }
            }
            "hard_line_break" if suppressed.is_empty() => projection.boundary(range, true),
            "entity_reference" | "numeric_character_reference" if suppressed.is_empty() => {
                let decoded = options
                    .decode_entities
                    .then(|| html_reference(raw, rules))
                    .flatten()
                    .filter(|(length, _)| *length == raw.len());
                projection.emit(
                    decoded.as_ref().map_or(raw, |(_, text)| text.as_str()),
                    range,
                    collapse,
                );
            }
            "backslash_escape" | "uri_autolink" | "email_autolink" if suppressed.is_empty() => {
                let end = range
                    .end()
                    .saturating_sub(usize::from(term != "backslash_escape"));
                if let Some(text) = source.get(start + 1..end) {
                    projection.emit(text, ByteRange::new(start + 1, end), collapse);
                }
            }
            _ => {
                parents.insert(
                    link.id(),
                    (inline || block, rules.markdown_labels.contains(term)),
                );
            }
        }
    }
    projection.result
}
