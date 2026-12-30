use crate::issue_195_observations::{Observation, record};
use meta_language::grammar::inference::cfg::{InferenceOptions, PositiveOnlyOracle, infer_cfg};
use meta_language::{
    ByteRange, FeatureParseOptions, compile_feature_grammar, emit_gbnf, emit_lark, import_gbnf,
    import_lark, parse_grammar_links, render_grammar_links,
    transform::{emit_json_schema, import_json_schema, validate_json},
};
use meta_language::{emit_abnf, emit_antlr, emit_bnf, emit_ebnf, emit_pest, emit_tree_sitter_json};
use serde_json::Value;

#[test]
fn json_schema_grammar_and_document_parity() {
    let fixtures: Value = crate::project_data::read_project_data(include_str!(
        "../../../parity/fixtures/json-schema.lino"
    ))
    .expect("JSON Schema fixtures");
    let cases = fixtures["cases"].as_array().unwrap();
    let mut groups = std::collections::BTreeSet::new();
    let options = FeatureParseOptions::default();
    for case in cases {
        let schema = &case["schema"];
        let grammar = import_json_schema(schema).unwrap();
        assert!(grammar.undefined_nonterminals().is_empty());
        let linked = parse_grammar_links(&render_grammar_links(&grammar)).unwrap();
        assert_eq!(&emit_json_schema(&linked).unwrap(), schema);
        if case["group"] == "decoding" {
            let status = import_json_schema(&schema["properties"]["status"]).unwrap();
            for emit in [emit_bnf, emit_ebnf] {
                assert!(
                    emit(&grammar)
                        .unwrap_err()
                        .to_string()
                        .contains("CharRange expands")
                );
                assert_ne!(emit(&status).unwrap().0, "");
            }
            for emit in [emit_abnf, emit_antlr, emit_pest, emit_tree_sitter_json] {
                assert_ne!(emit(&grammar).unwrap().0, "");
            }
        }
        let grammars = [
            import_gbnf(&emit_gbnf(&grammar).unwrap().0).unwrap(),
            import_lark(&emit_lark(&grammar).unwrap().0).unwrap(),
            grammar,
        ];
        let parsers = grammars.each_ref().map(|item| {
            compile_feature_grammar(item, None, FeatureParseOptions::default()).unwrap()
        });
        for (key, valid) in [("accept", true), ("reject", false)] {
            for input in case[key].as_array().unwrap() {
                let text = input.as_str().unwrap();
                assert_eq!(
                    validate_json(text, schema).unwrap().valid,
                    valid,
                    "validation {text}"
                );
                for (index, parser) in parsers.iter().enumerate() {
                    assert_eq!(
                        parser.parse_tree(text.as_bytes(), &options).unwrap().ok,
                        valid,
                        "grammar {index} {text}"
                    );
                }
            }
        }
        groups.insert(case["group"].as_str().unwrap());
    }
    for case in fixtures["locations"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let result = validate_json(text, &case["schema"]).unwrap();
        assert_eq!(result.network.reconstruct_text(), text);
        assert!(!result.valid);
        let errors = case["errors"].as_array().unwrap();
        assert_eq!(
            result.errors.len(),
            errors.len(),
            "{text} {:?}",
            result.errors
        );
        for (issue, expected) in result.errors.iter().zip(errors) {
            assert_eq!(expected["keyword"], issue.keyword);
            assert_eq!(expected["pointer"], issue.pointer);
            assert_eq!(expected["start"], issue.span.start);
            assert_eq!(expected["end"], issue.span.end);
            assert!(
                issue
                    .expected
                    .iter()
                    .any(|token| expected["token"] == *token)
            );
            let location = result
                .network
                .link(issue.link)
                .unwrap()
                .metadata()
                .span()
                .unwrap();
            assert_eq!(
                location.byte_range(),
                ByteRange::new(issue.span.start, issue.span.end)
            );
        }
    }
    for schema in fixtures["unsupported"].as_array().unwrap() {
        assert!(import_json_schema(schema).is_err());
        assert!(validate_json("null", schema).is_err());
    }
    let reverse = &fixtures["reverse"];
    assert_eq!(
        emit_json_schema(&import_gbnf(reverse["source"].as_str().unwrap()).unwrap()).unwrap(),
        reverse["expected"]
    );
    let bounded = &reverse["bounded"];
    assert_eq!(
        emit_json_schema(&import_gbnf(bounded["source"].as_str().unwrap()).unwrap()).unwrap(),
        bounded["expected"]
    );
    assert!(
        emit_json_schema(&import_gbnf(reverse["large"].as_str().unwrap()).unwrap())
            .unwrap_err()
            .contains("large sample language")
    );
    let inferred = infer_cfg(
        &["null".to_owned()],
        &PositiveOnlyOracle,
        InferenceOptions::default(),
    );
    assert_eq!(
        emit_json_schema(&inferred.grammar).unwrap(),
        serde_json::json!({"const":null})
    );
    let mut modified = import_json_schema(&cases[0]["schema"]).unwrap();
    modified.set_start("missing");
    assert!(emit_json_schema(&modified).is_err());
    groups.extend(["locations", "unsupported", "reverse"]);
    for group in groups {
        record(&Observation {
            requirement_id: &format!("I195-JSON-SCHEMA-{}", group.to_ascii_uppercase()),
            suffix: "behavior",
            fixture_id: &format!("json-schema:{group}"),
            fixture_file: "parity/fixtures/json-schema.lino",
            assertions: &[group],
            test_name: "json_schema_grammar_and_document_parity",
        });
    }
}

#[test]
fn decoding_respects_schema_boundaries() {
    use serde_json::json;
    let options = FeatureParseOptions::default();
    for (kind, limit, declarations, text) in [
        (
            "object",
            json!({"additionalProperties":false}),
            json!({"properties":{"x":true}}),
            r#"{"x":1}"#,
        ),
        (
            "array",
            json!({"items":false}),
            json!({"prefixItems":[true]}),
            "[1]",
        ),
    ] {
        for (target, sibling) in [(&limit, &declarations), (&declarations, &limit)] {
            for mut schema in [
                json!({"$defs":{"target":target},"$ref":"#/$defs/target"}),
                json!({"anyOf":[target]}),
                json!({"oneOf":[target]}),
            ] {
                schema["type"] = json!(kind);
                schema
                    .as_object_mut()
                    .unwrap()
                    .extend(sibling.as_object().unwrap().clone());
                assert!(!validate_json(text, &schema).unwrap().valid);
                assert!(
                    import_json_schema(&schema)
                        .unwrap_err()
                        .contains("unsupported intersecting")
                );
            }
        }
        let mut target = limit;
        target
            .as_object_mut()
            .unwrap()
            .extend(declarations.as_object().unwrap().clone());
        let schema = json!({"type":kind,"$defs":{"target":target},"$ref":"#/$defs/target"});
        let grammar = import_json_schema(&schema).unwrap();
        let parser =
            compile_feature_grammar(&grammar, None, FeatureParseOptions::default()).unwrap();
        assert!(parser.parse_tree(text.as_bytes(), &options).unwrap().ok);
    }
}
