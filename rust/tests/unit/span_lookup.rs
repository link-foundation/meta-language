use super::{issue_195_observations as observations, project_data};
use meta_language::{
    LinkNetwork, LocateOptions, ParseConfiguration, SpanNormalization, locate, word_ngram_overlap,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const fn offsets(prefix: &str, text: &str) -> (usize, usize) {
    (prefix.len(), prefix.len() + text.len())
}

fn check_overlap(case: &Value) {
    let names: Vec<SpanNormalization> = serde_json::from_value(case["normalize"].clone()).unwrap();
    let pairs = word_ngram_overlap(
        case["left"].as_str().unwrap(),
        case["right"].as_str().unwrap(),
        serde_json::from_value(case["n"].clone()).unwrap(),
        &names,
    )
    .unwrap();
    let expected: Vec<[String; 4]> = serde_json::from_value(case["expected"].clone()).unwrap();
    assert_eq!(pairs.len(), expected.len());
    for (pair, [a, b, c, d]) in pairs.iter().zip(expected) {
        assert_eq!((pair.left.start, pair.left.end), offsets(&a, &b));
        assert_eq!((pair.right.start, pair.right.end), offsets(&c, &d));
        assert_eq!(pair.left.text, b);
        assert_eq!(pair.right.text, d);
    }
}

fn check_lookup(case: &Value) {
    let options: LocateOptions = serde_json::from_value(case.clone()).unwrap();
    let source = case["source"].as_str().unwrap();
    let network =
        LinkNetwork::parse_lossless_text(source, "Russian", ParseConfiguration::default());
    let hits = locate(&network, case["fragment"].as_str().unwrap(), &options).unwrap();
    let expected = case["expected"].as_array().unwrap();
    assert_eq!(hits.len(), expected.len(), "{case}");
    for (hit, row) in hits.iter().zip(expected) {
        let text = row[1].as_str().unwrap();
        assert_eq!(
            (hit.start, hit.end),
            offsets(row[0].as_str().unwrap(), text)
        );
        assert_eq!(hit.text, text);
        assert_eq!(&source[hit.start..hit.end], text);
        assert_eq!(
            hit.normalizations,
            serde_json::from_value::<Vec<SpanNormalization>>(row[2].clone()).unwrap()
        );
        let edits = hit
            .edits
            .iter()
            .map(|edit| {
                json!([
                    edit.operation,
                    edit.source_index,
                    edit.fragment_index,
                    edit.from,
                    edit.to
                ])
            })
            .collect::<Vec<_>>();
        assert_eq!(Value::Array(edits), row[3]);
    }
    assert_eq!(network.reconstruct_text(), source);
}

#[test]
fn span_lookup() {
    let fixture: BTreeMap<String, Vec<Value>> =
        project_data::read_project_data(include_str!("../../../parity/fixtures/span-lookup.lino"))
            .unwrap();
    for (group, cases) in fixture {
        for case in &cases {
            if group == "overlap" {
                check_overlap(case);
            } else {
                check_lookup(case);
            }
        }
        observations::record_in_native_test_artifacts(&observations::Observation {
            requirement_id: &format!("I195-SPAN-LOOKUP-{}", group.to_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("span-lookup:{group}"),
            fixture_file: "parity/fixtures/span-lookup.lino",
            assertions: &[&group],
            test_name: "span_lookup",
        });
    }
}

#[test]
fn russian_annotations_preserve_the_source() {
    let source = "Опыт работы — 5 лет в «Примере», ведущий инженер.";
    let fragment = "5 лет в \"Примере\", ведущий инженер";
    let network = LinkNetwork::parse(source, "Russian", ParseConfiguration::default());
    assert!(!source.contains(fragment));
    assert_eq!(
        locate(&network, fragment, &LocateOptions::default()).unwrap(),
        [] as [meta_language::LocatedSpan; 0]
    );
    let options = LocateOptions {
        normalize: vec![SpanNormalization::Quotes, SpanNormalization::Whitespace],
        ..LocateOptions::default()
    };
    let hits = locate(&network, fragment, &options).unwrap();
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert_eq!(
        (hit.start, hit.end),
        offsets("Опыт работы — ", "5 лет в «Примере», ведущий инженер")
    );
    assert_eq!(hit.text, &source[hit.start..hit.end]);
    assert_eq!(
        hit.normalizations,
        [SpanNormalization::Whitespace, SpanNormalization::Quotes]
    );
    assert_eq!(hit.edits, [] as [meta_language::SpanEdit; 0]);
    assert_eq!(network.reconstruct_text(), source);
}

#[test]
fn tokens_without_spans() {
    let mut network = LinkNetwork::new();
    let _ = network.insert_source_token("Russian", "📌 5 лет в ");
    let _ = network.insert_source_token("Russian", "«Примере»");
    let options = LocateOptions {
        normalize: vec![SpanNormalization::Quotes],
        ..LocateOptions::default()
    };
    let hits = locate(&network, "лет в \"Примере\"", &options).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(
        (hits[0].start, hits[0].end),
        offsets("📌 5 ", "лет в «Примере»")
    );
    assert_eq!(hits[0].text, "лет в «Примере»");
    assert_eq!(hits[0].normalizations, options.normalize);
    assert_eq!(hits[0].edits, [] as [meta_language::SpanEdit; 0]);
}

#[test]
fn invalid_lookup_options() {
    let options = LocateOptions {
        max_edits: usize::MAX,
        ..LocateOptions::default()
    };
    assert!(locate(&LinkNetwork::new(), "word", &options).is_err());
    assert!(word_ngram_overlap("", "", 0, &[]).is_err());
    assert!(serde_json::from_value::<LocateOptions>(json!({"normalize":["unknown"]})).is_err());
    assert!(serde_json::from_value::<LocateOptions>(json!({"unit":"byte"})).is_err());
}
