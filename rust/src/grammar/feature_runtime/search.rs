use std::cell::Cell;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;
use std::sync::LazyLock;

use super::super::{CharClassItem, GrammarExpr, pest_built_ins};
use super::executor::{Executor, Run};
use super::operations::State;
use super::program::Target;
use super::results::{Outcome, Res, Tree, TreeType, complete_order, no_children};
use super::{
    FeatureGrammarParser, FeatureParseOptions, GrammarParseError, GrammarRuntimeError,
    ParseWithGrammarError, SyntaxTree, decorate_syntax_tree, decorator_error, on_parse_stack,
    parse_program,
};
use crate::{LinkId, LinkNetwork, LinkQuery, LinkType};

/// Selects a rule and configures one left-to-right grammar search.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GrammarSearchOptions {
    /// Rule to search for. Defaults to the configured start rule.
    pub rule: Option<String>,
    /// Try every scalar boundary, including those inside a previous match.
    pub overlapping: bool,
    /// Keep endpoints that do not split adjacent Unicode word characters.
    pub word_boundaries: bool,
    /// Concrete rule names to collect in tree order, including repeats.
    pub captures: Vec<String>,
    /// Optional structural query capture to search instead of the root link.
    pub capture: Option<String>,
    /// Executor policies and resource limits for this search.
    pub parse_options: FeatureParseOptions,
}

/// The original text and UTF-8 byte interval of a rule occurrence.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrammarCapture {
    /// Inclusive UTF-8 byte offset within the searched string.
    pub start: usize,
    /// Exclusive UTF-8 byte offset within the searched string.
    pub end: usize,
    /// Original text of the occurrence.
    pub text: String,
}

/// One grammar match, including its concrete tree and selected captures.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrammarMatch {
    /// Inclusive UTF-8 byte offset within the searched string.
    pub start: usize,
    /// Exclusive UTF-8 byte offset within the searched string.
    pub end: usize,
    /// Original text of the match.
    pub text: String,
    /// The concrete syntax tree with absolute byte spans.
    pub tree: SyntaxTree,
    /// By rule name, every captured concrete occurrence in tree order.
    pub captures: BTreeMap<String, Vec<GrammarCapture>>,
    /// Source planes owned by the tree's explicitly mapped grammar regions.
    pub source_planes: Option<Vec<serde_json::Value>>,
}

/// One grammar match in the physical text selected by a link query.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkGrammarMatch {
    /// Link whose local text contains the match.
    pub link_id: LinkId,
    /// Match with byte offsets relative to the selected link's text.
    pub matched: GrammarMatch,
}

static WORD_RANGES: LazyLock<Vec<Vec<(char, char)>>> = LazyLock::new(|| {
    crate::read_structured_data_lino(include_str!(
        "../../data/grammar-search-word-properties.lino"
    ))
    .expect("grammar search word properties")
    .as_array()
    .expect("word property list")
    .iter()
    .map(|name| {
        let Some(GrammarExpr::CharClass { items, .. }) =
            pest_built_ins::expression(name.as_str().expect("word property name"))
        else {
            unreachable!("word property character range")
        };
        items
            .into_iter()
            .map(|item| match item {
                CharClassItem::Range(start, end) => (start, end),
                CharClassItem::Char(_) => unreachable!("word property character range"),
            })
            .collect()
    })
    .collect()
});

fn is_word(character: char) -> bool {
    WORD_RANGES.iter().any(|ranges| {
        let index = ranges.partition_point(|(_, end)| *end < character);
        ranges
            .get(index)
            .is_some_and(|(start, _)| *start <= character)
    })
}

fn permits(source: &str, position: usize, word_boundaries: bool) -> bool {
    source.is_char_boundary(position)
        && (!word_boundaries
            || !source[..position].chars().next_back().is_some_and(is_word)
            || !source[position..].starts_with(is_word))
}

pub(super) struct SearchProbe<'a> {
    pub(super) position: usize,
    pub(super) steps: Rc<Cell<usize>>,
    pub(super) source: &'a str,
    pub(super) word_boundaries: bool,
    pub(super) captures: BTreeMap<String, Vec<GrammarCapture>>,
}

impl SearchProbe<'_> {
    pub(super) fn permits(&self, end: usize) -> bool {
        permits(self.source, end, self.word_boundaries)
    }

    pub(super) fn capture(&mut self, root: &Tree) {
        if self.captures.is_empty() {
            return;
        }
        let mut pending = vec![root];
        while let Some(node) = pending.pop() {
            if matches!(node.ty, TreeType::Node | TreeType::Token)
                && let Some(name) = node.rule.as_ref().or(node.kind.as_ref())
                && let Some(ranges) = self.captures.get_mut::<str>(name.as_ref())
                && let Some(text) = self.source.get(node.start..node.end)
            {
                ranges.push(GrammarCapture {
                    start: node.start,
                    end: node.end,
                    text: text.to_owned(),
                });
            }
            if let Some(children) = node.source_children.as_ref() {
                pending.extend(children.iter().rev().map(Rc::as_ref));
            } else if let Some(root) = node.root.as_deref() {
                pending.push(root);
            } else {
                pending.extend(node.children.iter().rev().map(Rc::as_ref));
            }
        }
    }
}

impl Executor<'_> {
    pub(super) fn run_prefix(
        &mut self,
        start_rule: usize,
        position: usize,
        permits_end: impl Fn(usize) -> bool,
    ) -> Run<Outcome> {
        self.step()?;
        let results = self.reference(
            &Target::Rule(start_rule),
            position,
            &State::initial(),
            false,
        )?;
        let eligible = if self.peg {
            &results[..results.len().min(1)]
        } else {
            &results
        };
        let trailing = no_children();
        let mut chosen: Option<&Res> = None;
        let mut tied = false;
        for result in eligible.iter().filter(|result| permits_end(result.end)) {
            let order = chosen.map_or(Ordering::Greater, |best| {
                result.end.cmp(&best.end).then_with(|| {
                    complete_order(
                        (result, &trailing),
                        (best, &trailing),
                        self.settling,
                        self.longest_tokens,
                    )
                })
            });
            match order {
                Ordering::Greater => {
                    chosen = Some(result);
                    tied = false;
                }
                Ordering::Equal => tied = true,
                Ordering::Less => {}
            }
        }
        Ok(chosen.map_or_else(
            || Outcome::Failed {
                farthest: position,
                expected: Vec::new(),
                element_farthest: None,
                partial: None,
            },
            |result| {
                Outcome::Parsed(Rc::new(self.root_for_span(
                    start_rule,
                    result,
                    &[],
                    tied && self.settling.ambiguity(),
                    (position, result.end),
                )))
            },
        ))
    }
}

impl FeatureGrammarParser {
    /// Searches an original UTF-8 string for a compiled grammar rule.
    ///
    /// Generalized grammars take the longest eligible result at each start.
    /// PEG grammars keep their first result. Empty matches advance by one
    /// Unicode scalar and may be reported once at the end of the string.
    ///
    /// # Errors
    /// Returns a runtime error for an undefined rule or an executor failure,
    /// and a parse error when the search exhausts a resource limit.
    pub fn find_all(
        &self,
        source: &str,
        options: &GrammarSearchOptions,
    ) -> Result<Vec<GrammarMatch>, ParseWithGrammarError> {
        let mut settings = options.parse_options.over(&self.options);
        settings.error_recovery = Some(false);
        let program = &self.compiled.programs[self.compiled.main];
        let start = options
            .rule
            .as_ref()
            .or(settings.start_rule.as_ref())
            .or(program.start.as_ref());
        let name = start.map_or("", String::as_str);
        let undefined = |kind, name| {
            ParseWithGrammarError::Runtime(GrammarRuntimeError {
                reason: "reference",
                message: format!("undefined {kind} rule {name}"),
            })
        };
        let start_rule = *program
            .rule_index
            .get(name)
            .ok_or_else(|| undefined("start", name))?;
        for capture in &options.captures {
            if !program.rule_index.contains_key(capture)
                && !program
                    .rules
                    .iter()
                    .any(|rule| rule.node_kind.as_ref() == capture.as_str())
            {
                return Err(undefined("capture", capture));
            }
        }
        on_parse_stack(|| {
            let mut matches = Vec::new();
            let mut next = 0;
            let steps = Rc::new(Cell::new(0));
            for position in source
                .char_indices()
                .map(|(position, _)| position)
                .chain([source.len()])
            {
                if position < next || !permits(source, position, options.word_boundaries) {
                    continue;
                }
                let mut probe = SearchProbe {
                    position,
                    source,
                    steps: steps.clone(),
                    word_boundaries: options.word_boundaries,
                    captures: options
                        .captures
                        .iter()
                        .map(|name| (name.clone(), Vec::new()))
                        .collect(),
                };
                let parsed = parse_program(
                    &self.compiled,
                    start_rule,
                    source.as_bytes(),
                    &settings,
                    Some(&mut probe),
                )
                .map_err(ParseWithGrammarError::Runtime)?;
                if let Some(rejection) = parsed.rejection
                    && matches!(
                        rejection.reason,
                        "stepLimit" | "memoryBudget" | "nestingDepth"
                    )
                {
                    return Err(ParseWithGrammarError::Parse(GrammarParseError {
                        rejection: Box::new(rejection),
                    }));
                }
                if !parsed.ok {
                    continue;
                }
                if let Some(tree) = parsed.tree {
                    let end = tree.end();
                    let tree = decorate_syntax_tree(&tree, &settings.decorators, source.as_bytes())
                        .map_err(decorator_error)
                        .map_err(ParseWithGrammarError::Runtime)?;
                    matches.push(GrammarMatch {
                        start: position,
                        end,
                        text: source[position..end].to_owned(),
                        tree,
                        captures: probe.captures,
                        source_planes: parsed.source_planes,
                    });
                    if !options.overlapping {
                        next = end;
                    }
                }
            }
            Ok(matches)
        })
    }

    /// Runs the same search on every link selected by a structural query.
    /// The optional capture selects the links to search within each query
    /// match. A selected link appears once, in first query-match order.
    ///
    /// # Errors
    /// Propagates an error from searching any selected source.
    pub fn find_all_in_network(
        &self,
        network: &LinkNetwork,
        query: &LinkQuery,
        options: &GrammarSearchOptions,
    ) -> Result<Vec<NetworkGrammarMatch>, ParseWithGrammarError> {
        let mut matched = Vec::new();
        let mut seen = HashSet::new();
        let mut sources = HashMap::new();
        let capture = options.capture.as_deref();
        let select_root =
            capture.is_none() || (capture == Some("match") && query.pattern_source().is_none());
        let found = network.find(query);
        let selected = found.iter().flat_map(|found| {
            let root = select_root.then_some(found.link_id());
            let captures = found
                .captures()
                .iter()
                .filter(move |binding| Some(binding.name()) == capture)
                .map(crate::QueryCapture::link_id);
            root.into_iter().chain(captures)
        });
        for link_id in selected.filter(|link_id| seen.insert(*link_id)) {
            let Some(link) = network.link(link_id) else {
                continue;
            };
            let metadata = link.metadata();
            if metadata.flags().is_missing() {
                continue;
            }
            let container = matches!(
                metadata.link_type(),
                Some(LinkType::Syntax | LinkType::Document | LinkType::Region)
            );
            let local = metadata
                .language()
                .filter(|_| container)
                .map(|language| network.render_source_from(link_id, language));
            let source = if let (Some(span), Some(language)) =
                (metadata.span(), metadata.language())
                && metadata.link_type() != Some(LinkType::Token)
            {
                let range = span.byte_range();
                let text = local
                    .as_deref()
                    .filter(|text| text.len() == range.end() - range.start());
                if text.is_some() {
                    text
                } else {
                    sources
                        .entry(language)
                        .or_insert_with(|| network.render_source(language))
                        .get(range.start()..range.end())
                }
            } else {
                local.as_deref().or_else(|| metadata.term())
            };
            if let Some(source) = source {
                for hit in self.find_all(source, options)? {
                    matched.push(NetworkGrammarMatch {
                        link_id,
                        matched: hit,
                    });
                }
            }
        }
        Ok(matched)
    }
}
