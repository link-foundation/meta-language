//! Lossless serialization of a [`LinkNetwork`] to and from links-notation text.
//!
//! [`LinkNetwork::to_lino`] projects every link in the network onto a single
//! canonical links-notation statement, keyed by the link's numeric identifier
//! (a doublets-style id discipline shared by text and future binary storage).
//! [`LinkNetwork::from_lino`] reconstructs the exact same network from that
//! text. The pair forms a round-trip: `from_lino(to_lino(n))` is isomorphic to
//! `n` for any network, covering references, names, types, terms, definitions,
//! languages, source spans, parse flags, and term registration.
//!
//! The emitted dialect is plain links-notation accepted by the
//! [`links_notation`] 0.22 crate, so other ecosystem parsers can consume the
//! output. Each statement has the shape:
//!
//! ```text
//! (<id>: <ref> ... (meta: (t: <type>) (n: <0|1>) (term: <pct>) ...))
//! ```
//!
//! where references are decimal link ids and the trailing `meta` sublink
//! carries metadata, including a declared name when present. String payloads
//! are percent-encoded so they always form a single escape-free reference token,
//! sidestepping the crate's quote-escaping edge cases. The `meta` keys are
//! non-numeric, so they never collide with numeric reference ids, and the
//! references (`Ref` nodes) are structurally distinct from the `meta` sublink
//! (a `Link` node) in the parsed AST.
//!
//! This is distinct from [`LinkNetwork::parse`] with the `"LiNo"` language,
//! which interprets human-authored links-notation into a fresh semantic
//! network. `to_lino`/`from_lino` are an exact serialization pair for an
//! already-built network.

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt;
use std::fmt::Write as _;
use std::sync::Arc;

use links_notation::{LiNo, ParserConfig, parse_lino_to_links_with_config};

use crate::link_flags::LinkFlags;
use crate::link_network::vocabulary::{
    METADATA_DECLARED_NAME, METADATA_DEFINITION, METADATA_ENVELOPE, METADATA_FLAGS,
    METADATA_LANGUAGE, METADATA_NAMED, METADATA_REGISTERED, METADATA_ROLE, METADATA_SPAN,
    METADATA_TERM, PARSE_STATUS_HAS_ERROR, PARSE_STATUS_IS_ERROR, PARSE_STATUS_IS_EXTRA,
    PARSE_STATUS_IS_MISSING, link_type_for_token,
};
use crate::link_network::{Link, LinkId, LinkMetadata, LinkNetwork, LinkType};
use crate::source::{ByteRange, Point, SourceSpan};

mod names;
use names::{NamedIdentities, decode_name, encode_name, has_names, is_numeric, unidentified};

/// Error returned when [`LinkNetwork::from_lino`] cannot reconstruct a network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinoSerializationError {
    /// The text could not be parsed as links-notation.
    Parse(String),
    /// The text parsed but did not match the serialization schema.
    Structure(String),
}

impl fmt::Display for LinoSerializationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(message) => write!(formatter, "links-notation parse error: {message}"),
            Self::Structure(message) => {
                write!(formatter, "serialization structure error: {message}")
            }
        }
    }
}

impl Error for LinoSerializationError {}

impl LinkNetwork {
    /// Serializes the entire network to canonical links-notation text.
    ///
    /// Every link becomes one statement keyed by its numeric id. The output is
    /// accepted by the [`links_notation`] crate parser and round-trips back
    /// through [`LinkNetwork::from_lino`].
    #[must_use]
    pub fn to_lino(&self) -> String {
        self.write_lino(false)
    }

    /// Writes registered names as symbolic identifiers wherever available.
    /// Unnamed links retain their decimal references.
    #[must_use]
    pub fn to_lino_with_named_identifiers(&self) -> String {
        self.write_lino(true)
    }

    fn write_lino(&self, symbolic: bool) -> String {
        let registered: BTreeSet<u64> = self.terms.values().map(|id| id.0).collect();
        let mut names = BTreeMap::new();
        let mut used_names = BTreeSet::new();
        for (name, id) in &self.declared_names {
            if self.links.contains_key(id) {
                let name = if symbolic {
                    used_names.insert(name.as_ref());
                    encode_name(name)
                } else {
                    name.to_string()
                };
                names.insert(id.0, name);
            }
        }
        if symbolic {
            for link in self.links.values() {
                if registered.contains(&link.id.0)
                    && !names.contains_key(&link.id.0)
                    && let Some(term) = link.metadata.term()
                    && used_names.insert(term)
                {
                    names.insert(link.id.0, encode_name(term));
                }
            }
        }
        let identifier_names = symbolic.then_some(&names);
        let mut output = String::new();
        for link in self.links.values() {
            let declared_name = if symbolic {
                None
            } else {
                names.get(&link.id.0).map(String::as_str)
            };
            encode_link(
                link,
                registered.contains(&link.id.0),
                identifier_names,
                declared_name,
                &mut output,
            );
            output.push('\n');
        }
        output
    }

    /// Reconstructs a numeric archive or a network of flat named definitions.
    ///
    /// # Errors
    ///
    /// Returns [`LinoSerializationError`] when the text is not valid
    /// links-notation or does not match the serialization schema.
    pub fn from_lino(text: &str) -> Result<Self, LinoSerializationError> {
        let statements = parse_lino_to_links_with_config(text, &ParserConfig::without_comments())
            .map_err(|error| LinoSerializationError::Parse(error.to_string()))?;
        let named = has_names(&statements)
            .then(|| NamedIdentities::read(&statements))
            .transpose()?;
        let resolve = |token: &str| {
            named
                .as_ref()
                .map_or_else(|| parse_u64(token), |identities| identities.resolve(token))
        };
        let mut network = Self::new();
        let mut duplicate_link_id = None;
        for statement in &statements {
            let (id, values) = match statement {
                LiNo::Link {
                    id: Some(id),
                    values,
                } => (id, values.as_slice()),
                LiNo::Ref(id) if named.is_some() => (id, &[][..]),
                _ => return Err(unidentified()),
            };
            let link_id = LinkId(resolve(id)?);
            let name = (!is_numeric(id)).then(|| decode_name(id)).transpose()?;
            let mut references = Vec::new();
            let mut meta_values: Option<&Vec<LiNo<String>>> = None;
            for value in values {
                match value {
                    LiNo::Ref(reference) => references.push(LinkId(resolve(reference)?)),
                    LiNo::Link {
                        id: Some(key),
                        values: fields,
                    } if key == METADATA_ENVELOPE => {
                        if named.is_some() && meta_values.is_some() {
                            return Err(LinoSerializationError::Structure(
                                "duplicate meta sublink".to_owned(),
                            ));
                        }
                        meta_values = Some(fields);
                    }
                    LiNo::Link { .. } => {
                        return Err(LinoSerializationError::Structure(
                            "statement values must be references or a meta sublink".to_string(),
                        ));
                    }
                }
            }
            let (metadata, registered, archived_name) = if let Some(fields) = meta_values {
                decode_meta(fields, named.is_some())?
            } else if named.is_some() {
                let kind = if references.is_empty() {
                    LinkType::Concept
                } else {
                    LinkType::Relation
                };
                let metadata = LinkMetadata::new().with_link_type(kind);
                if let Some(name) = &name {
                    (
                        metadata.with_named(true).with_term(name.as_str()),
                        true,
                        None,
                    )
                } else {
                    (metadata, false, None)
                }
            } else {
                return Err(LinoSerializationError::Structure(
                    "statement is missing its meta sublink".to_owned(),
                ));
            };
            if registered && let Some(term) = metadata.term() {
                network.terms.insert(Arc::from(term), link_id);
            }
            if let Some(name) = name.or(archived_name)
                && network
                    .declared_names
                    .insert(Arc::from(name.as_str()), link_id)
                    .is_some()
            {
                return Err(LinoSerializationError::Structure(format!(
                    "duplicate declared name `{name}`"
                )));
            }
            network.next_id = network.next_id.max(link_id.0.saturating_add(1));
            let previous = network.links.insert(
                link_id,
                Arc::new(Link {
                    id: link_id,
                    references: Arc::from(references),
                    metadata,
                }),
            );
            if previous.is_some() {
                duplicate_link_id = Some(link_id);
            }
        }
        if let Some(id) = duplicate_link_id
            && !network.declared_names.is_empty()
        {
            return Err(LinoSerializationError::Structure(format!(
                "duplicate link id `{id}`"
            )));
        }
        Ok(network)
    }
}

/// Writes one `(<id>: <refs> (meta: ...))` statement into `output`.
fn encode_link(
    link: &Link,
    registered: bool,
    names: Option<&BTreeMap<u64, String>>,
    declared_name: Option<&str>,
    output: &mut String,
) {
    output.push('(');
    write_identifier(link.id.0, names, output);
    output.push(':');
    for reference in link.references.iter() {
        output.push(' ');
        write_identifier(reference.0, names, output);
    }
    write!(output, " ({METADATA_ENVELOPE}:").expect("writing to a String never fails");
    let metadata = &link.metadata;
    if let Some(link_type) = metadata.link_type() {
        write!(output, " ({METADATA_ROLE}: {link_type})").expect("writing to a String never fails");
    }
    write!(
        output,
        " ({METADATA_NAMED}: {})",
        u8::from(metadata.is_named())
    )
    .expect("writing to a String never fails");
    if let Some(term) = metadata.term() {
        write!(output, " ({METADATA_TERM}: {})", percent_encode(term))
            .expect("writing to a String never fails");
    }
    if let Some(definition) = metadata.definition() {
        write!(
            output,
            " ({METADATA_DEFINITION}: {})",
            percent_encode(definition)
        )
        .expect("writing to a String never fails");
    }
    if let Some(language) = metadata.language() {
        write!(
            output,
            " ({METADATA_LANGUAGE}: {})",
            percent_encode(language)
        )
        .expect("writing to a String never fails");
    }
    if let Some(span) = metadata.span() {
        let byte_range = span.byte_range();
        let start = span.start_point();
        let end = span.end_point();
        write!(
            output,
            " ({METADATA_SPAN}: {} {} {} {} {} {})",
            byte_range.start(),
            byte_range.end(),
            start.row(),
            start.column(),
            end.row(),
            end.column(),
        )
        .expect("writing to a String never fails");
    }
    let bits = flag_bits(metadata.flags());
    if bits != 0 {
        write!(output, " ({METADATA_FLAGS}: {bits})").expect("writing to a String never fails");
    }
    if registered {
        write!(output, " ({METADATA_REGISTERED}: 1)").expect("writing to a String never fails");
    }
    if let Some(name) = declared_name {
        write!(
            output,
            " ({METADATA_DECLARED_NAME}: {})",
            percent_encode(name)
        )
        .expect("writing to a String never fails");
    }
    output.push_str("))");
}

fn write_identifier(id: u64, names: Option<&BTreeMap<u64, String>>, output: &mut String) {
    if let Some(name) = names.and_then(|names| names.get(&id)) {
        output.push_str(name);
    } else {
        write!(output, "{id}").expect("writing to a String never fails");
    }
}

/// Decodes metadata, term registration, and the declared name in a numeric archive.
fn decode_meta(
    fields: &[LiNo<String>],
    named_profile: bool,
) -> Result<(LinkMetadata, bool, Option<String>), LinoSerializationError> {
    let mut metadata = LinkMetadata::new();
    let mut registered = false;
    let mut declared_name = None;
    let mut flag_bits = 0u8;
    for field in fields {
        let LiNo::Link {
            id: Some(key),
            values,
        } = field
        else {
            return Err(LinoSerializationError::Structure(
                "meta field must be an identified link".to_string(),
            ));
        };
        match key.as_str() {
            METADATA_ROLE => {
                metadata = metadata.with_link_type(parse_link_type(single_ref(values)?)?);
            }
            METADATA_NAMED => metadata = metadata.with_named(single_ref(values)? == "1"),
            METADATA_TERM => metadata = metadata.with_term(percent_decode(single_ref(values)?)?),
            METADATA_DEFINITION => {
                metadata = metadata.with_definition(percent_decode(single_ref(values)?)?);
            }
            METADATA_LANGUAGE => {
                metadata = metadata.with_language(percent_decode(single_ref(values)?)?);
            }
            METADATA_SPAN => metadata = metadata.with_span(parse_span(values)?),
            METADATA_FLAGS => flag_bits = parse_u8(single_ref(values)?)?,
            METADATA_REGISTERED => registered = true,
            METADATA_DECLARED_NAME => {
                if named_profile || declared_name.is_some() {
                    return Err(LinoSerializationError::Structure(
                        "unexpected declared name field".to_owned(),
                    ));
                }
                declared_name = Some(percent_decode(single_ref(values)?)?);
            }
            other => {
                return Err(LinoSerializationError::Structure(format!(
                    "unknown meta field `{other}`"
                )));
            }
        }
    }
    if flag_bits != 0 {
        let mut flags = LinkFlags::clean();
        if flag_bits & PARSE_STATUS_IS_ERROR != 0 {
            flags = flags.with_error();
        }
        if flag_bits & PARSE_STATUS_HAS_ERROR != 0 {
            flags = flags.with_containing_error();
        }
        if flag_bits & PARSE_STATUS_IS_MISSING != 0 {
            flags = flags.with_missing();
        }
        if flag_bits & PARSE_STATUS_IS_EXTRA != 0 {
            flags = flags.with_extra();
        }
        metadata = metadata.with_flags(flags);
    }
    Ok((metadata, registered, declared_name))
}

/// Packs the four parse-status bits into a single byte.
fn flag_bits(flags: LinkFlags) -> u8 {
    (u8::from(flags.is_error()) * PARSE_STATUS_IS_ERROR)
        | (u8::from(flags.has_error()) * PARSE_STATUS_HAS_ERROR)
        | (u8::from(flags.is_missing()) * PARSE_STATUS_IS_MISSING)
        | (u8::from(flags.is_extra()) * PARSE_STATUS_IS_EXTRA)
}

/// Builds a [`SourceSpan`] from the six decimal values of a `span` field.
fn parse_span(values: &[LiNo<String>]) -> Result<SourceSpan, LinoSerializationError> {
    if values.len() != 6 {
        return Err(LinoSerializationError::Structure(
            "span field requires six numbers".to_string(),
        ));
    }
    let mut numbers = [0usize; 6];
    for (slot, value) in numbers.iter_mut().zip(values) {
        let LiNo::Ref(reference) = value else {
            return Err(LinoSerializationError::Structure(
                "span field values must be numbers".to_string(),
            ));
        };
        *slot = reference.parse().map_err(|_| {
            LinoSerializationError::Structure(format!("invalid span number `{reference}`"))
        })?;
    }
    Ok(SourceSpan::new(
        ByteRange::new(numbers[0], numbers[1]),
        Point::new(numbers[2], numbers[3]),
        Point::new(numbers[4], numbers[5]),
    ))
}

/// Returns the single reference held by a one-value meta field.
fn single_ref(values: &[LiNo<String>]) -> Result<&str, LinoSerializationError> {
    match values {
        [LiNo::Ref(reference)] => Ok(reference),
        _ => Err(LinoSerializationError::Structure(
            "meta field must hold exactly one reference".to_string(),
        )),
    }
}

/// Maps a link-type token back to its [`LinkType`] variant.
pub(crate) fn parse_link_type(token: &str) -> Result<LinkType, LinoSerializationError> {
    link_type_for_token(token)
        .ok_or_else(|| LinoSerializationError::Structure(format!("unknown link type `{token}`")))
}

fn parse_u64(value: &str) -> Result<u64, LinoSerializationError> {
    value
        .parse()
        .map_err(|_| LinoSerializationError::Structure(format!("invalid link id `{value}`")))
}

fn parse_u8(value: &str) -> Result<u8, LinoSerializationError> {
    value
        .parse()
        .map_err(|_| LinoSerializationError::Structure(format!("invalid flags value `{value}`")))
}

/// Percent-encodes a string into a single escape-free links-notation token.
///
/// The empty string maps to the sentinel `%`, which never results from
/// encoding a non-empty string (a literal `%` byte becomes `%25`).
fn percent_encode(value: &str) -> String {
    if value.is_empty() {
        return "%".to_string();
    }
    let mut encoded = String::with_capacity(value.len());
    for &byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.') {
            encoded.push(byte as char);
        } else {
            write!(encoded, "%{byte:02X}").expect("writing to a String never fails");
        }
    }
    encoded
}

/// Reverses [`percent_encode`].
pub(crate) fn percent_decode(value: &str) -> Result<String, LinoSerializationError> {
    if value == "%" {
        return Ok(String::new());
    }
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err(LinoSerializationError::Structure(
                    "truncated percent escape".to_string(),
                ));
            }
            let high = hex_value(bytes[index + 1])?;
            let low = hex_value(bytes[index + 2])?;
            decoded.push((high << 4) | low);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).map_err(|_| {
        LinoSerializationError::Structure("percent escape is not valid UTF-8".to_string())
    })
}

fn hex_value(byte: u8) -> Result<u8, LinoSerializationError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(LinoSerializationError::Structure(
            "invalid percent escape digit".to_string(),
        )),
    }
}
