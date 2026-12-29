//! Interpret complete values while preserving the entire recovery tree.

use super::super::json_recovery::parse_recovery_tree;
use super::{Field, JsonRecoverySpan, JsonValidationError, JsonValidationResult, Schema, pointer};
use crate::{
    ByteRange, LeafText, LinkFlags, LinkId, LinkMetadata, LinkNetwork, LinkType, Point, SourceSpan,
    SyntaxTree,
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
struct Location {
    link: LinkId,
    span: JsonRecoverySpan,
}

struct Node {
    location: Location,
    key: Option<String>,
    value: Option<Value>,
}

struct Document<'a> {
    text: &'a str,
    network: LinkNetwork,
    errors: Vec<JsonValidationError>,
    values: BTreeMap<String, Location>,
    keys: BTreeMap<String, Location>,
    ends: BTreeMap<String, Location>,
    incomplete: BTreeSet<String>,
    lines: Vec<usize>,
}

fn kind(tree: &SyntaxTree) -> &str {
    match tree {
        SyntaxTree::Node { kind, .. } => kind.strip_prefix("validation_").unwrap_or(kind),
        SyntaxTree::Token { kind, .. } => kind.as_deref().unwrap_or("token"),
        SyntaxTree::Missing { kind, .. } => kind.as_deref().unwrap_or("missing"),
        _ => "error",
    }
}

fn value_kind(name: &str) -> bool {
    matches!(
        name,
        "invalid_value" | "object" | "array" | "string" | "number" | "true" | "false" | "null"
    )
}

impl Document<'_> {
    fn point(&self, offset: usize) -> Point {
        let row = self.lines.partition_point(|start| *start <= offset) - 1;
        Point::new(row, offset - self.lines[row])
    }

    fn syntax(&mut self, location: Location, path: &str, expected: &[&str]) {
        self.errors.push(JsonValidationError {
            keyword: "syntax".into(),
            pointer: path.to_owned(),
            expected: expected.iter().map(|item| (*item).to_owned()).collect(),
            link: location.link,
            span: location.span,
        });
    }

    fn visit(&mut self, tree: &SyntaxTree, path: &str, region: &str) -> Node {
        let name = kind(tree);
        let start = tree.start();
        let end = tree.end();
        let original = &self.text[start..end];
        let flags = match tree {
            SyntaxTree::Missing { .. } => LinkFlags::missing(),
            SyntaxTree::Error { .. } => LinkFlags::error(),
            _ => LinkFlags::clean(),
        };
        let metadata = LinkMetadata::new()
            .with_language("JSON")
            .with_flags(flags)
            .with_span(SourceSpan::new(
                ByteRange::new(start, end),
                self.point(start),
                self.point(end),
            ));
        let mut value = match name {
            "object" => Some(Value::Object(serde_json::Map::new())),
            "array" => Some(Value::Array(Vec::new())),
            _ => None,
        };
        let mut key: Option<String> = None;
        let mut links = Vec::new();
        if let SyntaxTree::Node { children, .. } = tree {
            for child in children {
                let label = kind(child);
                let at = match (name, key.as_ref(), value.as_ref()) {
                    ("member", Some(field), _) => pointer(path, field),
                    ("array", _, Some(Value::Array(items))) if value_kind(label) => {
                        pointer(path, &items.len().to_string())
                    }
                    _ => path.to_owned(),
                };
                let child_region = match (name, region) {
                    ("trailing_comma", "array") => "]",
                    ("trailing_comma", _) => "}",
                    _ => name,
                };
                let result = self.visit(child, &at, child_region);
                links.push(result.location.link);
                if matches!(name, "object" | "array") && child.end() == end {
                    self.ends.insert(path.to_owned(), result.location);
                }
                if let Some(Value::Object(fields)) = &mut value
                    && label == "member"
                    && let Some(field) = result.key
                {
                    fields.insert(field, result.value.unwrap_or_default());
                } else if value_kind(label) {
                    if let Some(Value::Array(items)) = &mut value {
                        items.push(result.value.unwrap_or_default());
                    } else if name == "member" && key.is_none() {
                        if let Some(Value::String(field)) = result.value {
                            self.keys.insert(pointer(path, &field), result.location);
                            key = Some(field);
                        }
                    } else if matches!(name, "member" | "document") {
                        value = result.value;
                    }
                }
            }
        } else if matches!(tree, SyntaxTree::Token { .. } | SyntaxTree::Error { .. }) {
            links.push(
                self.network.insert_link(
                    [],
                    metadata
                        .clone()
                        .with_link_type(LinkType::SourceToken)
                        .with_term(original),
                ),
            );
        }
        let link = self.network.insert_dynamic_link(
            &links,
            metadata
                .with_link_type(LinkType::Syntax)
                .with_named(true)
                .with_term(name),
        );
        let location = Location {
            link,
            span: JsonRecoverySpan { start, end },
        };
        match tree {
            SyntaxTree::Missing { .. } => self.syntax(location, path, &[name]),
            SyntaxTree::Error { .. } => self.syntax(
                location,
                path,
                match region {
                    "trailing_region" => &["end of input"],
                    "malformed_escape" => &[
                        "\\\"", "\\\\", "\\/", "\\b", "\\f", "\\n", "\\r", "\\t", "\\u",
                    ],
                    "unescaped_control" => &["escaped character"],
                    "]" => &["]"],
                    "}" => &["}"],
                    _ => &["value"],
                },
            ),
            _ => (),
        }
        if value_kind(name) {
            self.values.insert(path.to_owned(), location);
            if name == "invalid_value" {
                self.incomplete.insert(path.to_owned());
            } else if !matches!(name, "object" | "array") {
                value = serde_json::from_str(original).ok();
                if value.is_none() {
                    self.incomplete.insert(path.to_owned());
                    if tree.first_recovery().is_none() {
                        self.syntax(location, path, &["interoperable JSON value"]);
                    }
                }
            }
        }
        Node {
            location,
            key,
            value,
        }
    }
}

pub(super) fn validate(
    text: &str,
    schema: &Schema<'_>,
    root: &Value,
) -> Result<JsonValidationResult, String> {
    let mut document = Document {
        text,
        network: LinkNetwork::new(),
        errors: Vec::new(),
        values: BTreeMap::new(),
        keys: BTreeMap::new(),
        ends: BTreeMap::new(),
        incomplete: BTreeSet::new(),
        lines: std::iter::once(0)
            .chain(text.match_indices('\n').map(|(offset, _)| offset + 1))
            .collect(),
    };
    let tree = parse_recovery_tree(text, "validation_document", 0).unwrap_or_else(|span| {
        let offset = span.start;
        SyntaxTree::Node {
            kind: "document".into(),
            field: None,
            trivia: false,
            start: 0,
            end: text.len(),
            attributes: None,
            children: vec![
                SyntaxTree::Token {
                    kind: None,
                    field: None,
                    trivia: false,
                    start: 0,
                    end: offset,
                    attributes: None,
                    text: LeafText::Text(text[..offset].to_string()),
                    lexical: None,
                },
                SyntaxTree::Error {
                    start: offset,
                    end: text.len(),
                    text: LeafText::Text(text[offset..].to_string()),
                    reason: None,
                },
            ],
        }
    });
    let node = document.visit(&tree, "", "");
    if let Some(value) = node.value {
        let mut failures = Vec::new();
        schema.check(root, &value, "", &mut failures, 0)?;
        for failure in failures {
            if document.incomplete.contains(&failure.path) {
                continue;
            }
            let location = match failure.field {
                Field::Key => document.keys.get(&failure.path),
                Field::Close => document.ends.get(&failure.parent),
                Field::Value => document.values.get(&failure.path),
            }
            .or_else(|| document.values.get(&failure.parent))
            .copied()
            .unwrap_or(node.location);
            document.errors.push(JsonValidationError {
                keyword: failure.keyword,
                pointer: failure.path,
                expected: failure.expected,
                link: location.link,
                span: location.span,
            });
        }
    }
    document.errors.sort_by_key(|issue| issue.span.start);
    Ok(JsonValidationResult {
        valid: document.errors.is_empty(),
        network: document.network,
        root: node.location.link,
        errors: document.errors,
    })
}
