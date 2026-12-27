use std::io::Read;
use std::path::Path;

use flate2::read::GzDecoder;
use meta_language::{
    LinkNetwork, MorphologyReading, ParseConfiguration, agree_with_number, analyze_morphology,
    inflect,
};
use serde::Deserialize;

use super::issue_195_observations::{Observation, record_in_native_test_artifacts};

const FIXTURE_FILE: &str = "parity/fixtures/natural-language-morphology.lino";
const FIXTURE: &str = include_str!("../../../parity/fixtures/natural-language-morphology.lino");

type VocabularyCase = (String, String, String, String, Option<String>);
type PredictionCase = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);
type InflectionCase = (String, String, Vec<(String, String)>, Option<String>);

#[derive(Deserialize)]
struct Fixture {
    documents: Vec<Document>,
    vocabulary: Vec<VocabularyCase>,
    alternatives: Vec<Reading>,
    predictions: Vec<PredictionCase>,
    inflections: Vec<InflectionCase>,
    quantities: Vec<(String, String, f64, String)>,
}

#[derive(Deserialize)]
struct Document {
    language: String,
    source: String,
    forms: Vec<(String, Option<String>)>,
}

#[derive(Deserialize)]
struct Reading {
    lemma: String,
    upos: String,
    features: Vec<String>,
    score: u32,
    source: String,
}

fn fixture() -> Fixture {
    super::project_data::read_project_data(FIXTURE).unwrap()
}

fn observe(section: &str, assertion: &str, test_name: &str) {
    record_in_native_test_artifacts(&Observation {
        requirement_id: &format!("I195-MORPHOLOGY-{}", section.to_ascii_uppercase()),
        suffix: "behavior",
        fixture_id: &format!("natural-language-morphology:{section}"),
        fixture_file: FIXTURE_FILE,
        assertions: &[assertion],
        test_name,
    });
}

fn reading_terms(reading: &MorphologyReading) -> Vec<String> {
    let mut terms = vec![
        format!("lemma:{}", reading.lemma),
        format!("upos:{}", reading.upos),
    ];
    if reading.features.is_empty() {
        terms.push("ufeat:_".to_owned());
    }
    terms.extend(
        reading
            .features
            .iter()
            .map(|feature| format!("ufeat:{feature}")),
    );
    terms.push(format!("morphology-score:{}", reading.score));
    terms.push(format!("morphology-source:{}", reading.source));
    terms
}

#[test]
fn words_carry_located_morphology_links() {
    for document in fixture().documents {
        let network = LinkNetwork::parse(
            &document.source,
            &document.language,
            ParseConfiguration::default(),
        );
        assert_eq!(network.reconstruct_text(), document.source);
        assert!(network.verify_full_match(None).is_clean());
        let forms: Vec<_> = network
            .links()
            .filter_map(|link| Some((link.metadata().term()?.strip_prefix("form:")?, link)))
            .collect();
        assert_eq!(forms.len(), document.forms.len());
        for ((term, form), (surface, lemma)) in forms.into_iter().zip(document.forms) {
            assert_eq!(term, surface);
            let range = form.metadata().span().unwrap().byte_range();
            assert_eq!(&document.source[range.start()..range.end()], surface);
            let actual: Vec<Vec<_>> = form
                .references()
                .iter()
                .map(|&id| network.link(id).unwrap())
                .filter(|link| link.metadata().term() == Some("morphology reading"))
                .map(|reading| {
                    reading
                        .references()
                        .iter()
                        .map(|&id| {
                            let metadata = network.link(id).unwrap().metadata();
                            assert_eq!(metadata.span().unwrap().byte_range(), range);
                            metadata.term().unwrap()
                        })
                        .collect()
                })
                .collect();
            let Some(lemma) = lemma else {
                assert_eq!(actual, [] as [Vec<&str>; 0]);
                continue;
            };
            let expected = analyze_morphology(&surface, &document.language);
            assert!(
                expected.iter().any(|reading| reading.lemma == lemma),
                "{surface}"
            );
            assert_eq!(
                actual,
                expected.iter().map(reading_terms).collect::<Vec<_>>()
            );
        }
    }
    observe(
        "links",
        "wordsCarryLocatedMorphologyLinks",
        "words_carry_located_morphology_links",
    );
}

#[test]
fn catalog_words_have_dictionary_readings() {
    for (language, surface, lemma, upos, feature) in fixture().vocabulary {
        assert!(
            analyze_morphology(&surface, &language)
                .iter()
                .any(|reading| reading.lemma == lemma
                    && reading.upos == upos
                    && reading.source == "dictionary"
                    && feature
                        .as_ref()
                        .map_or(reading.features.is_empty(), |feature| {
                            reading.features.contains(feature)
                        })),
            "{language}"
        );
    }
    observe(
        "vocabulary",
        "catalogWordsHaveDictionaryReadings",
        "catalog_words_have_dictionary_readings",
    );
}

#[test]
fn ambiguous_analyses_remain_scored_and_separate() {
    let expected = fixture().alternatives;
    let mut readings = analyze_morphology("сервисы", "Russian");
    assert!(readings[0].features.pop().is_some());
    let readings = analyze_morphology("сервисы", "ru");
    assert_eq!(readings.len(), expected.len());
    for (reading, expected) in readings.into_iter().zip(expected) {
        assert_eq!(reading.lemma, expected.lemma);
        assert_eq!(reading.upos, expected.upos);
        assert_eq!(reading.features, expected.features);
        assert_eq!(reading.score, expected.score);
        assert_eq!(reading.source, expected.source);
    }
    observe(
        "alternatives",
        "ambiguousAnalysesRemainScoredAndSeparate",
        "ambiguous_analyses_remain_scored_and_separate",
    );
}

#[test]
fn unknown_vocabulary_uses_productive_suffix_evidence() {
    for (surface, lemma, upos, feature, evidence) in fixture().predictions {
        let readings = analyze_morphology(&surface, "ru");
        let Some(upos) = upos else {
            assert_eq!(readings, [] as [MorphologyReading; 0]);
            continue;
        };
        let evidence = evidence.unwrap();
        assert!(
            readings.iter().any(|reading| reading.lemma == lemma
                && reading.upos == upos
                && reading.source == evidence
                && feature
                    .as_ref()
                    .is_none_or(|feature| reading.features.contains(feature))),
            "{surface}"
        );
        assert!(
            readings
                .iter()
                .all(|reading| (reading.score == 0) == (evidence == "unknown"))
        );
    }
    assert_eq!(
        analyze_morphology("два слова", "ru"),
        [] as [MorphologyReading; 0]
    );
    assert_eq!(
        analyze_morphology("слово\n", "ru"),
        [] as [MorphologyReading; 0]
    );
    observe(
        "suffix",
        "unknownVocabularyUsesProductiveSuffixEvidence",
        "unknown_vocabulary_uses_productive_suffix_evidence",
    );
}

#[test]
fn inflection_uses_requested_features() {
    for (language, lemma, features, expected) in fixture().inflections {
        let features: Vec<_> = features
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        assert_eq!(inflect(&lemma, &features, &language), expected, "{lemma}");
    }
    assert_eq!(
        inflect("сервис", &[("Case", "Ins"), ("Number", "Plur")], "ru").as_deref(),
        Some("сервисами")
    );
    assert_eq!(inflect("два слова", &[("Number", "Plur")], "ru"), None);
    observe(
        "inflection",
        "inflectionUsesRequestedFeatures",
        "inflection_uses_requested_features",
    );
}

#[test]
fn number_agreement_matches_cardinal_quantity() {
    for (language, lemma, number, expected) in fixture().quantities {
        assert_eq!(
            agree_with_number(&lemma, number, &language).as_deref(),
            Some(expected.as_str()),
            "{number} {lemma}"
        );
    }
    for number in [f64::NAN, f64::INFINITY, -9_007_199_254_740_992.0] {
        assert_eq!(agree_with_number("год", number, "ru"), None);
    }
    observe(
        "agreement",
        "numberAgreementMatchesCardinalQuantity",
        "number_agreement_matches_cardinal_quantity",
    );
}

#[test]
fn packages_carry_identical_attributed_morphology() {
    let rust = Path::new(env!("CARGO_MANIFEST_DIR"));
    let data = "src/data/natural-language-morphology";
    for (language, ..) in fixture().vocabulary {
        for label in [&language, &format!("{language}-suffixes")] {
            let path = Path::new(data).join(format!("{label}.lino.gz"));
            let javascript = std::fs::read(rust.join("../js").join(&path)).unwrap();
            let native = std::fs::read(rust.join(&path)).unwrap();
            assert_eq!(javascript, native, "{label}");
            let mut links = String::new();
            GzDecoder::new(&native[..])
                .read_to_string(&mut links)
                .unwrap();
            assert!(links.contains("contributors, CC BY"));
            if language == "ru" {
                assert!(links.contains("meta-ontology contributors, Unlicense"));
            }
        }
    }
    assert!(analyze_morphology("маму", "ru").iter().any(|reading| {
        reading.lemma == "мама"
            && reading.upos == "NOUN"
            && reading.features.iter().any(|feature| feature == "Case=Acc")
    }));
    observe(
        "data",
        "packagesCarryIdenticalAttributedMorphology",
        "packages_carry_identical_attributed_morphology",
    );
}
