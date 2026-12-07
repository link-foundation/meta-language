use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::{LazyLock, OnceLock};

use flate2::read::GzDecoder;
use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use crate::natural_language::canonical_natural_language;

const MAXIMUM_HAN_WORD_LENGTH: usize = 8;
const MAXIMUM_SUFFIX_LENGTH: usize = 5;
const MAXIMUM_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const LEXICAL_WORD: &str = r"[\p{L}\p{N}][\p{L}\p{M}\p{N}\u{200c}\u{200d}]*(?:['’‐-][\p{L}\p{N}][\p{L}\p{M}\p{N}\u{200c}\u{200d}]*)*";

static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"{LEXICAL_WORD}|[^\p{{White_Space}}]"))
        .expect("valid morphology token expression")
});
static HAN_RUN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\p{Script=Han}+|\P{Script=Han}+").expect("valid Han script-run expression")
});
static HAN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\p{Script=Han}").expect("valid Han script expression"));
static NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A\p{N}+\z").expect("valid number expression"));
static PUNCTUATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A\p{P}\z").expect("valid punctuation expression"));
static SYMBOL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A\p{S}\z").expect("valid symbol expression"));
static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"\A{LEXICAL_WORD}\z")).expect("valid word expression"));
static LETTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\p{L}").expect("valid letter expression"));

#[derive(Clone)]
struct Entry {
    change: String,
    replacement: String,
    upos: String,
    features: Vec<String>,
    weight: u32,
}

type Index = HashMap<String, Vec<Entry>>;

#[derive(Default)]
struct Morphology {
    surfaces: Index,
    lemmas: Index,
    analyses: Index,
    inflections: Index,
}

macro_rules! models {
    ($language:expr; $($name:literal => $code:literal),+ $(,)?) => {
        match $language {
            $($name => {
                static DATA: OnceLock<Morphology> = OnceLock::new();
                DATA.get_or_init(|| Morphology::read([
                    include_bytes!(concat!("data/natural-language-morphology/", $code, ".lino.gz")),
                    include_bytes!(concat!("data/natural-language-morphology/", $code, "-suffixes.lino.gz")),
                ]))
            }),+,
            _ => unreachable!("morphology requires a canonical natural-language name"),
        }
    };
}

fn morphology(language: &str) -> &'static Morphology {
    models!(language;
        "Modern Standard Arabic" => "ar",
        "Bengali" => "bn",
        "English" => "en",
        "Spanish" => "es",
        "French" => "fr",
        "Hindi" => "hi",
        "Portuguese" => "pt",
        "Russian" => "ru",
        "Urdu" => "ur",
        "Mandarin Chinese" => "zh",
    )
}

impl Morphology {
    fn read(artifacts: [&[u8]; 2]) -> Self {
        let mut data = Self::default();
        for artifact in artifacts {
            let mut source = String::new();
            GzDecoder::new(artifact)
                .read_to_string(&mut source)
                .expect("generated morphology artifact can be decompressed");
            for line in source.lines().filter(|line| !line.starts_with('#')) {
                // Generated flat Links records quote each literal atom and
                // separate atoms by tabs. The writer disallows escapes.
                let mut fields = line[1..line.len() - 1].split('\t');
                let kind = fields.next().expect("morphology record kind exists");
                let fields: Vec<&str> = fields.map(|atom| &atom[1..atom.len() - 1]).collect();
                let [key, change, replacement, upos, bundle, weight] = fields.as_slice() else {
                    unreachable!("generated morphology row has six fields");
                };
                let entry = Entry {
                    change: (*change).into(),
                    replacement: (*replacement).into(),
                    upos: (*upos).into(),
                    features: if *bundle == "_" {
                        Vec::new()
                    } else {
                        bundle.split('|').map(str::to_owned).collect()
                    },
                    weight: weight.parse().expect("morphology weight is decimal"),
                };
                match kind {
                    "reading" => {
                        let reverse = Entry {
                            replacement: (*key).into(),
                            ..entry.clone()
                        };
                        data.surfaces.entry((*key).into()).or_default().push(entry);
                        data.lemmas
                            .entry((*replacement).into())
                            .or_default()
                            .push(reverse);
                    }
                    "analysis" => data.analyses.entry((*key).into()).or_default().push(entry),
                    "inflection" => data
                        .inflections
                        .entry((*key).into())
                        .or_default()
                        .push(entry),
                    _ => unreachable!("known generated morphology record kind"),
                }
            }
        }
        data
    }
}

fn normalize(word: &str, language: &str) -> String {
    word.nfc()
        .filter(|&character| {
            !matches!(language, "Modern Standard Arabic" | "Urdu")
                || !matches!(character, '\u{0610}'..='\u{061a}' | '\u{064b}'..='\u{065f}' | '\u{0670}')
        })
        .flat_map(char::to_lowercase)
        .nfc()
        .collect()
}

fn suffixes(word: &str) -> Vec<&str> {
    let mut tails: Vec<_> = word
        .char_indices()
        .rev()
        .take(MAXIMUM_SUFFIX_LENGTH)
        .map(|(index, _)| &word[index..])
        .collect();
    tails.reverse();
    tails
}

fn replace_suffix(word: &str, change: &str, replacement: &str) -> String {
    format!("{}{replacement}", &word[..word.len() - change.len()])
}

/// One ordered reading of a word in the given natural language.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MorphologyReading {
    /// Normalized lemma.
    pub lemma: String,
    /// Universal Dependencies part-of-speech tag.
    pub upos: String,
    /// Universal Dependencies features expressed as `Name=Value` atoms.
    pub features: Vec<String>,
    /// Relative weight on a scale from 0 to 1000.
    pub score: u32,
    /// Evidence class: `dictionary`, `suffix`, `number`, or `unknown`.
    pub source: &'static str,
}

fn analyses<'a>(
    entries: impl Iterator<Item = &'a Entry> + Clone,
    word: Option<&str>,
) -> Vec<MorphologyReading> {
    let source = if word.is_some() {
        "suffix"
    } else {
        "dictionary"
    };
    let scale = if word.is_some() { 600 } else { 1000 };
    let total: u64 = entries.clone().map(|entry| u64::from(entry.weight)).sum();
    entries
        .map(|entry| MorphologyReading {
            lemma: word.map_or_else(
                || entry.replacement.clone(),
                |word| replace_suffix(word, &entry.change, &entry.replacement),
            ),
            upos: entry.upos.clone(),
            features: entry.features.clone(),
            score: u32::try_from(u64::from(entry.weight) * scale / total).unwrap_or_default(),
            source,
        })
        .collect()
}

/// Return ordered dictionary readings or analyses from the longest productive
/// suffix. Accepts the natural-language name or its short alias.
#[must_use]
pub fn analyze_morphology(surface: &str, language: &str) -> Vec<MorphologyReading> {
    let Some(language) = canonical_natural_language(language) else {
        return Vec::new();
    };
    let word = normalize(surface, language);
    if !WORD.is_match(&word) {
        return Vec::new();
    }
    if NUMBER.is_match(&word) {
        return vec![MorphologyReading {
            lemma: word,
            upos: "NUM".into(),
            features: vec!["NumType=Card".into()],
            score: 1000,
            source: "number",
        }];
    }
    let data = morphology(language);
    if let Some(exact) = data.surfaces.get(&word) {
        return analyses(exact.iter(), None);
    }
    for suffix in suffixes(&word) {
        if let Some(rules) = data.analyses.get(suffix) {
            let applicable: Vec<_> = rules
                .iter()
                .filter(|rule| rule.change.len() < word.len())
                .collect();
            if !applicable.is_empty() {
                return analyses(applicable.into_iter(), Some(&word));
            }
        }
    }
    vec![MorphologyReading {
        lemma: word,
        upos: "X".into(),
        features: Vec::new(),
        score: 0,
        source: "unknown",
    }]
}

/// Return a dictionary form or the highest-weight regular form satisfying all
/// requested Universal Dependencies feature pairs.
#[must_use]
pub fn inflect(lemma: &str, features: &[(&str, &str)], language: &str) -> Option<String> {
    let language = canonical_natural_language(language)?;
    let lemma = normalize(lemma, language);
    if !WORD.is_match(&lemma) || !LETTER.is_match(&lemma) {
        return None;
    }
    if features.is_empty() {
        return Some(lemma);
    }
    let data = morphology(language);
    let requested: Vec<_> = features
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    let matches = |entry: &Entry| {
        requested
            .iter()
            .all(|feature| entry.features.contains(feature))
    };
    let forms = data.lemmas.get(&lemma).map_or(&[][..], Vec::as_slice);
    let exact = forms
        .iter()
        .filter(|entry| matches(entry))
        .reduce(|best, entry| {
            if entry.weight > best.weight {
                entry
            } else {
                best
            }
        });
    if let Some(exact) = exact {
        return Some(exact.replacement.clone());
    }
    let known: HashSet<_> = forms.iter().map(|entry| entry.upos.as_str()).collect();
    for suffix in suffixes(&lemma).into_iter().chain([""]) {
        let rule = data.inflections.get(suffix).and_then(|entries| {
            entries.iter().find(|entry| {
                entry.change.len() < lemma.len()
                    && (known.is_empty() || known.contains(entry.upos.as_str()))
                    && matches(entry)
            })
        });
        if let Some(rule) = rule {
            return Some(replace_suffix(&lemma, &rule.change, &rule.replacement));
        }
    }
    None
}

/// Return the nominal form used after an isolated cardinal number.
#[must_use]
#[allow(
    clippy::float_cmp,
    reason = "Cardinal agreement uses exact integer comparisons."
)]
pub fn agree_with_number(lemma: &str, quantity: f64, language: &str) -> Option<String> {
    let magnitude = quantity.abs();
    if !magnitude.is_finite() || magnitude > MAXIMUM_SAFE_INTEGER {
        return None;
    }
    let language = canonical_natural_language(language)?;
    if language == "Russian" {
        if magnitude.fract() != 0.0 {
            return inflect(lemma, &[("Case", "Gen"), ("Number", "Sing")], language);
        }
        let last = magnitude % 10.0;
        let last_two = magnitude % 100.0;
        let teens = (11.0..=14.0).contains(&last_two);
        let (case, number) = if last == 1.0 && !teens {
            ("Nom", "Sing")
        } else if (2.0..=4.0).contains(&last) && !teens {
            ("Gen", "Sing")
        } else {
            ("Gen", "Plur")
        };
        return inflect(lemma, &[("Case", case), ("Number", number)], language);
    }
    if language == "Mandarin Chinese" {
        return inflect(lemma, &[], language);
    }
    if language == "Modern Standard Arabic" && magnitude == 2.0 {
        return inflect(lemma, &[("Number", "Dual")], language);
    }
    let singular =
        magnitude == 1.0 || (matches!(language, "French" | "Portuguese") && magnitude < 1.0);
    inflect(
        lemma,
        &[("Number", if singular { "Sing" } else { "Plur" })],
        language,
    )
}

pub(crate) struct MorphologyToken<'a> {
    pub(crate) text: &'a str,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) upos: Option<&'static str>,
}

fn segment_han<'a>(text: &'a str, surfaces: &Index) -> Vec<&'a str> {
    let boundaries: Vec<_> = text
        .char_indices()
        .map(|(offset, _)| offset)
        .chain([text.len()])
        .collect();
    let mut segments = Vec::new();
    let mut start = 0;
    while start + 1 < boundaries.len() {
        let mut end = (start + MAXIMUM_HAN_WORD_LENGTH).min(boundaries.len() - 1);
        while end > start + 1 && !surfaces.contains_key(&text[boundaries[start]..boundaries[end]]) {
            end -= 1;
        }
        segments.push(&text[boundaries[start]..boundaries[end]]);
        start = end;
    }
    segments
}

pub(crate) fn morphology_tokens<'a>(text: &'a str, language: &str) -> Vec<MorphologyToken<'a>> {
    let mut tokens = Vec::new();
    for token in TOKEN.find_iter(text) {
        let mut start = token.start();
        let mut push = |piece: &'a str| {
            let end = start + piece.len();
            let upos = if PUNCTUATION.is_match(piece) {
                Some("PUNCT")
            } else if SYMBOL.is_match(piece) {
                Some("SYM")
            } else {
                None
            };
            tokens.push(MorphologyToken {
                text: piece,
                start,
                end,
                upos,
            });
            start = end;
        };
        if language == "Mandarin Chinese" && HAN.is_match(token.as_str()) {
            for run in HAN_RUN.find_iter(token.as_str()) {
                if HAN.is_match(run.as_str()) {
                    for piece in segment_han(run.as_str(), &morphology(language).surfaces) {
                        push(piece);
                    }
                } else {
                    for piece in TOKEN.find_iter(run.as_str()) {
                        push(piece.as_str());
                    }
                }
            }
        } else {
            push(token.as_str());
        }
    }
    tokens
}
