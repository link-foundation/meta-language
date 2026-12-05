use std::collections::BTreeSet;

use meta_language::structured_data_links::encode_structured_data_links_ordered_with_structural_scalars;
use meta_language::{
    LinkId, LinkMetadata, LinkNetwork, LinkQuery, LinkType, StructuredDataValue, SubstitutionRule,
    decode_structured_data_links_ordered, read_structured_data_lino_ordered,
};

use super::issue_195_observations::{Observation, record_in_native_test_artifacts};

const FIXTURE_FILE: &str = "parity/fixtures/link-structure.lino";
const FIXTURE: &str = include_str!("../../../parity/fixtures/link-structure.lino");

fn observe(section: &str, test_name: &str) {
    let file = if section == "Scalars" {
        "parity/fixtures/structural-scalars.lino"
    } else {
        FIXTURE_FILE
    };
    record_in_native_test_artifacts(&Observation {
        requirement_id: &format!("I195-LINK-STRUCTURE-{}", section.to_ascii_uppercase()),
        suffix: "behavior",
        fixture_id: &format!("link-structure:{}", section.to_ascii_lowercase()),
        fixture_file: file,
        assertions: &[&format!("linkStructure{section}")],
        test_name,
    });
}

#[test]
fn structural_identity_invariant_under_named_cyclic_unfoldings() {
    let graph = LinkNetwork::from_lino(FIXTURE).unwrap();
    let identity = |term| {
        graph
            .structural_identity(graph.find_term(term).unwrap())
            .unwrap()
    };
    assert_eq!(identity("Type"), "link structure 1 [[\"relation\",0,0]]");
    for term in ["first", "second", "тип"] {
        assert_eq!(identity(term), identity("Type"));
    }
    assert_eq!(
        identity("left"),
        "link structure 1 [[\"relation\",1,0],[\"concept\"]]"
    );
    assert_eq!(
        identity("right"),
        "link structure 1 [[\"relation\",0,1],[\"concept\"]]"
    );
    assert_ne!(identity("mixed"), identity("Type"));
    let reversed = FIXTURE.lines().rev().collect::<Vec<_>>().join("\n");
    let reversed = LinkNetwork::from_lino(&reversed).unwrap();
    for term in ["left", "Type"] {
        assert_eq!(
            reversed
                .structural_identity(reversed.find_term(term).unwrap())
                .unwrap(),
            identity(term)
        );
    }
    observe(
        "Identity",
        "structural_identity_invariant_under_named_cyclic_unfoldings",
    );
}

#[test]
fn structural_insertion_reuses_anonymous_links_and_observes_graph_mutations() {
    let mut graph = LinkNetwork::from_lino(FIXTURE).unwrap();
    let kind = graph.find_term("Type").unwrap();
    let first = graph.find_term("first").unwrap();
    let leaf = graph.find_term("leaf").unwrap();
    let missing = LinkId::from_u64(1000);
    graph.insert_link(
        [missing],
        LinkMetadata::new().with_link_type(LinkType::Relation),
    );
    let before = graph.len();
    assert_eq!(
        graph
            .find_structural_link(&[kind], LinkType::Relation)
            .unwrap(),
        None
    );
    assert_eq!(graph.len(), before);
    let edge = graph
        .insert_structural_link(&[kind], LinkType::Relation)
        .unwrap();
    assert_eq!(
        graph
            .find_structural_link(&[first], LinkType::Relation)
            .unwrap(),
        Some(edge)
    );
    assert_eq!(
        graph
            .insert_structural_link(&[first], LinkType::Relation)
            .unwrap(),
        edge
    );
    assert_eq!(graph.len(), before + 1);
    assert_ne!(
        graph
            .insert_structural_link(&[first], LinkType::Link)
            .unwrap(),
        edge
    );
    let identity = graph.structural_identity(edge).unwrap();
    graph.apply_substitution(&SubstitutionRule::new([kind], [leaf]));
    assert_ne!(graph.structural_identity(edge).unwrap(), identity);
    assert_eq!(
        graph
            .find_structural_link(&[first], LinkType::Relation)
            .unwrap(),
        None
    );
    assert_ne!(
        graph
            .insert_structural_link(&[first], LinkType::Relation)
            .unwrap(),
        edge
    );
    assert!(graph.structural_identity(missing).is_err());
    let before_failure = graph.to_lino();
    assert!(
        graph
            .insert_structural_link(&[missing], LinkType::Relation)
            .is_err()
    );
    assert_eq!(graph.to_lino(), before_failure);
    let mut declared =
        LinkNetwork::from_lino("(1: 1 (meta: (t: concept)))\n(named: 1 (meta: (t: relation)))\n")
            .unwrap();
    let leaf = LinkId::from_u64(1);
    assert_eq!(
        declared
            .find_structural_link(&[leaf], LinkType::Relation)
            .unwrap(),
        None
    );
    assert_ne!(
        declared
            .insert_structural_link(&[leaf], LinkType::Relation)
            .unwrap(),
        declared.find_term("named").unwrap()
    );
    observe(
        "Insertion",
        "structural_insertion_reuses_anonymous_links_and_observes_graph_mutations",
    );
}

#[test]
fn named_links_round_trip_cycles_and_numeric_references() {
    let graph = LinkNetwork::from_lino(FIXTURE).unwrap();
    let named = graph.to_lino_with_named_identifiers();
    for line in [
        "(Type: Type Type (meta:",
        "(mixed: Type 1 (meta:",
        "(~%D1%82%D0%B8%D0%BF: ",
    ] {
        assert!(named.lines().any(|statement| statement.starts_with(line)));
    }
    let restored = LinkNetwork::from_lino(&named).unwrap();
    for term in ["Type", "leaf", "mixed", "тип"] {
        assert_eq!(
            restored
                .structural_identity(restored.find_term(term).unwrap())
                .unwrap(),
            graph
                .structural_identity(graph.find_term(term).unwrap())
                .unwrap()
        );
    }
    let mixed = restored.link(restored.find_term("mixed").unwrap()).unwrap();
    assert_eq!(mixed.references()[1], LinkId::from_u64(1));
    assert_eq!(
        LinkNetwork::from_lino(&graph.to_lino()).unwrap().to_lino(),
        graph.to_lino()
    );
    assert!(LinkNetwork::from_lino("same: same\nsame: same same\n").is_err());
    assert!(LinkNetwork::from_lino("root: missing\n").is_err());
    assert!(LinkNetwork::from_lino("root: 9007199254740991.1\n").is_err());
    let escaped_number =
        LinkNetwork::from_lino("~9007199254740991.1: ~9007199254740991.1\n").unwrap();
    assert_eq!(
        escaped_number.find_term("9007199254740991.1"),
        Some(LinkId::from_u64(1))
    );
    assert!(
        escaped_number
            .to_lino_with_named_identifiers()
            .starts_with("(~9007199254740991.1:")
    );
    let labeled =
        LinkNetwork::from_lino("(Root: Root (meta: (t: relation) (n: 0) (term: display)))\n")
            .unwrap();
    assert_eq!(
        labeled
            .link(labeled.find_term("Root").unwrap())
            .unwrap()
            .metadata()
            .term(),
        Some("display")
    );
    assert_eq!(
        LinkNetwork::from_lino(&labeled.to_lino_with_named_identifiers())
            .unwrap()
            .find_term("Root"),
        Some(LinkId::from_u64(1))
    );
    let colliding = LinkNetwork::from_lino(
        "Root: Root\n(8: (meta: (t: concept) (n: 1) (term: Root) (reg: 1)))\n",
    )
    .unwrap();
    assert_eq!(colliding.find_term("Root"), Some(LinkId::from_u64(1)));
    let restored = LinkNetwork::from_lino(&colliding.to_lino_with_named_identifiers()).unwrap();
    assert_eq!(restored.find_term("Root"), Some(LinkId::from_u64(1)));
    let distinct = LinkNetwork::from_lino(concat!(
        "(Root: Root (meta: (t: relation) (n: 1) (term: new%20display)))\n",
        "(8: (meta: (t: concept) (n: 1) (term: Root) (reg: 1)))\n",
    ))
    .unwrap();
    let numeric_archive = distinct.to_lino();
    assert!(numeric_archive.starts_with(
        "(1: 1 (meta: (t: relation) (n: 1) (term: new%20display) (declared-name: Root)))\n"
    ));
    let archived = LinkNetwork::from_lino(&numeric_archive).unwrap();
    let root = archived.find_term("Root").unwrap();
    assert_eq!(root, LinkId::from_u64(1));
    assert_eq!(
        archived.link(root).unwrap().metadata().term(),
        Some("new display")
    );
    assert_eq!(
        archived
            .link(LinkId::from_u64(8))
            .unwrap()
            .metadata()
            .term(),
        Some("Root")
    );
    assert_eq!(archived.to_lino(), numeric_archive);
    for (archive, error) in [
        (
            "(1: (meta: (declared-name: Root)))\n(8: (meta: (declared-name: Root)))\n",
            "duplicate declared name",
        ),
        (
            "(1: (meta: (declared-name: Root)))\n(1: (meta: (n: 0)))\n",
            "duplicate link id",
        ),
    ] {
        assert!(
            LinkNetwork::from_lino(archive)
                .unwrap_err()
                .to_string()
                .contains(error)
        );
    }
    observe(
        "Names",
        "named_links_round_trip_cycles_and_numeric_references",
    );
}

#[test]
fn cyclic_graph_query_and_substitution_match_finite_patterns() {
    let mut graph = LinkNetwork::from_lino(FIXTURE).unwrap();
    let first = graph.find_term("first").unwrap();
    let second = graph.find_term("second").unwrap();
    let leaf = graph.find_term("leaf").unwrap();
    let kind = graph.find_term("Type").unwrap();
    assert!(
        graph
            .find(&LinkQuery::by_type(LinkType::Relation))
            .iter()
            .any(|found| found.link_id() == first)
    );
    let report = graph.apply_substitution(&SubstitutionRule::new([first, first], [leaf, first]));
    assert_eq!(report.updated(), &[second]);
    assert_ne!(
        graph.structural_identity(first).unwrap(),
        graph.structural_identity(kind).unwrap()
    );
    observe(
        "Cycles",
        "cyclic_graph_query_and_substitution_match_finite_patterns",
    );
}

#[test]
fn self_description_bootstrap_loads_structural_root_definitions() {
    assert!(
        LinkNetwork::from_lino(FIXTURE)
            .unwrap()
            .find_term("Type")
            .is_some()
    );
    assert_eq!(
        include_str!("../../../js/src/data/self-description.lino"),
        include_str!("../../src/data/self-description.lino")
    );
    let legacy = LinkNetwork::self_describing_archive();
    let kind = legacy.find_term("Type").unwrap();
    assert!(legacy.links().any(
        |link| link.metadata().link_type() == Some(LinkType::Relation)
            && link.references() == [kind; 3]
    ));
    assert!(
        legacy
            .self_description_text()
            .lines()
            .any(|line| line == "(Type: Type Type)")
    );
    let restored = LinkNetwork::from_lino(&legacy.to_lino_with_named_identifiers()).unwrap();
    assert_eq!(
        restored.self_description_text(),
        legacy.self_description_text()
    );
    let structural = LinkNetwork::self_describing();
    let kind = structural.find_term("Type").unwrap();
    let link = structural.link(kind).unwrap();
    assert_eq!(link.references(), &[kind; 2]);
    assert_eq!(link.metadata().definition(), None);
    assert_eq!(
        structural.self_description_text(),
        legacy.self_description_text()
    );
    observe(
        "Bootstrap",
        "self_description_bootstrap_loads_structural_root_definitions",
    );
}

#[test]
fn vocabulary_groups_reference_published_roles_and_tokens() {
    assert!(
        LinkNetwork::from_lino(FIXTURE)
            .unwrap()
            .find_term("Type")
            .is_some()
    );
    assert_eq!(
        include_str!("../../../js/src/data/link-network-vocabulary.lino"),
        include_str!("../../src/data/link-network-vocabulary.lino")
    );
    let graph = LinkNetwork::self_describing();
    let terms = |term| {
        graph
            .link(graph.find_term(term).unwrap())
            .unwrap()
            .references()
            .iter()
            .map(|&reference| graph.link(reference).unwrap().metadata().term().unwrap())
            .collect::<Vec<_>>()
    };
    let expected: [(&str, &[&str]); 6] = [
        ("link-types Dynamic", &["link", "Link"]),
        ("metadata-fields definition", &["def"]),
        ("parse-status is-extra", &["8"]),
        ("projection-names ConcreteSyntax", &["concrete syntax"]),
        (
            "translation-rule-vocabulary rule-term",
            &["translation-rule"],
        ),
        (
            "former-concept-identifiers grammar.empty",
            &["grammar.empty-expression"],
        ),
    ];
    assert_eq!(
        terms("link network vocabulary"),
        expected.map(|(entry, _)| entry.split_once(' ').unwrap().0)
    );
    for (entry, tokens) in expected {
        assert_eq!(
            terms(entry),
            tokens
                .iter()
                .map(|token| format!("vocabulary token {token}"))
                .collect::<Vec<_>>()
        );
    }
    observe(
        "Vocabulary",
        "vocabulary_groups_reference_published_roles_and_tokens",
    );
}

#[test]
fn structural_field_roles_use_references_on_label_and_relation() {
    let mut graph = LinkNetwork::from_lino(FIXTURE).unwrap();
    let parent = graph.find_term("Type").unwrap();
    let child = graph.find_term("leaf").unwrap();
    let relation = graph
        .insert_structural_field(parent, "example field", child)
        .unwrap();
    let label = graph.find_term("example field").unwrap();
    assert_eq!(
        graph.link(relation).unwrap().references(),
        &[parent, label, child]
    );
    let label_link = graph.link(label).unwrap();
    assert_eq!(label_link.references(), &[label; 2]);
    assert_eq!(label_link.metadata().definition(), None);
    let before = graph.to_lino();
    assert!(
        graph
            .insert_structural_field(parent, "Type", child)
            .is_err()
    );
    assert_eq!(graph.to_lino(), before);
    observe(
        "Fields",
        "structural_field_roles_use_references_on_label_and_relation",
    );
}

#[test]
fn structural_scalar_values_round_trip_exact_bits_and_code_units() {
    use StructuredDataValue::{Array, Boolean, Null, Number, Object, String};
    let archive = include_str!("../../../parity/fixtures/structural-scalars.lino");
    let value = Object(vec![(
        "leaf".encode_utf16().collect(),
        Array(vec![
            Boolean(true),
            Boolean(false),
            Null,
            Number(-0.0),
            Number(f64::from_bits(1)),
            Number(1.25),
            String(vec![]),
            String(vec![0x03bb, 0xd800]),
        ]),
    )]);
    let encoded = encode_structured_data_links_ordered_with_structural_scalars(&value).unwrap();
    assert!(
        encoded
            .network
            .links()
            .all(|link| link.metadata().definition().is_none())
    );
    assert_eq!(
        decode_structured_data_links_ordered(&encoded.network, encoded.root).unwrap(),
        value
    );
    assert_eq!(encoded.network.to_lino(), archive);
    let restored = read_structured_data_lino_ordered(archive).unwrap();
    assert_eq!(restored, value);
    let Object(entries) = restored else {
        panic!("expected object");
    };
    let Array(values) = &entries[0].1 else {
        panic!("expected array");
    };
    let Number(zero) = values[3] else {
        panic!("expected number");
    };
    assert_eq!(zero.to_bits(), (-0.0_f64).to_bits());
    let one = encoded
        .network
        .links()
        .find(|link| {
            link.metadata().term() == Some("binary digit") && !link.references().is_empty()
        })
        .unwrap();
    let malformed = archive.replace(
        &format!("({}: {} ", one.id(), one.references()[0]),
        &format!("({0}: {0} ", one.id()),
    );
    assert!(read_structured_data_lino_ordered(&malformed).is_err());
    observe(
        "Scalars",
        "structural_scalar_values_round_trip_exact_bits_and_code_units",
    );
}

#[test]
fn self_description_contains_common_roots() {
    let network = LinkNetwork::self_describing_archive();
    let root_terms = self_description_root_terms();
    let root_term_set = root_terms.iter().copied().collect::<BTreeSet<_>>();

    for term in root_terms {
        let id = network.find_term(term).expect("root term exists");
        let link = network.link(id).expect("root link exists");
        assert_eq!(link.references(), &[id], "{term} should be a point link");

        let definition = network.definition_for(id).expect("root definition");
        let referenced_terms = referenced_root_terms(definition, &root_term_set);
        assert!(
            !referenced_terms.is_empty(),
            "{term} definition should reference root terms"
        );
        assert_controlled_definition(definition, &root_term_set);
        for referenced_term in referenced_terms {
            assert!(
                network.find_term(&referenced_term).is_some(),
                "{term} definition references undefined term: {referenced_term}"
            );
        }
    }

    let point = network.find_term("point").expect("point term");
    assert_eq!(network.definition_for(point), Some("(point: point point)"));

    let rml_type = network.find_term("Type").expect("Type term");
    assert_eq!(network.definition_for(rml_type), Some("(Type: Type Type)"));
}

#[test]
fn self_description_definition_links_reference_only_roots() {
    let network = LinkNetwork::self_describing_archive();
    let root_terms = self_description_root_terms();
    let root_ids = root_terms
        .iter()
        .map(|term| network.find_term(term).expect("root term exists"))
        .collect::<BTreeSet<_>>();

    for term in root_terms {
        let root = network.find_term(term).expect("root term exists");
        let expected_references = definition_link_references(&network, term);
        let definition_link = network
            .links()
            .find(|link| {
                link.metadata().link_type() == Some(LinkType::Relation)
                    && link.references() == expected_references.as_slice()
            })
            .unwrap_or_else(|| panic!("missing structural definition link for {term}"));

        assert_eq!(definition_link.references()[0], root);
        assert!(
            definition_link
                .references()
                .iter()
                .all(|reference| root_ids.contains(reference))
        );
    }
}

#[test]
fn self_description_term_labels_are_only_roots() {
    let network = LinkNetwork::self_describing_archive();
    let root_terms = self_description_root_terms()
        .iter()
        .copied()
        .collect::<BTreeSet<_>>();

    for term in network.links().filter_map(|link| link.metadata().term()) {
        assert!(
            root_terms.contains(term),
            "self-description term label should be a seeded root: {term}"
        );
    }
}

const fn self_description_root_terms() -> &'static [&'static str] {
    &[
        "link",
        "reference",
        "relation link",
        "language",
        "grammar",
        "type",
        "Type",
        "concept",
        "point",
        "field",
        "trivia",
        "region",
        "object",
    ]
}

fn referenced_root_terms(definition: &str, root_terms: &BTreeSet<&str>) -> Vec<String> {
    let (_remaining, references) = remove_controlled_terms(definition, root_terms);
    references
}

fn assert_controlled_definition(definition: &str, root_terms: &BTreeSet<&str>) {
    let (remaining, _references) = remove_controlled_terms(definition, root_terms);
    let external_text = remaining
        .chars()
        .filter(|character| !matches!(character, '(' | ')' | ':' | ' ' | '\t'))
        .collect::<String>();

    assert!(
        external_text.is_empty(),
        "definition contains vocabulary outside seeded roots: {definition}"
    );
}

fn remove_controlled_terms(definition: &str, root_terms: &BTreeSet<&str>) -> (String, Vec<String>) {
    let mut remaining = definition.to_string();
    let mut references = Vec::new();

    for term in root_terms_by_length(root_terms) {
        while let Some(start) = remaining.find(term) {
            references.push(term.to_string());
            remaining.replace_range(start..start + term.len(), &" ".repeat(term.len()));
        }
    }

    (remaining, references)
}

fn root_terms_by_length<'a>(root_terms: &'a BTreeSet<&'a str>) -> Vec<&'a str> {
    let mut terms = root_terms.iter().copied().collect::<Vec<_>>();
    terms.sort_by(|left, right| right.len().cmp(&left.len()).then_with(|| left.cmp(right)));
    terms
}

fn definition_link_references(network: &LinkNetwork, term: &str) -> Vec<meta_language::LinkId> {
    let mut references = Vec::new();
    references.push(network.find_term(term).expect("root term exists"));
    references.extend(expected_definition_terms(term).iter().map(|reference| {
        network
            .find_term(reference)
            .expect("referenced root exists")
    }));
    references
}

fn expected_definition_terms(term: &str) -> &'static [&'static str] {
    match term {
        "link" => &["reference", "reference"],
        "reference" => &["link", "link"],
        "relation link" | "object" => &["link", "reference"],
        "language" => &["grammar", "concept"],
        "grammar" => &["language", "relation link"],
        "type" => &["Type", "concept"],
        "Type" => &["Type", "Type"],
        "concept" => &["link", "language"],
        "point" => &["point", "point"],
        "field" => &["relation link", "reference"],
        "trivia" => &["region", "link"],
        "region" => &["language", "link"],
        unknown => panic!("unexpected self-description root term: {unknown}"),
    }
}
