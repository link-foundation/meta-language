// The public face of the native grammar executor: compile a grammar once,
// then parse sources into lossless concrete syntax trees. Loading
// (grammar-runtime/load.js) resolves imports, macros and parameterized rules
// and checks every scanner, action and predicate; the executor
// (grammar-runtime/executor.js) runs it within explicit resource limits; the
// tree module (grammar-runtime/syntax-tree.js) copies and renders the result.
// docs/grammar/feature-union.md is the specification the Rust port follows.
import { Executor, Expectations, KeywordLexing, MemoryBudgetReached, memoryBudget, NestingTooDeep, StepLimitReached, stepBudget } from './grammar-runtime/executor.js';
import { GrammarRuntimeError, loadProgram } from './grammar-runtime/load.js';
import { decorateGrammar, decorateSyntaxTree } from './grammar-decorators.js';
import { DecoratorError, decoratorSet } from './decorators.js';
import { collectAmbiguities, firstRecovery, publicTree, renderSyntaxTree } from './grammar-runtime/syntax-tree.js';
import { inputBytes, lineAndColumn } from './grammar-runtime/text.js';
import { qualifyGrammarRoot } from './grammar-runtime/grammar-selection.js';
import { withGrammarSelectionSources } from './grammar-runtime/selection-source-mapping.js';
import { readGrammarCompositionPublicationIssue } from './translation/grammar-rule-composition-rules.js';
import { captureSearchRules, searchGrammar, searchNetwork } from './grammar-runtime/search.js';

export { GrammarRuntimeError, renderSyntaxTree };
export { checkGrammarSelectionMappedTree } from './grammar-runtime/mapped-tree-validation.js';

/** A source the grammar rejects; `rejection` holds the reason and position. */
export class GrammarParseError extends Error {
  constructor(rejection) {
    super(describeRejection(rejection));
    this.name = 'GrammarParseError';
    this.rejection = rejection;
    this.reason = rejection.reason;
    this.offset = rejection.offset ?? null;
    this.line = rejection.line ?? null;
    this.column = rejection.column ?? null;
    this.expected = rejection.expected ?? [];
  }
}

function describeRejection(rejection) {
  const where = rejection.line ? ` at line ${rejection.line} column ${rejection.column}` : '';
  switch (rejection.reason) {
    case 'syntax': return `syntax error${where}: expected ${rejection.expected.join(', ') || 'nothing more'}`;
    case 'nestingDepth': return `the input nests deeper than ${rejection.limit} rules`;
    case 'stepLimit': return `the parse needed more than ${rejection.limit} steps`;
    case 'memoryBudget': return `the parse needed more than ${rejection.limit} memo cells`;
    case 'recovered': return `the input needed error recovery${where}`;
    case 'ambiguity': return `the input is ambiguous${where}`;
    default: return `the input is rejected (${rejection.reason})`;
  }
}

function positioned(reason, bytes, offset, extra = {}) {
  return { reason, offset, ...lineAndColumn(bytes, offset), ...extra };
}

/**
 * Parses the whole input with a fresh executor that `prepare` sets up. While
 * a scanner's `expected` was answered before the parse made the request it
 * asks about, the parse runs again with the requests so far (see
 * `Expectations` in grammar-runtime/executor.js). Each run has its own step
 * budget; all runs share the parse's `memory` budget.
 */
function runParse(program, bytes, startRule, options, maxDepth, expectations, memory, prepare, search) {
  for (;;) {
    const executor = new Executor(program, bytes, 0, bytes.length, options, search?.budget ?? stepBudget(options, bytes.length, memory), maxDepth);
    executor.expectations = expectations.restart();
    prepare(executor);
    if (search) executor.view = search.view;
    const outcome = search ? executor.runPrefix(startRule, search.position, search.permitsEnd) : executor.run(startRule);
    if (search) search.view = executor.view;
    if (!expectations.stale) return { ...outcome, executor };
  }
}

/**
 * Automatic error recovery after a failed parse: each round reparses with
 * one more repair point, the farthest offset where an element failed without
 * a repair, until a parse completes. After `maxRepairs` rounds (default 32),
 * or when no new point appears, the last round's partial tree stands, the
 * rest of the input an ERROR leaf. Each round has its own step budget; a
 * round that runs out of steps ends the rounds as well.
 */
function repairParse(program, bytes, startRule, options, maxDepth, failed, keywords, expectations, memory) {
  const points = new Set();
  const maxRepairs = options.maxRepairs ?? 32;
  let outcome = failed;
  while (points.size < maxRepairs) {
    const point = outcome.elementFarthest >= 0 ? outcome.elementFarthest : outcome.farthest;
    if (points.has(point)) break;
    points.add(point);
    try {
      outcome = runParse(program, bytes, startRule, options, maxDepth, expectations, memory, (executor) => {
        executor.repairPoints = points;
        executor.keywords = keywords;
      });
    } catch (error) {
      if (!(error instanceof StepLimitReached)) throw error;
      break;
    }
    if (outcome.ok) return outcome;
  }
  return { ok: true, root: outcome.partial, executor: outcome.executor };
}

/**
 * Parses `source` (a string or UTF-8 bytes) with a loaded program. Returns
 * `{ ok, tree, ambiguities, rejection }`: `ok` is true only without a
 * rejection; the tree is kept whenever one was built.
 */
function parseProgram(program, source, options, search) {
  const bytes = inputBytes(source);
  const startRule = options.startRule ?? program.start;
  if (!program.rules.has(startRule)) throw new GrammarRuntimeError(`undefined start rule ${startRule}`, 'reference');
  const memory = memoryBudget(options);
  const budget = stepBudget(options, bytes.length, memory);
  if (search) {
    budget.steps = search.steps;
    search.budget = budget;
  }
  const maxDepth = options.maxDepth ?? 1000;
  let outcome;
  // Under `(matching longest)` the input is parsed again while the tree takes
  // a token rule's leaf where a keyword a lexer prefers matched.
  const keywords = program.tokenRanks && program.settling?.tokens !== false ? new KeywordLexing({ ...program.tokenRanks, bytes }, program) : null;
  const expectations = new Expectations();
  try {
    do {
      outcome = runParse(program, bytes, startRule, options, maxDepth, expectations, memory, (executor) => {
        executor.keywords = keywords;
        // With no repair point yet, recovery only notes where elements fail.
        if (options.errorRecovery) executor.repairPoints = new Set();
      }, search);
      if (!outcome.ok && options.errorRecovery) outcome = repairParse(program, bytes, startRule, options, maxDepth, outcome, keywords, expectations, memory);
    } while (keywords && outcome.ok && keywords.conflicts(outcome.root));
    if (outcome.ok && options.grammarName && options.globalConceptSpace) {
      if (search) {
        outcome.executor.begin = search.position;
        outcome.executor.end = outcome.end;
      }
      outcome.root = qualifyGrammarRoot(outcome.executor, outcome.root, options.grammarName);
    }
  } catch (error) {
    if (error instanceof StepLimitReached) {
      return withGrammarSelectionSources({ ok: false, tree: null, ambiguities: [], rejection: { reason: 'stepLimit', limit: budget.limit } }, memory);
    }
    if (error instanceof MemoryBudgetReached) {
      return withGrammarSelectionSources({ ok: false, tree: null, ambiguities: [], rejection: { reason: 'memoryBudget', limit: memory.limit } }, memory);
    }
    if (error instanceof NestingTooDeep || (error instanceof RangeError && /call stack/u.test(error.message))) {
      const tree = publicTree({ type: 'error', start: 0, end: bytes.length, reason: 'nestingDepth' }, bytes);
      return withGrammarSelectionSources({ ok: false, tree, ambiguities: [], rejection: { reason: 'nestingDepth', limit: maxDepth } }, memory);
    }
    throw error;
  } finally {
    if (search) search.steps = budget.steps;
  }
  if (!outcome.ok) {
    if (search) return { ok: false, rejection: null };
    const diagnostics = budget.memory.selectionDiagnostics;
    if (diagnostics?.length) return withGrammarSelectionSources({ ok: false, tree: null, ambiguities: [], rejection: positioned(diagnostics[0].reason, bytes, diagnostics[0].start, { diagnostics }) }, memory);
    const mappingDiagnostics = memory.selectionMappingFailures;
    if (mappingDiagnostics?.length) {
      const primary = mappingDiagnostics.reduce((left, right) => right.start >= left.start ? right : left);
      const reason = primary.reason === 'mappedSyntax' ? 'syntax' : primary.reason;
      return withGrammarSelectionSources({ ok: false, tree: null, ambiguities: [], rejection: positioned(reason, bytes,
        primary.start, { expected: outcome.expected, diagnostics: mappingDiagnostics,
          offsetSemantics: 'covering-source-spelling' }) }, memory);
    }
    return withGrammarSelectionSources({ ok: false, tree: null, ambiguities: [], rejection: positioned('syntax', bytes, outcome.farthest, { expected: outcome.expected }) }, memory);
  }
  // A materialized grammar, resolved child or per-parse override can reach
  // mapped execution without an authoring policy in this decorator set.
  // Tree changes have no proof for the retained physical source witnesses.
  const decorators = decoratorSet(options.decorators);
  const publicationIssue = readGrammarCompositionPublicationIssue(Boolean(memory.selectionSources?.records.length),
    decorators.has('executor') || decorators.has('recovery'));
  if (publicationIssue) throw new DecoratorError(publicationIssue);
  const tree = decorateSyntaxTree(publicTree(outcome.root, bytes), decorators);
  const ambiguities = collectAmbiguities(outcome.root, program);
  let rejection = null;
  const diagnostics = memory.selectionDiagnostics;
  const recovery = firstRecovery(tree);
  if (diagnostics?.length) rejection = positioned(diagnostics[0].reason, bytes, diagnostics[0].start, { diagnostics });
  else if (recovery && options.recovery !== 'accept') rejection = positioned('recovered', bytes, recovery.start,
    recovery.source === undefined ? {} : { diagnostics: [recovery], offsetSemantics: 'covering-source-spelling' });
  else if (ambiguities.length > 0 && options.ambiguity === 'reject') rejection = positioned('ambiguity', bytes, ambiguities[0].start);
  const result = { ok: rejection === null, tree, ambiguities, rejection };
  if (search && result.ok) {
    result.end = outcome.end;
    result.captures = captureSearchRules(outcome.root, search.captures, bytes);
  }
  return withGrammarSelectionSources(result, memory);
}

/**
 * Compiles `grammar` (a Grammar or its normalized document) for the native
 * executor. `options.resolveGrammar(name)` returns the grammar an import or
 * an embedded language names; `maxDepth`, `stepLimit`, `memoLimit` and
 * `memoryLimit` (the memo cells a parse keeps) bound a parse;
 * `ambiguity: 'reject'` turns a reported ambiguity into a rejection and
 * `recovery: 'accept'` accepts a tree with ERROR or MISSING nodes;
 * `errorRecovery: true` repairs a failed parse into such a tree (at most
 * `maxRepairs` repair points) instead of rejecting it without one.
 * Each parse may override the options and choose a `startRule`.
 * Linked `any-grammar` and `all-grammar` expressions retain candidate CSTs.
 * Supplying both `grammarName` and an existing `globalConceptSpace` also
 * stores the root invocation's qualified provenance in an embed boundary;
 * other parses keep their existing root shape. The explicit json-string
 * mapping retains the original syntactic region and decodes only Unicode
 * scalar JSON strings; its child offsets belong to a separate source plane.
 * `options.decorators` (a DecoratorSet) decorates the grammar's rules at the
 * `grammar-rule` level before it is loaded and every tree at the `executor`
 * and `recovery` levels (see `decorateSyntaxTree`).
 */
export function createGrammarParser(grammar, options = {}) {
  const decorated = grammar?.rules instanceof Map ? decorateGrammar(grammar, options.decorators) : grammar;
  const program = loadProgram(decorated, options);
  const parseTree = (source, parseOptions = {}) => parseProgram(program, source, { ...options, ...parseOptions });
  const findAll = (source, searchOptions = {}) => {
    if (typeof source !== 'string') throw new TypeError('grammar search reads a string');
    const settings = { ...options, ...searchOptions, errorRecovery: false };
    settings.startRule = settings.rule ?? settings.startRule ?? program.start;
    if (!program.rules.has(settings.startRule)) {
      throw new GrammarRuntimeError(`undefined start rule ${settings.startRule}`, 'reference');
    }
    const captures = new Set(settings.captures ?? []);
    for (const name of captures) {
      if (!program.rules.has(name) && ![...program.rules.values()].some(rule => rule.nodeKind === name)) {
        throw new GrammarRuntimeError(`undefined capture rule ${name}`, 'reference');
      }
    }
    const bytes = inputBytes(source);
    const search = { captures, steps: 0, view: null };
    return searchGrammar(source, bytes, settings, (position, permitsEnd) => {
      Object.assign(search, { position, permitsEnd });
      const outcome = parseProgram(program, bytes, settings, search);
      if (['stepLimit', 'memoryBudget', 'nestingDepth'].includes(outcome.rejection?.reason)) {
        throw new GrammarParseError(outcome.rejection);
      }
      return outcome.ok ? outcome : null;
    });
  };
  return {
    parseTree,
    findAll,
    findAllInNetwork(network, query, searchOptions = {}) {
      return searchNetwork(network, query, searchOptions, findAll);
    },
    parse(source, parseOptions = {}) {
      const outcome = parseTree(source, parseOptions);
      if (!outcome.ok) throw new GrammarParseError(outcome.rejection);
      if (outcome.sourcePlanes) throw new GrammarRuntimeError('a mapped grammar result needs parseTree to retain its sourcePlanes', 'selection');
      return outcome.tree;
    },
  };
}
