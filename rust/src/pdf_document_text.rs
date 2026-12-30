use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

use crate::ByteRange;
use crate::builtin_grammar::GrammarNode;
use crate::document_deflate::{MAXIMUM_DOCUMENT_BYTES, MAXIMUM_PART_BYTES};
use crate::document_projection::{ByteCoordinates, DocumentTextOrigin, TextSegment};
use crate::pdf_grammar::{parse_pdf_content_cst, parse_pdf_cst};
use crate::pdf_stream_filters;
use crate::pdf_text_encoding::{FontDecoder, PdfUnicodeMap, pdf_whitespace, read_pdf_string};

type ObjectId = (u64, u64);
type NodeId = *const GrammarNode;

#[derive(Clone, Copy)]
struct Value<'a> {
    node: &'a GrammarNode,
    source: &'a str,
}

impl<'a> Value<'a> {
    const fn new(node: &'a GrammarNode, source: &'a str) -> Self {
        Self { node, source }
    }

    const fn id(self) -> NodeId {
        std::ptr::from_ref(self.node)
    }

    fn read(self) -> &'a str {
        self.source
            .get(self.node.start..self.node.end)
            .unwrap_or("")
    }

    fn field(self, field: &str) -> Option<Self> {
        self.node
            .children
            .iter()
            .find(|child| child.field == Some(field))
            .map(|child| Self::new(child, self.source))
    }

    fn children(self) -> impl DoubleEndedIterator<Item = Self> {
        self.node
            .children
            .iter()
            .map(move |child| Self::new(child, self.source))
    }

    fn name(self) -> Option<String> {
        (self.node.term == "name").then_some(())?;
        let mut bytes = self.read().as_bytes().get(1..)?.iter().copied();
        let mut name = Vec::new();
        while let Some(byte) = bytes.next() {
            if byte == b'#' {
                let digits = [bytes.next()?, bytes.next()?];
                name.push(u8::from_str_radix(std::str::from_utf8(&digits).ok()?, 16).ok()?);
            } else {
                name.push(byte);
            }
        }
        Some(String::from_utf8_lossy(&name).into_owned())
    }

    fn number(self) -> Option<usize> {
        (self.node.term == "integer").then_some(())?;
        self.read().parse().ok()
    }

    const fn range(self) -> ByteRange {
        ByteRange::new(self.node.start, self.node.end)
    }
}

pub struct DerivedPdfStream {
    pub source: ByteRange,
    pub text: String,
    pub tree: GrammarNode,
}

#[derive(Default)]
pub struct PdfText {
    pub streams: Vec<DerivedPdfStream>,
    pub segments: Vec<TextSegment>,
}

struct Stream<'a> {
    data: Value<'a>,
    decoded: Option<String>,
}

impl Stream<'_> {
    fn text(&self) -> &str {
        self.decoded.as_deref().unwrap_or_else(|| self.data.read())
    }
}

pub fn read_pdf_document_text(source: &str, root: &GrammarNode, decode: bool) -> PdfText {
    let mut objects = BTreeMap::new();
    let mut order = Vec::new();
    for object in Value::new(root, source)
        .children()
        .filter(|item| item.node.term == "indirect_object")
    {
        let id = (object.field("object_number"), object.field("generation"));
        if let (Some(number), Some(generation), Some(value)) = (id.0, id.1, object.field("value"))
            && let (Ok(number), Ok(generation)) = (number.read().parse(), generation.read().parse())
            && !value.node.is_missing
            && objects.insert((number, generation), value).is_none()
        {
            order.push((number, generation));
        }
    }
    let mut compressed = Vec::new();
    let mut reader = PdfReader {
        objects,
        order,
        decode,
        remaining: MAXIMUM_DOCUMENT_BYTES,
        remaining_forms: 10_000,
        remaining_traversal: MAXIMUM_DOCUMENT_BYTES,
        remaining_output: MAXIMUM_DOCUMENT_BYTES,
        exhausted: false,
        streams: BTreeMap::new(),
        fonts: BTreeMap::new(),
        content: BTreeMap::new(),
        text: PdfText::default(),
        pending: None,
    };
    reader.read_object_streams(&mut compressed);
    for (number, plane, tree) in &compressed {
        let value = Value::new(tree, plane);
        if let std::collections::btree_map::Entry::Vacant(slot) = reader.objects.entry((*number, 0))
        {
            slot.insert(value);
            reader.order.push((*number, 0));
        }
    }
    reader.read_pages(Value::new(root, source));
    if reader.exhausted {
        reader.text.segments.clear();
    }
    reader.text
}

struct PdfReader<'a> {
    objects: BTreeMap<ObjectId, Value<'a>>,
    order: Vec<ObjectId>,
    decode: bool,
    remaining: usize,
    remaining_forms: usize,
    remaining_traversal: usize,
    remaining_output: usize,
    exhausted: bool,
    streams: BTreeMap<NodeId, Option<Rc<Stream<'a>>>>,
    fonts: BTreeMap<Option<NodeId>, Rc<FontDecoder>>,
    content: BTreeMap<NodeId, Rc<GrammarNode>>,
    text: PdfText,
    pending: Option<TextSegment>,
}

impl<'a> PdfReader<'a> {
    fn resolve(&self, mut value: Value<'a>) -> Option<Value<'a>> {
        let mut seen = BTreeSet::new();
        while value.node.term == "indirect_reference" {
            let mut numbers = value.children().filter(|item| item.node.term == "integer");
            let id = (
                numbers.next()?.read().parse().ok()?,
                numbers.next()?.read().parse().ok()?,
            );
            if seen.len() == 64 || !seen.insert(id) {
                return None;
            }
            value = *self.objects.get(&id)?;
        }
        Some(value)
    }

    fn get(&self, value: Option<Value<'a>>, name: &str) -> Option<Value<'a>> {
        let value = value?;
        let dictionary = if value.node.term == "stream" {
            value.field("dictionary")?
        } else {
            value
        };
        let entry = dictionary.children().find(|child| {
            child.node.term == "dictionary_entry"
                && child.field("key").and_then(Value::name).as_deref() == Some(name)
        })?;
        self.resolve(entry.field("value")?)
    }

    fn items(&self, value: Option<Value<'a>>) -> Vec<Value<'a>> {
        value
            .filter(|value| value.node.term == "array")
            .map_or_else(Vec::new, |value| {
                value
                    .children()
                    .filter(|child| child.node.named && !child.node.extra && !child.node.is_error)
                    .filter_map(|child| self.resolve(child))
                    .collect()
            })
    }

    fn has_name(&self, value: Value<'a>, key: &str, name: &str) -> bool {
        self.get(Some(value), key).and_then(Value::name).as_deref() == Some(name)
    }

    fn stream(&mut self, value: Value<'a>) -> Option<Rc<Stream<'a>>> {
        if value.node.term != "stream" {
            return None;
        }
        if let Some(cached) = self.streams.get(&value.id()) {
            return cached.clone();
        }
        let stream = self.decode_stream(value).map(Rc::new);
        self.streams.insert(value.id(), stream.clone());
        stream
    }

    fn decode_stream(&mut self, value: Value<'a>) -> Option<Stream<'a>> {
        let data = value.field("data")?;
        let filter = self.get(Some(value), "Filter");
        let decoded = if let Some(filter) = filter {
            if !self.decode || self.remaining == 0 {
                return None;
            }
            let parameters = self.get(Some(value), "DecodeParms");
            let parameters = if parameters.is_some_and(|value| value.node.term == "array") {
                self.items(parameters)
            } else {
                parameters.into_iter().collect()
            };
            if parameters.iter().any(|parameter| {
                self.get(Some(*parameter), "Predictor")
                    .and_then(Value::number)
                    .is_some_and(|value| value > 1)
            }) {
                return None;
            }
            let filters = if filter.node.term == "array" {
                self.items(Some(filter))
            } else {
                vec![filter]
            };
            let filters = filters
                .into_iter()
                .map(Value::name)
                .collect::<Option<Vec<_>>>()?;
            let decoded = pdf_stream_filters::decode(
                data.read(),
                &filters,
                self.remaining.min(MAXIMUM_PART_BYTES),
                &parameters
                    .iter()
                    .map(|&parameter| {
                        self.get(Some(parameter), "EarlyChange")
                            .map_or(1, |value| value.number().unwrap_or(usize::MAX))
                    })
                    .collect::<Vec<_>>(),
            )?;
            self.remaining -= decoded.chars().count();
            Some(decoded)
        } else {
            None
        };
        Some(Stream { data, decoded })
    }

    fn read_object_streams(&mut self, objects: &mut Vec<(u64, String, GrammarNode)>) {
        let streams: Vec<_> = self
            .order
            .iter()
            .map(|key| self.objects[key])
            .filter(|value| value.node.term == "stream" && self.has_name(*value, "Type", "ObjStm"))
            .collect();
        for stream in streams {
            let Some(first) = self.get(Some(stream), "First").and_then(Value::number) else {
                continue;
            };
            let Some(count) = self
                .get(Some(stream), "N")
                .and_then(Value::number)
                .filter(|&count| count <= 10000)
            else {
                continue;
            };
            let Some(body) = self.stream(stream) else {
                continue;
            };
            let text = body.text();
            let index = ByteCoordinates::new(text, true);
            let Some(header_end) = index.text_offset(first) else {
                continue;
            };
            let items = text[..header_end]
                .split(|character: char| character.is_ascii() && pdf_whitespace(character as u8))
                .filter(|item| !item.is_empty())
                .map(str::parse::<usize>)
                .collect::<Result<Vec<_>, _>>();
            let Ok(items) = items else { continue };
            if items.len() != count * 2 {
                continue;
            }
            for (position, pair) in items.as_chunks::<2>().0.iter().enumerate() {
                let start = first
                    .checked_add(pair[1])
                    .and_then(|offset| index.text_offset(offset));
                let end = items
                    .get(position * 2 + 3)
                    .map_or(Some(text.len()), |offset| {
                        first
                            .checked_add(*offset)
                            .and_then(|offset| index.text_offset(offset))
                    });
                let (Some(start), Some(end)) = (start, end) else {
                    continue;
                };
                let Some(payload) = text.get(start..end).filter(|payload| !payload.is_empty())
                else {
                    continue;
                };
                let wrapped = format!("%PDF-1.7\n1 0 obj\n{payload}\nendobj\n%%EOF\n");
                let tree = parse_pdf_cst(&wrapped);
                let parsed = Value::new(&tree, &wrapped)
                    .children()
                    .find(|child| child.node.term == "indirect_object")
                    .and_then(|child| child.field("value"))
                    .filter(|child| !child.node.has_error && child.node.term != "stream")
                    .map(|child| child.node.clone());
                if let Some(parsed) = parsed {
                    objects.push((pair[0] as u64, wrapped, parsed));
                }
            }
        }
    }

    fn font(&mut self, font: Option<Value<'a>>) -> Rc<FontDecoder> {
        let key = font.map(Value::id);
        if let Some(cached) = self.fonts.get(&key) {
            return Rc::clone(cached);
        }
        let encoding = self.get(font, "Encoding");
        let composite = self.get(font, "Subtype").and_then(Value::name).as_deref() == Some("Type0");
        let mut differences = BTreeMap::new();
        let mut code = None;
        for value in self.items(self.get(encoding, "Differences")) {
            if value.node.term == "integer" {
                code = value.number().and_then(|code| u8::try_from(code).ok());
            } else if let (Some(index), Some(name)) = (code, value.name()) {
                differences.insert(index, name);
                code = index.checked_add(1);
            }
        }
        let base = encoding
            .and_then(Value::name)
            .or_else(|| self.get(encoding, "BaseEncoding").and_then(Value::name))
            .unwrap_or_else(|| {
                match self
                    .get(font, "BaseFont")
                    .and_then(Value::name)
                    .as_deref()
                    .and_then(|name| name.rsplit('+').next())
                {
                    Some("Symbol") => "SymbolSetEncoding",
                    Some("ZapfDingbats") => "ZapfDingbatsEncoding",
                    _ => "StandardEncoding",
                }
                .to_owned()
            });
        let unicode = self
            .get(font, "ToUnicode")
            .and_then(|value| self.stream(value))
            .map(|stream| PdfUnicodeMap::read(stream.text()));
        let decoder = Rc::new(FontDecoder {
            unicode,
            composite,
            base,
            differences,
        });
        self.fonts.insert(key, Rc::clone(&decoder));
        decoder
    }

    fn read_pages(&mut self, root: Value<'a>) {
        let catalog = root
            .children()
            .rev()
            .find_map(|child| {
                let trailer = if child.node.term == "trailer" {
                    child.field("dictionary")
                } else {
                    child
                        .field("value")
                        .filter(|value| self.has_name(*value, "Type", "XRef"))
                };
                self.get(trailer, "Root")
            })
            .or_else(|| {
                self.order
                    .iter()
                    .map(|key| self.objects[key])
                    .find(|value| self.has_name(*value, "Type", "Catalog"))
            });
        let mut pages = Vec::new();
        self.visit_page(
            self.get(catalog, "Pages"),
            None,
            0,
            &mut BTreeSet::new(),
            &mut pages,
        );
        if pages.is_empty() {
            for id in self.order.clone() {
                let value = self.objects[&id];
                if value.node.term == "stream"
                    && (self.get(Some(value), "Type").is_none()
                        || self.has_name(value, "Subtype", "Form"))
                    && self.get(Some(value), "Length1").is_none()
                {
                    self.traverse(
                        value,
                        self.get(Some(value), "Resources"),
                        &mut TextState::default(),
                        &mut BTreeSet::new(),
                    );
                }
            }
        } else {
            for (page, resources) in pages {
                let contents = self.get(Some(page), "Contents");
                let parts = if contents.is_some_and(|value| value.node.term == "array") {
                    self.items(contents)
                } else {
                    contents.into_iter().collect()
                };
                let mut state = TextState::default();
                for stream in parts {
                    self.traverse(stream, resources, &mut state, &mut BTreeSet::new());
                }
                if let Some(last) = self.text.segments.last() {
                    let mut line = last.clone();
                    "\n".clone_into(&mut line.text);
                    self.pending = Some(line);
                }
            }
        }
    }

    fn visit_page(
        &self,
        value: Option<Value<'a>>,
        inherited: Option<Value<'a>>,
        depth: usize,
        visited: &mut BTreeSet<NodeId>,
        pages: &mut Vec<(Value<'a>, Option<Value<'a>>)>,
    ) {
        let Some(value) = value else { return };
        if depth >= 64 || !visited.insert(value.id()) {
            return;
        }
        let resources = self.get(Some(value), "Resources").or(inherited);
        if self.has_name(value, "Type", "Page") {
            pages.push((value, resources));
        } else {
            for child in self.items(self.get(Some(value), "Kids")) {
                self.visit_page(Some(child), resources, depth + 1, visited, pages);
            }
        }
    }

    fn traverse(
        &mut self,
        value: Value<'a>,
        resources: Option<Value<'a>>,
        state: &mut TextState<'a>,
        active: &mut BTreeSet<NodeId>,
    ) {
        if self.exhausted || active.len() >= 32 || active.contains(&value.id()) {
            return;
        }
        // Count cached streams on every visit, including repeated Form XObjects.
        if !active.is_empty() {
            if self.remaining_forms == 0 {
                self.exhausted = true;
                return;
            }
            self.remaining_forms -= 1;
        }
        let Some(stream) = self.stream(value) else {
            return;
        };
        let size = stream.text().chars().count();
        if size > self.remaining_traversal {
            self.exhausted = true;
            return;
        }
        self.remaining_traversal -= size;
        let tree;
        let (root, source, shift) = if stream.data.node.term == "content_stream" {
            (stream.data.node, stream.data.source, 0)
        } else {
            tree = if let Some(tree) = self.content.get(&value.id()) {
                Rc::clone(tree)
            } else {
                let Some(tree) = parse_pdf_content_cst(stream.text()) else {
                    return;
                };
                if stream.decoded.is_some() {
                    self.text.streams.push(DerivedPdfStream {
                        source: stream.data.range(),
                        text: stream.text().to_owned(),
                        tree: tree.clone(),
                    });
                }
                let tree = Rc::new(tree);
                self.content.insert(value.id(), Rc::clone(&tree));
                tree
            };
            (&*tree, stream.text(), stream.data.node.start)
        };
        let coordinates = stream
            .decoded
            .as_ref()
            .map(|text| ByteCoordinates::new(text, true));
        let anchor = |node: Value<'_>, text: String| {
            let encoded = stream.data.range();
            let mut segment = if let Some(coordinates) = &coordinates {
                let start = coordinates.source_offset(node.node.start);
                let end = coordinates.source_offset(node.node.end);
                let mut segment = TextSegment::new(text, encoded);
                segment.origin = Some(DocumentTextOrigin {
                    name: "PDF stream".to_owned(),
                    start,
                    end,
                });
                segment
            } else {
                TextSegment::new(
                    text,
                    ByteRange::new(node.node.start + shift, node.node.end + shift),
                )
            };
            segment.encoded = Some(encoded);
            segment
        };

        active.insert(value.id());
        for operation in Value::new(root, source)
            .children()
            .filter(|child| child.node.term == "operation")
        {
            if self.exhausted {
                break;
            }
            let Some(operator) = operation.field("operator") else {
                continue;
            };
            let operands: Vec<_> = operation
                .children()
                .filter(|child| child.node.field == Some("operand"))
                .collect();
            let first = operands.first().copied();
            let last = operands.last().copied();
            let number = |index: usize| {
                operands
                    .get(index)
                    .and_then(|value| value.read().parse::<f64>().ok())
            };
            let first_name = first.and_then(Value::name);
            match operator.read() {
                "q" => state.saved_fonts.push(state.font),
                "Q" => {
                    if let Some(font) = state.saved_fonts.pop() {
                        state.font = font;
                    }
                }
                "Do" => {
                    let form = first_name
                        .as_deref()
                        .and_then(|name| self.get(self.get(resources, "XObject"), name));
                    if let Some(form) = form.filter(|form| self.has_name(*form, "Subtype", "Form"))
                    {
                        let mut form_state = TextState {
                            saved_fonts: Vec::new(),
                            ..*state
                        };
                        self.traverse(
                            form,
                            self.get(Some(form), "Resources").or(resources),
                            &mut form_state,
                            active,
                        );
                    }
                }
                "BT" => state.in_text = true,
                "ET" => {
                    state.in_text = false;
                    self.line(&anchor, operator);
                }
                _ if !state.in_text => {}
                "Tf" => {
                    state.font = first_name
                        .as_deref()
                        .and_then(|name| self.get(self.get(resources, "Font"), name));
                }
                "Td" | "TD" if number(1).is_some_and(|number| number != 0.0) => {
                    self.line(&anchor, operator);
                }
                "Tm" => {
                    let baseline = number(5);
                    if state.baseline.is_some() && state.baseline != baseline {
                        self.line(&anchor, operator);
                    }
                    state.baseline = baseline;
                }
                "T*" => self.line(&anchor, operator),
                "'" | "\"" => {
                    self.line(&anchor, last.unwrap_or(operator));
                    self.show(last, state.font, &anchor);
                }
                "Tj" => self.show(first, state.font, &anchor),
                "TJ" => {
                    if let Some(array) = first {
                        for token in array.children() {
                            if self.pending.is_none()
                                && matches!(token.node.term, "integer" | "real")
                                && token
                                    .read()
                                    .parse::<f64>()
                                    .is_ok_and(|value| value <= -250.0)
                            {
                                self.pending = Some(anchor(token, " ".to_owned()));
                            } else {
                                self.show(Some(token), state.font, &anchor);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        active.remove(&value.id());
    }

    fn line(&mut self, anchor: &impl Fn(Value<'_>, String) -> TextSegment, node: Value<'_>) {
        if !self.text.segments.is_empty() {
            self.pending = Some(anchor(node, "\n".to_owned()));
        }
    }

    fn show(
        &mut self,
        token: Option<Value<'_>>,
        font: Option<Value<'a>>,
        anchor: &impl Fn(Value<'_>, String) -> TextSegment,
    ) {
        if self.exhausted {
            return;
        }
        let Some(token) =
            token.filter(|token| matches!(token.node.term, "literal_string" | "hex_string"))
        else {
            return;
        };
        let text = self.font(font).decode(&read_pdf_string(token.read()));
        if !text.is_empty() {
            let size = text.len() + usize::from(self.pending.is_some());
            if size > self.remaining_output {
                self.exhausted = true;
                return;
            }
            self.remaining_output -= size;
            let pending = self.pending.take();
            if !self.text.segments.is_empty() {
                self.text.segments.extend(pending);
            }
            self.text.segments.push(anchor(token, text));
        }
    }
}

#[derive(Default)]
struct TextState<'a> {
    in_text: bool,
    font: Option<Value<'a>>,
    baseline: Option<f64>,
    saved_fonts: Vec<Option<Value<'a>>>,
}
