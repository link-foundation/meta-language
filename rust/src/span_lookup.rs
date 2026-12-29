use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

use crate::{LinkNetwork, LinkType};

/// Optional equivalences applied to both sides of a lookup.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum SpanNormalization {
    /// Unicode compatibility composition.
    Nfkc,
    /// Collapse Unicode whitespace runs to one space.
    Whitespace,
    /// Fold paired quotation marks.
    Quotes,
    /// Fold typographic dashes and minus signs.
    Dashes,
    /// Treat Russian ё as е, preserving case.
    Yo,
    /// Lowercase individual scalars and unify Greek sigma forms.
    Case,
    /// Ignore discretionary hyphens.
    SoftHyphen,
}

/// Units in which an explicit edit budget is counted.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum EditUnit {
    /// Extended grapheme clusters.
    #[default]
    Grapheme,
    /// Word segments, ignoring intervening separators.
    Word,
}

/// Strict literal lookup by default.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocateOptions {
    /// Enabled equivalences, applied in the shared rule order.
    pub normalize: Vec<SpanNormalization>,
    /// Maximum insertions, deletions and replacements per span.
    pub max_edits: usize,
    /// Comparison unit for positive edit budgets.
    pub unit: EditUnit,
}

/// An operation from the projected source span to the projected fragment.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpanEdit {
    /// One of "insert", "delete" or "replace".
    pub operation: &'static str,
    /// Zero-based unit position relative to the match.
    pub source_index: usize,
    /// Zero-based unit position in the fragment.
    pub fragment_index: usize,
    /// Original projected unit, empty for insertions.
    pub from: String,
    /// Desired projected unit, empty for deletions.
    pub to: String,
}

/// Original network text and the evidence for a match.
#[derive(Debug, Eq, PartialEq)]
pub struct LocatedSpan {
    /// Inclusive byte offset.
    pub start: usize,
    /// Exclusive byte offset.
    pub end: usize,
    /// Unmodified spelling.
    pub text: String,
    /// Equivalences needed to attain the reported distance.
    pub normalizations: Vec<SpanNormalization>,
    /// Ordered minimum edit script.
    pub edits: Vec<SpanEdit>,
}

/// A borrowed original spelling with half-open byte offsets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextInterval<'a> {
    /// Inclusive byte offset.
    pub start: usize,
    /// Exclusive byte offset.
    pub end: usize,
    /// Original text, including intervening separators.
    pub text: &'a str,
}

/// Two occurrences of the same sequence of words.
#[derive(Debug, Eq, PartialEq)]
pub struct WordOverlap<'a> {
    /// Occurrence in the first text.
    pub left: TextInterval<'a>,
    /// Occurrence in the second text.
    pub right: TextInterval<'a>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rules {
    order: Vec<SpanNormalization>,
    soft_hyphen: HashMap<char, String>,
    quotes: HashMap<char, String>,
    dashes: HashMap<char, String>,
    yo: HashMap<char, String>,
    words: String,
    cells: usize,
    results: usize,
}

static RULES: LazyLock<Rules> = LazyLock::new(|| {
    serde_json::from_value(
        crate::read_structured_data_lino(include_str!("data/span-lookup.lino"))
            .expect("span rules"),
    )
    .expect("span normalization data")
});
static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(&RULES.words).expect("word pattern"));

fn ordered(names: &[SpanNormalization]) -> Vec<SpanNormalization> {
    RULES
        .order
        .iter()
        .copied()
        .filter(|name| names.contains(name))
        .collect()
}

fn fold(segment: &str, names: &[SpanNormalization]) -> String {
    use SpanNormalization::{Case, Dashes, Nfkc, Quotes, SoftHyphen, Whitespace, Yo};
    let mut text = segment.to_owned();
    for name in names {
        let mapping = match name {
            Nfkc => {
                text = text.nfkc().collect();
                continue;
            }
            Case => {
                text = text
                    .chars()
                    .flat_map(char::to_lowercase)
                    .map(|c| if c == 'ς' { 'σ' } else { c })
                    .collect();
                continue;
            }
            Whitespace => {
                text = text
                    .chars()
                    .map(|c| if c.is_whitespace() { ' ' } else { c })
                    .collect();
                continue;
            }
            SoftHyphen => &RULES.soft_hyphen,
            Quotes => &RULES.quotes,
            Dashes => &RULES.dashes,
            Yo => &RULES.yo,
        };
        let mut result = String::new();
        for c in text.chars() {
            if let Some(replacement) = mapping.get(&c) {
                result.push_str(replacement);
            } else {
                result.push(c);
            }
        }
        text = result;
    }
    text
}

struct Token {
    value: String,
    first: usize,
    last: usize,
}

struct Projection {
    boundaries: Vec<usize>,
    tokens: Vec<Token>,
}

fn project(text: &str, names: &[SpanNormalization], unit: EditUnit) -> Projection {
    const HYPHEN: char = '\u{ad}';
    let mut boundaries = Vec::new();
    let mut pieces: Vec<Token> = Vec::new();
    // Remove discretionary hyphens before segmentation so combining marks
    // can compose across them. Preserve ignored edges in the boundary map.
    let stripped = (names.contains(&SpanNormalization::SoftHyphen) && text.contains(HYPHEN))
        .then(|| fold(text, &[SpanNormalization::SoftHyphen]));
    let mut original = 0;
    for segment in stripped.as_deref().unwrap_or(text).graphemes(true) {
        while stripped.is_some() && text[original..].starts_with(HYPHEN) {
            boundaries.push(original);
            original += HYPHEN.len_utf8();
        }
        let position = boundaries.len();
        boundaries.push(original);
        if stripped.is_some() {
            for character in segment.chars() {
                while text[original..].starts_with(HYPHEN) {
                    original += HYPHEN.len_utf8();
                }
                original += character.len_utf8();
            }
        } else {
            original += segment.len();
        }
        for value in fold(segment, names).graphemes(true) {
            if value == " "
                && names.contains(&SpanNormalization::Whitespace)
                && let Some(previous) = pieces.last_mut().filter(|p| p.value == " ")
            {
                previous.last = position;
            } else {
                pieces.push(Token {
                    value: value.to_owned(),
                    first: position,
                    last: position,
                });
            }
        }
    }
    while original < text.len() {
        boundaries.push(original);
        original += HYPHEN.len_utf8();
    }
    boundaries.push(text.len());
    if unit == EditUnit::Grapheme {
        return Projection {
            boundaries,
            tokens: pieces,
        };
    }
    let joined: String = pieces.iter().map(|p| p.value.as_str()).collect();
    let mut offset = 0;
    let mut cursor = 0;
    let mut tokens = Vec::new();
    for word in WORDS.find_iter(&joined) {
        while offset + pieces[cursor].value.len() <= word.start() {
            offset += pieces[cursor].value.len();
            cursor += 1;
        }
        let first = pieces[cursor].first;
        while offset + pieces[cursor].value.len() < word.end() {
            offset += pieces[cursor].value.len();
            cursor += 1;
        }
        tokens.push(Token {
            value: word.as_str().to_owned(),
            first,
            last: pieces[cursor].last,
        });
    }
    Projection { boundaries, tokens }
}

const fn whole_span(tokens: &[Token], i: usize, j: usize) -> bool {
    (i == 0 || tokens[i - 1].last != tokens[i].first)
        && (j == tokens.len() || tokens[j].first != tokens[j - 1].last)
}

type SearchResult = Result<(), &'static str>;
type Visitor<'a> = dyn FnMut(usize, usize, Vec<SpanEdit>) -> SearchResult + 'a;

// Prefix fallback keeps overlapping matches in linear scan time.
fn exact(source: &[Token], target: &[Token], visit: &mut Visitor<'_>) -> SearchResult {
    let mut prefix = vec![0; target.len()];
    let advance = |prefix: &[usize], mut length: usize, token: &Token| {
        while length > 0 && target[length].value != token.value {
            length = prefix[length - 1];
        }
        length + usize::from(target[length].value == token.value)
    };
    for i in 1..target.len() {
        prefix[i] = advance(&prefix, prefix[i - 1], &target[i]);
    }
    let mut length = 0;
    for (i, token) in source.iter().enumerate() {
        length = advance(&prefix, length, token);
        if length == target.len() {
            visit(i + 1 - length, i + 1, vec![])?;
            length = prefix[length - 1];
        }
    }
    Ok(())
}

fn traceback(
    source: &[Token],
    target: &[Token],
    mut row: usize,
    width: usize,
    path: &[u8],
) -> Vec<SpanEdit> {
    let mut column = target.len();
    let mut edits = Vec::new();
    while row > 0 || column > 0 {
        let direction = path[row * width + width / 2 + column - row];
        if direction != 3 {
            row -= 1;
        }
        if direction != 2 {
            column -= 1;
        }
        if direction != 0 {
            edits.push(SpanEdit {
                operation: ["equal", "replace", "delete", "insert"][usize::from(direction)],
                source_index: row,
                fragment_index: column,
                from: if direction == 3 {
                    String::new()
                } else {
                    source[row].value.clone()
                },
                to: if direction == 2 {
                    String::new()
                } else {
                    target[column].value.clone()
                },
            });
        }
    }
    edits.reverse();
    edits
}

// Levenshtein distance to each admissible prefix. Store directions only
// within the budget band, and abandon a start once no path can succeed.
fn align(
    source: &[Token],
    target: &[Token],
    budget: usize,
    visit: &mut Visitor<'_>,
) -> SearchResult {
    let limit = source.len().min(target.len() + budget);
    let width = 2 * budget + 3;
    if limit + 1 > RULES.cells / width {
        return Err("Edit band too large");
    }
    let center = budget + 1;
    let mut path = vec![0; (limit + 1) * width];
    let mut previous = vec![budget + 1; width];
    let mut current = previous.clone();
    for j in 0..=budget {
        previous[center + j] = j;
        path[center + j] = 3;
    }
    for i in 1..=limit {
        current.fill(budget + 1);
        let mut best = budget + 1;
        for j in i.saturating_sub(budget)..=target.len().min(i + budget) {
            let column = center + j - i;
            let same = j > 0 && source[i - 1].value == target[j - 1].value;
            let diagonal = if j == 0 {
                budget + 2
            } else {
                previous[column] + usize::from(!same)
            };
            let remove = previous[column + 1] + 1;
            let insert = current[column - 1] + 1;
            let cost = diagonal.min(remove).min(insert);
            current[column] = cost;
            best = best.min(cost);
            path[i * width + column] = if cost == diagonal {
                u8::from(!same)
            } else if cost == remove {
                2
            } else {
                3
            };
        }
        if best > budget {
            break;
        }
        if i.abs_diff(target.len()) <= budget && current[center + target.len() - i] <= budget {
            visit(0, i, traceback(source, target, i, width, &path))?;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    Ok(())
}

fn explain(
    text: &str,
    fragment: &str,
    names: &[SpanNormalization],
    unit: EditUnit,
    mut edits: Vec<SpanEdit>,
) -> Result<(Vec<SpanNormalization>, Vec<SpanEdit>), &'static str> {
    if text == fragment {
        return Ok((vec![], vec![]));
    }
    let mut needed = names.to_vec();
    for name in names {
        let fewer: Vec<_> = needed.iter().copied().filter(|item| item != name).collect();
        let left = project(text, &fewer, unit).tokens;
        let right = project(fragment, &fewer, unit).tokens;
        if left.is_empty() || right.is_empty() || left.len().abs_diff(right.len()) > edits.len() {
            continue;
        }
        if edits.is_empty() {
            if left.iter().zip(&right).all(|(a, b)| a.value == b.value) {
                needed = fewer;
            }
        } else {
            align(&left, &right, edits.len(), &mut |_, end, script| {
                if end == left.len() {
                    edits = script;
                    needed.clone_from(&fewer);
                }
                Ok(())
            })?;
        }
    }
    Ok((needed, edits))
}

fn append<T>(items: &mut Vec<T>, item: T) -> SearchResult {
    if items.len() >= RULES.results {
        return Err("Too many matching spans");
    }
    items.push(item);
    Ok(())
}

/// Locate all original spans in reconstructed network text in source order.
/// A zero budget always requires equality on the full projected text.
pub fn locate(
    network: &LinkNetwork,
    fragment: &str,
    options: &LocateOptions,
) -> Result<Vec<LocatedSpan>, &'static str> {
    let budget = options.max_edits;
    let unit = if budget == 0 {
        EditUnit::Grapheme
    } else {
        options.unit
    };
    let names = ordered(&options.normalize);
    let target = project(fragment, &names, unit).tokens;
    if target.is_empty() {
        return Ok(vec![]);
    }
    if budget > RULES.cells / 2 {
        return Err("Edit band too large");
    }
    // Reconstruct parsed spans first. Hand-built source tokens have no span
    // and follow in insertion order, as in the JavaScript network.
    let mut text = network.reconstruct_text();
    for link in network.links() {
        let metadata = link.metadata();
        if metadata.link_type() == Some(LinkType::Token)
            && metadata.span().is_none()
            && !metadata.flags().is_missing()
        {
            text.push_str(metadata.term().unwrap_or_default());
        }
    }
    let Projection { boundaries, tokens } = project(&text, &names, unit);
    let mut hits = Vec::new();
    let mut visit = |i: usize, j: usize, edits: Vec<SpanEdit>| {
        let first = &tokens[i];
        let last = &tokens[j - 1];
        let low = if i == 0 { 0 } else { tokens[i - 1].last + 1 };
        let high = tokens
            .get(j)
            .map_or(boundaries.len() - 1, |token| token.first);
        if !whole_span(&tokens, i, j) {
            return Ok(());
        }
        let starts = if budget == 0 {
            low..=first.last
        } else {
            first.first..=first.first
        };
        for a in starts {
            let ends = if budget == 0 {
                a.max(last.first) + 1..=high
            } else {
                last.last + 1..=last.last + 1
            };
            for b in ends {
                let start = boundaries[a];
                let end = boundaries[b];
                let original = &text[start..end];
                if a > first.first && b <= last.last && original.chars().all(|c| c == '\u{ad}') {
                    continue;
                }
                let (normalizations, script) =
                    explain(original, fragment, &names, unit, edits.clone())?;
                append(
                    &mut hits,
                    LocatedSpan {
                        start,
                        end,
                        text: original.to_owned(),
                        normalizations,
                        edits: script,
                    },
                )?;
            }
        }
        Ok(())
    };
    if budget == 0 {
        exact(&tokens, &target, &mut visit)?;
    } else {
        let minimum = target.len().saturating_sub(budget).max(1);
        for start in 0..tokens.len().saturating_add(1).saturating_sub(minimum) {
            align(&tokens[start..], &target, budget, &mut |_, end, edits| {
                visit(start, start + end, edits)
            })?;
        }
    }
    Ok(hits)
}

impl Projection {
    fn words(&self) -> Vec<&str> {
        self.tokens
            .iter()
            .map(|token| token.value.as_str())
            .collect()
    }

    fn interval<'a>(&self, text: &'a str, i: usize, j: usize) -> Option<TextInterval<'a>> {
        if !whole_span(&self.tokens, i, j) {
            return None;
        }
        let start = self.boundaries[self.tokens[i].first];
        let end = self.boundaries[self.tokens[j - 1].last + 1];
        Some(TextInterval {
            start,
            end,
            text: &text[start..end],
        })
    }
}

/// Return every pair of equal word n-grams in left then right source order.
pub fn word_ngram_overlap<'a>(
    left: &'a str,
    right: &'a str,
    n: usize,
    normalize: &[SpanNormalization],
) -> Result<Vec<WordOverlap<'a>>, &'static str> {
    if n == 0 {
        return Err("Invalid word count");
    }
    let names = ordered(normalize);
    // Borrow slices of the projected words instead of copying each n-gram.
    let reference = project(right, &names, EditUnit::Word);
    let words = reference.words();
    let mut index = HashMap::<&[&str], Vec<TextInterval<'_>>>::new();
    for (i, key) in words.windows(n).enumerate() {
        if let Some(span) = reference.interval(right, i, i + n) {
            index.entry(key).or_default().push(span);
        }
    }
    let source = project(left, &names, EditUnit::Word);
    let mut pairs = Vec::new();
    for (i, key) in source.words().windows(n).enumerate() {
        if let Some(matches) = index.get(key)
            && let Some(span) = source.interval(left, i, i + n)
        {
            for &other in matches {
                append(
                    &mut pairs,
                    WordOverlap {
                        left: span,
                        right: other,
                    },
                )?;
            }
        }
    }
    Ok(pairs)
}
