use super::{issue_195_observations as observations, project_data};
use meta_language::{LinkNetwork, LinkType, ParseConfiguration};
use std::collections::BTreeMap;

#[test]
fn natural_language_values() {
    const PREFIX: &str = "📌 Ж\n";
    let fixture: BTreeMap<String, Vec<[String; 3]>> = project_data::read_project_data(
        include_str!("../../../parity/fixtures/natural-language-values.lino"),
    )
    .unwrap();
    for (group, cases) in fixture {
        for [language, phrase, term] in cases {
            let network = LinkNetwork::parse(
                &format!("{PREFIX}{phrase}!"),
                &language,
                ParseConfiguration::default(),
            );
            assert!(
                network.links().any(|link| {
                    let metadata = link.metadata();
                    metadata.link_type() == Some(LinkType::Semantic)
                        && metadata.language() == Some(language.as_str())
                        && metadata.term() == Some(term.as_str())
                        && metadata.span().is_some_and(|span| {
                            span.byte_range().start() == PREFIX.len()
                                && span.byte_range().end() == PREFIX.len() + phrase.len()
                        })
                }),
                "{phrase} {term}"
            );
        }
        observations::record_in_native_test_artifacts(&observations::Observation {
            requirement_id: &format!("I195-VALUES-{}", group.to_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("values:{group}"),
            fixture_file: "parity/fixtures/natural-language-values.lino",
            assertions: &[&group],
            test_name: "natural_language_values",
        });
    }
}

#[test]
fn reject_invalid_calendar_days_and_incompatible_currency_bounds() {
    for phrase in [
        "constructor __proto__",
        "2023-02-29",
        "31.04.2024",
        "$5–7 EUR",
        "5 ZZZ",
    ] {
        let network = LinkNetwork::parse(phrase, "English", ParseConfiguration::default());
        assert!(
            !network
                .links()
                .any(|link| link.metadata().term().is_some_and(|term| term
                    .starts_with("value:date")
                    || term.starts_with("value:money"))),
            "{phrase}"
        );
    }
}

#[test]
fn preserve_decimal_and_calendar_readings_and_implicit_scale_coefficients() {
    for (language, phrase, term) in [
        ("English", "1.2345", "value:number 1.2345"),
        ("English", "1.2345", r#"value:date "2345-01""#),
        (
            "English",
            "$1.2345",
            r#"value:money {"min":1.2345,"max":1.2345,"currency":"USD"}"#,
        ),
        (
            "English",
            "1.2345 years",
            r#"value:duration {"months":14.814}"#,
        ),
        (
            "Russian",
            "тысяча рублей",
            r#"value:money {"min":1000,"max":1000,"currency":"RUB"}"#,
        ),
        (
            "Russian",
            "миллион рублей",
            r#"value:money {"min":1000000,"max":1000000,"currency":"RUB"}"#,
        ),
        ("Russian", "тысяче", "value:number 1000"),
        ("Russian", "миллион тысяча пять", "value:number 1001005"),
        ("English", "zero thousand", "value:number 0"),
        ("English", "0 million", "value:number 0"),
    ] {
        let network = LinkNetwork::parse(phrase, language, ParseConfiguration::default());
        assert!(
            network.links().any(|link| {
                let metadata = link.metadata();
                metadata.link_type() == Some(LinkType::Semantic)
                    && metadata.term() == Some(term)
                    && metadata.span().is_some_and(|span| {
                        span.byte_range().start() == 0 && span.byte_range().end() == phrase.len()
                    })
            }),
            "{phrase} {term}"
        );
    }
    for phrase in ["k", "к", "тыс.", "млн."] {
        let network = LinkNetwork::parse(phrase, "Russian", ParseConfiguration::default());
        assert!(
            !network.links().any(|link| link
                .metadata()
                .term()
                .is_some_and(|term| term.starts_with("value:"))),
            "{phrase}"
        );
    }
}
