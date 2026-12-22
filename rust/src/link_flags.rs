use crate::link_network::vocabulary::{
    PARSE_STATUS_HAS_ERROR, PARSE_STATUS_IS_ERROR, PARSE_STATUS_IS_EXTRA, PARSE_STATUS_IS_MISSING,
};

/// Tree-sitter-compatible parse status flags modeled as link metadata.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkFlags {
    bits: u8,
}

impl LinkFlags {
    /// Clean link flags.
    #[must_use]
    pub const fn clean() -> Self {
        Self { bits: 0 }
    }

    /// Flags for an error link. Like tree-sitter's `has_error`, an error
    /// link also reports that it has an error.
    #[must_use]
    pub const fn error() -> Self {
        Self {
            bits: PARSE_STATUS_IS_ERROR | PARSE_STATUS_HAS_ERROR,
        }
    }

    /// Flags for a link that contains an error below it.
    #[must_use]
    pub const fn containing_error() -> Self {
        Self {
            bits: PARSE_STATUS_HAS_ERROR,
        }
    }

    /// Flags for a missing link, which also reports that it has an error.
    #[must_use]
    pub const fn missing() -> Self {
        Self {
            bits: PARSE_STATUS_IS_MISSING | PARSE_STATUS_HAS_ERROR,
        }
    }

    /// Flags for an extra/trivia link.
    #[must_use]
    pub const fn extra() -> Self {
        Self {
            bits: PARSE_STATUS_IS_EXTRA,
        }
    }

    /// Returns flags with the error and has-error bits enabled.
    #[must_use]
    pub const fn with_error(mut self) -> Self {
        self.bits |= PARSE_STATUS_IS_ERROR | PARSE_STATUS_HAS_ERROR;
        self
    }

    /// Returns flags with the containing-error bit enabled.
    #[must_use]
    pub const fn with_containing_error(mut self) -> Self {
        self.bits |= PARSE_STATUS_HAS_ERROR;
        self
    }

    /// Returns flags with the missing and has-error bits enabled.
    #[must_use]
    pub const fn with_missing(mut self) -> Self {
        self.bits |= PARSE_STATUS_IS_MISSING | PARSE_STATUS_HAS_ERROR;
        self
    }

    /// Returns flags with the extra/trivia bit enabled.
    #[must_use]
    pub const fn with_extra(mut self) -> Self {
        self.bits |= PARSE_STATUS_IS_EXTRA;
        self
    }

    /// Whether this link is an error link.
    #[must_use]
    pub const fn is_error(self) -> bool {
        self.bits & PARSE_STATUS_IS_ERROR != 0
    }

    /// Whether this link is, or contains, an error or missing link
    /// (tree-sitter `has_error` semantics).
    #[must_use]
    pub const fn has_error(self) -> bool {
        self.bits & PARSE_STATUS_HAS_ERROR != 0
    }

    /// Whether this link is missing from the source text.
    #[must_use]
    pub const fn is_missing(self) -> bool {
        self.bits & PARSE_STATUS_IS_MISSING != 0
    }

    /// Whether this link is extra source trivia.
    #[must_use]
    pub const fn is_extra(self) -> bool {
        self.bits & PARSE_STATUS_IS_EXTRA != 0
    }
}
