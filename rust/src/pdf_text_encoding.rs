use std::{collections::BTreeMap, sync::OnceLock};

use crate::document_character_rules::{character_map, read_rules, word};

struct FontRules {
    glyphs: BTreeMap<String, String>,
    encodings: BTreeMap<String, Vec<String>>,
}

fn font_rules() -> &'static FontRules {
    static RULES: OnceLock<FontRules> = OnceLock::new();
    RULES.get_or_init(|| {
        let mut rules = read_rules(include_str!("data/pdf-font-encodings.lino"));
        let glyphs = character_map(&rules.remove("glyphs").expect("Adobe glyph rules"));
        rules.remove("sources");
        rules.remove("notices");
        let encodings = rules
            .into_iter()
            .map(|(name, rows)| (name, rows.iter().map(|row| word(row).to_owned()).collect()))
            .collect();
        FontRules { glyphs, encodings }
    })
}

pub(crate) struct FontDecoder {
    pub unicode: Option<PdfUnicodeMap>,
    pub composite: bool,
    pub base: String,
    pub differences: BTreeMap<u8, String>,
}

impl FontDecoder {
    pub(crate) fn decode(&self, bytes: &[u8]) -> String {
        if self.unicode.is_none()
            && !self.composite
            && let Some(text) = bytes.strip_prefix(&[0xFE, 0xFF])
        {
            return utf16(text);
        }
        let rules = font_rules();
        let encoding = rules
            .encodings
            .get(&self.base)
            .unwrap_or(&rules.encodings["StandardEncoding"]);
        let mut out = String::new();
        let mut index = 0;
        while index < bytes.len() {
            let code = bytes[index];
            let found = self
                .unicode
                .as_ref()
                .and_then(|map| map.map(&bytes[index..]));
            let width = found.as_ref().map_or_else(
                || {
                    if self.composite {
                        (bytes.len() - index).min(2)
                    } else {
                        1
                    }
                },
                |(width, _)| *width,
            );
            if let Some((_, Some(mapped))) = found {
                out.push_str(&mapped);
            } else if self.composite {
                out.push('\u{fffd}');
            } else {
                let name = self
                    .differences
                    .get(&code)
                    .unwrap_or(&encoding[usize::from(code)]);
                push_glyph(&mut out, name, rules);
            }
            index += width;
        }
        out
    }
}

fn push_glyph(out: &mut String, name: &str, rules: &FontRules) {
    let name = name.split('.').next().unwrap_or("");
    if let Some(text) = rules.glyphs.get(name) {
        out.push_str(text);
    } else if name.contains('_') {
        for component in name.split('_') {
            push_glyph(out, component, rules);
        }
    } else if let Some(hex) = name.strip_prefix("uni").filter(|hex| {
        !hex.is_empty()
            && hex.len().is_multiple_of(4)
            && hex
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'A'..=b'F'))
    }) {
        out.push_str(&utf16(&read_hex(hex).unwrap_or_default()));
    } else if let Some(scalar) = name
        .strip_prefix('u')
        .filter(|hex| {
            (4..=6).contains(&hex.len())
                && hex
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'A'..=b'F'))
        })
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .and_then(char::from_u32)
    {
        out.push(scalar);
    } else {
        out.push('\u{fffd}');
    }
}

pub(crate) fn read_pdf_string(token: &str) -> Vec<u8> {
    let body = token.get(1..token.len().saturating_sub(1)).unwrap_or("");
    if token.starts_with('<') {
        return read_hex(body).unwrap_or_default();
    }
    let mut unescaped = Vec::new();
    let mut input = body.chars().peekable();
    while let Some(character) = input.next() {
        let byte = match character {
            '\r' => {
                input.next_if_eq(&'\n');
                b'\n'
            }
            '\\' => match input.next() {
                Some('n') => b'\n',
                Some('r') => b'\r',
                Some('t') => b'\t',
                Some('b') => 8,
                Some('f') => 12,
                Some('\r') => {
                    input.next_if_eq(&'\n');
                    continue;
                }
                Some('\n') => continue,
                Some(first @ '0'..='7') => {
                    let mut value = first as u8 - b'0';
                    for _ in 0..2 {
                        let Some(next) = input.next_if(|&next| matches!(next, '0'..='7')) else {
                            break;
                        };
                        value = value.wrapping_mul(8).wrapping_add(next as u8 - b'0');
                    }
                    value
                }
                Some(other) => u8::try_from(u32::from(other)).unwrap_or(b'?'),
                None => break,
            },
            other => u8::try_from(u32::from(other)).unwrap_or(b'?'),
        };
        unescaped.push(byte);
    }
    unescaped
}

pub(crate) const fn pdf_whitespace(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

pub(crate) fn read_hex(input: &str) -> Option<Vec<u8>> {
    let mut digits = input.bytes().filter(|&byte| !pdf_whitespace(byte));
    let mut bytes = Vec::new();
    while let Some(high) = digits.next() {
        let high = hex_nibble(high)?;
        let low = if let Some(low) = digits.next() {
            hex_nibble(low)?
        } else {
            0
        };
        bytes.push((high << 4) | low);
    }
    Some(bytes)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    u8::try_from(char::from(byte).to_digit(16)?).ok()
}

fn utf16(bytes: &[u8]) -> String {
    let mut text = char::decode_utf16(
        bytes
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]])),
    )
    .map(|scalar| scalar.unwrap_or('\u{fffd}'))
    .collect::<String>();
    if !bytes.len().is_multiple_of(2) {
        text.push('\u{fffd}');
    }
    text
}

#[derive(Default)]
pub(crate) struct PdfUnicodeMap {
    spaces: [Vec<(u32, u32)>; 4],
    values: [Vec<CodeRange>; 4],
}

struct CodeRange {
    first: u32,
    last: u32,
    target: Destination,
}

enum Destination {
    Sequential(Vec<u8>),
    Listed(Vec<Vec<u8>>),
}

impl PdfUnicodeMap {
    pub(crate) fn read(source: &str) -> Self {
        let mut result = Self::default();
        let mut tokens = CMapTokens(source);
        while let Some(token) = tokens.next() {
            let (kind, end) = match token {
                "begincodespacerange" => (0, "endcodespacerange"),
                "beginbfchar" => (1, "endbfchar"),
                "beginbfrange" => (2, "endbfrange"),
                _ => continue,
            };
            while let Some(first) = tokens.next() {
                if first == end {
                    break;
                }
                let Some(other) = tokens.next() else { break };
                let (Some(first), Some(other)) = (read_code(first), read_code(other)) else {
                    break;
                };
                if !(1..=4).contains(&first.len()) {
                    break;
                }
                let width = first.len() - 1;
                let start = code_value(&first);
                if kind == 1 {
                    result.values[width].push(CodeRange {
                        first: start,
                        last: start,
                        target: Destination::Sequential(other),
                    });
                    continue;
                }
                if other.len() != width + 1 {
                    break;
                }
                let last = code_value(&other);
                if kind == 0 {
                    result.spaces[width].push((start, last));
                } else {
                    let Some(target) = tokens.destination() else {
                        break;
                    };
                    result.values[width].push(CodeRange {
                        first: start,
                        last,
                        target,
                    });
                }
            }
        }
        result
    }

    fn map(&self, bytes: &[u8]) -> Option<(usize, Option<String>)> {
        for width in 1..=bytes.len().min(4) {
            let code = code_value(&bytes[..width]);
            let spaces = &self.spaces[width - 1];
            if !spaces.is_empty()
                && !spaces
                    .iter()
                    .any(|&(first, last)| (first..=last).contains(&code))
            {
                continue;
            }
            let found = self.values[width - 1]
                .iter()
                .rfind(|entry| (entry.first..=entry.last).contains(&code));
            if let Some(entry) = found {
                return Some((width, entry.text(code - entry.first)));
            }
            if !spaces.is_empty() {
                return Some((width, None));
            }
        }
        None
    }
}

impl CodeRange {
    fn text(&self, difference: u32) -> Option<String> {
        match &self.target {
            Destination::Listed(values) => {
                values.get(difference as usize).map(|bytes| utf16(bytes))
            }
            Destination::Sequential(first) => {
                let mut value = first.clone();
                let mut carry = u64::from(difference);
                for byte in value.iter_mut().rev() {
                    carry += u64::from(*byte);
                    *byte = carry.to_le_bytes()[0];
                    carry >>= 8;
                    if carry == 0 {
                        break;
                    }
                }
                Some(utf16(&value))
            }
        }
    }
}

fn code_value(bytes: &[u8]) -> u32 {
    bytes
        .iter()
        .fold(0, |value, &byte| (value << 8) | u32::from(byte))
}

fn read_code(token: &str) -> Option<Vec<u8>> {
    read_hex(token.strip_prefix('<')?.strip_suffix('>')?)
}

struct CMapTokens<'a>(&'a str);

impl<'a> CMapTokens<'a> {
    fn next(&mut self) -> Option<&'a str> {
        loop {
            self.0 = self.0.trim_start_matches(|character: char| {
                character.is_ascii() && pdf_whitespace(character as u8)
            });
            if self.0.starts_with('%') {
                self.0 = self.0.split_once(['\r', '\n']).map_or("", |(_, tail)| tail);
            } else {
                break;
            }
        }
        let length = match self.0.as_bytes().first()? {
            b'<' if self.0.starts_with("<<") => 2,
            b'<' => self.0.find('>')? + 1,
            b'[' | b']' | b'>' | b'(' | b')' => 1,
            _ => self
                .0
                .find(|character: char| {
                    character.is_ascii()
                        && (pdf_whitespace(character as u8) || "[]<>()%".contains(character))
                })
                .unwrap_or(self.0.len()),
        };
        let (token, tail) = self.0.split_at(length);
        self.0 = tail;
        Some(token)
    }

    fn destination(&mut self) -> Option<Destination> {
        let token = self.next()?;
        if token != "[" {
            return read_code(token).map(Destination::Sequential);
        }
        let mut values = Vec::new();
        loop {
            let token = self.next()?;
            if token == "]" {
                return Some(Destination::Listed(values));
            }
            values.push(read_code(token)?);
        }
    }
}
