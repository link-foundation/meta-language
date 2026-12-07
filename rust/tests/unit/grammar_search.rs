use std::collections::BTreeMap;

use meta_language::{
    ByteRange, FeatureParseOptions, GrammarCapture, GrammarSearchOptions, LinkFlags, LinkMetadata,
    LinkNetwork, LinkQuery, LinkType, ParseWithGrammarError, Point, SourceSpan,
    compile_feature_grammar, import_ebnf, import_pest, parse_grammar_links,
};
use serde::Deserialize;

use crate::issue_195_observations::{Observation, record_in_native_test_artifacts};

const FIXTURE_FILE: &str = "parity/fixtures/grammar-search.lino";

type Span = (usize, usize, String);

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct FixtureOptions {
    rule: Option<String>,
    overlapping: bool,
    word_boundaries: bool,
    captures: Vec<String>,
    capture: Option<String>,
}

#[derive(Deserialize)]
struct SearchFixture {
    grammar: String,
    format: Option<String>,
    source: String,
    #[serde(default)]
    options: FixtureOptions,
    expected: Vec<Span>,
    accepted: Option<Vec<String>>,
    captured: Option<Vec<BTreeMap<String, Vec<Span>>>>,
    #[serde(default)]
    spanned: bool,
    #[serde(rename = "missingSuffix")]
    missing_suffix: Option<String>,
    #[serde(rename = "foreignSuffix")]
    foreign_suffix: Option<String>,
    #[serde(default, rename = "repeatedToken")]
    repeated_token: bool,
}

fn observed_span(source: &str, start: usize, end: usize, text: String) -> Span {
    assert_eq!(source.get(start..end), Some(text.as_str()));
    (start, end, text)
}

const fn source_span(start: usize, end: usize) -> SourceSpan {
    SourceSpan::new(
        ByteRange::new(start, end),
        Point::new(0, start),
        Point::new(0, end),
    )
}

#[test]
fn grammar_search_uses_shared_source_and_network_fixtures() {
    let fixtures: BTreeMap<String, Vec<SearchFixture>> = crate::project_data::read_project_data(
        include_str!("../../../parity/fixtures/grammar-search.lino"),
    )
    .expect("grammar search fixtures");
    for (group, cases) in fixtures {
        let assertions: &[&str] = match group.as_str() {
            "spans" => &["grammarSearchSpansAndTrees", "wholeInputParsingPreserved"],
            "policy" => &["grammarSearchMatchPolicy"],
            "boundaries" => &["grammarSearchUnicodeBoundaries"],
            "captures" => &["grammarSearchNamedCaptures"],
            "network" => &["grammarSearchUsesLinkQuery"],
            _ => panic!("unknown grammar search fixture group {group}"),
        };
        for case in cases {
            let grammar = match case.format.as_deref() {
                Some("pest") => import_pest(&case.grammar),
                Some("links") => parse_grammar_links(&case.grammar),
                _ => import_ebnf(&case.grammar),
            }
            .expect("fixture grammar");
            let parser = compile_feature_grammar(&grammar, None, FeatureParseOptions::default())
                .expect("fixture grammar compiles");
            let options = GrammarSearchOptions {
                rule: case.options.rule,
                overlapping: case.options.overlapping,
                word_boundaries: case.options.word_boundaries,
                captures: case.options.captures,
                capture: case.options.capture,
                ..GrammarSearchOptions::default()
            };
            let hits = if group == "network" {
                let mut network = LinkNetwork::new();
                let span = case.spanned.then(|| source_span(1, case.source.len() + 1));
                let token = if let Some(span) = span {
                    let metadata = LinkMetadata::new()
                        .with_link_type(LinkType::Token)
                        .with_language("Markdown");
                    let _ = network.insert_link(
                        [],
                        metadata.clone().with_term("!").with_span(source_span(0, 1)),
                    );
                    let _ = network.insert_link(
                        [],
                        metadata
                            .clone()
                            .with_term(" ".repeat(case.source.len()))
                            .with_span(span),
                    );
                    network.insert_link([], metadata.with_term(&case.source).with_span(span))
                } else {
                    network.insert_source_token("Markdown", &case.source)
                };
                let _ = network.insert_source_token("HTML", "(от)");
                let (selected, query) = if options.capture.is_some() {
                    let document = network.insert_link(
                        [],
                        LinkMetadata::new()
                            .with_link_type(LinkType::Document)
                            .with_named(true)
                            .with_term("document")
                            .with_language("Markdown"),
                    );
                    let mut metadata = LinkMetadata::new()
                        .with_link_type(LinkType::Syntax)
                        .with_named(true)
                        .with_term("paragraph")
                        .with_language("Markdown");
                    if let Some(span) = span {
                        metadata = metadata.with_span(span);
                    }
                    // Parsed Rust links refer to their parent first. The
                    // unspanned node also lists its renderable token links.
                    let mut references = vec![document, token];
                    if case.repeated_token {
                        references.push(token);
                    }
                    if let Some(suffix) = case.missing_suffix {
                        references.push(
                            network.insert_link(
                                [],
                                LinkMetadata::new()
                                    .with_link_type(LinkType::Token)
                                    .with_language("Markdown")
                                    .with_term(suffix)
                                    .with_flags(LinkFlags::missing()),
                            ),
                        );
                    }
                    if let Some(suffix) = case.foreign_suffix {
                        references.push(network.insert_source_token("HTML", &suffix));
                    }
                    let paragraph = network.insert_dynamic_link(&references, metadata);
                    if span.is_some() {
                        let _ = network.insert_field(paragraph, "body", token);
                    }
                    let query = LinkQuery::from_sexpression("(document (paragraph) @body)")
                        .expect("document paragraph query");
                    (paragraph, query)
                } else {
                    (token, LinkQuery::by_type(LinkType::Token))
                };
                let query = query.with_language("Markdown");
                let hits = parser
                    .find_all_in_network(&network, &query, &options)
                    .expect("network search");
                assert_eq!(
                    hits.iter().map(|hit| hit.link_id).collect::<Vec<_>>(),
                    vec![selected; case.expected.len()],
                    "network case for {:?}",
                    case.source
                );
                hits.into_iter().map(|hit| hit.matched).collect()
            } else {
                parser
                    .find_all(&case.source, &options)
                    .expect("grammar search")
            };
            assert_eq!(
                hits.iter()
                    .map(|hit| observed_span(&case.source, hit.start, hit.end, hit.text.clone()))
                    .collect::<Vec<_>>(),
                case.expected
            );
            if let Some(accepted) = case.accepted {
                let full = FeatureParseOptions::default();
                assert!(
                    !parser
                        .parse_tree(case.source.as_bytes(), &full)
                        .expect("full input rejection")
                        .ok
                );
                for phrase in accepted {
                    assert!(
                        parser
                            .parse_tree(phrase.as_bytes(), &full)
                            .expect("whole price parser")
                            .ok
                    );
                }
                for (hit, (start, end, _)) in hits.iter().zip(&case.expected) {
                    assert_eq!((hit.tree.start(), hit.tree.end()), (*start, *end));
                    assert!(hit.tree.render().starts_with("(price "));
                }
            }
            if let Some(captured) = case.captured {
                let actual = hits
                    .into_iter()
                    .map(|hit| {
                        hit.captures
                            .into_iter()
                            .map(|(name, spans)| {
                                let spans = spans
                                    .into_iter()
                                    .map(|GrammarCapture { start, end, text }| {
                                        observed_span(&case.source, start, end, text)
                                    })
                                    .collect::<Vec<_>>();
                                (name, spans)
                            })
                            .collect::<BTreeMap<_, _>>()
                    })
                    .collect::<Vec<_>>();
                assert_eq!(actual, captured, "{}", case.source);
            }
        }
        record_in_native_test_artifacts(&Observation {
            requirement_id: &format!("I195-GRAMMAR-SEARCH-{}", group.to_ascii_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("grammar-search:{group}"),
            fixture_file: FIXTURE_FILE,
            assertions,
            test_name: "grammar_search_uses_shared_source_and_network_fixtures",
        });
    }
}

#[test]
fn grammar_search_rejects_unknown_rules_and_reports_exhausted_budgets() {
    let grammar = import_ebnf("start = \"a\" ;").expect("test grammar");
    let parser = compile_feature_grammar(&grammar, None, FeatureParseOptions::default())
        .expect("compile test grammar");
    let missing = GrammarSearchOptions {
        rule: Some("missing".to_owned()),
        ..GrammarSearchOptions::default()
    };
    assert!(
        matches!(parser.find_all("", &missing), Err(ParseWithGrammarError::Runtime(e)) if e.reason == "reference")
    );
    let missing = GrammarSearchOptions {
        captures: vec!["missing".to_owned()],
        ..GrammarSearchOptions::default()
    };
    assert!(
        matches!(parser.find_all("", &missing), Err(ParseWithGrammarError::Runtime(e)) if e.reason == "reference")
    );
    for (parse_options, reason) in [
        (
            FeatureParseOptions {
                step_limit: Some(4),
                ..FeatureParseOptions::default()
            },
            "stepLimit",
        ),
        (
            FeatureParseOptions {
                memory_limit: Some(0),
                ..FeatureParseOptions::default()
            },
            "memoryBudget",
        ),
    ] {
        let settings = GrammarSearchOptions {
            parse_options,
            ..GrammarSearchOptions::default()
        };
        assert!(
            matches!(parser.find_all("aaaa", &settings), Err(ParseWithGrammarError::Parse(e)) if e.rejection.reason == reason)
        );
    }
}
