use std::collections::BTreeSet;
use std::sync::OnceLock;

use links_notation::{LiNo, ParserConfig, parse_lino_to_links_with_config};

use crate::link_network::{LinkMetadata, LinkNetwork, LinkType};
use crate::lino_serialization::parse_link_type;

impl LinkNetwork {
    pub(super) fn seed_self_description(structural: bool) -> Self {
        let mut network = Self::new();
        let roots = self_description_roots();
        for root in roots {
            let definition =
                (!structural).then(|| definition_expression(&root.term, &root.references));
            network.insert_typed_point(&root.term, root.link_type, definition.as_deref());
        }

        for root in roots {
            let mut references = Vec::with_capacity(root.references.len() + 1);
            let id = network
                .find_term(&root.term)
                .expect("seeded self-description root exists");
            if !structural {
                references.push(id);
            }
            for reference in &root.references {
                references.push(
                    network
                        .find_term(reference)
                        .expect("seeded self-description reference exists"),
                );
            }

            if structural {
                network.set_references(id, &references);
            } else {
                network.insert_dynamic_link(
                    &references,
                    LinkMetadata::new().with_link_type(LinkType::Relation),
                );
            }
        }

        network
    }

    /// Serializes the seeded self-description roots as LiNo-style definition lines.
    #[must_use]
    pub fn self_description_text(&self) -> String {
        let mut output = String::new();
        for root in self_description_roots() {
            let Some(id) = self.find_term(&root.term) else {
                continue;
            };
            if let Some(definition) = self.definition_for(id) {
                output.push_str(definition);
            } else if let Some(link) = self.link(id) {
                let references = link
                    .references()
                    .iter()
                    .map(|reference| self.link(*reference)?.metadata().term().map(str::to_owned))
                    .collect::<Option<Vec<_>>>();
                let Some(references) = references.filter(|references| !references.is_empty())
                else {
                    continue;
                };
                output.push_str(&definition_expression(&root.term, &references));
            } else {
                continue;
            }
            output.push('\n');
        }
        output
    }
}

struct SelfDescriptionRoot {
    term: String,
    link_type: LinkType,
    references: Vec<String>,
}

fn self_description_roots() -> &'static [SelfDescriptionRoot] {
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

fn definition_expression(term: &str, references: &[String]) -> String {
    format!("({term}: {})", references.join(" "))
}

pub(super) fn link_network_vocabulary() -> Vec<LiNo<String>> {
    parse_lino_to_links_with_config(
        include_str!("data/link-network-vocabulary.lino"),
        &ParserConfig::without_comments(),
    )
    .expect("packaged link network vocabulary is valid")
}
