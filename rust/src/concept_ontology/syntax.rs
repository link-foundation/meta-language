//! Ordered syntax expressions shared with the JavaScript runtime.
use indexmap::IndexMap;
use links_notation::{LiNo, ParserConfig, parse_lino_to_links_with_config};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

const LIMIT: usize = 100_000;
const BYTE_LIMIT: usize = 128 * 1024 * 1024;
const RESOURCE_ERROR: &str = "concept syntax: graph resource limit exceeded";

/// Concept names in declaration order with their ordered language and spelling pairs.
pub type ConceptSyntax = IndexMap<String, Vec<(String, String)>>;
type Rows = Vec<Vec<String>>;

pub(crate) fn worked_example_syntax() -> &'static ConceptSyntax {
    static SYNTAX: OnceLock<ConceptSyntax> = OnceLock::new();
    SYNTAX.get_or_init(|| {
        resolve_concept_syntax(include_str!("../data/concept-syntax.lino"))
            .expect("the shipped concept syntax graph must resolve")
    })
}

fn declarations(source: &str) -> Result<IndexMap<String, Rows>, String> {
    if source.len() > BYTE_LIMIT {
        return Err(RESOURCE_ERROR.into());
    }
    let mut entries = IndexMap::new();
    let mut references = 0;
    let links = parse_lino_to_links_with_config(source, &ParserConfig::without_comments())
        .map_err(|error| format!("concept syntax: {error}"))?;
    for declaration in links {
        let LiNo::Link {
            id: Some(name),
            values,
        } = declaration
        else {
            return Err("concept syntax: expected named declaration".into());
        };
        if name.is_empty() || entries.contains_key(&name) || values.is_empty() {
            return Err(format!(
                "concept syntax: invalid or duplicate declaration {name}"
            ));
        }
        let mut rows = Vec::new();
        for value in values {
            let invalid = || format!("concept syntax: invalid row at {name}");
            let LiNo::Link { id: None, values } = value else {
                return Err(invalid());
            };
            references += values.len();
            if references > LIMIT {
                return Err(RESOURCE_ERROR.into());
            }
            if values.len() < 2 {
                return Err(invalid());
            }
            let mut row = Vec::new();
            for value in values {
                match value {
                    LiNo::Ref(text) if !text.is_empty() => row.push(text),
                    _ => return Err(invalid()),
                }
            }
            rows.push(row);
        }
        entries.insert(name, rows);
    }
    Ok(entries)
}

fn materialize(
    name: &str,
    rows: &Rows,
    languages: &Rows,
    resolved: &ConceptSyntax,
    remaining: &mut usize,
) -> Result<Vec<(String, String)>, String> {
    let kind = rows[0][0].as_str();
    let mut spellings = BTreeMap::new();
    if matches!(kind, "sequence" | "literal") {
        if rows.len() != 1 || (kind == "literal" && rows[0].len() != 2) {
            return Err(format!("concept syntax: invalid expression at {name}"));
        }
    } else {
        for row in rows {
            if row.len() != 2 || spellings.insert(&row[0], row[1].as_str()).is_some() {
                return Err(format!("concept syntax: invalid spelling at {name}"));
            }
        }
        if spellings.len() != languages.len() {
            return Err(format!("concept syntax: incomplete mapping at {name}"));
        }
    }
    let mut mappings = Vec::new();
    for group in languages {
        let parts: Vec<&str> = match kind {
            "sequence" => rows[0][1..]
                .iter()
                .map(|target| resolved[target][mappings.len()].1.as_str())
                .collect(),
            "literal" => vec![&rows[0][1]],
            _ => vec![*spellings.get(&group[0]).ok_or_else(|| {
                format!("concept syntax: missing spelling at {name} -> {}", group[0])
            })?],
        };
        for part in &parts {
            *remaining = remaining
                .checked_sub(part.len().saturating_mul(group.len()))
                .ok_or(RESOURCE_ERROR)?;
        }
        for alias in group {
            *remaining = remaining.checked_sub(alias.len()).ok_or(RESOURCE_ERROR)?;
        }
        let text = parts.concat();
        mappings.extend(group.iter().map(|alias| (alias.clone(), text.clone())));
    }
    Ok(mappings)
}

/// Resolve all syntax declarations in one traversal, including forward references.
///
/// # Errors
/// Returns a diagnostic for invalid or ambiguous declarations, missing or cyclic
/// references (with zero-based child paths), or an exceeded graph budget.
pub fn resolve_concept_syntax(source: &str) -> Result<ConceptSyntax, String> {
    let mut entries = declarations(source)?;
    let languages = entries
        .shift_remove("languages")
        .filter(|_| !entries.is_empty())
        .ok_or("concept syntax: missing languages or concepts")?;
    let mut aliases = BTreeSet::new();
    for group in &languages {
        if matches!(group[0].as_str(), "literal" | "sequence")
            || group.iter().any(|alias| !aliases.insert(alias))
        {
            return Err("concept syntax: ambiguous language".into());
        }
    }
    if entries.len().saturating_mul(aliases.len()) > LIMIT {
        return Err(RESOURCE_ERROR.into());
    }

    // Reserve declaration order before connecting edges. An empty row is
    // unresolved, since every language group contributes at least one pair.
    let mut resolved: ConceptSyntax = entries
        .keys()
        .map(|name| (name.clone(), Vec::new()))
        .collect();
    let mut active = BTreeSet::new();
    let mut remaining = BYTE_LIMIT;
    for root in entries.keys() {
        if !resolved[root].is_empty() {
            continue;
        }
        let mut stack = vec![(root, 0usize)];
        while let Some(&(name, index)) = stack.last() {
            let rows = &entries[name];
            if rows[0][0] == "sequence" && index + 1 < rows[0].len() {
                active.insert(name);
                let target = &rows[0][index + 1];
                if !entries.contains_key(target) || active.contains(target) {
                    let reason = if active.contains(target) {
                        "cycle"
                    } else {
                        "unknown reference"
                    };
                    let path = stack
                        .iter()
                        .map(|(name, index)| format!("{name}[{index}]"))
                        .collect::<Vec<_>>()
                        .join(" -> ");
                    return Err(format!("concept syntax: {reason} at {path} -> {target}"));
                }
                if resolved[target].is_empty() {
                    stack.push((target, 0));
                } else {
                    stack.last_mut().expect("current frame").1 += 1;
                }
                continue;
            }
            resolved[name] = materialize(name, rows, &languages, &resolved, &mut remaining)?;
            active.remove(name);
            stack.pop();
        }
    }
    Ok(resolved)
}
