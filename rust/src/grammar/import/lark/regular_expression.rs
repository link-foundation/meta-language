//! Lower Lark's Python-style regex terminals to native token expressions.

use crate::grammar::builder::canonical_repeat;
use crate::grammar::feature::class_expression;
use crate::grammar::{FeatureExpr, FeatureForm, FieldValue, GrammarExpr, UnicodeClassItem};

use super::{
    GrammarImportError, error_at, finish_choice, finish_sequence, push_choice_alternative,
    push_sequence_item,
};

const REGULAR_EXPRESSION_SOURCE: &str = "Lark regular expression ";
const MAXIMUM_GROUP_DEPTH: usize = 64;
const MAXIMUM_REPEAT_COUNT: usize = 1_000_000;
const SPECIAL_CASES: [&str; 4] = ["Iiİı", "KkK", "Ssſ", "ßẞ"];

pub(super) fn lower(
    value: &str,
    flags: &str,
    offset: usize,
) -> Result<GrammarExpr, GrammarImportError> {
    let mut pattern = RegularExpression::new(value, flags, offset)?;
    let expression = pattern.read()?.expression;
    if pattern.bare_class && flags.is_empty() && matches!(expression, GrammarExpr::CharClass { .. })
    {
        return Ok(expression);
    }
    // The token commits the greedy width. Its internal capture retains the
    // Lark spelling without attaching a field to a concrete syntax node.
    Ok(GrammarExpr::feature(FeatureExpr::Form(FeatureForm::new(
        "token",
        vec![FieldValue::Expression(GrammarExpr::capture(
            format!("{REGULAR_EXPRESSION_SOURCE}/{value}/{flags}"),
            expression,
        ))],
    ))))
}

pub(crate) fn lark_regular_expression_source(
    expression: &GrammarExpr,
) -> Option<(&str, &GrammarExpr)> {
    let GrammarExpr::Feature(feature) = expression else {
        return None;
    };
    let FeatureExpr::Form(form) = feature.as_ref() else {
        return None;
    };
    if form.head != "token" {
        return None;
    }
    let GrammarExpr::Capture {
        label: Some(label),
        expr,
    } = form.expression("item")?
    else {
        return None;
    };
    Some((label.strip_prefix(REGULAR_EXPRESSION_SOURCE)?, expr))
}

struct Part {
    expression: GrammarExpr,
    width: Option<usize>,
    nullable: bool,
}

impl Part {
    const fn character(expression: GrammarExpr) -> Self {
        Self {
            expression,
            width: Some(1),
            nullable: false,
        }
    }
}

enum ClassPart {
    Character(char),
    Set {
        negated: bool,
        items: Vec<UnicodeClassItem>,
    },
}

struct RegularExpression<'text> {
    remaining: &'text str,
    position: usize,
    offset: usize,
    ignore_case: bool,
    dot_all: bool,
    verbose: bool,
    bare_class: bool,
}

impl<'text> RegularExpression<'text> {
    fn new(value: &'text str, flags: &str, offset: usize) -> Result<Self, GrammarImportError> {
        let mut seen = String::new();
        for (index, flag) in flags.char_indices() {
            let position = offset + value.len() + 2 + index;
            if !"isux".contains(flag) {
                return Err(error_at(position, format!("unsupported regex flag {flag}")));
            }
            if seen.contains(flag) {
                return Err(error_at(position, format!("duplicate regex flag {flag}")));
            }
            seen.push(flag);
        }
        Ok(Self {
            remaining: value,
            position: offset + 1,
            offset,
            ignore_case: seen.contains('i'),
            dot_all: seen.contains('s'),
            verbose: seen.contains('x'),
            bare_class: false,
        })
    }

    fn read(&mut self) -> Result<Part, GrammarImportError> {
        let parsed = self.alternatives(0)?;
        if !self.remaining.is_empty() {
            return Err(self.error("unexpected regex group terminator"));
        }
        if parsed.nullable {
            return Err(error_at(self.offset, "regex terminal must consume input"));
        }
        Ok(parsed)
    }

    fn error(&self, message: &str) -> GrammarImportError {
        error_at(self.position, message)
    }

    fn peek(&self) -> Option<char> {
        self.remaining.chars().next()
    }

    fn advance(&mut self) -> Option<char> {
        let character = self.peek()?;
        let length = character.len_utf8();
        self.remaining = &self.remaining[length..];
        self.position += length;
        Some(character)
    }

    fn consume(&mut self, character: char) -> bool {
        if self.peek() != Some(character) {
            return false;
        }
        self.advance();
        true
    }

    fn skip_verbose_text(&mut self) {
        if !self.verbose {
            return;
        }
        loop {
            while self
                .peek()
                .is_some_and(|value| " \t\n\r\u{b}\u{c}".contains(value))
            {
                self.advance();
            }
            if !self.consume('#') {
                return;
            }
            while self.peek().is_some_and(|value| value != '\n') {
                self.advance();
            }
        }
    }

    fn alternatives(&mut self, depth: usize) -> Result<Part, GrammarImportError> {
        let first = self.concatenation(depth)?;
        if self.peek() != Some('|') {
            return Ok(first);
        }
        let mut branches = Vec::new();
        push_choice_alternative(&mut branches, first.expression);
        let mut nullable = first.nullable;
        while self.peek() == Some('|') {
            let position = self.position;
            self.advance();
            let branch = self.concatenation(depth)?;
            if first.width.is_none() || first.width != branch.width {
                return Err(error_at(
                    position,
                    "unsupported regex alternatives with different widths",
                ));
            }
            push_choice_alternative(&mut branches, branch.expression);
            nullable |= branch.nullable;
        }
        Ok(Part {
            expression: finish_choice(branches),
            width: first.width,
            nullable,
        })
    }

    fn concatenation(&mut self, depth: usize) -> Result<Part, GrammarImportError> {
        let mut items = Vec::new();
        let mut width = Some(0_usize);
        let mut nullable = true;
        loop {
            self.skip_verbose_text();
            if matches!(self.peek(), None | Some('|' | ')')) {
                break;
            }
            let position = self.position;
            let item = self.quantified(depth)?;
            if item.width.is_none() && width.is_none() {
                return Err(error_at(
                    position,
                    "unsupported regex sequence with multiple variable-width terms",
                ));
            }
            width = width.zip(item.width).map(|(left, right)| left + right);
            if width.is_some_and(|width| width > MAXIMUM_REPEAT_COUNT) {
                return Err(error_at(position, "regex sequence is too wide"));
            }
            nullable &= item.nullable;
            push_sequence_item(&mut items, item.expression);
        }
        Ok(Part {
            expression: finish_sequence(items),
            width,
            nullable,
        })
    }

    fn quantified(&mut self, depth: usize) -> Result<Part, GrammarImportError> {
        let atom = self.atom(depth)?;
        self.skip_verbose_text();
        let position = self.position;
        let (minimum, maximum) = match self.peek() {
            Some('*' | '+' | '?' | '{') => match self.advance() {
                Some('*') => (0, None),
                Some('+') => (1, None),
                Some('?') => (0, Some(1)),
                _ => self.repeat_bounds(position)?,
            },
            _ => return Ok(atom),
        };
        self.skip_verbose_text();
        if matches!(self.peek(), Some('?' | '+' | '*' | '{')) {
            return Err(self.error("unsupported regex quantifier modifier"));
        }
        let Some(atom_width) = atom.width.filter(|_| !atom.nullable) else {
            return Err(error_at(
                position,
                "unsupported regex repetition of a variable-width or empty term",
            ));
        };
        let width = if maximum == Some(minimum) {
            Some(
                atom_width
                    .checked_mul(minimum)
                    .filter(|&width| width <= MAXIMUM_REPEAT_COUNT)
                    .ok_or_else(|| error_at(position, "regex repetition is too large"))?,
            )
        } else {
            None
        };
        Ok(Part {
            expression: canonical_repeat(
                atom.expression,
                minimum as u64,
                maximum.map(|count| count as u64),
            )
            .map_err(|error| error_at(position, error.to_string()))?,
            width,
            nullable: minimum == 0,
        })
    }

    fn repeat_bounds(
        &mut self,
        position: usize,
    ) -> Result<(usize, Option<usize>), GrammarImportError> {
        let minimum = self.repeat_count()?;
        let maximum = if self.consume(',') {
            self.repeat_count()?
        } else {
            minimum
        };
        if !self.consume('}') || (minimum.is_none() && maximum.is_none()) {
            return Err(error_at(position, "invalid regex repetition bounds"));
        }
        let minimum = minimum.unwrap_or(0);
        if maximum.is_some_and(|value| value < minimum) {
            return Err(error_at(
                position,
                "regex repetition maximum is below its minimum",
            ));
        }
        Ok((minimum, maximum))
    }

    fn repeat_count(&mut self) -> Result<Option<usize>, GrammarImportError> {
        let position = self.position;
        let mut count = None;
        while let Some(value) = self.peek().and_then(|value| value.to_digit(10)) {
            self.advance();
            let current = count.unwrap_or(0) * 10 + value as usize;
            if current > MAXIMUM_REPEAT_COUNT {
                return Err(error_at(position, "regex repetition is too large"));
            }
            count = Some(current);
        }
        Ok(count)
    }

    fn atom(&mut self, depth: usize) -> Result<Part, GrammarImportError> {
        let position = self.position;
        let expression = match self.advance().expect("the concatenation has an atom") {
            '(' => return self.group(depth, position),
            '[' => {
                let result = self.character_class(position)?;
                self.bare_class = position == self.offset + 1 && self.remaining.is_empty();
                result
            }
            '\\' => match self.escape(false, position)? {
                ClassPart::Character(value) => self.literal(value, position)?,
                ClassPart::Set { negated, items } => class_expression(negated, items),
            },
            '.' if self.dot_all => GrammarExpr::any_char(),
            '.' => class_expression(true, vec![UnicodeClassItem::Char('\n')]),
            '^' | '$' => return Err(error_at(position, "unsupported regex anchor")),
            '*' | '+' | '?' | '{' | '}' | ']' => {
                return Err(error_at(position, "unexpected regex metacharacter"));
            }
            character => self.literal(character, position)?,
        };
        Ok(Part::character(expression))
    }

    fn group(&mut self, depth: usize, position: usize) -> Result<Part, GrammarImportError> {
        if depth == MAXIMUM_GROUP_DEPTH {
            return Err(error_at(position, "regex groups are nested too deeply"));
        }
        let already_insensitive = self.ignore_case;
        if self.consume('?') && !self.consume(':') {
            if !self.consume('i') || !self.consume(':') {
                return Err(error_at(position, "unsupported regex group"));
            }
            self.ignore_case = true;
        }
        let result = self.alternatives(depth + 1)?;
        if !self.consume(')') {
            return Err(error_at(position, "unterminated regex group"));
        }
        self.ignore_case = already_insensitive;
        Ok(result)
    }

    fn character_class(&mut self, position: usize) -> Result<GrammarExpr, GrammarImportError> {
        let negated = self.consume('^');
        let mut items = Vec::new();
        let mut complement = None;
        if self.consume(']') {
            items.push(UnicodeClassItem::Char(']'));
        }
        while !self.consume(']') {
            let item_position = self.position;
            if self.remaining.is_empty() {
                return Err(error_at(position, "unterminated regex character class"));
            }
            let item = self.class_item(item_position)?;
            if self.peek() == Some('-') && self.remaining.chars().nth(1) != Some(']') {
                self.advance();
                let end = self.class_item(self.position)?;
                let (ClassPart::Character(start), ClassPart::Character(end)) = (item, end) else {
                    return Err(error_at(
                        item_position,
                        "regex class range endpoints must be characters",
                    ));
                };
                if start > end {
                    return Err(error_at(
                        position,
                        "character class range start exceeds end",
                    ));
                }
                items.extend(
                    self.case_variants(UnicodeClassItem::Range(start, end), item_position)?,
                );
                continue;
            }
            match item {
                ClassPart::Character(character) => {
                    items.extend(
                        self.case_variants(UnicodeClassItem::Char(character), item_position)?,
                    );
                }
                ClassPart::Set {
                    negated: false,
                    items: members,
                } => items.extend(members),
                ClassPart::Set {
                    negated: true,
                    items: members,
                } => {
                    if complement.replace(members).is_some() {
                        return Err(error_at(
                            item_position,
                            "unsupported union with a negated regex shorthand",
                        ));
                    }
                }
            }
        }
        if let Some(members) = complement {
            if !items.is_empty() {
                return Err(error_at(
                    position,
                    "unsupported union with a negated regex shorthand",
                ));
            }
            return Ok(class_expression(!negated, members));
        }
        Ok(class_expression(negated, items))
    }

    fn class_item(&mut self, position: usize) -> Result<ClassPart, GrammarImportError> {
        match self.advance() {
            None => Err(error_at(position, "unterminated regex character class")),
            Some('\\') => self.escape(true, position),
            Some(character) => Ok(ClassPart::Character(character)),
        }
    }

    fn escape(&mut self, in_class: bool, position: usize) -> Result<ClassPart, GrammarImportError> {
        let character = self
            .advance()
            .ok_or_else(|| error_at(position, "unterminated regex escape"))?;
        let lowercase = character.to_ascii_lowercase();
        let items = match lowercase {
            'd' => vec![UnicodeClassItem::Category("Nd".to_owned())],
            's' => whitespace(),
            'w' => vec![
                UnicodeClassItem::Category("L".to_owned()),
                UnicodeClassItem::Category("N".to_owned()),
                UnicodeClassItem::Char('_'),
            ],
            _ => Vec::new(),
        };
        if !items.is_empty() {
            return Ok(ClassPart::Set {
                negated: character != lowercase,
                items,
            });
        }
        let value = match character {
            'a' => '\u{7}',
            'b' if in_class => '\u{8}',
            'f' => '\u{c}',
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            'v' => '\u{b}',
            'x' => self.hex_escape(2, position)?,
            'u' => self.hex_escape(4, position)?,
            'U' => self.hex_escape(8, position)?,
            value if value.is_ascii_alphanumeric() => {
                return Err(error_at(position, "unsupported regex escape"));
            }
            value => value,
        };
        Ok(ClassPart::Character(value))
    }

    fn hex_escape(&mut self, digits: usize, position: usize) -> Result<char, GrammarImportError> {
        let mut value = 0;
        for _ in 0..digits {
            let digit_position = self.position;
            let character = self
                .advance()
                .ok_or_else(|| error_at(position, "unterminated hexadecimal escape"))?;
            let digit = character.to_digit(16).ok_or_else(|| {
                error_at(
                    digit_position,
                    "hexadecimal escape requires hexadecimal digits",
                )
            })?;
            value = value * 16 + digit;
        }
        char::from_u32(value).ok_or_else(|| error_at(position, "invalid hexadecimal escape"))
    }

    fn literal(&self, value: char, position: usize) -> Result<GrammarExpr, GrammarImportError> {
        let items = self.case_variants(UnicodeClassItem::Char(value), position)?;
        Ok(if items.len() == 1 {
            GrammarExpr::terminal(value.to_string())
        } else {
            class_expression(false, items)
        })
    }

    fn case_variants(
        &self,
        item: UnicodeClassItem,
        position: usize,
    ) -> Result<Vec<UnicodeClassItem>, GrammarImportError> {
        if !self.ignore_case {
            return Ok(vec![item]);
        }
        match item {
            UnicodeClassItem::Char(value) => {
                if let Some(group) = SPECIAL_CASES.iter().find(|group| group.contains(value)) {
                    return Ok(group.chars().map(UnicodeClassItem::Char).collect());
                }
                if value.is_ascii_alphabetic() {
                    return Ok(vec![
                        UnicodeClassItem::Char(value.to_ascii_lowercase()),
                        UnicodeClassItem::Char(value.to_ascii_uppercase()),
                    ]);
                }
                if !value.to_lowercase().eq(value.to_uppercase()) {
                    return Err(error_at(
                        position,
                        "unsupported case-insensitive regex character",
                    ));
                }
                Ok(vec![item])
            }
            UnicodeClassItem::Range(start, end) => case_range(start, end, position),
            _ => Ok(vec![item]),
        }
    }
}

fn case_range(
    start: char,
    end: char,
    position: usize,
) -> Result<Vec<UnicodeClassItem>, GrammarImportError> {
    if !end.is_ascii() {
        return Err(error_at(
            position,
            "unsupported case-insensitive regex range",
        ));
    }
    let mut items = vec![UnicodeClassItem::Range(start, end)];
    for (low, high, opposite_case) in [
        ('A', 'Z', char::to_ascii_lowercase as fn(&char) -> char),
        ('a', 'z', char::to_ascii_uppercase as fn(&char) -> char),
    ] {
        let start = start.max(low);
        let end = end.min(high);
        if start <= end {
            items.push(UnicodeClassItem::Range(
                opposite_case(&start),
                opposite_case(&end),
            ));
        }
    }
    for group in SPECIAL_CASES {
        if group.chars().any(|value| (start..=end).contains(&value)) {
            items.extend(
                group
                    .chars()
                    .filter(|value| !value.is_ascii())
                    .map(UnicodeClassItem::Char),
            );
        }
    }
    Ok(items)
}

fn whitespace() -> Vec<UnicodeClassItem> {
    use UnicodeClassItem::{Char, Range};
    vec![
        Range('\t', '\r'),
        Range('\u{1c}', ' '),
        Char('\u{85}'),
        Char('\u{a0}'),
        Char('\u{1680}'),
        Range('\u{2000}', '\u{200a}'),
        Range('\u{2028}', '\u{2029}'),
        Char('\u{202f}'),
        Char('\u{205f}'),
        Char('\u{3000}'),
    ]
}
