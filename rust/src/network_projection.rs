use crate::link_network::Link;
use crate::link_network::vocabulary::{
    ABSTRACT_SYNTAX, CONCRETE_SYNTAX, LOSSLESS, SEMANTIC, link_type_name,
};
use crate::translation::network_projection_rules::accept_network_projection_link;

/// View of a links network with lower-level data optionally stripped away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetworkProjection {
    /// Full lossless network, including all source-preservation links.
    Lossless,
    /// Concrete syntax view, including tokens, trivia, fields, and spans.
    ConcreteSyntax,
    /// Abstract syntax view, excluding lossless token and trivia links.
    AbstractSyntax,
    /// Meaning-focused view, keeping semantic, concept, type, and language links.
    Semantic,
}

impl NetworkProjection {
    /// Human-readable projection name.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Lossless => LOSSLESS,
            Self::ConcreteSyntax => CONCRETE_SYNTAX,
            Self::AbstractSyntax => ABSTRACT_SYNTAX,
            Self::Semantic => SEMANTIC,
        }
    }

    pub(crate) fn includes(self, link: &Link) -> bool {
        // Mechanical enum transport; the complete shared rule owns membership.
        let projection = match self {
            Self::Lossless => "Lossless",
            Self::ConcreteSyntax => "ConcreteSyntax",
            Self::AbstractSyntax => "AbstractSyntax",
            Self::Semantic => "Semantic",
        };
        let role = link.metadata().link_type().map_or("", link_type_name);
        accept_network_projection_link(projection, role)
    }
}
