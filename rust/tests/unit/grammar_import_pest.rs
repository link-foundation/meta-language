use meta_language::{
    FeatureParseOptions, FromLinks, Grammar, GrammarExpr, GrammarFormat, GrammarImportError,
    GrammarParser, LinksDecoder, LinksEncoder, RuleKind, ToLinks, compile_feature_grammar,
    emit_pest, import_pest,
};
use serde::Deserialize;

use crate::issue_195_observations::{Observation, record_in_native_test_artifacts};

#[test]
fn imports_arithmetic_pest_fixture() {
    let text = include_str!("../fixtures/grammar/peg/arithmetic.pest");
    let grammar = import_pest(text).expect("arithmetic pest imports");

    assert_eq!(grammar.source_format(), Some(GrammarFormat::Peg));
    assert_eq!(
        grammar.start_rule().map(|rule| rule.name.as_str()),
        Some("expr")
    );
    assert_eq!(
        grammar.rule_names(),
        vec!["expr", "term", "factor", "number", "WHITESPACE"]
    );
    assert_eq!(
        grammar.rule("number").expect("number rule").kind(),
        RuleKind::Atomic
    );
    assert_eq!(
        grammar.rule("WHITESPACE").expect("whitespace rule").kind(),
        RuleKind::Silent
    );

    let expr = grammar.rule("expr").expect("expr rule").expr();
    assert_eq!(
        expr,
        &GrammarExpr::Sequence(vec![
            GrammarExpr::NonTerminal("term".to_string()),
            GrammarExpr::ZeroOrMore(Box::new(GrammarExpr::Sequence(vec![
                GrammarExpr::Choice {
                    ordered: true,
                    alternatives: vec![
                        GrammarExpr::Terminal("+".to_string()),
                        GrammarExpr::Terminal("-".to_string()),
                    ],
                },
                GrammarExpr::NonTerminal("term".to_string()),
            ]))),
        ])
    );
}

#[test]
fn imports_json_pest_fixture() {
    let text = include_str!("../fixtures/grammar/peg/json.pest");
    let grammar = import_pest(text).expect("json pest imports");

    assert_eq!(grammar.source_format(), Some(GrammarFormat::Peg));
    assert_eq!(
        grammar.start_rule().map(|rule| rule.name.as_str()),
        Some("json")
    );
    assert_eq!(
        grammar.rule("string").expect("string rule").kind(),
        RuleKind::Atomic
    );
    assert_eq!(
        grammar.rule("value").expect("value rule").kind(),
        RuleKind::Silent
    );
    assert_eq!(
        grammar.rule("digit").expect("digit rule").kind(),
        RuleKind::Silent
    );

    assert_eq!(
        grammar.rule("json").expect("json rule").expr(),
        &GrammarExpr::Sequence(vec![
            GrammarExpr::NonTerminal("SOI".to_string()),
            GrammarExpr::NonTerminal("value".to_string()),
            GrammarExpr::NonTerminal("EOI".to_string()),
        ])
    );
    assert_eq!(
        grammar.rule("digit").expect("digit rule").expr(),
        &GrammarExpr::CharRange('0', '9')
    );
    assert_eq!(
        grammar.rule("boolean").expect("boolean rule").expr(),
        &GrammarExpr::Choice {
            ordered: true,
            alternatives: vec![
                GrammarExpr::TerminalInsensitive("true".to_string()),
                GrammarExpr::TerminalInsensitive("false".to_string()),
            ],
        }
    );
    assert_eq!(
        grammar.rule("any_value").expect("any_value rule").expr(),
        &GrammarExpr::AnyChar
    );
}

#[test]
fn lowers_predicates_and_repetition_forms() {
    let text = include_str!("../fixtures/grammar/peg/predicates.pest");
    let grammar = import_pest(text).expect("predicate pest imports");

    assert_eq!(
        grammar.rule("prefix").expect("prefix rule").expr(),
        &GrammarExpr::Sequence(vec![
            GrammarExpr::And(Box::new(GrammarExpr::Terminal("a".to_string()))),
            GrammarExpr::Not(Box::new(GrammarExpr::Terminal("b".to_string()))),
            GrammarExpr::AnyChar,
        ])
    );
    assert_eq!(
        grammar.rule("exact").expect("exact rule").expr(),
        &GrammarExpr::Repeat {
            expr: Box::new(GrammarExpr::Terminal("a".to_string())),
            min: 2,
            max: Some(2),
        }
    );
    assert_eq!(
        grammar.rule("min").expect("min rule").expr(),
        &GrammarExpr::Repeat {
            expr: Box::new(GrammarExpr::Terminal("b".to_string())),
            min: 2,
            max: None,
        }
    );
    assert_eq!(
        grammar.rule("max").expect("max rule").expr(),
        &GrammarExpr::Repeat {
            expr: Box::new(GrammarExpr::Terminal("c".to_string())),
            min: 0,
            max: Some(3),
        }
    );
    assert_eq!(
        grammar.rule("range").expect("range rule").expr(),
        &GrammarExpr::Repeat {
            expr: Box::new(GrammarExpr::Terminal("d".to_string())),
            min: 1,
            max: Some(3),
        }
    );
    assert_eq!(
        grammar.rule("optional").expect("optional rule").expr(),
        &GrammarExpr::Optional(Box::new(GrammarExpr::Terminal("e".to_string())))
    );
    assert_eq!(
        grammar.rule("zero").expect("zero rule").expr(),
        &GrammarExpr::ZeroOrMore(Box::new(GrammarExpr::Terminal("f".to_string())))
    );
    assert_eq!(
        grammar.rule("one").expect("one rule").expr(),
        &GrammarExpr::OneOrMore(Box::new(GrammarExpr::Terminal("g".to_string())))
    );
}

#[test]
fn maps_rule_modifiers() {
    let text = r#"
normal = { "n" }
silent = _{ "s" }
atomic = @{ "a" }
compound = ${ "c" }
non_atomic = !{ "x" }
"#;
    let grammar = import_pest(text).expect("modifiers import");

    assert_eq!(
        grammar.rule("normal").expect("normal").kind(),
        RuleKind::Normal
    );
    assert_eq!(
        grammar.rule("silent").expect("silent").kind(),
        RuleKind::Silent
    );
    assert_eq!(
        grammar.rule("atomic").expect("atomic").kind(),
        RuleKind::Atomic
    );
    assert_eq!(
        grammar.rule("compound").expect("compound").kind(),
        RuleKind::Token
    );
    assert_eq!(
        grammar.rule("non_atomic").expect("non_atomic").kind(),
        RuleKind::Normal
    );
}

#[test]
fn allows_pest_builtins_as_nonterminals() {
    let grammar = import_pest(r"start = { SOI ~ ASCII_DIGIT+ ~ EOI }").expect("builtins import");

    assert_eq!(
        grammar.rule("start").expect("start rule").expr(),
        &GrammarExpr::Sequence(vec![
            GrammarExpr::NonTerminal("SOI".to_string()),
            GrammarExpr::OneOrMore(Box::new(GrammarExpr::NonTerminal(
                "ASCII_DIGIT".to_string(),
            ))),
            GrammarExpr::NonTerminal("EOI".to_string()),
        ])
    );
}

#[test]
fn malformed_pest_reports_parse_error() {
    let err = import_pest(r#"start = { "unterminated }"#).expect_err("parse error");

    assert!(matches!(
        err,
        GrammarImportError::Parse {
            format: GrammarFormat::Peg,
            ..
        }
    ));
}

#[test]
fn undefined_nonterminal_reports_parse_error() {
    let err = import_pest(r"start = { missing }").expect_err("undefined rule");

    assert!(matches!(
        err,
        GrammarImportError::Parse {
            format: GrammarFormat::Peg,
            ..
        }
    ));
    assert!(err.to_string().contains("missing"));
}

#[test]
fn push_reports_unsupported() {
    let err = import_pest(r#"stack = { PUSH("a") }"#).expect_err("push unsupported");

    assert!(matches!(
        err,
        GrammarImportError::Unsupported {
            format: GrammarFormat::Peg,
            construct
        } if construct == "Push"
    ));
}

#[test]
fn peek_slice_reports_unsupported() {
    let err = import_pest(r"peek = { PEEK[..] }").expect_err("peek slice unsupported");

    assert!(matches!(
        err,
        GrammarImportError::Unsupported {
            format: GrammarFormat::Peg,
            construct
        } if construct == "PeekSlice"
    ));
}

const FIXTURE_FILE: &str = "parity/fixtures/pest-built-in-rules.lino";

#[derive(Deserialize)]
struct PestFixtures {
    ascii: Vec<MatchingFixture>,
    unicode: Vec<MatchingFixture>,
    boundaries: Vec<MatchingFixture>,
    trivia: Vec<MatchingFixture>,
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
    message: String,
}

fn pest_fixtures() -> PestFixtures {
    crate::project_data::read_project_data(include_str!(
        "../../../parity/fixtures/pest-built-in-rules.lino"
    ))
    .expect("Pest fixtures")
}

#[test]
fn pest_built_in_behavior_survives_round_trips() {
    let fixtures = pest_fixtures();
    for (group, cases) in [
        ("ascii", fixtures.ascii),
        ("unicode", fixtures.unicode),
        ("boundaries", fixtures.boundaries),
        ("trivia", fixtures.trivia),
    ] {
        for case in cases {
            let imported = import_pest(&case.grammar).expect(&case.grammar);
            assert!(
                imported.undefined_nonterminals().is_empty(),
                "{}",
                case.grammar
            );
            let mut encoder = LinksEncoder::new();
            let root = imported.to_links(&mut encoder);
            let network = encoder.into_network();
            let mut decoder = LinksDecoder::new(&network);
            let restored = Grammar::from_links(&mut decoder, root).expect("Pest grammar decodes");
            assert_eq!(restored, imported, "{}", case.grammar);
            let (source, _) = emit_pest(&restored).expect("Pest grammar emits");
            let reimported = import_pest(&source).expect(&source);
            assert_eq!(reimported, imported, "{}", case.grammar);
            for candidate in [imported, restored, reimported] {
                let options = FeatureParseOptions::default();
                let parser = compile_feature_grammar(&candidate, None, options.clone())
                    .expect("Pest grammar compiles");
                let membership = GrammarParser::new(candidate);
                assert!(membership.diagnostics().is_empty(), "{}", case.grammar);
                for (expected, inputs) in [(true, &case.accept), (false, &case.reject)] {
                    for input in inputs {
                        let outcome = parser
                            .parse_tree(input.as_bytes(), &options)
                            .expect("Pest grammar executes");
                        assert_eq!(outcome.ok, expected, "{}, input {input:?}", case.grammar);
                        assert_eq!(
                            membership.accepts(input),
                            expected,
                            "{}, input {input:?}",
                            case.grammar
                        );
                    }
                }
            }
        }
        record_in_native_test_artifacts(&Observation {
            requirement_id: &format!("I195-PEST-BUILT-IN-RULES-{}", group.to_ascii_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("pest-built-in-rules:{group}"),
            fixture_file: FIXTURE_FILE,
            assertions: &["pestMatchesExpectedInputs", "pestBehaviorSurvivesRoundTrip"],
            test_name: "pest_built_in_behavior_survives_round_trips",
        });
    }
}

#[test]
fn pest_reports_unknown_rules_and_unsupported_stacks_during_import() {
    for case in pest_fixtures().errors {
        let expected = case
            .message
            .strip_prefix("unsupported construct ")
            .map_or_else(
                || GrammarImportError::Parse {
                    format: GrammarFormat::Peg,
                    message: case.message.clone(),
                },
                |construct| GrammarImportError::Unsupported {
                    format: GrammarFormat::Peg,
                    construct: construct.to_owned(),
                },
            );
        assert_eq!(
            import_pest(&case.grammar).expect_err(&case.grammar),
            expected,
            "{}",
            case.grammar
        );
    }
    record_in_native_test_artifacts(&Observation {
        requirement_id: "I195-PEST-BUILT-IN-RULES-ERRORS",
        suffix: "behavior",
        fixture_id: "pest-built-in-rules:errors",
        fixture_file: FIXTURE_FILE,
        assertions: &["pestImportReportsConsistentDiagnostics"],
        test_name: "pest_reports_unknown_rules_and_unsupported_stacks_during_import",
    });
}

#[test]
fn pest_unicode_rule_inventory_and_range_edges_match_upstream() {
    use pest::unicode::{by_name, unicode_property_names};

    let data = meta_language::read_structured_data_lino(include_str!(
        "../../src/data/pest-built-ins.lino"
    ))
    .expect("Pest built-in data");
    for name in unicode_property_names().chain(["BIDI_MIRRORED"]) {
        let oracle = by_name(name).expect("upstream Unicode property");
        let bounds = data["ranges"][name].as_str().expect(name);
        let grammar = import_pest(&format!("r = {{ {name} }}")).expect(name);
        let parser = GrammarParser::new(grammar);
        assert!(parser.diagnostics().is_empty(), "{name}");
        let samples = bounds.split_ascii_whitespace().flat_map(|bound| {
            let bound = u32::from_str_radix(bound, 16).expect("hexadecimal range bound");
            [bound.saturating_sub(1), bound]
        });
        for character in samples
            .chain([0, 0x41, 0x450, 0x4e2d, 0x1f600, 0x10ffff])
            .filter_map(char::from_u32)
        {
            let mut bytes = [0; 4];
            let encoded = character.encode_utf8(&mut bytes);
            assert_eq!(
                parser.accepts(encoded),
                oracle(character),
                "{name}, U+{:04X}",
                u32::from(character)
            );
        }
    }
}

#[test]
fn pest_trivia_matches_native_pest_through_atomic_calls_and_repetition() {
    use pest::Parser as _;

    #[derive(pest_derive::Parser)]
    #[grammar = "tests/fixtures/grammar/peg/implicit-trivia.pest"]
    struct NativePest;

    let source = include_str!("../fixtures/grammar/peg/implicit-trivia.pest");
    let grammar = import_pest(source).expect("Pest grammar imports");
    let options = FeatureParseOptions::default();
    let parser =
        compile_feature_grammar(&grammar, None, options.clone()).expect("Pest grammar compiles");
    for input in [
        "abcdee",
        "  abc de e e ",
        "abc#between\nd e e#end\r\n",
        "a bcdee",
        "ab cdee",
        "abcde",
        "abcde e e e",
        "abcdee#unterminated",
    ] {
        let expected = NativePest::parse(Rule::r, input).is_ok();
        let observed = parser
            .parse_tree(input.as_bytes(), &options)
            .expect("Pest grammar executes")
            .ok;
        assert_eq!(observed, expected, "{input:?}");
    }
}
