use std::collections::BTreeSet;
use std::sync::OnceLock;

use links_notation::{LiNo, ParserConfig, parse_lino_to_links_with_config};

use crate::link_network::LinkType;
use crate::lino_serialization::parse_link_type;

pub(crate) struct SelfDescriptionRoot {
    pub(crate) term: String,
    pub(crate) link_type: LinkType,
    pub(crate) references: Vec<String>,
}

pub(crate) fn self_description_roots() -> &'static [SelfDescriptionRoot] {
    static ROOTS: OnceLock<Vec<SelfDescriptionRoot>> = OnceLock::new();
    ROOTS.get_or_init(|| {
        let source = include_str!("data/self-description.lino");
        let declarations =
            parse_lino_to_links_with_config(source, &ParserConfig::without_comments())
                .expect("packaged self-description Links notation is valid");
        let roots: Vec<_> = declarations.into_iter().map(read_root).collect();
        let names: BTreeSet<_> = roots.iter().map(|root| root.term.as_str()).collect();
        assert_eq!(names.len(), roots.len(), "duplicate self-description root");
        assert!(
            roots
                .iter()
                .flat_map(|root| &root.references)
                .all(|term| names.contains(term.as_str())),
            "self-description reference must name a root"
        );
        roots
    })
}

fn read_root(declaration: LiNo<String>) -> SelfDescriptionRoot {
    let LiNo::Link {
        id: Some(term),
        values,
    } = declaration
    else {
        panic!("self-description root must be a named link");
    };
    let mut values = values.into_iter();
    let Some(LiNo::Link {
        id: Some(role),
        values: role_values,
    }) = values.next()
    else {
        panic!("self-description root must have a role");
    };
    let [LiNo::Ref(token)] = role_values.as_slice() else {
        panic!("self-description root role must be a single reference");
    };
    assert_eq!(role, "role", "unexpected self-description field");
    let link_type = parse_link_type(token).expect("self-description role must be a link type");
    let references: Vec<_> = values
        .map(|reference| match reference {
            LiNo::Ref(reference) => reference,
            LiNo::Link { .. } => panic!("self-description definition must contain root references"),
        })
        .collect();
    assert!(
        !term.is_empty() && !references.is_empty(),
        "invalid self-description root"
    );
    SelfDescriptionRoot {
        term,
        link_type,
        references,
    }
}

pub(crate) fn definition_expression(term: &str, references: &[String]) -> String {
    format!("({term}: {})", references.join(" "))
}

pub(crate) fn link_network_vocabulary() -> Vec<LiNo<String>> {
    parse_lino_to_links_with_config(
        include_str!("data/link-network-vocabulary.lino"),
        &ParserConfig::without_comments(),
    )
    .expect("packaged link network vocabulary is valid")
}
