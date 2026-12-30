//! Assemble native grammar expressions from the shared JSON vocabulary.

mod numbers;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::sync::OnceLock;

use super::{Schema, equal, list};
use crate::CharClassItem;
use crate::grammar::GrammarMacro;
use crate::{
    FeatureGrammarParser, FeatureParseOptions, Grammar, GrammarExpr, compile_feature_grammar,
    import_gbnf, parse_grammar_links,
};
use serde_json::Value;
use std::cell::Cell;

const IMPOSSIBLE: &str = r"[^\x00-\U0010FFFF]";

fn quote(text: &str) -> String {
    Value::from(text).to_string()
}

fn union(items: &[String]) -> String {
    if items.len() == 1 {
        items[0].clone()
    } else {
        format!("({})", items.join(" | "))
    }
}

fn repeat(body: &str, min: usize, max: Option<usize>) -> String {
    if max == Some(0) {
        return String::new();
    }
    let count = match max {
        Some(end) if end == min => min.to_string(),
        Some(end) => format!("{min},{end}"),
        None => format!("{min},"),
    };
    format!("({body}){{{count}}}")
}

fn assemble(source: &str) -> Result<Grammar, String> {
    static VOCABULARY: OnceLock<Grammar> = OnceLock::new();
    let vocabulary = VOCABULARY.get_or_init(|| {
        parse_grammar_links(include_str!("../../data/json-schema-grammar.lino"))
            .expect("schema vocabulary")
    });
    let mut grammar = import_gbnf(source).map_err(|e| e.to_string())?;
    loop {
        let missing = grammar.undefined_nonterminals();
        if missing.is_empty() {
            return Ok(grammar);
        }
        for name in missing {
            grammar.add_rule(
                vocabulary
                    .rule(&name)
                    .ok_or_else(|| format!("unknown production {name}"))?
                    .clone(),
            );
        }
    }
}

// Split decoded ranges around the characters JSON must escape.
fn pattern_class(body: &str) -> Result<String, String> {
    if body == "^" {
        return Ok("character".into());
    }
    let grammar = import_gbnf(&format!("root ::= [{body}]\n")).map_err(|e| e.to_string())?;
    let GrammarExpr::CharClass { items, negated } =
        &grammar.rule("root").ok_or("pattern class")?.expr
    else {
        return Err("expected pattern class".into());
    };
    let ranges: Vec<_> = items
        .iter()
        .map(|item| match item {
            CharClassItem::Char(ch) => (u32::from(*ch), u32::from(*ch)),
            CharClassItem::Range(a, b) => (u32::from(*a), u32::from(*b)),
        })
        .collect();
    let mut plain = if *negated {
        r#"^"\\\x00-\x1f"#.to_owned()
    } else {
        String::new()
    };
    for &(low, high) in &ranges {
        for (start, end) in [(32, 33), (35, 91), (93, u32::from(char::MAX))] {
            let a = low.max(start);
            let b = high.min(end);
            if a <= b {
                let _ = write!(plain, "\\U{a:08x}");
                if a != b {
                    let _ = write!(plain, "-\\U{b:08x}");
                }
            }
        }
    }
    let mut choices = Vec::new();
    if !plain.is_empty() {
        choices.push(format!("[{plain}]"));
    }
    for code in (0u8..32).chain([34, 92]) {
        if ranges
            .iter()
            .any(|&(low, high)| (low..=high).contains(&u32::from(code)))
            != *negated
        {
            let text = quote(&char::from(code).to_string());
            choices.push(quote(&text[1..text.len() - 1]));
        }
    }
    Ok(union(&choices))
}

fn pattern_body(pattern: &str) -> Result<String, String> {
    let chars: Vec<_> = pattern.chars().collect();
    let anchored = pattern.starts_with('^');
    let mut index = usize::from(anchored);
    let mut parts = Vec::new();
    let mut depth = 0;
    let mut end = false;
    let mut repeatable = false;
    while index < chars.len() {
        let ch = chars[index];
        index += 1;
        if "{*+?".contains(ch) && !repeatable {
            return Err("pattern repetition".into());
        }
        repeatable = !"({*+?|".contains(ch);
        let item = match ch {
            '$' if index == chars.len() => {
                end = true;
                break;
            }
            '(' => {
                depth += 1;
                if depth > 32 {
                    return Err("pattern group depth".into());
                }
                if chars[index..].starts_with(&['?', ':']) {
                    index += 2;
                }
                "(".into()
            }
            ')' => {
                if depth == 0 {
                    return Err("pattern group".into());
                }
                depth -= 1;
                ")".into()
            }
            '|' if depth > 0 || !anchored && !pattern.ends_with('$') => "|".into(),
            '.' => "dot".into(),
            '[' => {
                let mut body = String::new();
                while index < chars.len() && chars[index] != ']' {
                    if chars[index] == '\\' {
                        index += 1;
                        match chars.get(index) {
                            Some('d') => body.push_str("0-9"),
                            Some('w') => body.push_str("a-zA-Z0-9_"),
                            Some(&next)
                                if "bfnrt".contains(next) || !next.is_ascii_alphanumeric() =>
                            {
                                body.push('\\');
                                body.push(next);
                            }
                            _ => return Err("pattern class escape".into()),
                        }
                    } else {
                        body.push(chars[index]);
                    }
                    index += 1;
                }
                if body.is_empty() || index == chars.len() {
                    return Err("unsupported pattern character class".into());
                }
                index += 1;
                pattern_class(&body)?
            }
            '\\' => {
                let next = *chars.get(index).ok_or("pattern escape")?;
                index += 1;
                match next {
                    'd' => "[0-9]".into(),
                    'w' => "[a-zA-Z0-9_]".into(),
                    's' => "blank".into(),
                    _ if !next.is_ascii_alphanumeric() => {
                        let text = quote(&next.to_string());
                        quote(&text[1..text.len() - 1])
                    }
                    _ => return Err("unsupported pattern escape".into()),
                }
            }
            '{' => {
                let start = index;
                while index < chars.len() && chars[index] != '}' {
                    index += 1;
                }
                let count: String = chars[start..index].iter().collect();
                if index == chars.len()
                    || count.is_empty()
                    || count.starts_with(',')
                    || count.matches(',').count() > 1
                    || count
                        .split(',')
                        .any(|n| n.len() > 4 || !n.bytes().all(|b| b.is_ascii_digit()))
                {
                    return Err("unsupported pattern repetition".into());
                }
                index += 1;
                format!("{{{count}}}")
            }
            '*' | '+' | '?' => ch.to_string(),
            '^' | '$' | '}' | '|' => return Err("unsupported pattern anchor or alternation".into()),
            _ => {
                let literal = quote(&ch.to_string());
                quote(&literal[1..literal.len() - 1])
            }
        };
        parts.push(item);
    }
    if depth != 0 {
        return Err("pattern group".into());
    }
    let mut body = String::new();
    if !anchored {
        body.push_str("character* ");
    }
    if !parts.is_empty() {
        let _ = write!(body, "({})", parts.join(" "));
    }
    if !end {
        body.push_str(" character*");
    }
    Ok(body)
}

fn string_body(keyword: &str, text: &str) -> Result<String, String> {
    let body = if keyword == "format" {
        text.replace('-', "")
    } else {
        pattern_body(text)?
    };
    Ok(format!(r#""\"" {body} "\"""#))
}

pub(super) fn matcher(keyword: &str, text: &str) -> Result<FeatureGrammarParser, String> {
    let grammar = assemble(&format!("root ::= {}\n", string_body(keyword, text)?))?;
    compile_feature_grammar(&grammar, None, FeatureParseOptions::default())
        .map_err(|e| e.to_string())
}

fn key_suffix(keys: &[&str]) -> String {
    let mut first = Vec::new();
    for key in keys {
        if let Some(ch) = key.chars().next()
            && !first.contains(&ch)
        {
            first.push(ch);
        }
    }
    if first.is_empty() {
        return "character+".into();
    }
    let mut escaped = String::new();
    for ch in &first {
        let _ = write!(escaped, "\\U{:08x}", u32::from(*ch));
    }
    let mut choices = vec![format!(r#"[^"\\\x00-\x1F{escaped}] character*"#)];
    for ch in first {
        let rest: Vec<_> = keys.iter().filter_map(|key| key.strip_prefix(ch)).collect();
        let literal = quote(&ch.to_string());
        choices.push(format!(
            "{} {}",
            quote(&literal[1..literal.len() - 1]),
            key_suffix(&rest)
        ));
    }
    union(&choices) + if keys.contains(&"") { "" } else { "?" }
}

fn other_keys(names: &[&str]) -> Result<String, String> {
    if names.is_empty() {
        return Ok("string".into());
    }
    if names.iter().any(|key| key.encode_utf16().count() > 128) {
        return Err("property name too long for decoding".into());
    }
    Ok(format!(r#""\"" {} "\"""#, key_suffix(names)))
}

fn domains(rule: &Value) -> Vec<&str> {
    rule.get("type").map_or_else(
        || vec!["null", "boolean", "number", "string", "array", "object"],
        |types| list(types).iter().filter_map(Value::as_str).collect(),
    )
}

struct Builder<'a, 's> {
    schema: &'s Schema<'a>,
    rules: Vec<String>,
    references: BTreeMap<String, usize>,
}

fn name(index: usize) -> String {
    format!("schema{index}")
}

fn fields(rule: &Value) -> impl Iterator<Item = &String> {
    rule.as_object()
        .into_iter()
        .flat_map(serde_json::Map::keys)
        .filter(|key| {
            !matches!(
                key.as_str(),
                "title" | "description" | "examples" | "default" | "$comment" | "$schema" | "$defs"
            )
        })
}

fn combined(left: &Value, right: &Value, omit: &[&str]) -> Result<Value, String> {
    if right == false {
        return Err("empty intersection".into());
    }
    // A declaration in another schema cannot exempt a name or position here.
    for (rule, other) in [(left, right), (right, left)] {
        for (rest, declared) in [
            ("additionalProperties", "properties"),
            ("items", "prefixItems"),
        ] {
            if rule.get(rest).is_some_and(|value| value != true)
                && rule.get(declared).is_none()
                && (other[declared]
                    .as_object()
                    .is_some_and(|map| !map.is_empty())
                    || other[declared].is_array())
            {
                return Err(format!("unsupported intersecting {rest} and {declared}"));
            }
        }
    }
    let mut output = right.as_object().cloned().unwrap_or_default();
    for (key, value) in left.as_object().into_iter().flatten() {
        if omit.contains(&key.as_str()) {
            continue;
        }
        if output.get(key).is_some_and(|existing| existing != value) {
            return Err("intersecting constraints".into());
        }
        output.insert(key.clone(), value.clone());
    }
    Ok(Value::Object(output))
}

impl Builder<'_, '_> {
    fn define(&mut self, body: String) -> Result<usize, String> {
        if self.rules.len() > 4096 {
            return Err("schema grammar size limit".into());
        }
        self.rules.push(body);
        Ok(self.rules.len() - 1)
    }

    fn build(&mut self, rule: &Value) -> Result<String, String> {
        if rule == false {
            return Ok(IMPOSSIBLE.into());
        }
        if rule == true {
            return Ok("value".into());
        }
        let key = rule.to_string();
        if let Some(index) = self.references.get(&key) {
            return Ok(name(*index));
        }
        let id = self.define(String::new())?;
        self.references.insert(key, id);
        let expression = self.expression(rule)?;
        self.rules[id] = expression;
        Ok(name(id))
    }

    fn disjoint(&self, left: &Value, right: &Value, depth: usize) -> Result<bool, String> {
        if depth >= 32 {
            return Ok(false);
        }
        if let Some(reference) = left["$ref"].as_str() {
            return self.disjoint(self.schema.resolve(reference)?, right, depth + 1);
        }
        if let Some(reference) = right["$ref"].as_str() {
            return self.disjoint(left, self.schema.resolve(reference)?, depth + 1);
        }
        for (item, other) in [(left, right), (right, left)] {
            if let Some(values) = item
                .get("const")
                .map(std::slice::from_ref)
                .or_else(|| item["enum"].as_array().map(Vec::as_slice))
            {
                for value in values {
                    if self.schema.accepts(item, value)? && self.schema.accepts(other, value)? {
                        return Ok(false);
                    }
                }
                return Ok(true);
            }
        }
        let kinds = |item: &Value| {
            domains(item)
                .into_iter()
                .map(|key| (if key == "integer" { "number" } else { key }).to_owned())
                .collect::<BTreeSet<_>>()
        };
        let a = kinds(left);
        let b = kinds(right);
        let mut common = a.intersection(&b);
        if let Some(key) = common.next() {
            if key != "object" || common.next().is_some() {
                return Ok(false);
            }
            for field in left["required"].as_array().into_iter().flatten() {
                if let Some(name) = field.as_str()
                    && right["required"]
                        .as_array()
                        .is_some_and(|items| items.contains(field))
                    && let (Some(x), Some(y)) =
                        (left["properties"].get(name), right["properties"].get(name))
                    && self.disjoint(x, y, depth + 1)?
                {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        Ok(true)
    }

    fn expression(&mut self, rule: &Value) -> Result<String, String> {
        let alternatives = rule["oneOf"]
            .as_array()
            .or_else(|| rule["anyOf"].as_array());
        let mut values = rule
            .get("const")
            .map(|item| vec![item])
            .or_else(|| rule["enum"].as_array().map(|items| items.iter().collect()));
        if values.is_none()
            && let Some(items) = alternatives
            && items.iter().all(|item| {
                item == false || item.get("const").is_some() || item.get("enum").is_some()
            })
        {
            values = Some(
                items
                    .iter()
                    .flat_map(|item| {
                        item.get("const")
                            .into_iter()
                            .chain(item["enum"].as_array().into_iter().flatten())
                    })
                    .collect(),
            );
        }
        if let Some(items) = values {
            let mut literals = Vec::new();
            for item in items {
                let terminal = quote(&item.to_string());
                if self.schema.accepts(rule, item)? && !literals.contains(&terminal) {
                    literals.push(terminal);
                }
            }
            if literals.is_empty() {
                return self.build(&Value::Bool(false));
            }
            return Ok(union(&literals));
        }
        let count = fields(rule).count();
        if let Some(reference) = rule["$ref"].as_str() {
            let target = self.schema.resolve(reference)?;
            if count == 1 || target == false {
                return self.build(target);
            }
            return self.build(&combined(rule, target, &["$ref"])?);
        }
        if let Some(items) = alternatives {
            if rule.get("oneOf").is_some() && rule.get("anyOf").is_some() {
                return Err("joint alternatives".into());
            }
            let mut choices = Vec::new();
            for item in items {
                if item != false {
                    choices.push(if count == 1 {
                        item.clone()
                    } else {
                        combined(rule, item, &["anyOf", "oneOf"])?
                    });
                }
            }
            if choices.is_empty() {
                return Ok(IMPOSSIBLE.into());
            }
            if rule.get("oneOf").is_some() {
                if let Some(body) =
                    numbers::exclusive(&choices, |value| self.schema.accepts(rule, value))?
                {
                    return Ok(body);
                }
                for (index, branch) in choices.iter().enumerate() {
                    for other in &choices[..index] {
                        if !self.disjoint(branch, other, 0)? {
                            return Err("overlapping oneOf domains for decoding".into());
                        }
                    }
                }
            }
            let branches = choices
                .iter()
                .map(|item| self.build(item))
                .collect::<Result<Vec<_>, _>>()?;
            return Ok(union(&branches));
        }
        if count == 0 {
            return Ok("value".into());
        }
        let mut bodies = Vec::new();
        for domain in domains(rule) {
            bodies.push(match domain {
                "integer" | "number" => numbers::body(rule, domain)?,
                "string" if rule.get("pattern").is_some() && rule.get("format").is_some() => {
                    return Err("joint pattern and format".into());
                }
                "string" if rule["pattern"].is_string() => {
                    string_body("pattern", rule["pattern"].as_str().unwrap_or_default())?
                }
                "string" if rule["format"].is_string() => {
                    string_body("format", rule["format"].as_str().unwrap_or_default())?
                }
                "array"
                    if ["items", "minItems", "maxItems", "prefixItems"]
                        .iter()
                        .any(|key| rule.get(*key).is_some()) =>
                {
                    self.array(rule)?
                }
                "object"
                    if ["properties", "required", "additionalProperties"]
                        .iter()
                        .any(|key| rule.get(*key).is_some()) =>
                {
                    self.object(rule)?
                }
                _ => domain.to_owned(),
            });
        }
        Ok(union(&bodies))
    }

    fn array(&mut self, rule: &Value) -> Result<String, String> {
        let prefix = rule["prefixItems"]
            .as_array()
            .map_or(&[][..], Vec::as_slice);
        let count = |key: &str, default| {
            usize::try_from(rule[key].as_u64().unwrap_or(default)).map_err(|e| e.to_string())
        };
        let min = count("minItems", 0)?;
        let mut limit = count("maxItems", usize::MAX as u64)?;
        if rule["items"] == false {
            limit = limit.min(prefix.len());
        }
        let mut cells = Vec::new();
        for item in prefix.iter().take(limit) {
            if item == false {
                limit = cells.len();
                break;
            }
            cells.push(self.build(item)?);
        }
        if min > limit {
            return Err("empty array interval".into());
        }
        if limit == 0 {
            return Ok(r#""[" space "]""#.into());
        }
        let mut body = if cells.len() < limit {
            let tail = self.build(rule.get("items").unwrap_or(&Value::Bool(true)))?;
            if cells.is_empty() {
                cells.push(tail.clone());
            }
            repeat(
                &format!("separator {tail}"),
                min.saturating_sub(cells.len()),
                (limit != usize::MAX).then_some(limit - cells.len()),
            )
        } else {
            String::new()
        };
        for (index, cell) in cells.iter().enumerate().rev() {
            let separator = if index == 0 { "" } else { "separator " };
            body = format!("{separator}{cell} {body}");
            if index >= min {
                body = format!("({body})?");
            }
        }
        Ok(format!(r#""[" space {body} space "]""#))
    }

    fn object(&mut self, rule: &Value) -> Result<String, String> {
        let required: BTreeSet<_> = rule["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let mut names: Vec<_> = rule["properties"]
            .as_object()
            .into_iter()
            .flat_map(serde_json::Map::keys)
            .map(String::as_str)
            .collect();
        for key in &required {
            if !names.contains(key) {
                names.push(*key);
            }
        }
        let allowed = Value::Bool(true);
        let extra = rule.get("additionalProperties").unwrap_or(&allowed);
        let mut members = Vec::new();
        for key in &names {
            let child = rule["properties"].get(*key).unwrap_or(extra);
            let mandatory = required.contains(key);
            if child == false {
                if mandatory {
                    return Err(format!("forbidden required property {key}"));
                }
                continue;
            }
            members.push((
                format!("{} colon {}", quote(&quote(key)), self.build(child)?),
                mandatory,
            ));
        }
        let additional = if extra == false {
            None
        } else {
            let body = format!("{} colon {}", other_keys(&names)?, self.build(extra)?);
            Some(name(self.define(body)?))
        };
        if members.is_empty() && additional.is_none() {
            return Ok(r#""{" space "}""#.into());
        }
        if members.len() > 128 {
            return Err("object grammar size limit".into());
        }
        let remaining = (0..members.len()).collect::<Vec<_>>();
        let start = self.state(
            &members,
            additional.as_deref(),
            &remaining,
            &mut BTreeMap::new(),
        )?;
        let optional = if required.is_empty() { "?" } else { "" };
        Ok(format!(r#""{{" space {start}{optional} space "}}""#))
    }

    fn state(
        &mut self,
        members: &[(String, bool)],
        additional: Option<&str>,
        remaining: &[usize],
        states: &mut BTreeMap<Vec<usize>, String>,
    ) -> Result<String, String> {
        if let Some(found) = states.get(remaining) {
            return Ok(found.clone());
        }
        let id = self.define(String::new())?;
        let current = name(id);
        states.insert(remaining.to_vec(), current.clone());
        let optional = |indices: &[usize]| {
            if indices.iter().any(|i| members[*i].1) {
                ""
            } else {
                "?"
            }
        };
        let mut terms = Vec::new();
        for (position, &index) in remaining.iter().enumerate() {
            let mut rest = remaining.to_vec();
            if members.len() <= 8 {
                rest.remove(position);
            } else {
                rest.drain(..=position);
            }
            let mut term = members[index].0.clone();
            if !rest.is_empty() || additional.is_some() {
                let next = self.state(members, additional, &rest, states)?;
                let _ = write!(term, " (separator {next}){}", optional(&rest));
            }
            terms.push(term);
            if members.len() > 8 && members[index].1 {
                break;
            }
        }
        if let Some(extra) = additional {
            terms.push(format!(
                "{extra} (separator {current}){}",
                optional(remaining)
            ));
        }
        self.rules[id] = union(&terms);
        Ok(current)
    }
}

pub(super) fn build(schema: &Schema<'_>, root: &Value) -> Result<Grammar, String> {
    static TOKEN: OnceLock<regex::Regex> = OnceLock::new();
    let mut builder = Builder {
        schema,
        rules: Vec::new(),
        references: BTreeMap::new(),
    };
    let start = builder.build(root)?;
    let mut source = format!("root ::= start\nstart ::= space {start} space\n");
    for (index, body) in builder.rules.iter().enumerate() {
        let _ = writeln!(source, "schema{index} ::= {body}");
    }
    let mut grammar = assemble(&source)?;
    let token = TOKEN.get_or_init(|| {
        regex::Regex::new(r#""(?:[^"\\]|\\.)*"|[{}\[\],:]|[^{}\[\],:"]+"#).expect("JSON token")
    });
    let mut items: Vec<_> = token
        .find_iter(&root.to_string())
        .map(|m| GrammarExpr::Terminal(m.as_str().to_owned()))
        .collect();
    let expression = if items.len() == 1 {
        items.remove(0)
    } else {
        GrammarExpr::Sequence(items)
    };
    let mut declarations = grammar.declarations().clone();
    declarations.macros.push(GrammarMacro {
        name: "provider".into(),
        parameters: Vec::new(),
        expression,
    });
    grammar.set_declarations(declarations);
    Ok(grammar)
}

// Even a one-word language can double in size at every reference.
struct Samples<'a> {
    grammar: &'a Grammar,
    remaining: Cell<usize>,
}

impl Samples<'_> {
    fn charge(&self, bytes: usize) -> Result<(), String> {
        self.remaining.set(
            self.remaining
                .get()
                .checked_sub(bytes)
                .ok_or("large sample language")?,
        );
        Ok(())
    }

    fn product(&self, left: &[String], right: &[String]) -> Result<Vec<String>, String> {
        if left.len() * right.len() > 4096 {
            return Err("large sample language".into());
        }
        let mut values = Vec::new();
        for a in left {
            for b in right {
                self.charge(a.len() + b.len())?;
                values.push(format!("{a}{b}"));
            }
        }
        Ok(values)
    }

    fn expand(&self, expr: &GrammarExpr, depth: usize) -> Result<Vec<String>, String> {
        self.charge(1)?;
        if depth > 128 {
            return Err("deep sample grammar".into());
        }
        let expand = |part| self.expand(part, depth + 1);
        let mut values = Vec::new();
        match expr {
            GrammarExpr::Terminal(text) => {
                self.charge(text.len())?;
                values.push(text.clone());
            }
            GrammarExpr::Empty => values.push(String::new()),
            GrammarExpr::NonTerminal(key) => {
                return expand(&self.grammar.rule(key).ok_or("missing sample rule")?.expr);
            }
            GrammarExpr::CharRange(a, b) => {
                values.extend((*a..=*b).take(4097).map(|ch| ch.to_string()));
            }
            GrammarExpr::CharClass {
                negated: false,
                items,
            } => {
                for item in items {
                    match item {
                        CharClassItem::Char(ch) => values.push(ch.to_string()),
                        CharClassItem::Range(a, b) => {
                            values.extend((*a..=*b).take(4097).map(|ch| ch.to_string()));
                        }
                    }
                    if values.len() > 4096 {
                        return Err("large sample language".into());
                    }
                }
            }
            GrammarExpr::Repeat {
                expr: item,
                min,
                max: Some(max),
            } if *max <= 4096 => {
                let unit = expand(item)?;
                let mut words = vec![String::new()];
                if *min == 0 {
                    values.push(String::new());
                }
                for count in 1..=*max {
                    words = self.product(&words, &unit)?;
                    if count >= *min {
                        values.extend_from_slice(&words);
                    }
                    if values.len() > 4096 {
                        return Err("large sample language".into());
                    }
                }
            }
            GrammarExpr::Choice { alternatives, .. } => {
                for part in alternatives {
                    values.extend(expand(part)?);
                    if values.len() > 4096 {
                        return Err("large sample language".into());
                    }
                }
            }
            GrammarExpr::Sequence(items)
                if items
                    .iter()
                    .all(|part| matches!(part, GrammarExpr::Terminal(_))) =>
            {
                let mut text = String::new();
                for item in items {
                    if let GrammarExpr::Terminal(token) = item {
                        self.charge(token.len())?;
                        text.push_str(token);
                    }
                }
                values.push(text);
            }
            GrammarExpr::Sequence(items) => {
                values.push(String::new());
                for part in items {
                    values = self.product(&values, &expand(part)?)?;
                }
            }
            GrammarExpr::Optional(item) => {
                values = expand(item)?;
                values.push(String::new());
            }
            _ => return Err("grammar has no finite JSON sample interpretation".into()),
        }
        if values.len() > 4096 {
            return Err("large sample language".into());
        }
        Ok(values)
    }
}

/// Recover an unchanged provider schema or enumerate a finite JSON language.
pub fn emit_json_schema(grammar: &Grammar) -> Result<Value, String> {
    let samples = Samples {
        grammar,
        remaining: Cell::new(8 * 1024 * 1024),
    };
    if let Some(provider) = grammar
        .declarations()
        .macros
        .iter()
        .find(|item| item.name == "provider")
    {
        let sources = samples.expand(&provider.expression, 0)?;
        let schema = serde_json::from_str(sources.first().ok_or("missing schema")?)
            .map_err(|e| e.to_string())?;
        if crate::render_grammar_links(&super::import_json_schema(&schema)?)
            != crate::render_grammar_links(grammar)
        {
            return Err("modified schema grammar".into());
        }
        return Ok(schema);
    }
    let mut values = Vec::new();
    for text in samples.expand(&grammar.start_rule().ok_or("missing start rule")?.expr, 0)? {
        let value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if !values.iter().any(|item| equal(item, &value)) {
            values.push(value);
        }
    }
    Ok(if values.len() == 1 {
        serde_json::json!({"const":values[0]})
    } else {
        serde_json::json!({"enum":values})
    })
}
