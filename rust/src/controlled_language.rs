use std::collections::{HashMap, HashSet};
use std::fmt;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::builtin_grammar::GrammarNode;
use crate::natural_language::canonical_natural_language;
use crate::read_structured_data_lino;
use crate::structured_text_parser::parse_natural_language_cst;

const MAXIMUM_SAFE_INTEGER: u64 = (1_u64 << 53) - 1;

/// An approved lemma and part of speech, optionally restricted to a profile-specific meaning.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageUse {
    pub lemma: String,
    pub part_of_speech: String,
    pub meaning: Option<String>,
}

/// A morphology reading with a Universal Dependencies part of speech and features.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageAnalysis {
    pub lemma: String,
    pub part_of_speech: String,
    pub meaning: Option<String>,
    #[serde(default)]
    pub features: Vec<String>,
}

/// A replacement specific to an inflected or otherwise different surface spelling.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageReplacement {
    pub surface: String,
    pub replacement: String,
}

/// A forbidden lemma, its default replacement and any surface-specific replacements.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageProhibition {
    pub lemma: String,
    pub replacement: String,
    #[serde(default)]
    pub surface_replacements: Vec<ControlledLanguageReplacement>,
}

/// The profile's morphology readings for an exact surface word.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageForm {
    pub surface: String,
    pub analyses: Vec<ControlledLanguageAnalysis>,
}

/// Limits and language-specific evidence used by the writing rules.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageRules {
    pub maximum_sentence_words: u64,
    pub maximum_noun_cluster: u64,
    pub active_voice: bool,
    pub one_instruction_per_sentence: bool,
    #[serde(default)]
    pub passive_auxiliaries: Vec<String>,
    #[serde(default)]
    pub base_verb_instructions: bool,
    #[serde(default)]
    pub instruction_connectors: Vec<String>,
}

/// A controlled vocabulary and its writing rules, scoped to a natural language.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlledLanguageProfile {
    pub language: String,
    pub approved: Vec<ControlledLanguageUse>,
    #[serde(default)]
    pub forbidden: Vec<ControlledLanguageProhibition>,
    #[serde(default)]
    pub forms: Vec<ControlledLanguageForm>,
    pub rules: ControlledLanguageRules,
}

/// A word passed to a morphology provider, with half-open UTF-8 byte offsets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ControlledLanguageWord<'a> {
    pub text: &'a str,
    pub start: usize,
    pub end: usize,
}

/// A finding with a stable rule identifier and half-open UTF-8 byte offsets.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlledLanguageDiagnostic {
    pub rule_id: &'static str,
    pub start: usize,
    pub end: usize,
    pub message: &'static str,
    pub replacement: Option<String>,
}

/// A failure to validate a profile, read morphology, or parse the source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ControlledLanguageError(String);

impl fmt::Display for ControlledLanguageError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ControlledLanguageError {}

fn error(message: impl Into<String>) -> ControlledLanguageError {
    ControlledLanguageError(message.into())
}

fn normalize(text: &str) -> String {
    text.nfc()
        .collect::<String>()
        .to_lowercase()
        .nfc()
        .collect()
}

fn require_text(value: &str) -> Result<&str, ControlledLanguageError> {
    if value.trim().is_empty() {
        return Err(error("Expected nonempty controlled language text"));
    }
    Ok(value)
}

fn validate_analysis(
    analysis: &mut ControlledLanguageAnalysis,
) -> Result<(), ControlledLanguageError> {
    analysis.lemma = normalize(require_text(&analysis.lemma)?);
    if !matches!(
        analysis.part_of_speech.as_str(),
        "ADJ"
            | "ADP"
            | "ADV"
            | "AUX"
            | "CCONJ"
            | "DET"
            | "INTJ"
            | "NOUN"
            | "NUM"
            | "PART"
            | "PRON"
            | "PROPN"
            | "PUNCT"
            | "SCONJ"
            | "SYM"
            | "VERB"
            | "X"
    ) {
        return Err(error("Expected a Universal Dependencies part of speech"));
    }
    if let Some(meaning) = &analysis.meaning {
        require_text(meaning)?;
    }
    for feature in &analysis.features {
        require_text(feature)?;
    }
    Ok(())
}

struct Prohibition<'a> {
    replacement: &'a str,
    surfaces: HashMap<String, &'a str>,
}

impl Prohibition<'_> {
    fn replacement(&self, surface: &str) -> &str {
        self.surfaces
            .get(surface)
            .copied()
            .unwrap_or(self.replacement)
    }
}

struct CompiledProfile<'a> {
    language: &'static str,
    approved: HashMap<String, Vec<ControlledLanguageAnalysis>>,
    forbidden: HashMap<String, Prohibition<'a>>,
    forms: HashMap<String, Vec<ControlledLanguageAnalysis>>,
    rules: &'a ControlledLanguageRules,
    passive_auxiliaries: HashSet<String>,
    instruction_connectors: HashSet<String>,
}

fn add_unique<T>(
    entries: &mut HashMap<String, T>,
    key: String,
    entry: T,
) -> Result<(), ControlledLanguageError> {
    match entries.entry(key) {
        std::collections::hash_map::Entry::Vacant(slot) => {
            slot.insert(entry);
            Ok(())
        }
        std::collections::hash_map::Entry::Occupied(slot) => Err(error(format!(
            "Duplicate controlled language entry: {}",
            slot.key()
        ))),
    }
}

fn compile_profile(
    profile: &ControlledLanguageProfile,
) -> Result<CompiledProfile<'_>, ControlledLanguageError> {
    let language = canonical_natural_language(&profile.language)
        .ok_or_else(|| error("Unsupported controlled language"))?;
    let mut approved: HashMap<String, Vec<_>> = HashMap::new();
    for entry in &profile.approved {
        let mut analysis = ControlledLanguageAnalysis {
            lemma: entry.lemma.clone(),
            part_of_speech: entry.part_of_speech.clone(),
            meaning: entry.meaning.clone(),
            features: Vec::new(),
        };
        validate_analysis(&mut analysis)?;
        approved
            .entry(analysis.lemma.clone())
            .or_default()
            .push(analysis);
    }
    let mut forbidden = HashMap::new();
    for entry in &profile.forbidden {
        let lemma = normalize(require_text(&entry.lemma)?);
        let replacement = require_text(&entry.replacement)?;
        let mut surfaces = HashMap::new();
        for entry in &entry.surface_replacements {
            add_unique(
                &mut surfaces,
                normalize(require_text(&entry.surface)?),
                require_text(&entry.replacement)?,
            )?;
        }
        add_unique(
            &mut forbidden,
            lemma,
            Prohibition {
                replacement,
                surfaces,
            },
        )?;
    }
    let mut forms = HashMap::new();
    for entry in &profile.forms {
        let mut analyses = entry.analyses.clone();
        if analyses.is_empty() {
            return Err(error("Expected at least one analysis for a word form"));
        }
        for analysis in &mut analyses {
            validate_analysis(analysis)?;
        }
        add_unique(
            &mut forms,
            normalize(require_text(&entry.surface)?),
            analyses,
        )?;
    }
    let rules = &profile.rules;
    for limit in [rules.maximum_sentence_words, rules.maximum_noun_cluster] {
        if !(1..=MAXIMUM_SAFE_INTEGER).contains(&limit) {
            return Err(error("Expected a positive word limit"));
        }
    }
    let words = |values: &[String]| -> Result<HashSet<String>, ControlledLanguageError> {
        values
            .iter()
            .map(|value| require_text(value).map(normalize))
            .collect()
    };
    Ok(CompiledProfile {
        language,
        approved,
        forbidden,
        forms,
        rules,
        passive_auxiliaries: words(&rules.passive_auxiliaries)?,
        instruction_connectors: words(&rules.instruction_connectors)?,
    })
}

/// Reads and validates a controlled language profile in structured Links Notation.
pub fn parse_controlled_language_profile(
    text: &str,
) -> Result<ControlledLanguageProfile, ControlledLanguageError> {
    let document = read_structured_data_lino(text).map_err(error)?;
    let profile = serde_json::from_value(document)
        .map_err(|failure| error(format!("Invalid controlled language profile: {failure}")))?;
    compile_profile(&profile)?;
    Ok(profile)
}

/// Loads a fresh copy of the bundled English or Russian example profile.
pub fn load_controlled_language_profile(
    language: &str,
) -> Result<ControlledLanguageProfile, ControlledLanguageError> {
    let text = match canonical_natural_language(language) {
        Some("English") => include_str!("data/controlled-language-english.lino"),
        Some("Russian") => include_str!("data/controlled-language-russian.lino"),
        _ => {
            return Err(error(
                "No bundled controlled language profile for this language",
            ));
        }
    };
    parse_controlled_language_profile(text)
}

fn integer(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn numeric(text: &str) -> bool {
    text.split_once(['.', ',']).map_or_else(
        || integer(text),
        |(left, right)| integer(left) && integer(right),
    )
}

fn sentence_words<'a>(source: &'a str, sentence: &GrammarNode) -> Vec<ControlledLanguageWord<'a>> {
    let mut words: Vec<ControlledLanguageWord<'a>> = Vec::new();
    let mut preceding_integer = false;
    for node in sentence.children.iter().filter(|node| node.term == "word") {
        let text = &source[node.start..node.end];
        if let Some(preceding) = words.last_mut() {
            let gap = &source[preceding.end..node.start];
            let decimal = matches!(gap, "." | ",") && preceding_integer && integer(text);
            if matches!(gap, "'" | "’" | "-") || decimal {
                preceding.text = &source[preceding.start..node.end];
                preceding.end = node.end;
                preceding_integer = false;
                continue;
            }
        }
        words.push(ControlledLanguageWord {
            text,
            start: node.start,
            end: node.end,
        });
        preceding_integer = integer(text);
    }
    words
}

struct AnalyzedWord<'a> {
    word: ControlledLanguageWord<'a>,
    surface: String,
    analyses: Vec<ControlledLanguageAnalysis>,
    gap: &'a str,
}

impl AnalyzedWord<'_> {
    fn every_analysis(&self, predicate: impl FnMut(&ControlledLanguageAnalysis) -> bool) -> bool {
        !self.analyses.is_empty() && self.analyses.iter().all(predicate)
    }

    fn is_noun(&self) -> bool {
        self.every_analysis(|analysis| matches!(analysis.part_of_speech.as_str(), "NOUN" | "PROPN"))
    }
}

fn whitespace(text: &str) -> bool {
    text.chars().all(char::is_whitespace)
}

fn add_diagnostic(
    result: &mut Vec<ControlledLanguageDiagnostic>,
    rule_id: &'static str,
    first: &AnalyzedWord<'_>,
    last: &AnalyzedWord<'_>,
    message: &'static str,
    replacement: Option<String>,
) {
    result.push(ControlledLanguageDiagnostic {
        rule_id,
        start: first.word.start,
        end: last.word.end,
        message,
        replacement,
    });
}

fn check_vocabulary(
    result: &mut Vec<ControlledLanguageDiagnostic>,
    word: &AnalyzedWord<'_>,
    profile: &CompiledProfile<'_>,
) {
    if numeric(word.word.text) {
        return;
    }
    let direct = profile.forbidden.get(&word.surface);
    let alternative = word
        .analyses
        .first()
        .and_then(|analysis| profile.forbidden.get(&analysis.lemma));
    if let Some(forbidden) = direct.or(alternative) {
        let replacement = forbidden.replacement(&word.surface);
        let mut alternatives = word.analyses.iter().map(|analysis| {
            profile
                .forbidden
                .get(&analysis.lemma)
                .map(|entry| entry.replacement(&word.surface))
        });
        if direct.is_some() || alternatives.clone().all(|entry| entry.is_some()) {
            let consensual =
                direct.is_some() || alternatives.all(|entry| entry == Some(replacement));
            add_diagnostic(
                result,
                "forbidden-word",
                word,
                word,
                "Replace this forbidden word.",
                consensual.then(|| replacement.to_owned()),
            );
            return;
        }
    }
    if word.analyses.iter().any(|analysis| {
        profile.approved.get(&analysis.lemma).is_some_and(|uses| {
            uses.iter().any(|usage| {
                usage.part_of_speech == analysis.part_of_speech
                    && (usage.meaning.is_none() || usage.meaning == analysis.meaning)
            })
        })
    }) {
        return;
    }
    let known = profile.approved.contains_key(&word.surface)
        || word
            .analyses
            .iter()
            .any(|analysis| profile.approved.contains_key(&analysis.lemma));
    let (rule, message) = if known {
        (
            "unapproved-word-use",
            "Use this word with an approved part of speech and meaning.",
        )
    } else {
        ("unknown-word", "Use a word from the approved vocabulary.")
    };
    add_diagnostic(result, rule, word, word, message, None);
}

fn feature(analysis: &ControlledLanguageAnalysis, expected: &str) -> bool {
    analysis.features.iter().any(|value| value == expected)
}

fn check_sentence(
    result: &mut Vec<ControlledLanguageDiagnostic>,
    words: &[AnalyzedWord<'_>],
    profile: &CompiledProfile<'_>,
) {
    let rules = profile.rules;
    if words.len() as u64 > rules.maximum_sentence_words {
        add_diagnostic(
            result,
            "sentence-length",
            &words[0],
            &words[words.len() - 1],
            "Shorten this sentence.",
            None,
        );
    }
    let mut auxiliary = None;
    let mut first_command = None;
    let mut last_command = None;
    let mut first_noun = 0;
    let mut noun_count = 0_u64;
    let mut base_verb_position = true;
    for (index, word) in words.iter().enumerate() {
        check_vocabulary(result, word, profile);
        let separated = !whitespace(word.gap);
        if separated {
            auxiliary = None;
        }
        let noun = word.is_noun();
        if !noun || separated {
            noun_count = 0;
        }
        if noun {
            if noun_count == 0 {
                first_noun = index;
            }
            noun_count += 1;
            if noun_count > rules.maximum_noun_cluster
                && words
                    .get(index + 1)
                    .is_none_or(|next| !whitespace(next.gap) || !next.is_noun())
            {
                add_diagnostic(
                    result,
                    "noun-cluster",
                    &words[first_noun],
                    word,
                    "Break up this noun cluster, for example with a preposition.",
                    None,
                );
            }
        }
        if rules.active_voice {
            if word.every_analysis(|analysis| {
                analysis.part_of_speech == "VERB"
                    && (feature(analysis, "Voice=Pass")
                        || (auxiliary.is_some()
                            && feature(analysis, "VerbForm=Part")
                            && feature(analysis, "Tense=Past")))
            }) {
                add_diagnostic(
                    result,
                    "active-voice",
                    auxiliary.unwrap_or(word),
                    word,
                    "Use the active voice.",
                    None,
                );
                auxiliary = None;
            } else if word.every_analysis(|analysis| {
                profile.passive_auxiliaries.contains(&analysis.lemma)
                    && matches!(analysis.part_of_speech.as_str(), "AUX" | "VERB")
            }) {
                auxiliary = Some(word);
            } else if !word.every_analysis(|analysis| {
                matches!(analysis.part_of_speech.as_str(), "ADV" | "PART")
            }) {
                auxiliary = None;
            }
        }
        base_verb_position |=
            first_command.is_some() && word.gap.strip_prefix([',', ';']).is_some_and(whitespace);
        if rules.one_instruction_per_sentence
            && word.every_analysis(|analysis| {
                analysis.part_of_speech == "VERB"
                    && (feature(analysis, "Mood=Imp")
                        || (rules.base_verb_instructions
                            && base_verb_position
                            && feature(analysis, "VerbForm=Inf")))
            })
        {
            first_command.get_or_insert(index);
            last_command = Some(index);
            base_verb_position = false;
        } else if first_command.is_some() && profile.instruction_connectors.contains(&word.surface)
        {
            base_verb_position = true;
        } else if !word.every_analysis(|analysis| {
            analysis.part_of_speech == "ADV"
                || (analysis.part_of_speech == "AUX" && analysis.lemma == "do")
                || (analysis.part_of_speech == "PART" && feature(analysis, "Polarity=Neg"))
        }) {
            base_verb_position = false;
        }
    }
    if let (Some(first), Some(last)) = (first_command, last_command)
        && first != last
    {
        add_diagnostic(
            result,
            "one-instruction",
            &words[first],
            &words[last],
            "Write each instruction in its own sentence.",
            None,
        );
    }
}

/// Checks writing rules and vocabulary using the profile's morphology readings.
pub fn check_controlled_language(
    source: &str,
    profile: &ControlledLanguageProfile,
) -> Result<Vec<ControlledLanguageDiagnostic>, ControlledLanguageError> {
    check_controlled_language_with_morphology(source, profile, |words| {
        vec![Vec::new(); words.len()]
    })
}

/// Checks text with caller-supplied readings, one list per input word.
/// An empty list delegates that word to the profile.
pub fn check_controlled_language_with_morphology(
    source: &str,
    profile: &ControlledLanguageProfile,
    mut analyze_sentence: impl FnMut(
        &[ControlledLanguageWord<'_>],
    ) -> Vec<Vec<ControlledLanguageAnalysis>>,
) -> Result<Vec<ControlledLanguageDiagnostic>, ControlledLanguageError> {
    let compiled = compile_profile(profile)?;
    let tree = parse_natural_language_cst(source, compiled.language);
    if tree.is_error || tree.has_error {
        return Err(error(
            "The natural language parser could not analyze the complete text",
        ));
    }
    let mut result = Vec::new();
    for sentence in tree.children {
        let words = sentence_words(source, &sentence);
        if words.is_empty() {
            continue;
        }
        let analyses = analyze_sentence(&words);
        if analyses.len() != words.len() {
            return Err(error("Expected one morphology list per sentence word"));
        }
        let mut analyzed = Vec::with_capacity(words.len());
        let mut end = sentence.start;
        for (word, mut analyses) in words.into_iter().zip(analyses) {
            let surface = normalize(word.text);
            if analyses.is_empty() {
                if let Some(profile_analyses) = compiled.forms.get(&surface) {
                    analyses.clone_from(profile_analyses);
                } else if let Some(profile_analyses) = compiled.approved.get(&surface) {
                    analyses.clone_from(profile_analyses);
                    for analysis in &mut analyses {
                        analysis.meaning = None;
                    }
                }
            } else {
                for analysis in &mut analyses {
                    validate_analysis(analysis)?;
                }
            }
            analyzed.push(AnalyzedWord {
                word,
                surface,
                analyses,
                gap: &source[end..word.start],
            });
            end = word.end;
        }
        check_sentence(&mut result, &analyzed, &compiled);
    }
    result.sort_by_key(|finding| (finding.start, finding.end, finding.rule_id));
    Ok(result)
}
