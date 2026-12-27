use super::issue_195_observations as observations;
use meta_language::{LinkNetwork, resolve_concept_syntax};

const EXAMPLE: &str = concat!(
    include_str!("../../src/data/concept-syntax.lino"),
    include_str!("../../../parity/fixtures/concept-syntax.lino")
);

fn record(group: &str, test_name: &str) {
    observations::record_in_native_test_artifacts(&observations::Observation {
        requirement_id: &format!("I195-CONCEPT-SYNTAX-{}", group.to_uppercase()),
        suffix: "behavior",
        fixture_id: &format!("concept-syntax:{group}"),
        fixture_file: "parity/fixtures/concept-syntax.lino",
        assertions: &[group],
        test_name,
    });
}

#[test]
fn propagate_subject_spelling() {
    let edited = EXAMPLE.replace("English Hawaii", "English \"Hawaiʻi Island\"");
    let syntax = resolve_concept_syntax(&edited).unwrap();
    let mut network = LinkNetwork::new();
    for (name, entries) in syntax {
        for (alias, text) in entries {
            network.insert_concept_expression(&name, &alias, &text);
        }
    }
    for alias in ["English", "en"] {
        let text = |name| network.reconstruct_concept(name, alias);
        assert_eq!(text("Q782"), Some("Hawaiʻi Island"));
        assert_eq!(text("statehood"), Some("Hawaiʻi Island is a state."));
        assert_eq!(text("report"), Some("News: Hawaiʻi Island is a state."));
        assert_eq!(text("unrelated"), Some("Hello."));
        assert_eq!(text("echo"), Some("Hello Hello"));
    }
    for alias in ["Russian", "ru"] {
        let text = |name| network.reconstruct_concept(name, alias);
        assert_eq!(text("Q782"), Some("Гавайи"));
        assert_eq!(text("statehood"), Some("Гавайи это штат."));
        assert_eq!(text("report"), Some("Новости: Гавайи это штат."));
        assert_eq!(text("unrelated"), Some("Привет."));
        assert_eq!(text("echo"), Some("Привет Привет"));
    }
    let edited = EXAMPLE
        .replace("English \" is a \"", "English \" became a \"")
        .replace("English state", "English \"US state\"")
        .replace("literal \".\"", "literal \"?\"");
    let question = resolve_concept_syntax(&edited).unwrap();
    let report: Vec<_> = question["report"]
        .iter()
        .map(|(alias, text)| (alias.as_str(), text.as_str()))
        .collect();
    assert_eq!(
        report,
        [
            ("English", "News: Hawaii became a US state?"),
            ("en", "News: Hawaii became a US state?"),
            ("Russian", "Новости: Гавайи это штат?"),
            ("ru", "Новости: Гавайи это штат?"),
        ]
    );
    assert_eq!(question["unrelated"][1].1, "Hello?");
    assert_eq!(question["echo"][1].1, "Hello Hello");
    record("propagation", "propagate_subject_spelling");
}

#[test]
fn preserve_worked_example_mappings() {
    let syntax = resolve_concept_syntax(EXAMPLE).unwrap();
    let mut network = LinkNetwork::new();
    let _ = network.seed_common_concept_ontology();
    for (name, english, russian) in [
        ("statehood", "Hawaii is a state.", "Гавайи это штат."),
        ("Q782", "Hawaii", "Гавайи"),
        ("Q35657", "state", "штат"),
    ] {
        let expected = [
            ("English", english),
            ("en", english),
            ("Russian", russian),
            ("ru", russian),
        ];
        let actual: Vec<_> = syntax[name]
            .iter()
            .map(|(alias, text)| (alias.as_str(), text.as_str()))
            .collect();
        assert_eq!(actual, expected);
        for (alias, text) in expected {
            assert_eq!(network.reconstruct_concept(name, alias), Some(text));
        }
    }
    record("compatibility", "preserve_worked_example_mappings");
}

#[test]
fn report_reference_paths() {
    for (target, reason) in [("absent", "unknown reference"), ("report", "cycle")] {
        let invalid = EXAMPLE.replace(
            "introduction:\n  English \"News: \"\n  Russian \"Новости: \"",
            &format!("introduction:\n  sequence greeting {target}"),
        );
        assert_eq!(
            resolve_concept_syntax(&invalid).unwrap_err(),
            format!("concept syntax: {reason} at report[0] -> introduction[1] -> {target}")
        );
    }
    record("references", "report_reference_paths");
}

#[test]
fn reject_invalid_syntax_graphs() {
    for invalid in [
        format!("{EXAMPLE}Q782:\n  literal duplicate\n"),
        EXAMPLE.replace("Russian ru", "Russian en"),
        EXAMPLE.replace("  Russian Гавайи\n", ""),
        EXAMPLE.replace("English Hawaii", "English Hawaii extra"),
        EXAMPLE.replace("literal \".\"", "literal \".\" \".\""),
        EXAMPLE.replace("Russian Гавайи", "English Гавайи"),
        format!("{EXAMPLE}unused:\n  sequence unknown\n"),
    ] {
        assert!(resolve_concept_syntax(&invalid).is_err());
    }
    record("validation", "reject_invalid_syntax_graphs");
}
