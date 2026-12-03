use std::collections::BTreeMap;

use meta_language::{
    ControlledLanguageAnalysis, ControlledLanguageProfile, check_controlled_language,
    check_controlled_language_with_morphology, load_controlled_language_profile,
    parse_controlled_language_profile, structured_data_to_lino,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::issue_195_observations::{Observation, record};

const FIXTURE_FILE: &str = "parity/fixtures/controlled-language.lino";
const FIXTURE: &str = include_str!("../../../parity/fixtures/controlled-language.lino");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    custom_profile: Value,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    section: String,
    language: String,
    source: String,
    rules: Option<BTreeMap<String, Value>>,
    analyses: Option<BTreeMap<String, Vec<ControlledLanguageAnalysis>>>,
    expected: Value,
}

fn profile(value: &Value) -> ControlledLanguageProfile {
    parse_controlled_language_profile(&structured_data_to_lino(value).unwrap()).unwrap()
}

fn observe(section: &str, assertion: &str, test_name: &str) {
    record(&Observation {
        requirement_id: &format!("I195-CONTROLLED-LANGUAGE-{}", section.to_ascii_uppercase()),
        suffix: "behavior",
        fixture_id: &format!("controlled-language:{section}"),
        fixture_file: FIXTURE_FILE,
        assertions: &[assertion],
        test_name,
    });
}

#[test]
fn controlled_language_profiles_load_from_both_packages() {
    for (alias, language, javascript, rust) in [
        (
            "en",
            "English",
            include_str!("../../../js/src/data/controlled-language-english.lino"),
            include_str!("../../src/data/controlled-language-english.lino"),
        ),
        (
            "ru",
            "Russian",
            include_str!("../../../js/src/data/controlled-language-russian.lino"),
            include_str!("../../src/data/controlled-language-russian.lino"),
        ),
    ] {
        assert_eq!(javascript, rust);
        let mut bundled = load_controlled_language_profile(alias).unwrap();
        assert_eq!(bundled.language, language);
        assert_eq!(bundled, parse_controlled_language_profile(rust).unwrap());
        bundled.rules.maximum_sentence_words = 1;
        assert_eq!(
            load_controlled_language_profile(alias)
                .unwrap()
                .rules
                .maximum_sentence_words,
            20
        );
        assert_ne!(bundled, load_controlled_language_profile(alias).unwrap());
    }
    let fixture: Fixture = super::project_data::read_project_data(FIXTURE).unwrap();
    let custom = profile(&fixture.custom_profile);
    let links = structured_data_to_lino(&serde_json::to_value(&custom).unwrap()).unwrap();
    assert_eq!(parse_controlled_language_profile(&links).unwrap(), custom);
    assert!(load_controlled_language_profile("French").is_err());
    for maximum in [json!(0), json!(-1), json!(1.5), json!(1_u64 << 53)] {
        let mut invalid = fixture.custom_profile.clone();
        invalid["rules"]["maximumSentenceWords"] = maximum;
        assert!(
            parse_controlled_language_profile(&structured_data_to_lino(&invalid).unwrap()).is_err()
        );
    }
    assert!(parse_controlled_language_profile("unrecognized format").is_err());
    let bundled = load_controlled_language_profile("en").unwrap();
    assert!(check_controlled_language("\0", &bundled).is_err());
    assert!(
        check_controlled_language_with_morphology("Open it.", &bundled, |_| Vec::new()).is_err()
    );
    let invalid = ControlledLanguageAnalysis {
        lemma: "open".to_owned(),
        part_of_speech: "invalid".to_owned(),
        meaning: None,
        features: Vec::new(),
    };
    assert!(
        check_controlled_language_with_morphology("Open it.", &bundled, |_| {
            vec![vec![invalid.clone()], Vec::new()]
        })
        .is_err()
    );
    observe(
        "profile",
        "controlledLanguageProfile",
        "controlled_language_profiles_load_from_both_packages",
    );
}

#[test]
fn controlled_language_rules_match_the_shared_fixture() {
    let fixture: Fixture = super::project_data::read_project_data(FIXTURE).unwrap();
    for (section, assertion) in [
        ("vocabulary", "controlledLanguageVocabulary"),
        ("sentence", "controlledLanguageSentence"),
        ("voice", "controlledLanguageVoice"),
        ("instruction", "controlledLanguageInstruction"),
        ("noun", "controlledLanguageNoun"),
        ("diagnostics", "controlledLanguageDiagnostics"),
    ] {
        assert!(fixture.cases.iter().any(|case| case.section == section));
        for case in fixture.cases.iter().filter(|case| case.section == section) {
            let mut configured = if case.language == "custom" {
                profile(&fixture.custom_profile)
            } else {
                load_controlled_language_profile(&case.language).unwrap()
            };
            if let Some(overrides) = &case.rules {
                let mut rules = serde_json::to_value(&configured.rules).unwrap();
                for (key, value) in overrides {
                    rules[key] = value.clone();
                }
                configured.rules = serde_json::from_value(rules).unwrap();
            }
            let check = || {
                case.analyses
                    .as_ref()
                    .map_or_else(
                        || check_controlled_language(&case.source, &configured),
                        |analyses| {
                            check_controlled_language_with_morphology(
                                &case.source,
                                &configured,
                                |words| {
                                    words
                                        .iter()
                                        .map(|word| {
                                            assert_eq!(
                                                &case.source[word.start..word.end],
                                                word.text
                                            );
                                            analyses.get(word.text).cloned().unwrap_or_default()
                                        })
                                        .collect()
                                },
                            )
                        },
                    )
                    .unwrap()
            };
            let result = check();
            let actual: Vec<Value> = result
                .iter()
                .map(|finding| {
                    json!({
                        "ruleId": finding.rule_id, "start": finding.start, "end": finding.end,
                        "text": &case.source[finding.start..finding.end],
                        "message": finding.message, "replacement": finding.replacement,
                    })
                })
                .collect();
            assert_eq!(json!(actual), case.expected, "{}", case.source);
            if section == "diagnostics" {
                assert_eq!(result, check());
            }
        }
        observe(
            section,
            assertion,
            "controlled_language_rules_match_the_shared_fixture",
        );
    }
}
