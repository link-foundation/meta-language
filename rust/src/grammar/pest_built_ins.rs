//! Built-in rule definitions shared with the JavaScript Pest importer.

use std::{collections::HashMap, sync::LazyLock};

use serde_json::Value;

use super::{CharClassItem, FeatureExpr, FeatureForm, FieldValue, GrammarExpr};

pub(super) const INPUT_START_FORM: &str = "pestInputStart";
pub(super) type PestRuleExpressions = HashMap<String, (String, GrammarExpr)>;

static DEFINITIONS: LazyLock<Value> = LazyLock::new(|| {
    crate::read_structured_data_lino(include_str!("../data/pest-built-ins.lino"))
        .expect("generated Pest built-in definitions")
});

pub(super) fn contains(name: &str) -> bool {
    matches!(name, "ANY" | "SOI" | "EOI")
        || DEFINITIONS["ranges"].get(name).is_some()
        || DEFINITIONS["literals"].get(name).is_some()
}

pub(super) fn stack_construct(name: &str) -> Option<&'static str> {
    DEFINITIONS["unsupported"].get(name)?.as_str()
}

pub(super) fn trivia_rule_names() -> impl Iterator<Item = &'static str> {
    DEFINITIONS["trivia"]
        .as_array()
        .expect("Pest trivia rule names")
        .iter()
        .map(|name| name.as_str().expect("Pest trivia rule name"))
}

pub(super) fn non_atomic_rule(body: GrammarExpr) -> GrammarExpr {
    GrammarExpr::feature(FeatureExpr::Form(FeatureForm::new(
        "nonAtomicRule",
        vec![FieldValue::Expression(body)],
    )))
}

pub(super) fn non_atomic_body(expression: &GrammarExpr) -> Option<&GrammarExpr> {
    if let GrammarExpr::Feature(feature) = expression
        && let FeatureExpr::Form(form) = &**feature
        && form.head == "nonAtomicRule"
    {
        return form.expression("item");
    }
    None
}

pub(super) fn expression(name: &str) -> Option<GrammarExpr> {
    match name {
        "ANY" => return Some(GrammarExpr::AnyChar),
        "SOI" => {
            return Some(GrammarExpr::feature(FeatureExpr::Form(FeatureForm::new(
                INPUT_START_FORM,
                Vec::new(),
            ))));
        }
        "EOI" => return Some(GrammarExpr::not(GrammarExpr::AnyChar)),
        _ => {}
    }
    if let Some(literals) = DEFINITIONS["literals"].get(name).and_then(Value::as_array) {
        return Some(GrammarExpr::choice(
            true,
            literals.iter().map(|literal| {
                GrammarExpr::Terminal(literal.as_str().expect("Pest built-in literal").to_owned())
            }),
        ));
    }
    let ranges = DEFINITIONS["ranges"].get(name)?.as_str()?;
    let mut bounds = ranges
        .split_ascii_whitespace()
        .map(|value| u32::from_str_radix(value, 16).expect("Pest hexadecimal range bound"));
    let items = std::iter::from_fn(|| {
        let start = bounds.next()?;
        let end = bounds.next().expect("Pest character range end") - 1;
        Some(CharClassItem::Range(
            char::from_u32(start).expect("Pest character range start"),
            char::from_u32(end).expect("Pest character range end"),
        ))
    })
    .collect();
    Some(GrammarExpr::CharClass {
        negated: false,
        items,
    })
}
