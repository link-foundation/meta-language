//! The native executor of the grammar feature union, the Rust port of
//! `js/src/grammar-runtime.js`.
//!
//! Compile a grammar once, then parse sources into lossless concrete syntax
//! trees. Loading (`load.rs`, `compile.rs`)
//! resolves imports, macros and parameterized rules and checks every
//! scanner, action and predicate; the executor (`executor.rs`, `rules.rs`)
//! runs it within explicit resource limits; `tree.rs` copies and renders the
//! result. docs/grammar/feature-union.md is the specification both
//! runtimes follow.

mod attributes;
mod compile;
mod executor;
mod expectation_requests;
mod field_range_source;
mod forking;
mod grammar_selection;
mod joins;
mod keyword_lexing;
mod lexical_cache;
mod lexical_cache_memory;
mod lexical_election;
pub(crate) mod lexical_kernel;
mod lexical_plan;
mod lexing;
mod load;
mod mapped_tree_validation;
mod operations;
mod ordering;
mod parting;
mod precedence;
mod precedence_contexts;
mod program;
mod reducing;
mod repetition;
mod results;
mod roots;
mod rules;
mod search;
mod selection_source_mapping;
mod separators;
mod text;
mod token_conflicts;
mod token_ranks;
mod tree;
mod walk;

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::fmt;
use std::rc::Rc;

pub use grammar_selection::{GrammarSelection, GrammarSelectionAlternative};
pub use load::GrammarRuntimeError;
pub use mapped_tree_validation::check_grammar_selection_mapped_tree;
pub use operations::OperationValue;
pub use search::{GrammarCapture, GrammarMatch, GrammarSearchOptions, NetworkGrammarMatch};
pub use tree::{Ambiguity, LeafText, SyntaxAttributes, SyntaxTree};

use super::Grammar;
use super::decorators::{decorate_grammar, decorate_syntax_tree};
use crate::decorators::{DecoratorError, DecoratorLevel, DecoratorSet};
use crate::translation::grammar_selection_rules;
use executor::Executor;
use operations::Abort;
use program::{Compiled, SettlingStep};
use results::{Expectations, KeywordLexing, Outcome, Shared, TokenOrder};

/// The default bound on nested rule calls.
const DEFAULT_MAX_DEPTH: usize = 1000;
/// The default bound on memoized rule calls.
const DEFAULT_MEMO_LIMIT: usize = 1_000_000;
/// The default memory budget of a parse, in memo cells.
const DEFAULT_MEMORY_LIMIT: usize = 2_000_000;
/// The stack of the thread a parse runs on; the executor's frame bound keeps
/// a parse well inside it.
const PARSE_STACK: usize = 256 * 1024 * 1024;

fn on_parse_stack<T: Send>(run: impl Fn() -> T + Sync) -> T {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .stack_size(PARSE_STACK)
            .spawn_scoped(scope, &run)
            .map_or_else(
                |_| run(),
                |handle| {
                    handle
                        .join()
                        .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
                },
            )
    })
}

/// The limits and policies of a parse. Every field left `None` keeps the
/// value the parser was compiled with, and then the default.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeatureParseOptions {
    /// Explicit root grammar identity for a stored qualified invocation.
    pub grammar_name: Option<String>,
    /// Existing checked global concept space, including definitions and origins.
    pub global_concept_space: Option<serde_json::Value>,
    /// The rule to parse from instead of the grammar's start rule.
    pub start_rule: Option<String>,
    /// The bound on nested rule calls (default 1000).
    pub max_depth: Option<usize>,
    /// The bound on evaluation steps (default `100000 + 1000 * input length`,
    /// twice that with error recovery).
    pub step_limit: Option<usize>,
    /// The bound on memoized rule calls (default 1000000).
    pub memo_limit: Option<usize>,
    /// The memory budget of the whole parse, its runs, repair rounds and
    /// embedded languages included, in memo cells: one per rule call recorded
    /// and one per result such a call keeps, counted and never released.
    /// Fixed lexical cache cells also count while retained; those optional
    /// entries may be discarded to free space (default 2000000). A parse
    /// whose rule cells need more is rejected with `memoryBudget`.
    pub memory_limit: Option<usize>,
    /// Whether a reported ambiguity rejects the input (default false).
    pub reject_ambiguity: Option<bool>,
    /// Whether a tree with ERROR or MISSING nodes is accepted (default false).
    pub accept_recovery: Option<bool>,
    /// Whether a failed parse is repaired into a tree with ERROR or MISSING
    /// nodes instead of rejected without a tree (default false).
    pub error_recovery: Option<bool>,
    /// The bound on repair points of automatic recovery (default 32).
    pub max_repairs: Option<usize>,
    /// Decorators of the `grammar-rule` level, applied to the grammar a
    /// parser is compiled from, and of the `executor` and `recovery` levels,
    /// applied to every tree (see [`decorate_syntax_tree`]). An empty set
    /// keeps the decorators the parser was compiled with.
    pub decorators: DecoratorSet,
}

impl FeatureParseOptions {
    fn over(&self, base: &Self) -> Self {
        Self {
            grammar_name: self
                .grammar_name
                .clone()
                .or_else(|| base.grammar_name.clone()),
            global_concept_space: self
                .global_concept_space
                .clone()
                .or_else(|| base.global_concept_space.clone()),
            start_rule: self.start_rule.clone().or_else(|| base.start_rule.clone()),
            max_depth: self.max_depth.or(base.max_depth),
            step_limit: self.step_limit.or(base.step_limit),
            memo_limit: self.memo_limit.or(base.memo_limit),
            memory_limit: self.memory_limit.or(base.memory_limit),
            reject_ambiguity: self.reject_ambiguity.or(base.reject_ambiguity),
            accept_recovery: self.accept_recovery.or(base.accept_recovery),
            error_recovery: self.error_recovery.or(base.error_recovery),
            max_repairs: self.max_repairs.or(base.max_repairs),
            decorators: if self.decorators.is_empty() {
                base.decorators.clone()
            } else {
                self.decorators.clone()
            },
        }
    }
}

/// Why a parse rejects its input, and where.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseRejection {
    /// Precise unknown, unsupported mapping, origin or embedding-cycle records.
    pub diagnostics: Option<Vec<serde_json::Value>>,
    /// Mapped diagnostics cover source spellings rather than exact interior bytes.
    pub offset_semantics: Option<String>,
    /// `syntax`, `nestingDepth`, `stepLimit`, `memoryBudget`, `recovered` or
    /// `ambiguity`.
    pub reason: &'static str,
    /// The byte offset, for a positioned rejection.
    pub offset: Option<usize>,
    /// The 1-based line of the offset.
    pub line: Option<usize>,
    /// The 1-based column of the offset, in code points.
    pub column: Option<usize>,
    /// What a syntax error expected at the offset, sorted.
    pub expected: Option<Vec<String>>,
    /// The limit a resource rejection reached.
    pub limit: Option<usize>,
}

impl ParseRejection {
    const fn limited(reason: &'static str, limit: usize) -> Self {
        Self {
            diagnostics: None,
            offset_semantics: None,
            reason,
            offset: None,
            line: None,
            column: None,
            expected: None,
            limit: Some(limit),
        }
    }

    fn positioned(reason: &'static str, bytes: &[u8], offset: usize) -> Self {
        let (line, column) = text::line_and_column(bytes, offset);
        Self {
            diagnostics: None,
            offset_semantics: None,
            reason,
            offset: Some(offset),
            line: Some(line),
            column: Some(column),
            expected: None,
            limit: None,
        }
    }
}

impl fmt::Display for ParseRejection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let place = match (self.line, self.column) {
            (Some(line), Some(column)) => format!(" at line {line} column {column}"),
            _ => String::new(),
        };
        let limit = self.limit.unwrap_or_default();
        match self.reason {
            "syntax" => {
                let expected = self.expected.as_deref().unwrap_or_default();
                let expected = if expected.is_empty() {
                    "nothing more".to_owned()
                } else {
                    expected.join(", ")
                };
                write!(formatter, "syntax error{place}: expected {expected}")
            }
            "nestingDepth" => write!(formatter, "the input nests deeper than {limit} rules"),
            "stepLimit" => write!(formatter, "the parse needed more than {limit} steps"),
            "memoryBudget" => write!(formatter, "the parse needed more than {limit} memo cells"),
            "selection" => write!(
                formatter,
                "a mapped grammar result needs parseTree to retain its sourcePlanes"
            ),
            "recovered" => write!(formatter, "the input needed error recovery{place}"),
            "ambiguity" => write!(formatter, "the input is ambiguous{place}"),
            reason => write!(formatter, "the input is rejected ({reason})"),
        }
    }
}

/// The outcome of one parse: `ok` only without a rejection; the tree is kept
/// whenever one was built.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseOutcome {
    /// Whether the input is accepted.
    pub ok: bool,
    /// The concrete syntax tree, when one was built.
    pub tree: Option<SyntaxTree>,
    /// The ambiguous nodes outside the declared conflicts.
    pub ambiguities: Vec<Ambiguity>,
    /// Why the input is rejected.
    pub rejection: Option<ParseRejection>,
    /// Ordered source-plane definitions for an explicitly mapped parse.
    pub source_planes: Option<Vec<serde_json::Value>>,
}

/// A source the grammar rejects.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrammarParseError {
    /// The reason and position, stored on the heap to keep returned errors small.
    pub rejection: Box<ParseRejection>,
}

impl fmt::Display for GrammarParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.rejection.fmt(formatter)
    }
}

impl std::error::Error for GrammarParseError {}

/// Returns the grammar an import or an embedded language names.
pub type GrammarResolver<'a> = &'a dyn Fn(&str) -> Option<Grammar>;

/// A grammar compiled for the native executor.
#[derive(Debug)]
pub struct FeatureGrammarParser {
    compiled: Compiled,
    options: FeatureParseOptions,
}

/// Compiles `grammar` for the native executor. `resolve_grammar(name)`
/// returns the grammar an import or an embedded language names; `options`
/// are the defaults of every parse.
///
/// # Errors
///
/// A [`GrammarRuntimeError`] when an import, a macro, a parameterized rule,
/// an operation, a mode, a Unicode property or an embedded language does not
/// load; its `reason` names which.
pub fn compile_feature_grammar(
    grammar: &Grammar,
    resolve_grammar: Option<GrammarResolver<'_>>,
    options: FeatureParseOptions,
) -> Result<FeatureGrammarParser, GrammarRuntimeError> {
    let decorated = decorate_grammar(grammar, &options.decorators, DecoratorLevel::GrammarRule)
        .map_err(decorator_error)?;
    Ok(FeatureGrammarParser {
        compiled: load::load(&decorated, resolve_grammar, options.grammar_name.as_deref())?,
        options,
    })
}

impl FeatureGrammarParser {
    /// Parses `source` into an outcome that keeps the tree, the ambiguities
    /// and the rejection.
    ///
    /// # Errors
    ///
    /// A [`GrammarRuntimeError`] with reason `reference` when the start rule
    /// is not a rule of the grammar.
    pub fn parse_tree(
        &self,
        source: &[u8],
        options: &FeatureParseOptions,
    ) -> Result<ParseOutcome, GrammarRuntimeError> {
        let options = options.over(&self.options);
        let program = &self.compiled.programs[self.compiled.main];
        let start_name = options
            .start_rule
            .clone()
            .or_else(|| program.start.clone())
            .unwrap_or_default();
        let Some(&start_rule) = program.rule_index.get(&start_name) else {
            return Err(GrammarRuntimeError {
                reason: "reference",
                message: format!("undefined start rule {start_name}"),
            });
        };
        let compiled = &self.compiled;
        let mut outcome =
            on_parse_stack(|| parse_program(compiled, start_rule, source, &options, None))?;
        if let Some(tree) = &outcome.tree {
            outcome.tree = Some(
                decorate_syntax_tree(tree, &options.decorators, source).map_err(decorator_error)?,
            );
        }
        Ok(outcome)
    }

    /// Parses `source` into its concrete syntax tree.
    ///
    /// # Errors
    ///
    /// A [`GrammarParseError`] when the input is rejected; a rejected start
    /// rule is reported as a syntax rejection at offset 0.
    pub fn parse(
        &self,
        source: &[u8],
        options: &FeatureParseOptions,
    ) -> Result<SyntaxTree, GrammarParseError> {
        let outcome = self
            .parse_tree(source, options)
            .map_err(|_| GrammarParseError {
                rejection: Box::new(ParseRejection::positioned("syntax", source, 0)),
            })?;
        if outcome.ok && outcome.source_planes.is_some() {
            let mut rejection = ParseRejection::positioned("selection", source, 0);
            rejection.diagnostics = Some(vec![
                serde_json::json!({"reason":"selection","start":0,"end":source.len(),
                "detail":"a mapped grammar result needs parseTree to retain its sourcePlanes"}),
            ]);
            return Err(GrammarParseError {
                rejection: Box::new(rejection),
            });
        }
        match (outcome.rejection, outcome.tree) {
            (None, Some(tree)) => Ok(tree),
            (rejection, _) => Err(GrammarParseError {
                rejection: Box::new(
                    rejection.unwrap_or_else(|| ParseRejection::positioned("syntax", source, 0)),
                ),
            }),
        }
    }
}

/// Why [`parse_with_grammar`] produced no tree: the grammar did not compile,
/// or the source did not parse.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ParseWithGrammarError {
    /// The grammar did not load for the native executor.
    Runtime(GrammarRuntimeError),
    /// The source was rejected.
    Parse(GrammarParseError),
}

impl fmt::Display for ParseWithGrammarError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Runtime(error) => error.fmt(formatter),
            Self::Parse(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for ParseWithGrammarError {}

/// Compiles `grammar` with `options` and parses `source` with the same
/// options, as the JavaScript `parseWithGrammar` does.
///
/// # Errors
///
/// [`ParseWithGrammarError::Runtime`] when the grammar does not compile and
/// [`ParseWithGrammarError::Parse`] when the source is rejected.
pub fn parse_with_grammar(
    grammar: &Grammar,
    source: &[u8],
    options: &FeatureParseOptions,
) -> Result<SyntaxTree, ParseWithGrammarError> {
    compile_feature_grammar(grammar, None, options.clone())
        .map_err(ParseWithGrammarError::Runtime)?
        .parse(source, options)
        .map_err(|error| {
            if error.rejection.reason == "selection" {
                ParseWithGrammarError::Runtime(GrammarRuntimeError {
                    reason: "selection",
                    message: error.to_string(),
                })
            } else {
                ParseWithGrammarError::Parse(error)
            }
        })
}

fn decorator_error(error: DecoratorError) -> GrammarRuntimeError {
    GrammarRuntimeError {
        reason: "decorator",
        message: error.message,
    }
}

/// The default bound on repair points of automatic recovery.
const DEFAULT_MAX_REPAIRS: usize = 32;

/// Automatic error recovery after a failed parse: each round reparses with
/// one more repair point, the farthest offset where an element failed without
/// a repair, until a parse completes. After `max_repairs` rounds, or when no
/// new point appears, the last round's partial tree stands, the rest of the
/// input an ERROR leaf. Each round has its own step budget; a round that
/// runs out of steps ends the rounds as well.
fn repair_parse(
    failed: Outcome,
    max_repairs: usize,
    attempt: impl Fn(Option<&HashSet<usize>>) -> Result<Outcome, Abort>,
) -> Result<Outcome, Abort> {
    let mut points = HashSet::new();
    let mut outcome = failed;
    while points.len() < max_repairs {
        let Outcome::Failed {
            farthest,
            element_farthest,
            ..
        } = &outcome
        else {
            break;
        };
        if !points.insert(element_farthest.unwrap_or(*farthest)) {
            break;
        }
        outcome = match attempt(Some(&points)) {
            Err(Abort::StepLimit) => break,
            attempted => attempted?,
        };
        if matches!(outcome, Outcome::Parsed(_)) {
            return Ok(outcome);
        }
    }
    Ok(match outcome {
        Outcome::Failed {
            partial: Some(partial),
            ..
        } => Outcome::Parsed(partial),
        outcome => outcome,
    })
}

fn parse_program(
    compiled: &Compiled,
    start_rule: usize,
    bytes: &[u8],
    options: &FeatureParseOptions,
    mut search: Option<&mut search::SearchProbe<'_>>,
) -> Result<ParseOutcome, GrammarRuntimeError> {
    let max_depth = options.max_depth.unwrap_or(DEFAULT_MAX_DEPTH);
    // Error recovery parses each repaired alternative too: twice the budget.
    let limit = options.step_limit.unwrap_or_else(|| {
        (100_000 + 1000 * bytes.len())
            * if options.error_recovery == Some(true) {
                2
            } else {
                1
            }
    });
    let selection_sources = Rc::new(RefCell::new(
        selection_source_mapping::SourceRegistry::default(),
    ));
    let selection_mapping_failures = Rc::new(RefCell::new(Vec::new()));
    let refused = |rejection, tree| {
        Ok(ParseOutcome {
            ok: false,
            tree,
            ambiguities: Vec::new(),
            rejection: Some(rejection),
            source_planes: selection_sources.borrow().definitions(),
        })
    };
    // Under `(matching longest)` the input is parsed again while the tree
    // takes a token rule's leaf where a keyword a lexer prefers matched.
    let tokens = compiled.programs[compiled.main]
        .token_ranks
        .as_ref()
        .filter(|_| {
            compiled.programs[compiled.main]
                .settling
                .has(SettlingStep::Tokens)
        })
        .map(|ranks| TokenOrder {
            ranks,
            bytes,
            orders: &compiled.programs[compiled.main].precedence_orders,
            grammar: &compiled.programs[compiled.main].grammar,
            trivia: &compiled.programs[compiled.main].trivia,
        });
    let keywords = tokens.map(|_| RefCell::new(KeywordLexing::default()));
    let expectations = RefCell::new(Expectations::default());
    // Every run and repair round takes its memo cells of the one budget.
    let memory_limit = options.memory_limit.unwrap_or(DEFAULT_MEMORY_LIMIT);
    let cells = Rc::new(Cell::new(0));
    let lexical_caches = Rc::new(RefCell::new(Vec::new()));
    let global_concept_space = options.global_concept_space.clone().map(Rc::new);
    let selection_diagnostics = Rc::new(RefCell::new(Vec::new()));
    let runtime_error = Rc::new(RefCell::new(None));
    let last_steps = Cell::new(0);
    // Parses the whole input with a fresh executor. While a scanner's
    // `expected` was answered before the parse made the request it asks
    // about, the parse runs again with the requests so far (see
    // `Expectations`). Each run has its own step budget.
    let attempt = |points: Option<&HashSet<usize>>| loop {
        let mut record = expectations.take();
        record.restart();
        let shared = Shared {
            runtime_error: Rc::clone(&runtime_error),
            global_concept_space: global_concept_space.clone(),
            selection_diagnostics: Rc::clone(&selection_diagnostics),
            active_embedded: Rc::new(RefCell::new(HashSet::new())),
            selection_sources: Rc::clone(&selection_sources),
            selection_mapping_failures: Rc::clone(&selection_mapping_failures),
            steps: search
                .as_ref()
                .map_or_else(|| Rc::new(Cell::new(0)), |probe| Rc::clone(&probe.steps)),
            limit,
            frames: Rc::new(Cell::new(0)),
            memo_limit: options.memo_limit.unwrap_or(DEFAULT_MEMO_LIMIT),
            cells: Rc::clone(&cells),
            lexical_caches: Rc::clone(&lexical_caches),
            memory_limit,
            expectations: RefCell::new(record),
        };
        let outcome = {
            let mut executor = Executor::new(
                compiled,
                compiled.main,
                bytes,
                0,
                bytes.len(),
                &shared,
                max_depth,
            );
            executor.repair_points = points.cloned();
            executor.keywords = keywords.as_ref();
            let outcome = if let Some(probe) = search.as_ref() {
                executor.run_prefix(start_rule, probe.position, |end| probe.permits(end))
            } else {
                executor.run(start_rule)
            };
            last_steps.set(shared.steps.get());
            outcome
        };
        let record = shared.expectations.into_inner();
        let stale = record.stale;
        expectations.replace(record);
        if outcome.is_err() || !stale {
            break outcome;
        }
    };
    let recovery = options.error_recovery == Some(true);
    let outcome = loop {
        // With no repair point yet, recovery only notes where elements fail.
        let outcome =
            attempt(recovery.then(HashSet::new).as_ref()).and_then(|outcome| match outcome {
                Outcome::Failed { .. } if recovery => repair_parse(
                    outcome,
                    options.max_repairs.unwrap_or(DEFAULT_MAX_REPAIRS),
                    attempt,
                ),
                outcome => Ok(outcome),
            });
        if let (Ok(Outcome::Parsed(root)), Some(keywords), Some(tokens)) =
            (&outcome, &keywords, tokens)
            && keywords.borrow_mut().conflicts(
                root,
                tokens,
                &compiled.programs[compiled.main].rules,
            )
        {
            continue;
        }
        break outcome;
    };
    let root = match outcome {
        Err(Abort::Operation) => {
            return Err(runtime_error
                .borrow_mut()
                .take()
                .expect("operation abort retains its runtime error"));
        }
        Err(Abort::StepLimit) => {
            return refused(ParseRejection::limited("stepLimit", limit), None);
        }
        Err(Abort::MemoryBudget) => {
            return refused(ParseRejection::limited("memoryBudget", memory_limit), None);
        }
        Err(Abort::NestingTooDeep) => {
            let tree = tree::error_tree(bytes, 0, bytes.len(), Some("nestingDepth"));
            return refused(
                ParseRejection::limited("nestingDepth", max_depth),
                Some(tree),
            );
        }
        Ok(Outcome::Failed {
            farthest, expected, ..
        }) => {
            if search.is_some() {
                return Ok(ParseOutcome {
                    ok: false,
                    tree: None,
                    ambiguities: Vec::new(),
                    rejection: None,
                    source_planes: None,
                });
            }
            if let Some(rejection) =
                grammar_selection::selection_rejection(&selection_diagnostics.borrow(), bytes)
            {
                return refused(rejection, None);
            }
            if let Some(mut rejection) =
                grammar_selection::mapping_rejection(&selection_mapping_failures.borrow(), bytes)
            {
                rejection.expected = Some(expected);
                return refused(rejection, None);
            }
            let mut rejection = ParseRejection::positioned("syntax", bytes, farthest);
            rejection.expected = Some(expected);
            return refused(rejection, None);
        }
        Ok(Outcome::Parsed(root)) => root,
    };
    // Root qualification follows keyword settling and recovery, spending the
    // final attempt's remaining steps and the same retained memory cells.
    let root = if let Some(language) = options
        .grammar_name
        .as_deref()
        .filter(|name| !name.is_empty() && global_concept_space.is_some())
    {
        let shared = Shared {
            runtime_error: Rc::clone(&runtime_error),
            global_concept_space,
            selection_diagnostics: Rc::clone(&selection_diagnostics),
            active_embedded: Rc::new(RefCell::new(HashSet::new())),
            selection_sources: Rc::clone(&selection_sources),
            selection_mapping_failures: Rc::clone(&selection_mapping_failures),
            steps: search.as_ref().map_or_else(
                || Rc::new(Cell::new(last_steps.get())),
                |probe| Rc::clone(&probe.steps),
            ),
            limit,
            frames: Rc::new(Cell::new(0)),
            memo_limit: options.memo_limit.unwrap_or(DEFAULT_MEMO_LIMIT),
            cells: Rc::clone(&cells),
            lexical_caches: Rc::clone(&lexical_caches),
            memory_limit,
            expectations: RefCell::new(Expectations::default()),
        };
        let (start, end) = search
            .as_ref()
            .map_or((0, bytes.len()), |probe| (probe.position, root.end));
        let executor = Executor::new(
            compiled,
            compiled.main,
            bytes,
            start,
            end,
            &shared,
            max_depth,
        );
        match executor.qualify_grammar_root(root, language) {
            Ok(root) => root,
            Err(Abort::Operation) => {
                return Err(runtime_error
                    .borrow_mut()
                    .take()
                    .expect("operation abort retains its runtime error"));
            }
            Err(Abort::StepLimit) => {
                return refused(ParseRejection::limited("stepLimit", limit), None);
            }
            Err(Abort::MemoryBudget) => {
                return refused(ParseRejection::limited("memoryBudget", memory_limit), None);
            }
            Err(Abort::NestingTooDeep) => {
                return refused(
                    ParseRejection::limited("nestingDepth", max_depth),
                    Some(tree::error_tree(
                        bytes,
                        0,
                        bytes.len(),
                        Some("nestingDepth"),
                    )),
                );
            }
        }
    } else {
        root
    };
    let source_planes = selection_sources.borrow().definitions();
    let publication_issue = crate::translation::grammar_rule_composition_rules::read_grammar_composition_publication_issue(
        source_planes.is_some(),
        options.decorators.has(DecoratorLevel::Executor)
            || options.decorators.has(DecoratorLevel::Recovery),
    );
    if !publication_issue.is_empty() {
        return Err(decorator_error(DecoratorError::new(publication_issue)));
    }
    let tree = tree::public_tree(&root, bytes);
    let mut ambiguities = Vec::new();
    tree::collect_ambiguities(&root, compiled, compiled.main, &mut ambiguities);
    let recovered = tree
        .recovery_diagnostic()?
        .filter(|_| options.accept_recovery != Some(true))
        .map(|recovery| {
            let offset = recovery["start"]
                .as_u64()
                .and_then(|offset| usize::try_from(offset).ok())
                .unwrap_or_default();
            let mut rejection = ParseRejection::positioned("recovered", bytes, offset);
            if recovery.get("source").is_some() {
                rejection.offset_semantics = Some("covering-source-spelling".to_owned());
                rejection.diagnostics = Some(vec![recovery]);
            }
            rejection
        });
    let rejection = grammar_selection::selection_rejection(&selection_diagnostics.borrow(), bytes)
        .or(recovered)
        .or_else(|| {
            ambiguities
                .first()
                .filter(|_| options.reject_ambiguity == Some(true))
                .map(|first| ParseRejection::positioned("ambiguity", bytes, first.start))
        });
    if let Some(probe) = search.as_mut()
        && rejection.is_none()
    {
        probe.capture(&root);
    }
    Ok(ParseOutcome {
        ok: rejection.is_none(),
        tree: Some(tree),
        ambiguities,
        rejection,
        source_planes,
    })
}
