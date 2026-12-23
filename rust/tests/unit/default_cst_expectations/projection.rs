use std::collections::HashMap;

use meta_language::{LinkId, LinkNetwork, LinkType};
use serde_json::{Value, json};

/// Projects the Syntax links of a public network to the grammar rows of
/// `parity/fixtures/default-cst-expected.json`, walking down from `root`, with
/// byte offsets relative to `base`.
pub(super) fn syntax_rows(network: &LinkNetwork, root: LinkId, base: usize) -> Vec<Value> {
    let mut children: HashMap<LinkId, Vec<LinkId>> = HashMap::new();
    let mut fields: HashMap<(LinkId, LinkId), String> = HashMap::new();
    for link in network.links() {
        let metadata = link.metadata();
        match metadata.link_type() {
            Some(LinkType::Syntax) => {
                if let [parent] = link.references() {
                    children.entry(*parent).or_default().push(link.id());
                }
            }
            Some(LinkType::Field) if metadata.term().is_none() => {
                if let [parent, label, child] = link.references() {
                    let label = network
                        .link(*label)
                        .and_then(|label| label.metadata().term())
                        .expect("field label term");
                    fields.insert((*parent, *child), label.to_string());
                }
            }
            _ => {}
        }
    }
    let mut rows = Vec::new();
    let mut stack = vec![(root, 0_usize, None::<String>)];
    while let Some((id, depth, field)) = stack.pop() {
        let metadata = network.link(id).expect("syntax link").metadata();
        let flags = metadata.flags();
        let range = metadata.span().map(meta_language::SourceSpan::byte_range);
        rows.push(json!([
            depth,
            field,
            metadata.term(),
            i32::from(metadata.is_named()),
            range.map(|range| range.start() - base),
            range.map(|range| range.end() - base),
            format!(
                "{}{}{}",
                if flags.is_error() { "E" } else { "" },
                if flags.is_missing() { "M" } else { "" },
                if flags.is_extra() { "X" } else { "" },
            ),
        ]));
        for child in children.get(&id).into_iter().flatten().rev() {
            stack.push((*child, depth + 1, fields.get(&(id, *child)).cloned()));
        }
    }
    rows
}

pub(super) fn document_root(network: &LinkNetwork) -> LinkId {
    let document = network
        .links()
        .find(|link| link.metadata().link_type() == Some(LinkType::Document))
        .expect("document link")
        .id();
    network
        .links()
        .find(|link| {
            link.metadata().link_type() == Some(LinkType::Syntax) && link.references() == [document]
        })
        .expect("grammar root below the document")
        .id()
}

/// Every embedded region as `(language, start, end, grammar root)`, in source
/// order. A region of the document's own language over the whole document
/// (the natural-language annotation of a text) embeds nothing.
pub(super) fn embedded_roots(
    network: &LinkNetwork,
    language: &str,
    source: &str,
) -> Vec<(String, usize, usize, LinkId)> {
    network
        .links()
        // Embedded regions reference the document and their Language link;
        // the self-description `region` type point has no span.
        .filter(|link| {
            link.metadata().link_type() == Some(LinkType::Region) && link.references().len() == 2
        })
        .filter(|region| {
            let metadata = region.metadata();
            let range = metadata.span().map(meta_language::SourceSpan::byte_range);
            !(metadata.language() == Some(language)
                && range.is_some_and(|range| range.start() == 0 && range.end() == source.len()))
        })
        .map(|region| {
            let range = region.metadata().span().expect("region span").byte_range();
            let root = network
                .links()
                .find(|link| {
                    link.metadata().link_type() == Some(LinkType::Syntax)
                        && link.references() == [region.id()]
                })
                .expect("grammar root below the region")
                .id();
            (
                region
                    .metadata()
                    .language()
                    .expect("region language")
                    .to_string(),
                range.start(),
                range.end(),
                root,
            )
        })
        .collect()
}

/// Applies the documented public projections of the grammar rows: Lean's
/// public root `file` wraps the grammar `module`, and every Rocq `ident`
/// with text exposes it as an `identifier` or `primitive_type` token child; a
/// repaired, empty `ident` has no text, so no token.
pub(super) fn public_rows(language: &str, source: &str, rows: &[Value]) -> Vec<Value> {
    match language {
        "Lean" => {
            let flags = rows.first().map_or_else(|| json!(""), |row| row[6].clone());
            std::iter::once(json!([0, null, "file", 1, 0, source.len(), flags]))
                .chain(rows.iter().map(|row| {
                    let mut row = row.clone();
                    row[0] = json!(row[0].as_u64().expect("depth") + 1);
                    row
                }))
                .collect()
        }
        "Rocq" => rows
            .iter()
            .flat_map(|row| {
                let mut projected = vec![row.clone()];
                if row[2] == "ident" && row[4] != row[5] {
                    let start = usize::try_from(row[4].as_u64().expect("start")).expect("usize");
                    let end = usize::try_from(row[5].as_u64().expect("end")).expect("usize");
                    let term = match &source[start..end] {
                        "bool" | "nat" | "Prop" | "Set" | "SProp" | "Type" | "Z" => {
                            "primitive_type"
                        }
                        _ => "identifier",
                    };
                    let depth = row[0].as_u64().expect("depth") + 1;
                    projected.push(json!([depth, null, term, 1, start, end, ""]));
                }
                projected
            })
            .collect(),
        _ => rows.to_vec(),
    }
}
