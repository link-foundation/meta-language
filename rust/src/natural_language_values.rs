use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;

#[derive(Deserialize)]
struct Grammar {
    tokenizer: String,
    currencies: HashSet<String>,
    #[serde(rename = "commaDecimal")]
    comma_decimal: HashSet<String>,
    phrases: HashMap<String, char>,
    words: HashMap<String, HashMap<String, (char, String)>>,
    rules: serde_json::Map<String, serde_json::Value>,
}

static GRAMMAR: LazyLock<Grammar> = LazyLock::new(|| {
    serde_json::from_value(
        crate::read_structured_data_lino(include_str!("data/natural-language-values.lino"))
            .expect("value grammar Links"),
    )
    .expect("value grammar")
});
static TOKENIZER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&GRAMMAR.tokenizer).expect("value tokens"));
static RULES: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| {
    GRAMMAR
        .rules
        .iter()
        .map(|(name, pattern)| {
            (
                name.as_str(),
                Regex::new(pattern.as_str().expect("pattern")).expect("value rule"),
            )
        })
        .collect()
});

struct Token {
    kind: char,
    value: String,
    word: String,
    start: usize,
    end: usize,
}

fn calendar(year: &str, month: usize, day: Option<usize>) -> String {
    let number = year.parse::<usize>().unwrap_or_default();
    let leap =
        number.is_multiple_of(4) && (!number.is_multiple_of(100) || number.is_multiple_of(400));
    let limits = [
        0,
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&month) || day.is_some_and(|d| d == 0 || d > limits[month]) {
        return String::new();
    }
    day.map_or_else(
        || format!("{year}-{month:02}"),
        |day| format!("{year}-{month:02}-{day:02}"),
    )
}

fn numeric(surface: &str, language: &str) -> (char, String) {
    if surface.len() == 4 && surface.bytes().all(|b| b.is_ascii_digit()) {
        return ('Y', surface.to_owned());
    }
    let fields: Vec<_> = surface.split(['.', '-']).collect();
    let integer = |s: &str| s.parse::<usize>().unwrap_or_default();
    match fields.as_slice() {
        [month, year]
            if month.len() <= 2
                && year.len() == 4
                && (1..=12).contains(&integer(month))
                && year.bytes().all(|b| b.is_ascii_digit()) =>
        {
            return ('X', surface.to_owned());
        }
        [year, month, day] if surface.contains('-') => {
            return ('D', calendar(year, integer(month), Some(integer(day))));
        }
        [day, month, year]
            if day.len() <= 2 && month.len() <= 2 && year.len() == 4 && !surface.contains(',') =>
        {
            return ('D', calendar(year, integer(month), Some(integer(day))));
        }
        _ => {}
    }
    let compact = surface.replace([' ', ' ', ' '], "");
    let parts: Vec<_> = compact.split(['.', ',']).collect();
    let Some(separator) = compact.chars().nth(parts[0].len()) else {
        return ('N', compact);
    };
    let grouped = parts[0].len() <= 3
        && parts[0] != "0"
        && parts[1].len() == 3
        && (parts.len() > 2
            || separator
                != if GRAMMAR.comma_decimal.contains(language) {
                    ','
                } else {
                    '.'
                });
    if !grouped {
        return if parts.len() <= 2 {
            ('N', parts.join("."))
        } else {
            ('?', String::new())
        };
    }
    let (whole, fraction) = compact
        .rsplit_once(if separator == ',' { '.' } else { ',' })
        .map_or((compact.as_str(), String::new()), |(w, f)| {
            (w, format!(".{f}"))
        });
    if fraction
        .chars()
        .skip(1)
        .any(|digit| !digit.is_ascii_digit())
    {
        return ('?', String::new());
    }
    if whole.split(separator).skip(1).any(|part| part.len() != 3) {
        return ('?', String::new());
    }
    ('N', whole.replace(separator, "") + &fraction)
}

fn tokenize(text: &str, language: &str) -> Vec<Token> {
    let mut tokens: Vec<Token> = Vec::new();
    for found in TOKENIZER.find_iter(text) {
        let surface = found.as_str();
        let word = surface.to_lowercase();
        let phrase = tokens
            .last()
            .and_then(|previous| GRAMMAR.phrases.get(&format!("{} {word}", previous.word)));
        let start = if phrase.is_some() {
            tokens.pop().expect("phrase prefix").start
        } else {
            found.start()
        };
        let (kind, value) = if let Some(&kind) = phrase.or_else(|| GRAMMAR.phrases.get(&word)) {
            (kind, String::new())
        } else if surface.as_bytes()[0].is_ascii_digit() {
            numeric(surface, language)
        } else if GRAMMAR.currencies.contains(surface) {
            ('C', surface.to_owned())
        } else {
            GRAMMAR
                .words
                .get(language)
                .and_then(|words| words.get(&word))
                .or_else(|| GRAMMAR.words["*"].get(&word))
                .cloned()
                .unwrap_or_default()
        };
        tokens.push(Token {
            kind,
            value,
            word,
            start,
            end: found.end(),
        });
    }
    tokens
}

// Accumulate each cardinal group separately before applying its multiplier.
// The fractional precision and safe integer ceiling match the JavaScript writer.
fn scaled_quantity(tokens: &[Token], unit: u128) -> Option<String> {
    const SCALE: u128 = 1_000_000_000_000_000_000;
    let mut total = 0_u128;
    let mut group: Option<u128> = None;
    for token in tokens {
        match token.kind {
            'A' | 'P' => {}
            'H' => group = Some(group?.checked_mul(token.value.parse().ok()?)?),
            'S' | 'Q' | 's' | 'q' => {
                let coefficient = group.take().unwrap_or(SCALE);
                total = total.checked_add(coefficient.checked_mul(token.value.parse().ok()?)?)?;
            }
            _ => {
                let (whole, fraction) = token.value.split_once('.').unwrap_or((&token.value, ""));
                if whole.len() > 16 || fraction.len() > 18 {
                    return None;
                }
                let value = format!("{whole}{fraction:0<18}").parse().ok()?;
                group = Some(group.unwrap_or_default().checked_add(value)?);
            }
        }
    }
    let amount = total
        .checked_add(group.unwrap_or_default())?
        .checked_mul(unit)?;
    if amount > 9_007_199_254_740_991 * SCALE {
        return None;
    }
    let whole = amount / SCALE;
    let fraction = format!("{:018}", amount % SCALE);
    let digits = fraction.trim_end_matches('0');
    Some(if digits.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{digits}")
    })
}

fn quantity(tokens: &[Token]) -> Option<String> {
    scaled_quantity(tokens, 1)
}

fn date(parts: &[Token]) -> Option<String> {
    let value = if parts[0].kind == 'X' {
        let (month, year) = parts[0].value.split_once('.')?;
        calendar(year, month.parse().ok()?, None)
    } else if parts.len() == 1 {
        parts[0].value.clone()
    } else if parts[0].kind == 'Y' {
        if parts[2].value.len() != 2 {
            return None;
        }
        calendar(&parts[0].value, parts[2].value.parse().ok()?, None)
    } else {
        let month = parts
            .iter()
            .find(|token| token.kind == 'M')?
            .value
            .parse()
            .ok()?;
        let day = parts
            .iter()
            .find(|token| token.kind == 'N')
            .map(|token| &token.value);
        if day.is_some_and(|part| part.len() > 2) {
            return None;
        }
        calendar(
            &parts.last()?.value,
            month,
            day.map(|part| part.parse()).transpose().ok()?,
        )
    };
    (!value.is_empty()).then_some(value)
}

fn interpret(action: &str, groups: &[&[Token]], last: &Token, language: &str) -> Option<String> {
    let first = groups[0];
    Some(match action {
        "number" => format!("value:number {}", quantity(first)?),
        "range" => format!(
            r#"value:number-range {{"min":{},"max":{}}}"#,
            quantity(first)?,
            quantity(groups[1])?
        ),
        "money" => {
            let codes: HashSet<_> = [0, 2, 3, 5]
                .into_iter()
                .flat_map(|i: usize| groups[i])
                .map(|token| token.value.as_str())
                .collect();
            if codes.len() != 1 {
                return None;
            }
            let currency = codes.iter().next()?;
            let min = quantity(groups[1])?;
            let max = if groups[4].is_empty() {
                min.clone()
            } else {
                quantity(groups[4])?
            };
            format!(r#"value:money {{"min":{min},"max":{max},"currency":"{currency}"}}"#)
        }
        "duration" => {
            let months = scaled_quantity(groups[1], last.value.parse().ok()?)?;
            let comparison = match first.first().map(|token| token.kind) {
                Some('G') => r#","comparison":">""#,
                Some('L') => r#","comparison":"<""#,
                _ => "",
            };
            format!(r#"value:duration {{"months":{months}{comparison}}}"#)
        }
        "date" => format!("value:date \"{}\"", date(first)?),
        "partial" => {
            let mut parts = [&first[0].value, &groups[1][0].value];
            if parts.iter().any(|part| part.len() > 2) {
                return None;
            }
            if language != "English" {
                parts.reverse();
            }
            let value = calendar("-", parts[0].parse().ok()?, Some(parts[1].parse().ok()?));
            if value.is_empty() {
                return None;
            }
            format!("value:date \"{value}\"")
        }
        "interval" => {
            let from = date(first)?;
            let to = if groups[1][0].kind == 'O' {
                "open".to_owned()
            } else {
                date(groups[1])?
            };
            format!(r#"value:date-range {{"from":"{from}","to":"{to}"}}"#)
        }
        _ => return None,
    })
}

pub(super) fn extract_natural_language_values(
    text: &str,
    language: &str,
) -> Vec<(usize, usize, String)> {
    let tokens = tokenize(text, language);
    let stream: String = tokens.iter().map(|token| token.kind).collect();
    let mut values = Vec::new();
    for (action, rule) in RULES.iter() {
        for found in rule.captures_iter(&stream) {
            let span = found.get(0).expect("complete match");
            let last = &tokens[span.end() - 1];
            let groups: Vec<_> = found
                .iter()
                .skip(1)
                .map(|capture| capture.map_or(&tokens[..0], |part| &tokens[part.range()]))
                .collect();
            if let Some(term) = interpret(action, &groups, last, language) {
                values.push((tokens[span.start()].start, last.end, term));
            }
        }
    }
    values
}
