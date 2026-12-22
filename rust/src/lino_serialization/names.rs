use std::collections::{BTreeMap, BTreeSet};

use links_notation::LiNo;

use super::{LinoSerializationError, parse_u64, percent_decode, percent_encode};

pub(super) fn is_numeric(token: &str) -> bool {
    !token.is_empty() && token.bytes().all(|byte| byte.is_ascii_digit())
}

fn starts_with_number(token: &str) -> bool {
    let token = token.strip_prefix(['+', '-']).unwrap_or(token);
    let token = token.strip_prefix('.').unwrap_or(token);
    token.as_bytes().first().is_some_and(u8::is_ascii_digit)
}

pub(super) fn has_names(statements: &[LiNo<String>]) -> bool {
    statements.iter().any(|statement| match statement {
        LiNo::Link { id, values } => {
            id.as_deref().is_some_and(|id| !starts_with_number(id))
                || values
                    .iter()
                    .any(|value| matches!(value, LiNo::Ref(id) if !starts_with_number(id)))
        }
        LiNo::Ref(id) => !starts_with_number(id),
    })
}

pub(super) struct NamedIdentities(BTreeMap<String, u64>);

impl NamedIdentities {
    pub(super) fn read(statements: &[LiNo<String>]) -> Result<Self, LinoSerializationError> {
        let mut numeric_declarations = BTreeSet::new();
        let mut reserved = BTreeSet::new();
        let mut identifiers = BTreeMap::new();
        let mut ordered = Vec::new();
        let mut names = BTreeSet::new();
        for statement in statements {
            let (id, values) = match statement {
                LiNo::Link {
                    id: Some(id),
                    values,
                } => (id, values.as_slice()),
                LiNo::Ref(id) => (id, &[][..]),
                LiNo::Link { id: None, .. } => return Err(unidentified()),
            };
            if id.is_empty() {
                return Err(unidentified());
            }
            let unique = if is_numeric(id) {
                let id = parse_u64(id)?;
                reserved.insert(id);
                numeric_declarations.insert(id)
            } else {
                let name = decode_name(id)?;
                let unique = names.insert(name.clone());
                ordered.push(name);
                unique
            };
            if !unique {
                return Err(LinoSerializationError::Structure(format!(
                    "duplicate link id `{id}`"
                )));
            }
            for value in values {
                if let LiNo::Ref(reference) = value
                    && is_numeric(reference)
                {
                    reserved.insert(parse_u64(reference)?);
                }
            }
        }
        let mut next = 1u64;
        for name in ordered {
            while reserved.contains(&next) {
                next += 1;
            }
            identifiers.insert(name, next);
            next += 1;
        }
        Ok(Self(identifiers))
    }

    pub(super) fn resolve(&self, token: &str) -> Result<u64, LinoSerializationError> {
        if is_numeric(token) {
            return parse_u64(token);
        }
        self.0.get(&decode_name(token)?).copied().ok_or_else(|| {
            LinoSerializationError::Structure(format!("unresolved link name `{token}`"))
        })
    }
}

pub(super) fn decode_name(name: &str) -> Result<String, LinoSerializationError> {
    if starts_with_number(name) {
        return Err(LinoSerializationError::Structure(format!(
            "invalid link id `{name}`"
        )));
    }
    name.strip_prefix('~')
        .map_or_else(|| Ok(name.to_owned()), percent_decode)
}

pub(super) fn unidentified() -> LinoSerializationError {
    LinoSerializationError::Structure("top-level statement must be an identified link".to_owned())
}

pub(super) fn encode_name(term: &str) -> String {
    let mut bytes = term.bytes();
    if bytes
        .next()
        .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
    {
        term.to_owned()
    } else {
        format!("~{}", percent_encode(term))
    }
}
