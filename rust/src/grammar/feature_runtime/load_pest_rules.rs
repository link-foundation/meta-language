//! Lowers Pest rule bodies for execution without changing the interchange grammar.

use std::collections::HashMap;

use super::{Ordered, map_children_mut};
use crate::grammar::pest_built_ins::{
    PestRuleExpressions, expression, non_atomic_body, trivia_rule_names,
};
use crate::grammar::{Grammar, GrammarExpr, RuleAttributes, RuleKind};

type Rules = Ordered<(RuleKind, GrammarExpr, RuleAttributes)>;

impl Grammar {
    pub(in crate::grammar) fn pest_rule_expressions(&self) -> PestRuleExpressions {
        let mut rules = Rules::new();
        for rule in self.rules() {
            rules.set(
                rule.name.clone(),
                (rule.kind, rule.expr.clone(), rule.attributes.clone()),
            );
        }
        let (lowered, node_kinds) = lower(&rules, &HashMap::new());
        lowered
            .items
            .into_iter()
            .map(|(name, (_, body, _))| {
                let original = node_kinds.get(&name).unwrap_or(&name).clone();
                (name, (original, body))
            })
            .collect()
    }
}

fn reference(name: &str) -> GrammarExpr {
    GrammarExpr::NonTerminal(name.to_owned())
}

fn with_separator(
    item: GrammarExpr,
    min: usize,
    max: Option<usize>,
    separator: GrammarExpr,
) -> GrammarExpr {
    match max {
        Some(0) => return GrammarExpr::Empty,
        Some(1) if min == 0 => return GrammarExpr::optional(item),
        Some(1) => return item,
        _ => {}
    }
    let tail = GrammarExpr::repeat(
        GrammarExpr::sequence([separator, item.clone()]),
        min.saturating_sub(1),
        max.map(|count| count - 1),
    );
    let list = GrammarExpr::sequence([item, tail]);
    if min == 0 {
        GrammarExpr::optional(list)
    } else {
        list
    }
}

pub(super) fn lower_rules(
    rules: &mut Rules,
    external: &HashMap<String, usize>,
    peg_source: bool,
) -> HashMap<String, String> {
    if !peg_source {
        return HashMap::new();
    }
    let (lowered, node_kinds) = lower(rules, external);
    *rules = lowered;
    node_kinds
}

fn lower(rules: &Rules, external: &HashMap<String, usize>) -> (Rules, HashMap<String, String>) {
    let mut trivia = trivia_rule_names().map(|name| rules.contains(name).then_some(name));
    let whitespace = trivia.next().flatten();
    let comment = trivia.next().flatten();
    let mut lowering = Lowering {
        rules,
        external,
        whitespace,
        comment,
        separator_rule: None,
        variants: Ordered::new(),
        built_ins: Rules::new(),
        next_helper: 0,
    };
    let mut lowered = Rules::new();
    if let Some(separator) = separator_expression(whitespace, comment) {
        let name = lowering.helper_name();
        lowering.separator_rule = Some(name.clone());
        lowered.set(
            name,
            (RuleKind::Silent, separator, RuleAttributes::default()),
        );
    }
    for (name, (kind, body, attributes)) in &rules.items {
        let non_atomic = non_atomic_body(body);
        let mut expression = non_atomic.unwrap_or(body).clone();
        let atomic = lowering.whitespace == Some(name.as_str())
            || lowering.comment == Some(name.as_str())
            || (non_atomic.is_none() && lowering.has_own_atomicity(name, *kind, body));
        lowering.lower(&mut expression, atomic);
        lowered.set(name.clone(), (*kind, expression, attributes.clone()));
    }

    // Lowering a variant can discover more inherited atomic calls, including cycles.
    let mut node_kinds = HashMap::new();
    let mut index = 0;
    while let Some((original, name)) = lowering.variants.items.get(index).cloned() {
        let (kind, mut body, attributes) =
            rules.get(&original).expect("Pest variant target").clone();
        lowering.lower(&mut body, true);
        node_kinds.insert(name.clone(), original);
        lowered.set(name, (kind, body, attributes));
        index += 1;
    }
    for (name, rule) in lowering.built_ins.items {
        lowered.set(name, rule);
    }
    (lowered, node_kinds)
}

fn separator_expression(whitespace: Option<&str>, comment: Option<&str>) -> Option<GrammarExpr> {
    let whitespace = whitespace.map(|name| GrammarExpr::zero_or_more(reference(name)));
    if let Some(comment) = comment {
        let unit = whitespace.as_ref().map_or_else(
            || reference(comment),
            |run| GrammarExpr::sequence([reference(comment), run.clone()]),
        );
        let comments = GrammarExpr::zero_or_more(unit);
        return Some(match whitespace {
            Some(run) => GrammarExpr::sequence([run, comments]),
            None => comments,
        });
    }
    whitespace
}

struct Lowering<'a> {
    rules: &'a Rules,
    external: &'a HashMap<String, usize>,
    whitespace: Option<&'static str>,
    comment: Option<&'static str>,
    separator_rule: Option<String>,
    variants: Ordered<String>,
    built_ins: Rules,
    next_helper: usize,
}

impl Lowering<'_> {
    fn helper_name(&mut self) -> String {
        loop {
            let name = format!("#pest {}", self.next_helper);
            self.next_helper += 1;
            if !self.rules.contains(&name) && !self.external.contains_key(&name) {
                return name;
            }
        }
    }

    fn has_own_atomicity(&self, name: &str, kind: RuleKind, expression: &GrammarExpr) -> bool {
        matches!(kind, RuleKind::Atomic | RuleKind::Token)
            || non_atomic_body(expression).is_some()
            || self.whitespace == Some(name)
            || self.comment == Some(name)
    }

    fn lower_reference(&mut self, name: &mut String, atomic: bool) {
        if let Some((kind, body, _)) = self.rules.get(name) {
            if self.separator_rule.is_some() && atomic && !self.has_own_atomicity(name, *kind, body)
            {
                if let Some(variant) = self.variants.get(name) {
                    name.clone_from(variant);
                } else {
                    let variant = self.helper_name();
                    self.variants.set(name.clone(), variant.clone());
                    *name = variant;
                }
            }
        } else if !self.external.contains_key(name)
            && !self.built_ins.contains(name)
            && let Some(body) = expression(name)
        {
            let kind = if name == "EOI" {
                RuleKind::Normal
            } else {
                RuleKind::Silent
            };
            self.built_ins
                .set(name.clone(), (kind, body, RuleAttributes::default()));
        }
    }

    fn lower(&mut self, body: &mut GrammarExpr, atomic: bool) {
        if let GrammarExpr::NonTerminal(name) = body {
            self.lower_reference(name, atomic);
            return;
        }
        map_children_mut(body, &mut |child| self.lower(child, atomic));
        let Some(separator) = self.separator_rule.as_deref().filter(|_| !atomic) else {
            return;
        };
        let separator = reference(separator);
        let expression = std::mem::replace(body, GrammarExpr::Empty);
        *body = match expression {
            GrammarExpr::Sequence(items) => {
                GrammarExpr::sequence(items.into_iter().enumerate().flat_map(|(index, item)| {
                    [(index != 0).then(|| separator.clone()), Some(item)]
                        .into_iter()
                        .flatten()
                }))
            }
            GrammarExpr::ZeroOrMore(item) => with_separator(*item, 0, None, separator),
            GrammarExpr::OneOrMore(item) => with_separator(*item, 1, None, separator),
            GrammarExpr::Repeat { expr, min, max } => with_separator(*expr, min, max, separator),
            other => other,
        };
    }
}
