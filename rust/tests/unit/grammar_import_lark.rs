use meta_language::grammar::{FeatureExpr, FeatureForm, FieldValue};
use meta_language::{
    CharClassItem, FeatureParseOptions, FromLinks, Grammar, GrammarExpr, GrammarFormat,
    GrammarImportError, GrammarRoundTrip, GrammarRoundTripStatus, LinksDecoder, LinksEncoder,
    RuleKind, ToLinks, check_grammar_round_trip, compile_feature_grammar, emit_lark, import_lark,
};
use serde::Deserialize;

use crate::issue_195_observations::{Observation, record};

const FIXTURE_FILE: &str = "parity/fixtures/lark-regular-expression-terminals.lino";

#[derive(Deserialize)]
struct RegularExpressionFixtures {
    matching: Vec<MatchingFixture>,
    flags: Vec<MatchingFixture>,
    errors: Vec<ErrorFixture>,
}

#[derive(Deserialize)]
struct MatchingFixture {
    grammar: String,
    accept: Vec<String>,
    reject: Vec<String>,
}

#[derive(Deserialize)]
struct ErrorFixture {
    grammar: String,
    byte: usize,
    message: String,
}

#[test]
fn lark_regular_expression_terminals_match_and_survive_round_trips() {
    let fixtures: RegularExpressionFixtures = crate::project_data::read_project_data(include_str!(
        "../../../parity/fixtures/lark-regular-expression-terminals.lino"
    ))
    .expect("Lark regex fixtures");
    for (group, cases) in [("matching", fixtures.matching), ("flags", fixtures.flags)] {
        for case in cases {
            let imported = import_lark(&case.grammar).expect(&case.grammar);
            let mut encoder = LinksEncoder::new();
            let root = imported.to_links(&mut encoder);
            let network = encoder.into_network();
            let mut decoder = LinksDecoder::new(&network);
            let restored = Grammar::from_links(&mut decoder, root).expect("grammar decodes");
            assert_eq!(restored, imported, "{}", case.grammar);
            let (source, _) = emit_lark(&restored).expect("grammar emits");
            let reimported = import_lark(&source).expect(&source);
            assert_eq!(emit_lark(&reimported).expect("grammar re-emits").0, source);
            for candidate in [imported, restored, reimported] {
                let options = FeatureParseOptions::default();
                let parser = compile_feature_grammar(&candidate, None, options.clone())
                    .expect("grammar compiles for the native executor");
                for (expected, inputs) in [(true, &case.accept), (false, &case.reject)] {
                    for input in inputs {
                        let outcome = parser
                            .parse_tree(input.as_bytes(), &options)
                            .expect("grammar executes");
                        assert_eq!(outcome.ok, expected, "{}: {input:?}", case.grammar);
                    }
                }
            }
        }
        record(&Observation {
            requirement_id: &format!("I195-LARK-REGEX-{}", group.to_ascii_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("lark-regular-expression-terminals:{group}"),
            fixture_file: FIXTURE_FILE,
            assertions: &[
                "regexMatchesExpectedInputs",
                "regexBehaviorSurvivesRoundTrip",
            ],
            test_name: "lark_regular_expression_terminals_match_and_survive_round_trips",
        });
    }
}

#[test]
fn lark_regular_expression_survives_a_mutated_round_trip() {
    let accepted = ["123".to_owned()];
    let rejected = ["\\d+".to_owned()];
    let round_trip =
        GrammarRoundTrip::new(&import_lark, &emit_lark).with_samples(&accepted, &rejected);
    let report = check_grammar_round_trip(r"start: /\d+/", &round_trip).expect("round trip runs");
    assert_eq!(
        report.status,
        GrammarRoundTripStatus::Preserved,
        "{:?}",
        report.failures
    );
}

#[test]
fn lark_refuses_unsupported_regular_expression_syntax_at_its_byte_offset() {
    let fixtures: RegularExpressionFixtures = crate::project_data::read_project_data(include_str!(
        "../../../parity/fixtures/lark-regular-expression-terminals.lino"
    ))
    .expect("Lark regex fixtures");
    for case in fixtures.errors {
        let error = import_lark(&case.grammar).expect_err(&case.grammar);
        assert!(
            matches!(error, GrammarImportError::Parse { format: GrammarFormat::Lark, ref message }
            if message.contains(&case.message) && message.ends_with(&format!("at byte {}", case.byte))),
            "{error:?} for {}",
            case.grammar
        );
    }
    record(&Observation {
        requirement_id: "I195-LARK-REGEX-ERRORS",
        suffix: "behavior",
        fixture_id: "lark-regular-expression-terminals:errors",
        fixture_file: FIXTURE_FILE,
        assertions: &["regexImportErrorHasLocation"],
        test_name: "lark_refuses_unsupported_regular_expression_syntax_at_its_byte_offset",
    });
}

#[test]
fn imports_covering_lark_fixture() {
    let grammar =
        import_lark(include_str!("../fixtures/grammar/lark/covering.lark")).expect("imports");

    assert_eq!(grammar.source_format(), Some(GrammarFormat::Lark));
    assert_eq!(
        grammar.start_rule().map(|rule| rule.name.as_str()),
        Some("start")
    );
    assert_eq!(
        grammar.rule_names(),
        vec![
            "start", "item", "trailer", "WORD", "NUMBER", "WS", "_ignore"
        ]
    );
    assert_eq!(
        grammar.rule("start").expect("start").kind(),
        RuleKind::Normal
    );
    assert_eq!(grammar.rule("item").expect("item").kind(), RuleKind::Silent);
    assert_eq!(grammar.rule("item").expect("item").doc(), Some("inline"));
    assert_eq!(grammar.rule("WORD").expect("WORD").kind(), RuleKind::Token);
    assert_eq!(
        grammar.rule("_ignore").expect("_ignore").doc(),
        Some("%ignore")
    );

    assert_eq!(
        grammar.rule("start").expect("start").expr(),
        &GrammarExpr::Sequence(vec![
            GrammarExpr::NonTerminal("item".to_string()),
            GrammarExpr::ZeroOrMore(Box::new(GrammarExpr::Sequence(vec![
                GrammarExpr::Terminal(",".to_string()),
                GrammarExpr::NonTerminal("item".to_string()),
            ]))),
            GrammarExpr::Optional(Box::new(GrammarExpr::NonTerminal("trailer".to_string()))),
        ])
    );
    assert_eq!(
        grammar.rule("item").expect("item").expr(),
        &GrammarExpr::Choice {
            ordered: false,
            alternatives: vec![
                GrammarExpr::NonTerminal("WORD".to_string()),
                GrammarExpr::Repeat {
                    expr: Box::new(GrammarExpr::NonTerminal("NUMBER".to_string())),
                    min: 2,
                    max: Some(2),
                },
            ],
        }
    );
    assert_eq!(
        grammar.rule("WORD").expect("WORD").expr(),
        &GrammarExpr::CharClass {
            negated: false,
            items: vec![CharClassItem::Range('A', 'Z')],
        }
    );
    assert_eq!(
        grammar.rule("trailer").expect("trailer").expr(),
        &GrammarExpr::feature(FeatureExpr::Form(FeatureForm::new(
            "token",
            vec![FieldValue::Expression(GrammarExpr::capture(
                "Lark regular expression /[a-z]+/",
                GrammarExpr::OneOrMore(Box::new(GrammarExpr::CharClass {
                    negated: false,
                    items: vec![CharClassItem::Range('a', 'z')],
                })),
            ))],
        )))
    );
    assert!(grammar.undefined_nonterminals().is_empty());
}

#[test]
fn prefers_conventional_start_rule_over_first_lark_rule() {
    let grammar = import_lark(
        r#"
other: "x"
start: other
"#,
    )
    .expect("imports");

    assert_eq!(
        grammar.start_rule().map(|rule| rule.name.as_str()),
        Some("start")
    );
}

#[test]
fn malformed_lark_reports_parse_error() {
    let error = import_lark("start: [unterminated").expect_err("parse error");

    assert!(matches!(
        error,
        GrammarImportError::Parse {
            format: GrammarFormat::Lark,
            ..
        }
    ));
}

#[test]
fn unresolved_lark_import_reports_unsupported_error() {
    let error = import_lark("%import common.WS").expect_err("unsupported import");

    assert!(matches!(
        error,
        GrammarImportError::Unsupported {
            format: GrammarFormat::Lark,
            construct
        } if construct == "%import"
    ));
}
