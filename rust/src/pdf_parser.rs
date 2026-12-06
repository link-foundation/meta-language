//! PDF source parser: a byte-exact lossless network plus concept-tagged
//! document-structure links.
//!
//! Parsing starts from the built-in PDF source grammar, so every byte is
//! preserved in a concrete syntax tree and [`LinkNetwork::reconstruct_text`]
//! returns the input verbatim. On top of that syntax this module recovers the
//! document structure of the [text PDF profile](crate::document_formatting) and
//! interns it as additive `Concept`/`Object` links: one shared concept point
//! per role (`heading`, `paragraph`, `bullet-list`, `list-item`, `strong`,
//! `emphasis`, …) and one structure `Object` link per occurrence, referencing
//! both its parent structure node and the concept it instantiates.
//!
//! The structure links are purely additive tags: they carry no spans, are never
//! read back by reconstruction, and only enrich the network with the formatting
//! concepts required by issue #84 for bold/italic/heading/paragraph/list.

use crate::document_formatting::{BlockNode, InlineNode, parse_pdf_document};
use crate::{
    LinkId, LinkMetadata, LinkNetwork, LinkType, ParseConfiguration, structured_text_parser,
};

/// Parses PDF `text` into a lossless network enriched with concept-tagged
/// document-structure links.
pub fn parse(text: &str, language: &str, configuration: ParseConfiguration) -> LinkNetwork {
    enrich_formatting(
        structured_text_parser::parse_pdf(text, language, configuration),
        text,
        language,
    )
}

pub(crate) fn parse_bytes(
    text: &str,
    language: &str,
    configuration: ParseConfiguration,
) -> LinkNetwork {
    enrich_formatting(
        structured_text_parser::parse_pdf_source(text, language, configuration, true),
        text,
        language,
    )
}

fn enrich_formatting(mut network: LinkNetwork, text: &str, language: &str) -> LinkNetwork {
    let document = parse_pdf_document(text);
    if document.blocks.is_empty() {
        // Out-of-profile PDF: keep the byte-exact lossless network untagged.
        return network;
    }

    let Some(root) = document_link(&network) else {
        return network;
    };

    for block in &document.blocks {
        annotate_block(&mut network, root, block, language);
    }

    network
}

/// Finds the document root inserted by the PDF grammar parser.
fn document_link(network: &LinkNetwork) -> Option<LinkId> {
    network
        .links()
        .find(|link| link.metadata().link_type() == Some(LinkType::Document))
        .map(crate::Link::id)
}

fn annotate_block(network: &mut LinkNetwork, parent: LinkId, block: &BlockNode, language: &str) {
    let structure = insert_structure(network, parent, block.concept_id(), language);
    match block {
        BlockNode::Heading { children, .. } | BlockNode::Paragraph { children } => {
            annotate_inline(network, structure, children, language);
        }
        BlockNode::List { items, .. } => {
            for item in items {
                let list_item = insert_structure(network, structure, "list-item", language);
                annotate_inline(network, list_item, item, language);
            }
        }
    }
}

fn annotate_inline(
    network: &mut LinkNetwork,
    parent: LinkId,
    nodes: &[InlineNode],
    language: &str,
) {
    for node in nodes {
        if let InlineNode::Wrapped {
            concept, children, ..
        } = node
        {
            let structure = insert_structure(network, parent, concept, language);
            annotate_inline(network, structure, children, language);
        }
    }
}

/// Interns the shared concept point for `concept` and inserts a structure
/// `Object` link referencing both its `parent` node and that concept point.
fn insert_structure(
    network: &mut LinkNetwork,
    parent: LinkId,
    concept: &str,
    language: &str,
) -> LinkId {
    let concept_point = network.insert_typed_point(concept, LinkType::Concept, None);
    network.insert_link(
        [parent, concept_point],
        LinkMetadata::new()
            .with_link_type(LinkType::Object)
            .with_named(true)
            .with_term(concept)
            .with_language(language),
    )
}
