use super::{
    GrammarNode, PdfGrammarParser, Token, find, is_keyword, is_regular, is_white, leaf_for,
    propagate_errors,
};

// Dictionary keys of the page content, form XObject and pattern streams whose
// data is parsed as a content stream.
const CONTENT_STREAM_KEYS: [&str; 22] = [
    "/Length",
    "/Type",
    "/Subtype",
    "/FormType",
    "/BBox",
    "/Matrix",
    "/Resources",
    "/Group",
    "/Ref",
    "/Metadata",
    "/PieceInfo",
    "/LastModified",
    "/StructParent",
    "/StructParents",
    "/OPI",
    "/OC",
    "/Name",
    "/PatternType",
    "/PaintType",
    "/TilingType",
    "/XStep",
    "/YStep",
];

// The largest integer a JavaScript number holds exactly, bounding `/Length`.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

impl<'a> PdfGrammarParser<'a> {
    // stream = dictionary "stream" EOL data? EOL? "endstream"
    pub(super) fn stream(&mut self, dictionary: GrammarNode) -> GrammarNode {
        let keyword_end = self.position + 6;
        let keyword = GrammarNode::anonymous("stream", self.position, keyword_end);
        let mut data_start = keyword_end;
        if self.bytes[data_start..].starts_with(b"\r\n") {
            data_start += 2;
        } else if matches!(self.byte(data_start), Some(b'\n' | b'\r')) {
            data_start += 1;
        }
        let (data_end, endstream) = self.stream_extent(&dictionary, data_start);
        let data = (data_end > data_start).then(|| {
            self.stream_data(&dictionary, data_start, data_end)
                .with_field("data")
        });
        let mut children = vec![dictionary.with_field("dictionary"), keyword];
        children.extend(data);
        if let Some(endstream) = endstream {
            children.push(GrammarNode::anonymous(
                "endstream",
                endstream,
                endstream + 9,
            ));
            self.position = endstream + 9;
        } else {
            children.push(GrammarNode::missing("endstream", false, data_end));
            self.position = data_end;
        }
        GrammarNode::spanning("stream", children)
    }

    // The end of the stream data and the start of `endstream`, if present.
    fn stream_extent(&self, dictionary: &GrammarNode, data_start: usize) -> (usize, Option<usize>) {
        if let Some(length) = direct_length(dictionary, self.text) {
            let ordinary = (!self.byte_string)
                .then(|| data_start.checked_add(length))
                .flatten()
                .filter(|end| self.text.is_char_boundary(*end));
            let data = &self.text[data_start..];
            let byte_position = || {
                data.char_indices()
                    .map(|(index, _)| index)
                    .chain(std::iter::once(data.len()))
                    .nth(length)
                    .map(|offset| data_start + offset)
            };
            for end in ordinary
                .into_iter()
                .chain(std::iter::once_with(byte_position).flatten())
            {
                let mut keyword = end;
                while is_white(self.byte(keyword)) {
                    keyword += 1;
                }
                if self.at_keyword_at(keyword, "endstream") {
                    return (end, Some(keyword));
                }
            }
        }
        let mut keyword = find(self.bytes, b"endstream", data_start);
        while let Some(found) = keyword {
            if !is_regular(self.byte(found + 9)) {
                break;
            }
            keyword = find(self.bytes, b"endstream", found + 1);
        }
        let Some(keyword) = keyword else {
            return (self.text.len(), None);
        };
        let mut end = keyword;
        if self.byte(end - 1) == Some(b'\n') {
            end -= 1;
        }
        if self.byte(end - 1) == Some(b'\r') {
            end -= 1;
        }
        (end.max(data_start), Some(keyword))
    }

    fn stream_data(&mut self, dictionary: &GrammarNode, start: usize, end: usize) -> GrammarNode {
        is_content_stream_dictionary(dictionary, self.text)
            .then(|| self.content_stream(start, end))
            .flatten()
            .unwrap_or_else(|| GrammarNode::node("stream_data", start, end, Vec::new()))
    }

    // content_stream = (operation | inline_image)*, or None unless the whole
    // range parses cleanly.
    pub(super) fn content_stream(&mut self, start: usize, end: usize) -> Option<GrammarNode> {
        let saved = (self.position, self.limit, self.content);
        (self.position, self.limit, self.content) = (start, end, true);
        let mut children = Vec::new();
        let mut operands = Vec::new();
        let mut clean = true;
        loop {
            self.skip_trivia();
            if self.position >= self.limit {
                break;
            }
            let token = self.lex(self.position);
            if is_keyword(token, "BI") && operands.is_empty() {
                let Some(image) = self.inline_image(token) else {
                    clean = false;
                    break;
                };
                children.push(image);
            } else if token.kind == "keyword" {
                let mut operation = std::mem::take(&mut operands)
                    .into_iter()
                    .map(|operand: GrammarNode| operand.with_field("operand"))
                    .collect::<Vec<_>>();
                operation.push(
                    GrammarNode::node("operator", token.start, token.end, Vec::new())
                        .with_field("operator"),
                );
                children.push(GrammarNode::spanning("operation", operation));
                self.position = token.end;
            } else {
                let Some(mut operand) = self.object() else {
                    clean = false;
                    break;
                };
                if propagate_errors(&mut operand) {
                    clean = false;
                    break;
                }
                operands.push(operand);
            }
        }
        (self.position, self.limit, self.content) = saved;
        (clean && operands.is_empty())
            .then(|| GrammarNode::node("content_stream", start, end, children))
    }

    // inline_image = "BI" dictionary_entry* "ID" WHITE image_data? WHITE "EI"
    fn inline_image(&mut self, begin: Token<'a>) -> Option<GrammarNode> {
        let mut children = vec![GrammarNode::anonymous("BI", begin.start, begin.end)];
        self.position = begin.end;
        loop {
            self.skip_trivia();
            if self.position >= self.limit {
                return None;
            }
            let token = self.lex(self.position);
            if is_keyword(token, "ID") {
                children.push(GrammarNode::anonymous("ID", token.start, token.end));
                self.position = token.end;
                break;
            }
            if token.kind != "name" {
                return None;
            }
            self.position = token.end;
            self.skip_trivia();
            let mut value = self.object()?;
            if propagate_errors(&mut value) {
                return None;
            }
            children.push(GrammarNode::spanning(
                "dictionary_entry",
                vec![leaf_for(token).with_field("key"), value.with_field("value")],
            ));
        }
        if !is_white(self.byte(self.position)) {
            return None;
        }
        let data_start = self.position + 1;
        let mut end = find(self.bytes, b"EI", data_start);
        while let Some(found) = end {
            if found + 2 > self.limit
                || (is_white(self.byte(found - 1))
                    && (found + 2 == self.limit || is_white(self.byte(found + 2))))
            {
                break;
            }
            end = find(self.bytes, b"EI", found + 1);
        }
        let end = end.filter(|end| end + 2 <= self.limit)?;
        if end - 1 > data_start {
            children.push(
                GrammarNode::node("image_data", data_start, end - 1, Vec::new()).with_field("data"),
            );
        }
        children.push(GrammarNode::anonymous("EI", end, end + 2));
        self.position = end + 2;
        Some(GrammarNode::spanning("inline_image", children))
    }
}

fn dictionary_entries(dictionary: &GrammarNode) -> impl Iterator<Item = &GrammarNode> {
    dictionary
        .children
        .iter()
        .filter(|child| child.term == "dictionary_entry")
}

fn entry_key<'a>(entry: &GrammarNode, text: &'a str) -> &'a str {
    &text[entry.children[0].start..entry.children[0].end]
}

// The value of a direct, non-negative integer `/Length` that JavaScript holds
// exactly, if any.
fn direct_length(dictionary: &GrammarNode, text: &str) -> Option<usize> {
    let entry =
        dictionary_entries(dictionary).find(|candidate| entry_key(candidate, text) == "/Length")?;
    let value = entry
        .children
        .get(1)
        .filter(|value| value.term == "integer")?;
    let run = &text.as_bytes()[value.start..value.end];
    let (negative, digits) = match run.split_first() {
        Some((b'-', digits)) => (true, digits),
        Some((b'+', digits)) => (false, digits),
        _ => (false, run),
    };
    let length = digits.iter().try_fold(0_u64, |length, digit| {
        length.checked_mul(10)?.checked_add(u64::from(digit - b'0'))
    })?;
    if length > MAX_SAFE_INTEGER || (negative && length != 0) {
        return None;
    }
    usize::try_from(length).ok()
}

fn is_content_stream_dictionary(dictionary: &GrammarNode, text: &str) -> bool {
    if dictionary
        .children
        .iter()
        .any(|child| child.is_error || child.is_missing)
    {
        return false;
    }
    dictionary_entries(dictionary).all(|entry| {
        let key = entry_key(entry, text);
        let value = &entry.children[1];
        let name = (value.term == "name").then(|| &text[value.start..value.end]);
        if !CONTENT_STREAM_KEYS.contains(&key) {
            return false;
        }
        match key {
            "/Type" => matches!(name, Some("/XObject" | "/Pattern")),
            "/Subtype" => name == Some("/Form"),
            _ => true,
        }
    })
}
