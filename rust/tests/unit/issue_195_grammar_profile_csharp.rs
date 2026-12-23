//! Candidate `CSharp` grammar and counted scanner operations are shared Links data.
use super::issue_195_native_grammar_rows::{
    Rows, cases, oracle_agrees, oracle_rows, parse, parser, rebuilt, rebuilt_recovery, source,
};
use meta_language::{FeatureParseOptions, parse_grammar_links, render_flat_grammar_links};
use serde_json::Value;

const GRAMMAR: &str = include_str!("../../../parity/grammars/native/csharp.lino");
const FIXTURE: &str = include_str!("../../../parity/fixtures/native-grammars/csharp-profile.lino");
const CORPUS: &str =
    include_str!("../../../parity/fixtures/native-grammars/csharp-profile-corpus.lino");
const PATTERN_REGRESSIONS: &str =
    include_str!("../../../parity/fixtures/native-grammars/csharp-pattern-ci.lino");
const PATTERN_CONTEXT_REGRESSIONS: &str =
    include_str!("../../../parity/fixtures/native-grammars/csharp-pattern-context-ci.lino");

fn oracle_language() -> tree_sitter::Language {
    native_source_oracles::baseline("csharp", "0.23.5")
        .expect("the CSharp profile baseline is registered")
        .into()
}

#[test]
fn csharp_profile_enclosing_pattern_contexts_match_shared_ci_snapshots() {
    let fixture: Value = super::project_data::read_project_data(FIXTURE).unwrap();
    let regressions: Value =
        super::project_data::read_project_data(PATTERN_CONTEXT_REGRESSIONS).unwrap();
    let parser = parser(GRAMMAR);
    let rows = Rows::new(&fixture);
    let language = oracle_language();
    assert_eq!(cases(&regressions, "cases").len(), 3);
    for case in cases(&regressions, "cases") {
        let (expected, recovers) = oracle_rows(&language, source(case));
        assert!(!recovers, "{}", case["title"]);
        assert_eq!(Value::Array(expected), case["rows"], "{}", case["title"]);
        let tree =
            parse(&parser, source(case)).expect("native accepts unambiguous pattern context");
        assert_eq!(Value::Array(rows.rows(&tree, source(case))), case["rows"]);
        assert_eq!(rebuilt(&tree), source(case));
    }
}

#[test]
fn csharp_profile_pattern_ci_sources_and_neighboring_contexts_match_shared_snapshots() {
    let fixture: Value = super::project_data::read_project_data(FIXTURE).unwrap();
    let regressions: Value = super::project_data::read_project_data(PATTERN_REGRESSIONS).unwrap();
    let parser = parser(GRAMMAR);
    let rows = Rows::new(&fixture);
    let language = oracle_language();
    assert_eq!(cases(&regressions, "cases").len(), 5);
    assert_eq!(cases(&regressions, "controls").len(), 19);
    for case in cases(&regressions, "cases")
        .iter()
        .chain(cases(&regressions, "controls").iter())
    {
        let (expected, recovers) = oracle_rows(&language, source(case));
        assert!(!recovers, "{}", source(case));
        assert_eq!(Value::Array(expected), case["rows"], "{}", source(case));
        let tree = parse(&parser, source(case)).expect("native accepts unambiguous pattern source");
        assert_eq!(Value::Array(rows.rows(&tree, source(case))), case["rows"]);
        assert_eq!(rebuilt(&tree), source(case));
    }
}

#[test]
fn csharp_profile_focused_trees_match_the_independent_oracle() {
    assert_eq!(
        render_flat_grammar_links(&parse_grammar_links(GRAMMAR).unwrap()),
        GRAMMAR
    );
    let fixture: Value = super::project_data::read_project_data(FIXTURE).unwrap();
    let parser = parser(GRAMMAR);
    let rows = Rows::new(&fixture);
    oracle_agrees(&oracle_language(), &fixture);
    for case in cases(&fixture, "matches") {
        let tree = parse(&parser, source(case)).expect("native accepts focused source");
        assert_eq!(Value::Array(rows.rows(&tree, source(case))), case["rows"]);
        assert_eq!(rebuilt(&tree), source(case));
    }
    for case in cases(&fixture, "rejections") {
        assert!(parse(&parser, source(case)).is_none());
        let native = parser
            .parse_tree(
                source(case).as_bytes(),
                &FeatureParseOptions {
                    error_recovery: Some(true),
                    ..FeatureParseOptions::default()
                },
            )
            .unwrap();
        assert_eq!(native.rejection.unwrap().reason, "recovered");
        assert_eq!(rebuilt_recovery(&native.tree.unwrap()), source(case));
    }
}

// CI executes the complete pinned corpus; local work uses focused JavaScript.
#[test]
fn csharp_profile_upstream_corpus_matches_the_independent_oracle() {
    let fixture: Value = super::project_data::read_project_data(FIXTURE).unwrap();
    let corpus: Value = super::project_data::read_project_data(CORPUS).unwrap();
    let parser = parser(GRAMMAR);
    let rows = Rows::new(&fixture);
    let language = oracle_language();
    let inputs = corpus["cases"].as_array().unwrap();
    assert_ne!(inputs.as_slice(), [] as [Value; 0]);
    let mut failures = Vec::new();
    for case in inputs {
        let (expected, recovers) = oracle_rows(&language, source(case));
        let outcome = parser.parse_tree(source(case).as_bytes(), &FeatureParseOptions::default());
        let problem = match outcome {
            Err(error) => Some(format!("executor: {error:?}")),
            Ok(outcome) if recovers => outcome
                .ok
                .then(|| "native accepted invalid input".to_owned()),
            Ok(outcome) if !outcome.ok => {
                Some(format!("native rejection: {:?}", outcome.rejection))
            }
            Ok(outcome) if !outcome.ambiguities.is_empty() => {
                Some("ambiguous native tree".to_owned())
            }
            Ok(outcome) => {
                let tree = outcome.tree.unwrap();
                if rows.rows(&tree, source(case)) != expected {
                    Some("concrete tree differs from oracle".to_owned())
                } else if rebuilt(&tree) != source(case) {
                    Some("source reconstruction differs".to_owned())
                } else {
                    None
                }
            }
        };
        if let Some(problem) = problem {
            failures.push(format!("{}: {}: {problem}", case["file"], case["title"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
