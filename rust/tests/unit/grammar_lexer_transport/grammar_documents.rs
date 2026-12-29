use super::{
    FeatureParseOptions, compile_feature_grammar, parse_grammar_links, render_grammar_links,
    source_text,
};
use meta_language::render_flat_grammar_links;

#[test]
fn grammar_documents_preserve_record_order_and_executable_trees() {
    let flat = "(grammar (start s))\n(rule s normal (literal x))\n";
    let document = "grammar-document:\n  grammar\n    start s\n  rule s normal\n    literal x\n";
    assert_eq!(
        render_grammar_links(&parse_grammar_links(flat).unwrap()),
        document
    );
    let restored = parse_grammar_links(document).unwrap();
    assert_eq!(restored.start_rule().unwrap().name(), "s");
    assert_eq!(render_flat_grammar_links(&restored), flat);
    for malformed in [
        document.repeat(2),
        format!("{flat}{document}"),
        format!("{document}{flat}"),
        document.replace("grammar-document", "other"),
        document.replace("start s", "start absent"),
    ] {
        assert!(parse_grammar_links(&malformed).is_err());
    }

    let flat = "(grammar (start s))\n(scanner foo (tokens bar) (operations))\n(rule s normal (seq (literal %C3%A9) any (literal x)))\n";
    let document = "grammar-document:\n  grammar\n    start s\n  scanner foo\n    tokens bar\n    (operations)\n  rule s normal\n    seq (literal %C3%A9) any\n      literal x\n";
    let original = parse_grammar_links(flat).unwrap();
    assert_eq!(render_grammar_links(&original), document);
    let restored = parse_grammar_links(document).unwrap();
    assert_eq!(render_flat_grammar_links(&restored), flat);
    let options = FeatureParseOptions::default();
    let parser = compile_feature_grammar(&restored, None, FeatureParseOptions::default()).unwrap();
    let result = parser.parse_tree("é!x".as_bytes(), &options).unwrap();
    assert!(result.ok);
    let tree = result.tree.unwrap();
    assert_eq!(source_text(&tree), "é!x");
    let baseline =
        compile_feature_grammar(&original, None, FeatureParseOptions::default()).unwrap();
    assert_eq!(
        tree,
        baseline
            .parse_tree("é!x".as_bytes(), &options)
            .unwrap()
            .tree
            .unwrap()
    );
    assert!(!parser.parse_tree("é!y".as_bytes(), &options).unwrap().ok);
}
