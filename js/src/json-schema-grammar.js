import { readFileSync } from 'node:fs';
import { Grammar, compileGrammar } from './grammar.js';
import { parseGrammarLinks } from './grammar-links.js';
import { importGbnf } from './grammar-importers/gbnf.js';
import { unsupportedError } from './grammar-importers/common.js';

const quote = JSON.stringify;
const terminal = value => quote(quote(value));
const union = items => items.length === 1 ? items[0] : '(' + items.join(' | ') + ')';
const types = ['null', 'boolean', 'number', 'string', 'array', 'object'];
const impossible = '[^\\x00-\\U0010FFFF]';
const repeat = (body, min, max) => {
  if (max === 0) return '';
  const count = max === min ? min : min + ',' + (max ?? '');
  return '(' + body + '){' + count + '}';
};
let vocabulary;

export function unsupported(reason) {
  throw unsupportedError('json-schema', reason);
}

// Let the ordinary GBNF importer check the generated expression structure.
// Only include reachable vocabulary rules, in stable discovery order.
function assemble(body, definitions = []) {
  vocabulary ??= parseGrammarLinks(readFileSync(new URL('./data/json-schema-grammar.lino', import.meta.url), 'utf8'));
  const grammar = importGbnf(['root ::= ' + body, ...definitions].join('\n') + '\n');
  for (;;) {
    const missing = grammar.undefinedNonterminals();
    if (!missing.length) return grammar;
    for (const name of missing) {
      const rule = vocabulary.rule(name);
      if (!rule) unsupported('unknown production ' + name);
      grammar.rules.set(name, rule);
    }
  }
}

// Split decoded character ranges at the code points that JSON must escape.
// Reuse the GBNF class parser so each range is interpreted exactly once.
function patternClass(body) {
  if (body === '^') return 'character';
  const { items, negated } = importGbnf('root ::= [' + body + ']\n').startRule().expression;
  const ranges = items.map(item => [(item.start ?? item.value).codePointAt(0), (item.end ?? item.value).codePointAt(0)]);
  const hex = code => '\\U' + code.toString(16).padStart(8, '0');
  let plain = negated ? '^"\\\\\\x00-\\x1f' : '';
  for (const [low, high] of ranges) {
    for (const [start, end] of [[32, 33], [35, 91], [93, 0x10ffff]]) {
      const a = Math.max(start, low);
      const b = Math.min(end, high);
      if (a <= b) plain += hex(a) + (a === b ? '' : '-' + hex(b));
    }
  }
  const choices = plain ? ['[' + plain + ']'] : [];
  for (const code of [...Array(32).keys(), 34, 92]) {
    if (ranges.some(([low, high]) => low <= code && code <= high) !== negated) {
      choices.push(quote(quote(String.fromCodePoint(code)).slice(1, -1)));
    }
  }
  return union(choices);
}

// Compile a portable regular subset without evaluating a caller-supplied
// backtracking expression. User characters never become grammar identifiers.
function patternBody(pattern) {
  const chars = [...pattern];
  const anchored = chars[0] === '^';
  const start = anchored ? 1 : 0;
  const parts = [];
  let depth = 0;
  let end = false;
  let repeatable = false;
  for (let index = start; index < chars.length; index++) {
    const character = chars[index];
    if ('{*+?'.includes(character) && !repeatable) unsupported('pattern repetition');
    repeatable = !'({*+?|'.includes(character);
    if (character === '$' && index === chars.length - 1) { end = true; break; }
    if (character === '(') {
      if (++depth > 32) unsupported('pattern group depth');
      if (chars[index + 1] === '?' && chars[index + 2] === ':') index += 2;
      parts.push('(');
    } else if (character === ')') {
      if (--depth < 0) unsupported('pattern group');
      parts.push(')');
    } else if (character === '|' && (depth || !anchored && !pattern.endsWith('$'))) parts.push('|');
    else if (character === '.') parts.push('dot');
    else if (character === '[') {
      let body = '';
      while (++index < chars.length && chars[index] !== ']') {
        if (chars[index] !== '\\') body += chars[index];
        else {
          const next = chars[++index];
          if (next === 'd') body += '0-9';
          else if (next === 'w') body += 'a-zA-Z0-9_';
          else if (next && ('bfnrt'.includes(next) || !/[a-zA-Z0-9]/u.test(next))) body += '\\' + next;
          else unsupported('pattern class escape');
        }
      }
      if (!body || index === chars.length) unsupported('pattern character class');
      parts.push(patternClass(body));
    } else if (character === '\\') {
      const next = chars[++index];
      if (next === 'd') parts.push('[0-9]');
      else if (next === 'w') parts.push('[a-zA-Z0-9_]');
      else if (next === 's') parts.push('blank');
      else if (next && !/[a-zA-Z0-9]/u.test(next)) parts.push(quote(quote(next).slice(1, -1)));
      else unsupported('pattern escape');
    } else if (character === '{') {
      let count = '';
      while (++index < chars.length && chars[index] !== '}') count += chars[index];
      if (index === chars.length || !/^\d{1,4}(,\d{0,4})?$/u.test(count)) unsupported('pattern repetition');
      parts.push('{' + count + '}');
    } else if ('*+?'.includes(character)) parts.push(character);
    else if ('^$}|'.includes(character)) unsupported('pattern anchor or alternation');
    else parts.push(quote(quote(character).slice(1, -1)));
  }
  if (depth) unsupported('pattern group');
  return (anchored ? '' : 'character* ') + (parts.length ? '(' + parts.join(' ') + ')' : '') + (end ? '' : ' character*');
}

function stringBody(schema) {
  if (schema.pattern !== undefined && schema.format) unsupported('joint pattern and format for decoding');
  const content = schema.format?.replace('-', '') ?? patternBody(schema.pattern);
  return '"\\"" ' + content + ' "\\""';
}

export function stringMatcher(keyword, value) {
  const parser = compileGrammar(assemble(stringBody({ [keyword]: value })));
  return text => parser.parseTree(quote(text)).ok;
}

// All decimal strings between two equal-width integer spellings. Split at
// their common prefix, retaining whole middle bands as digit classes.
function interval(low, high) {
  if (low === high) return quote(low);
  if (low[0] === high[0]) return quote(low[0]) + ' ' + interval(low.slice(1), high.slice(1));
  const n = low.length - 1;
  const a = Number(low[0]);
  const b = Number(high[0]);
  if (!n || /^0+$/u.test(low.slice(1)) && /^9+$/u.test(high.slice(1))) {
    return '[' + a + '-' + b + '] ' + repeat('digit', n, n);
  }
  const terms = [quote(low[0]) + ' ' + interval(low.slice(1), '9'.repeat(n))];
  if (a + 1 < b) terms.push('[' + (a + 1) + '-' + (b - 1) + '] ' + repeat('digit', n, n));
  terms.push(quote(high[0]) + ' ' + interval('0'.repeat(n), high.slice(1)));
  return union(terms);
}

function naturals(low, high) {
  if (low > high) return [];
  const terms = [];
  const last = String(Number.isFinite(high) ? high : low).length;
  for (let size = String(low).length; size <= last; size++) {
    const begin = size === String(low).length ? String(low) : '1' + '0'.repeat(size - 1);
    const finish = size === last && Number.isFinite(high) ? String(high) : '9'.repeat(size);
    terms.push(interval(begin, finish));
  }
  if (!Number.isFinite(high)) terms.push('[1-9] ' + repeat('digit', last));
  return terms;
}

const nonIntegral = '"." digit* [1-9] digit*';
function numberBody(schema, type) {
  const low = Math.max(schema.minimum ?? -Infinity, schema.exclusiveMinimum ?? -Infinity);
  const high = Math.min(schema.maximum ?? Infinity, schema.exclusiveMaximum ?? Infinity);
  if (low === -Infinity && high === Infinity) return type === 'fraction' ? 'integer ' + nonIntegral : type;
  if ([low, high].some(n => Number.isFinite(n) && Math.abs(n) > Number.MAX_SAFE_INTEGER)) unsupported('numeric bound outside safe range');
  const terms = [];
  function half(sign, min, max, openMin, openMax) {
    if (max < 0 || min > max) return;
    const first = Math.max(sign ? 1 : 0, openMin ? Math.floor(min) + 1 : Math.ceil(min));
    const last = openMax ? Math.ceil(max) - 1 : Math.floor(max);
    if (type !== 'fraction') for (const value of naturals(first, last)) terms.push(sign + value);
    if (type === 'integer') return;
    for (const value of naturals(Math.max(0, Math.ceil(min)), Math.floor(max) - 1)) terms.push(sign + value + ' ' + nonIntegral);
    // Endpoint fractions compare lexicographically after right zero padding.
    for (const unit of new Set([Math.floor(min), Math.floor(max)])) {
      if (!Number.isFinite(unit) || unit < 0 || unit < Math.floor(min) || unit >= max) continue;
      const fraction = bound => {
        const text = String(bound);
        if (text.includes('e')) unsupported('exponential fractional bound');
        return text.split('.')[1] ?? '';
      };
      const left = unit === Math.floor(min) ? fraction(min) : '';
      const right = unit === Math.floor(max) ? fraction(max) : '';
      const width = Math.max(left.length, right.length);
      if (!width) continue;
      const from = BigInt(left.padEnd(width, '0'));
      const until = right ? BigInt(right.padEnd(width, '0')) : 10n ** BigInt(width);
      const prefix = sign + quote(unit + '.');
      for (let size = 1; size <= width; size++) {
        const scale = 10n ** BigInt(width - size);
        const exclude = openMin && unit === Math.floor(min) || type === 'fraction' && from === 0n;
        const a = (from + scale - 1n + (exclude ? 1n : 0n)) / scale;
        const b = (until - (openMax || !right ? 1n : 0n)) / scale;
        if (a <= b) terms.push(prefix + ' ' + interval(String(a).padStart(size, '0'), String(b).padStart(size, '0')) + ' "0"*');
      }
      if (from < until) terms.push(prefix + ' ' + interval(String(from).padStart(width, '0'), String(until - 1n).padStart(width, '0')) + ' digit* [1-9] digit*');
    }
  }
  half('', low, high, low === schema.exclusiveMinimum, high === schema.exclusiveMaximum);
  half('"-" ', -high, -low, high === schema.exclusiveMaximum, low === schema.exclusiveMinimum);
  return terms.length ? union(terms) : impossible;
}

// Numeric branches can overlap. Split at their bounds, checking each
// endpoint separately and counting integer and non-integer coverage.
function exclusiveNumbers(branches, accepts) {
  const bounds = ['minimum', 'exclusiveMinimum', 'maximum', 'exclusiveMaximum'];
  const points = new Set([-Infinity, Infinity]);
  for (const branch of branches) {
    if (!['number', 'integer'].includes(branch.type) || branch.$ref || branch.enum ||
      Object.hasOwn(branch, 'const') || branch.anyOf || branch.oneOf) return null;
    for (const key of bounds) if (Object.hasOwn(branch, key)) points.add(branch[key]);
  }
  const cuts = [...points].sort((a, b) => a - b);
  const terms = [];
  for (let i = 1; i < cuts.length; i++) {
    const low = cuts[i - 1];
    const high = cuts[i];
    if (Number.isFinite(low) && accepts(low)) terms.push(terminal(low));
    const active = branches.filter(item => Math.max(item.minimum ?? -Infinity, item.exclusiveMinimum ?? -Infinity) <= low &&
      Math.min(item.maximum ?? Infinity, item.exclusiveMaximum ?? Infinity) >= high);
    const numbers = active.filter(item => item.type === 'number').length;
    if (active.length === 1 || numbers === 1) {
      const type = active.length === 1 ? active[0].type : 'fraction';
      terms.push(numberBody({ exclusiveMinimum: low, exclusiveMaximum: high }, type));
    }
  }
  return terms.length ? union(terms) : impossible;
}

// Exclude known property names from the additional-property production.
// Each branch either leaves the prefix trie or consumes one more known byte.
function otherKeys(names) {
  if (!names.length) return 'string';
  function suffix(keys) {
    const first = [...new Set(keys.filter(Boolean).map(key => [...key][0]))];
    if (first.length === 0) return 'character+';
    const escaped = first.map(ch => '\\U' + ch.codePointAt(0).toString(16).padStart(8, '0')).join('');
    const choices = ['[^"\\\\\\x00-\\x1F' + escaped + '] character*'];
    for (const ch of first) {
      const rest = keys.filter(key => key.startsWith(ch)).map(key => key.slice(ch.length));
      choices.push(quote(quote(ch).slice(1, -1)) + ' ' + suffix(rest));
    }
    return union(choices) + (keys.includes('') ? '' : '?');
  }
  if (names.some(name => name.length > 128)) unsupported('property name too long for decoding');
  return '"\\"" ' + suffix(names) + ' "\\""';
}

function arrayBody(schema, build) {
  const prefix = schema.prefixItems ?? [];
  const min = schema.minItems ?? 0;
  const max = Math.min(schema.maxItems ?? Infinity, schema.items === false ? prefix.length : Infinity);
  if (min > max) unsupported('empty array interval');
  if (!max) return '"[" space "]"';
  const cells = [];
  for (const rule of prefix.slice(0, max)) {
    if (rule === false) break;
    cells.push(build(rule));
  }
  const limit = cells.length < Math.min(prefix.length, max) ? cells.length : max;
  if (min > limit) unsupported('impossible array prefix');
  let body = '';
  if (cells.length < limit) {
    const tail = build(schema.items ?? true);
    if (!cells.length) cells.push(tail);
    body = repeat('separator ' + tail, Math.max(0, min - cells.length),
      Number.isFinite(limit) ? limit - cells.length : undefined);
  }
  for (let index = cells.length - 1; index >= 0; index--) {
    body = (index ? 'separator ' : '') + cells[index] + ' ' + body;
    if (index >= min) body = '(' + body + ')?';
  }
  return '"[" space ' + body + ' space "]"';
}

function objectBody(schema, build, define) {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required);
  const names = [...new Set([...Object.keys(properties), ...required])];
  const extra = schema.additionalProperties ?? true;
  const members = names.map(name => {
    const rule = Object.hasOwn(properties, name) ? properties[name] : extra;
    if (rule === false) {
      if (required.has(name)) unsupported('forbidden required property ' + name);
      return null;
    }
    return { name, body: terminal(name) + ' colon ' + build(rule) };
  }).filter(Boolean);
  const additional = extra === false ? null : define(otherKeys(names) + ' colon ' + build(extra));
  if (members.length > 128) unsupported('object grammar size limit');
  const states = new Map();
  function state(remaining) {
    const key = quote(remaining.map(item => item.name));
    if (states.has(key)) return states.get(key);
    const name = define();
    states.set(key, name);
    const terms = [];
    for (const [index, member] of remaining.entries()) {
      const rest = members.length <= 8 ? remaining.filter(item => item !== member) : remaining.slice(index + 1);
      const more = rest.some(item => required.has(item.name));
      const tail = rest.length || additional ? ' (separator ' + state(rest) + ')' + (more ? '' : '?') : '';
      terms.push(member.body + tail);
      if (members.length > 8 && required.has(member.name)) break;
    }
    if (additional) terms.push(additional + ' (separator ' + name + ')' +
      (remaining.some(item => required.has(item.name)) ? '' : '?'));
    define(union(terms), name);
    return name;
  }
  if (!members.length && !additional) return '"{" space "}"';
  return '"{" space ' + state(members) + (required.size ? '' : '?') + ' space "}"';
}

// These keywords exclude names or positions declared in their own schema only.
// Moving declarations across a schema boundary would weaken the constraint.
function combine(left, right) {
  for (const [rule, other] of [[left, right], [right, left]]) {
    for (const [rest, declared] of [['additionalProperties', 'properties'], ['items', 'prefixItems']]) {
      if (Object.hasOwn(rule, rest) && rule[rest] !== true && !Object.hasOwn(rule, declared) &&
          Object.hasOwn(other, declared) && Object.keys(other[declared]).length) {
        unsupported('intersecting ' + rest + ' and ' + declared);
      }
    }
  }
  if (Object.keys(left).some(key => Object.hasOwn(right, key) && quote(right[key]) !== quote(left[key]))) {
    unsupported('intersecting constraints');
  }
  return { ...right, ...left };
}

function domains(schema) {
  const declared = schema.type ?? types;
  return typeof declared === 'string' ? [declared] : declared;
}

export function schemaGrammar(schema, resolve, accepts) {
  const rules = new Map();
  const references = new Map();
  function define(body, name = 'schema' + rules.size) {
    if (rules.size > 4096) unsupported('schema grammar size limit');
    rules.set(name, body);
    return name;
  }

  function build(rule) {
    if (rule === false) return impossible;
    if (rule === true) return 'value';
    const key = quote(rule);
    if (references.has(key)) return references.get(key);
    const name = define();
    references.set(key, name);
    define(bodyFor(rule), name);
    return name;
  }

  function disjoint(left, right, depth = 0) {
    if (depth >= 32) return false;
    while (left.$ref) left = resolve(left.$ref);
    while (right.$ref) right = resolve(right.$ref);
    for (const [item, other] of [[left, right], [right, left]]) {
      const candidates = Object.hasOwn(item, 'const') ? [item.const] : item.enum;
      if (candidates) return !candidates.some(value => accepts(item, value) && accepts(other, value));
    }
    const keys = item => domains(item).map(key => key === 'integer' ? 'number' : key);
    const shared = keys(left).filter(key => keys(right).includes(key));
    return shared.every(key => key === 'object' && left.required?.some(name =>
      right.required?.includes(name) && Object.hasOwn(left.properties ?? {}, name) &&
      Object.hasOwn(right.properties ?? {}, name) &&
      disjoint(left.properties[name], right.properties[name], depth + 1)));
  }

  function bodyFor(rule) {
    const entries = Object.keys(rule).filter(key => !['title', 'description', 'examples', 'default', '$comment', '$schema', '$defs'].includes(key));
    const alternatives = rule.oneOf ?? rule.anyOf;
    let values = Object.hasOwn(rule, 'const') ? [rule.const] : rule.enum;
    if (!values && alternatives?.every(item => item === false || Object.hasOwn(item, 'const') || item.enum)) {
      values = alternatives.flatMap(item => item === false ? [] : item.enum ?? [item.const]);
    }
    if (values) {
      const literals = [...new Set(values.filter(value => accepts(rule, value)).map(terminal))];
      if (!literals.length) return build(false);
      return union(literals);
    }
    if (rule.$ref) {
      const target = resolve(rule.$ref);
      if (entries.length === 1) return build(target);
      const { $ref, ...siblings } = rule;
      if (target === false) return impossible;
      return build(combine(siblings, target));
    }
    if (alternatives) {
      const { anyOf, oneOf, ...siblings } = rule;
      if (anyOf && oneOf) unsupported('joint anyOf and oneOf');
      const branches = alternatives.filter(item => item !== false).map(item => {
        if (entries.length === 1) return item;
        return combine(siblings, item);
      });
      if (oneOf) {
        const numeric = exclusiveNumbers(branches, value => accepts(rule, value));
        if (numeric) return numeric;
        for (const [index, item] of branches.entries()) {
          if (branches.slice(0, index).some(other => !disjoint(item, other))) {
            unsupported('overlapping oneOf domains for decoding');
          }
        }
      }
      if (!branches.length) return impossible;
      return union(branches.map(build));
    }
    if (!entries.length) return 'value';
    return union(domains(rule).map(type => {
      if (type === 'number' || type === 'integer') return numberBody(rule, type);
      if (type === 'string' && (rule.pattern !== undefined || rule.format)) return stringBody(rule);
      if (type === 'array' && (rule.prefixItems || rule.items !== undefined || rule.minItems || rule.maxItems !== undefined)) return arrayBody(rule, build);
      if (type === 'object' && (rule.properties || rule.required || rule.additionalProperties !== undefined)) return objectBody(rule, build, define);
      return type;
    }));
  }

  const root = build(schema);
  const grammar = assemble('start', ['start ::= space ' + root + ' space',
    ...Array.from(rules, ([name, body]) => name + ' ::= ' + body)]);
  // A closed macro spells the provider document, one terminal per JSON
  // token. It survives Links interchange and stays out of decoder output.
  const items = quote(schema).match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^{}\[\],:"]+/gu)
    .map(value => ({ kind: 'literal', value }));
  const expression = items.length === 1 ? items[0] : { kind: 'seq', items };
  return new Grammar('root', grammar.rules, 'gbnf', { macros: [{ name: 'provider', parameters: [], expression }] });
}

// Charge intermediate work as well as alternatives. Even a grammar with
// one result can double the length of its only word at every reference.
export function finiteLanguage(grammar, expression) {
  let remaining = 8 * 1024 * 1024;
  function charge(bytes) {
    remaining -= bytes;
    if (remaining < 0) unsupported('large sample language');
  }
  function product(left, right) {
    if (left.length * right.length > 4096) unsupported('large sample language');
    return left.flatMap(a => right.map(b => {
      charge(Buffer.byteLength(a) + Buffer.byteLength(b));
      return a + b;
    }));
  }
  function expand(part, depth) {
    charge(1);
    if (depth > 128) unsupported('deep sample grammar');
    if (part.kind === 'literal') {
      charge(Buffer.byteLength(part.value));
      return [part.value];
    }
    if (part.kind === 'empty') return [''];
    if (part.kind === 'ref') {
      const target = grammar.rule(part.name);
      if (target) return expand(target.expression, depth + 1);
    }
    if (part.kind === 'charRange' || part.kind === 'charClass' && !part.negated && part.items) {
      const values = [];
      for (const item of part.items ?? [part]) {
        const first = (item.value ?? item.start).codePointAt(0);
        const last = (item.value ?? item.end).codePointAt(0);
        for (let code = first; code <= last; code++) {
          if (code >= 0xd800 && code <= 0xdfff) continue;
          values.push(String.fromCodePoint(code));
          if (values.length > 4096) unsupported('large sample language');
        }
      }
      return values;
    }
    if (part.kind === 'repeat' && Number.isSafeInteger(part.max) && part.max <= 4096) {
      const unit = expand(part.item, depth + 1);
      let words = [''];
      const values = part.min ? [] : [''];
      for (let count = 1; count <= part.max; count++) {
        words = product(words, unit);
        if (count >= part.min) values.push(...words);
        if (values.length > 4096) unsupported('large sample language');
      }
      return values;
    }
    if (['choice', 'seq', 'optional'].includes(part.kind)) {
      if (part.kind === 'seq' && part.items.every(item => item.kind === 'literal')) {
        for (const item of part.items) charge(Buffer.byteLength(item.value));
        return [part.items.map(item => item.value).join('')];
      }
      let values = part.kind === 'seq' ? [''] : [];
      for (const item of part.items ?? [part.item]) {
        const next = expand(item, depth + 1);
        if (part.kind === 'seq') values = product(values, next);
        else values.push(...next);
        if (values.length > 4096) unsupported('large sample language');
      }
      if (part.kind === 'optional') values.push('');
      if (values.length > 4096) unsupported('large sample language');
      return values;
    }
    unsupported('grammar has no finite JSON sample interpretation');
  }
  return expand(expression, 0);
}
