//! JSON Schema import, reverse conversion and validation on concrete links.

mod document;
mod grammar;

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use crate::decorators::{DecoratorLevel, DecoratorRecord, DecoratorSet};
use crate::{FeatureGrammarParser, FeatureParseOptions, Grammar, LinkId, LinkNetwork};
use serde_json::Value;

use super::JsonRecoverySpan;
pub use grammar::emit_json_schema;

/// An issue on a concrete JSON value, key, delimiter or recovery link.
#[derive(Debug)]
pub struct JsonValidationError {
    /// Schema keyword or "syntax".
    pub keyword: String,
    /// Escaped JSON Pointer in the input.
    pub pointer: String,
    /// Expected tokens or value constraints.
    pub expected: Vec<String>,
    /// Original half-open byte interval.
    pub span: JsonRecoverySpan,
    /// Concrete link with the same interval.
    pub link: LinkId,
}

/// A lossless JSON document with located diagnostics.
#[derive(Debug)]
pub struct JsonValidationResult {
    /// Whether syntax and all schema assertions passed.
    pub valid: bool,
    /// Original syntax and source token links.
    pub network: LinkNetwork,
    /// Document link.
    pub root: LinkId,
    /// Errors in source order.
    pub errors: Vec<JsonValidationError>,
}

/// Build a grammar for constrained JSON generation.
pub fn import_json_schema(schema: &Value) -> Result<Grammar, String> {
    grammar::build(&Schema::new(schema)?, schema)
}

/// Validate the original document, including completed parts of truncated input.
pub fn validate_json(text: &str, schema: &Value) -> Result<JsonValidationResult, String> {
    document::validate(text, &Schema::new(schema)?, schema)
}

fn pointer(path: &str, key: &str) -> String {
    format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"))
}

fn list(value: &Value) -> &[Value] {
    value
        .as_array()
        .map_or_else(|| std::slice::from_ref(value), Vec::as_slice)
}

fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equal(x, y))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, x)| b.get(key).is_some_and(|y| equal(x, y)))
        }
        _ => left == right,
    }
}

const fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn tokens(rule: &Value) -> Vec<String> {
    if let Some(items) = rule["enum"].as_array() {
        return items.iter().map(ToString::to_string).collect();
    }
    if let Some(value) = rule.get("const") {
        return vec![value.to_string()];
    }
    list(&rule["type"])
        .iter()
        .map(|item| item.as_str().unwrap_or("value").to_owned())
        .collect()
}

pub(super) struct Schema<'a> {
    rules: BTreeMap<String, &'a Value>,
    matchers: BTreeMap<String, FeatureGrammarParser>,
    remaining: Cell<usize>,
}

#[derive(Clone, Copy)]
enum Field {
    Value,
    Key,
    Close,
}

struct Failure {
    keyword: String,
    expected: Vec<String>,
    path: String,
    parent: String,
    field: Field,
}

impl<'a> Schema<'a> {
    pub(super) fn new(root: &'a Value) -> Result<Self, String> {
        let mut schema = Self {
            rules: BTreeMap::new(),
            matchers: BTreeMap::new(),
            remaining: Cell::new(100_000),
        };
        schema.inspect(root, "#", 0)?;
        let mut visited = BTreeSet::new();
        for rule in schema.rules.values() {
            schema.guard(rule, &mut BTreeSet::new(), &mut visited)?;
        }
        Ok(schema)
    }

    fn spend(&self) -> Result<(), String> {
        self.remaining.set(
            self.remaining
                .get()
                .checked_sub(1)
                .ok_or("schema traversal limit")?,
        );
        Ok(())
    }

    fn inspect(&mut self, rule: &'a Value, path: &str, depth: usize) -> Result<(), String> {
        static DECORATORS: OnceLock<DecoratorSet> = OnceLock::new();
        let decorators = DECORATORS.get_or_init(|| {
            DecoratorSet::from_lino(include_str!("../data/json-schema-decorators.lino"))
                .expect("schema decorators")
        });
        self.spend()?;
        if depth > 64 {
            return Err("schema traversal limit".into());
        }
        self.rules.insert(path.to_owned(), rule);
        if rule.is_boolean() {
            return Ok(());
        }
        let fields = rule
            .as_object()
            .ok_or_else(|| format!("expected schema at {path}"))?;
        for (keyword, value) in fields {
            let at = pointer(path, keyword);
            let record = DecoratorRecord::from([("keyword".to_string(), keyword.clone())]);
            let properties = decorators
                .decorate(DecoratorLevel::Transformation, &record)
                .ok_or("missing schema decorator")?;
            let invalid = || format!("unsupported {at} {keyword}");
            match properties.get("shape").map(String::as_str) {
                Some("map") => {
                    for (name, child) in value.as_object().ok_or_else(invalid)? {
                        self.inspect(child, &pointer(&at, name), depth + 1)?;
                    }
                }
                Some("schemas") => {
                    let children = value
                        .as_array()
                        .filter(|items| !items.is_empty())
                        .ok_or_else(invalid)?;
                    for (index, child) in children.iter().enumerate() {
                        self.inspect(child, &pointer(&at, &index.to_string()), depth + 1)?;
                    }
                }
                Some("schema") => self.inspect(value, &at, depth + 1)?,
                Some("names" | "types") => {
                    let items = list(value);
                    let names: BTreeSet<_> = items.iter().filter_map(Value::as_str).collect();
                    if names.len() != items.len()
                        || if keyword == "required" {
                            !value.is_array()
                        } else {
                            items.is_empty()
                                || names.iter().any(|name| {
                                    !matches!(
                                        *name,
                                        "integer"
                                            | "number"
                                            | "null"
                                            | "array"
                                            | "string"
                                            | "boolean"
                                            | "object"
                                    )
                                })
                        }
                    {
                        return Err(invalid());
                    }
                }
                Some("list") if value.as_array().is_some_and(|items| !items.is_empty()) => (),
                Some("number") if value.is_number() => (),
                Some("count") if value.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991) => (),
                Some("reference") if value.is_string() => (),
                Some("dialect") if value == "https://json-schema.org/draft/2020-12/schema" => (),
                Some("pattern" | "format") => {
                    let text = value.as_str().ok_or_else(invalid)?;
                    if keyword == "format"
                        && !matches!(text, "date" | "date-time" | "uuid" | "email")
                    {
                        return Err(invalid());
                    }
                    self.matchers
                        .insert(format!("{keyword}{text}"), grammar::matcher(keyword, text)?);
                }
                Some("annotation" | "constant") => (),
                _ => return Err(invalid()),
            }
        }
        Ok(())
    }

    pub(super) fn resolve(&self, reference: &str) -> Result<&'a Value, String> {
        let mut bytes = Vec::new();
        let mut input = reference.bytes();
        while let Some(byte) = input.next() {
            if byte == b'%' {
                let mut digit = || {
                    input
                        .next()
                        .and_then(|n| char::from(n).to_digit(16))
                        .ok_or("invalid reference")
                };
                bytes.push(u8::try_from(digit()? * 16 + digit()?).map_err(|e| e.to_string())?);
            } else {
                bytes.push(byte);
            }
        }
        let key = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        self.rules
            .get(&key)
            .copied()
            .ok_or_else(|| format!("unresolved $ref {reference}"))
    }

    fn guard(
        &self,
        rule: &Value,
        active: &mut BTreeSet<*const Value>,
        visited: &mut BTreeSet<*const Value>,
    ) -> Result<(), String> {
        let id = std::ptr::from_ref(rule);
        if visited.contains(&id) {
            return Ok(());
        }
        if active.len() >= 64 || !active.insert(id) {
            return Err("unguarded or deep $ref".into());
        }
        if let Some(reference) = rule["$ref"].as_str() {
            self.guard(self.resolve(reference)?, active, visited)?;
        }
        for key in ["anyOf", "oneOf"] {
            for child in rule[key].as_array().into_iter().flatten() {
                self.guard(child, active, visited)?;
            }
        }
        active.remove(&id);
        visited.insert(id);
        Ok(())
    }

    fn accepts(&self, rule: &Value, value: &Value) -> Result<bool, String> {
        let mut errors = Vec::new();
        self.check(rule, value, "", &mut errors, &BTreeSet::new(), 0)?;
        Ok(errors.is_empty())
    }

    fn check(
        &self,
        rule: &Value,
        value: &Value,
        path: &str,
        errors: &mut Vec<Failure>,
        incomplete: &BTreeSet<String>,
        depth: usize,
    ) -> Result<(), String> {
        self.spend()?;
        if depth > 192 {
            return Err("validation work limit".into());
        }
        // A recovered placeholder is not JSON null. Skip its value constraints
        // even inside an alternative, while retaining checks on its parent.
        if incomplete.contains(path) {
            return Ok(());
        }
        let failure = |keyword: &str, expected: Vec<String>, at: &str, field: Field| Failure {
            keyword: keyword.to_owned(),
            expected,
            path: at.to_owned(),
            parent: path.to_owned(),
            field,
        };
        if let Some(allowed) = rule.as_bool() {
            if !allowed {
                errors.push(failure("false", vec![], path, Field::Value));
            }
            return Ok(());
        }
        if let Some(reference) = rule["$ref"].as_str() {
            self.check(
                self.resolve(reference)?,
                value,
                path,
                errors,
                incomplete,
                depth + 1,
            )?;
        }
        if let Some(types) = rule.get("type")
            && !list(types).iter().any(|t| {
                t == kind(value)
                    || (t == "integer" && value.as_f64().is_some_and(|n| n.fract() == 0.0))
            })
        {
            errors.push(failure(
                "type",
                list(types)
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
                path,
                Field::Value,
            ));
        }
        if let Some(item) = rule.get("const")
            && !equal(value, item)
        {
            errors.push(failure("const", vec![item.to_string()], path, Field::Value));
        }
        if let Some(items) = rule["enum"].as_array()
            && !items.iter().any(|item| equal(value, item))
        {
            errors.push(failure("enum", tokens(rule), path, Field::Value));
        }
        for key in ["anyOf", "oneOf"] {
            if let Some(items) = rule[key].as_array() {
                let mut matches = 0;
                for item in items {
                    let mut branch = Vec::new();
                    self.check(item, value, path, &mut branch, incomplete, depth + 1)?;
                    matches += usize::from(branch.is_empty());
                }
                if matches == 0 || key == "oneOf" && matches != 1 {
                    errors.push(failure(
                        key,
                        items.iter().flat_map(tokens).collect(),
                        path,
                        Field::Value,
                    ));
                }
            }
        }
        match value {
            Value::Object(fields) => {
                for key in rule["required"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    if !fields.contains_key(key) {
                        errors.push(failure(
                            "required",
                            vec![Value::from(key).to_string()],
                            &pointer(path, key),
                            Field::Close,
                        ));
                    }
                }
                for (name, item) in fields {
                    let at = pointer(path, name);
                    if let Some(test) = rule["properties"].get(name) {
                        self.check(test, item, &at, errors, incomplete, depth + 1)?;
                    } else if rule["additionalProperties"] == false {
                        let mut expected: Vec<_> = rule["properties"]
                            .as_object()
                            .into_iter()
                            .flat_map(serde_json::Map::keys)
                            .map(|key| Value::from(key.as_str()).to_string())
                            .collect();
                        expected.push("}".into());
                        errors.push(failure("additionalProperties", expected, &at, Field::Key));
                    } else if let Some(test) = rule.get("additionalProperties") {
                        self.check(test, item, &at, errors, incomplete, depth + 1)?;
                    }
                }
            }
            Value::Array(items) => {
                if rule["minItems"]
                    .as_u64()
                    .is_some_and(|n| (items.len() as u64) < n)
                {
                    errors.push(failure(
                        "minItems",
                        vec!["value".into()],
                        path,
                        Field::Close,
                    ));
                }
                if let Some(max) = rule["maxItems"].as_u64()
                    && items.len() as u64 > max
                {
                    errors.push(failure(
                        "maxItems",
                        vec!["]".into()],
                        &pointer(path, &max.to_string()),
                        Field::Value,
                    ));
                }
                for (index, item) in items.iter().enumerate() {
                    let at = pointer(path, &index.to_string());
                    let prefix = rule["prefixItems"].get(index);
                    if let Some(test) = prefix.or_else(|| rule.get("items")) {
                        if test == false {
                            errors.push(failure(
                                if prefix.is_some() {
                                    "prefixItems"
                                } else {
                                    "items"
                                },
                                vec!["]".into()],
                                &at,
                                Field::Value,
                            ));
                        } else {
                            self.check(test, item, &at, errors, incomplete, depth + 1)?;
                        }
                    }
                }
            }
            Value::Number(number) => {
                let n = number.as_f64().ok_or("invalid number")?;
                for key in ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"] {
                    if let Some(bound) = rule[key].as_f64()
                        && match key {
                            "minimum" => n < bound,
                            "maximum" => n > bound,
                            "exclusiveMinimum" => n <= bound,
                            _ => n >= bound,
                        }
                    {
                        errors.push(failure(key, vec![bound.to_string()], path, Field::Value));
                    }
                }
            }
            Value::String(_) => {
                for key in ["pattern", "format"] {
                    if let Some(text) = rule[key].as_str() {
                        let parser = &self.matchers[&format!("{key}{text}")];
                        if !parser
                            .parse_tree(
                                value.to_string().as_bytes(),
                                &FeatureParseOptions::default(),
                            )
                            .map_err(|e| e.to_string())?
                            .ok
                        {
                            errors.push(failure(key, vec![text.to_owned()], path, Field::Value));
                        }
                    }
                }
            }
            _ => (),
        }
        Ok(())
    }
}
