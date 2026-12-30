import { readFileSync } from 'node:fs';
import { DecoratorSet } from './decorators.js';
import { renderGrammarLinks } from './grammar-links.js';
import { parseRecoveryTree } from './json-recovery.js';
import { finiteLanguage, schemaGrammar, stringMatcher, unsupported } from './json-schema-grammar.js';
import { LinkNetwork } from './network.js';
import { ByteRange, LinkFlags, Point, SourceSpan } from './primitives.js';

const quote = JSON.stringify;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pointer = (path, key) => path + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1');
const types = ['null', 'boolean', 'number', 'integer', 'string', 'array', 'object'];
const formats = ['date', 'date-time', 'uuid', 'email'];
const list = value => Array.isArray(value) ? value : [value];
let decorators;

function equal(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) ? !Array.isArray(right) : !object(left) || !object(right)) return false;
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key =>
    Object.hasOwn(right, key) && equal(left[key], right[key]));
}

export function prepareJsonSchema(schema) {
  decorators ??= DecoratorSet.fromLino(readFileSync(new URL('./data/json-schema-decorators.lino', import.meta.url), 'utf8'));
  const matchers = new Map();
  const schemas = new Map();
  const references = [];
  let budget = 100000;
  function inspect(rule, path, depth) {
    if (depth > 64 || --budget < 0) unsupported('schema traversal limit');
    schemas.set('#' + path, rule);
    if (typeof rule === 'boolean') return;
    if (!object(rule)) unsupported('expected schema at #' + path);
    for (const [keyword, value] of Object.entries(rule)) {
      const at = pointer(path, keyword);
      const invalid = () => unsupported('#' + at + ' ' + keyword);
      switch (decorators.decorate('transformation', { keyword }).shape) {
        case 'map':
          if (!object(value)) invalid();
          for (const [key, child] of Object.entries(value)) inspect(child, pointer(at, key), depth + 1);
          break;
        case 'schemas':
          if (!Array.isArray(value) || !value.length) invalid();
          value.forEach((child, index) => inspect(child, pointer(at, index), depth + 1));
          break;
        case 'schema': inspect(value, at, depth + 1); break;
        case 'types':
          if (!list(value).length || !list(value).every(type => types.includes(type)) || new Set(list(value)).size !== list(value).length) invalid();
          break;
        case 'names':
          if (!Array.isArray(value) || !value.every(name => typeof name === 'string') || new Set(value).size !== value.length) invalid();
          break;
        case 'list': if (!Array.isArray(value) || !value.length) invalid(); break;
        case 'count': if (!Number.isSafeInteger(value) || value < 0) invalid(); break;
        case 'number': if (!Number.isFinite(value)) invalid(); break;
        case 'pattern':
        case 'format':
          if (typeof value !== 'string' || (keyword === 'format' && !formats.includes(value))) invalid();
          matchers.set(keyword + value, stringMatcher(keyword, value));
          break;
        case 'reference':
          if (typeof value !== 'string') invalid();
          references.push(value);
          break;
        case 'dialect': if (value !== 'https://json-schema.org/draft/2020-12/schema') invalid(); break;
        case 'constant':
        case 'annotation': break;
        default: invalid();
      }
    }
  }
  inspect(schema, '', 0);
  function resolve(ref) {
    const key = decodeURIComponent(ref);
    if (!schemas.has(key)) unsupported('unresolved $ref ' + ref);
    return schemas.get(key);
  }
  // A recursive reference must consume an instance property or array item.
  const visited = new Set();
  function guard(rule, active) {
    if (!object(rule) || visited.has(rule)) return;
    if (active.has(rule) || active.size >= 64) unsupported('unguarded or deep $ref');
    active.add(rule);
    if (rule.$ref) guard(resolve(rule.$ref), active);
    for (const key of ['anyOf', 'oneOf']) for (const child of rule[key] ?? []) guard(child, active);
    active.delete(rule);
    visited.add(rule);
  }
  references.forEach(resolve);
  for (const rule of schemas.values()) guard(rule, new Set());

  function check(rule, value, path, report, depth = 0) {
    if (--budget < 0 || depth > 192) unsupported('validation work limit');
    if (value === undefined || rule === true) return true;
    let valid = true;
    function fail(keyword, expected, at = path, field = 'value') {
      valid = false;
      report?.(keyword, expected, at, field, path);
    }
    if (rule === false) {
      fail('false', []);
      return false;
    }
    function child(test, item, at) {
      if (!check(test, item, at, report, depth + 1)) valid = false;
    }
    if (rule.$ref) child(resolve(rule.$ref), value, path);
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (rule.type && !list(rule.type).some(type => type === actual || type === 'integer' && Number.isInteger(value))) {
      fail('type', list(rule.type));
    }
    if (Object.hasOwn(rule, 'const') && !equal(value, rule.const)) fail('const', [quote(rule.const)]);
    if (rule.enum && !rule.enum.some(item => equal(value, item))) fail('enum', rule.enum.map(item => quote(item)));
    for (const keyword of ['anyOf', 'oneOf']) {
      if (!rule[keyword]) continue;
      const count = rule[keyword].filter(item => check(item, value, path, null, depth + 1)).length;
      if (!count || keyword === 'oneOf' && count !== 1) {
        fail(keyword, rule[keyword].flatMap(item => item.enum?.map(v => quote(v)) ??
          (Object.hasOwn(item, 'const') ? [quote(item.const)] : list(item.type ?? 'value'))));
      }
    }
    if (actual === 'object') {
      const properties = rule.properties ?? {};
      for (const key of rule.required ?? []) {
        if (!Object.hasOwn(value, key)) fail('required', [quote(key)], pointer(path, key), 'close');
      }
      for (const [key, item] of Object.entries(value)) {
        const at = pointer(path, key);
        if (Object.hasOwn(properties, key)) child(properties[key], item, at);
        else if (rule.additionalProperties === false) fail('additionalProperties', [...Object.keys(properties).map(k => quote(k)), '}'], at, 'key');
        else if (rule.additionalProperties !== undefined) child(rule.additionalProperties, item, at);
      }
    } else if (actual === 'array') {
      if (value.length < rule.minItems) fail('minItems', ['value'], path, 'close');
      if (value.length > rule.maxItems) fail('maxItems', [']'], pointer(path, rule.maxItems));
      value.forEach((item, index) => {
        const test = rule.prefixItems?.[index] ?? rule.items;
        if (test === false) fail(index < (rule.prefixItems?.length ?? 0) ? 'prefixItems' : 'items', [']'], pointer(path, index));
        else if (test !== undefined) child(test, item, pointer(path, index));
      });
    } else if (actual === 'number') {
      for (const [keyword, violated] of [['minimum', value < rule.minimum], ['maximum', value > rule.maximum],
        ['exclusiveMinimum', value <= rule.exclusiveMinimum], ['exclusiveMaximum', value >= rule.exclusiveMaximum]]) {
        if (violated) fail(keyword, [String(rule[keyword])]);
      }
    } else if (actual === 'string') {
      for (const keyword of ['pattern', 'format']) {
        if (rule[keyword] !== undefined && !matchers.get(keyword + rule[keyword])(value)) fail(keyword, [rule[keyword]]);
      }
    }
    return valid;
  }
  return { resolve, check };
}

/** Lower a provider schema into ordinary, reusable native grammar rules. */
export function importJsonSchema(schema) {
  const { resolve, check } = prepareJsonSchema(schema);
  return schemaGrammar(schema, resolve, (rule, value) => check(rule, value, '', null));
}

/** Reverse a checked schema grammar or a finite language of JSON samples. */
export function emitJsonSchema(grammar) {
  const macro = grammar.declarations.macros?.find(item => item.name === 'provider');
  if (macro) {
    const [source] = finiteLanguage(grammar, macro.expression);
    const schema = JSON.parse(source);
    if (renderGrammarLinks(importJsonSchema(schema)) !== renderGrammarLinks(grammar)) unsupported('modified schema grammar');
    return schema;
  }
  if (!grammar.startRule()) unsupported('missing start rule');
  const values = [];
  for (const source of finiteLanguage(grammar, grammar.startRule().expression)) {
    const value = JSON.parse(source);
    if (!values.some(item => equal(item, value))) values.push(value);
  }
  return values.length === 1 ? { const: values[0] } : { enum: values };
}

const label = node => node.kind?.replace(/^validation_/u, '');
const values = new Set(['invalid_value', 'string', 'object', 'array', 'number', 'true', 'false', 'null']);

/** Build the lossless link tree and interpret completed values in one pass.
 * Missing and erroneous leaves retain the exact original byte coordinates. */
export function validateJson(text, schema) {
  if (typeof text !== 'string' || !text.isWellFormed()) throw new TypeError('expected Unicode JSON text');
  const { check } = prepareJsonSchema(schema);
  const bytes = Buffer.from(text);
  const network = new LinkNetwork();
  const errors = [];
  const locations = new Map();
  const keys = new Map();
  const ends = new Map();
  const parsed = parseRecoveryTree(bytes, 'validation_document');
  const source = node => bytes.toString('utf8', node.start, node.end);
  let row = 0;
  let line = 0;
  let cursor = 0;
  function point(offset) {
    while (cursor < offset) if (bytes[cursor++] === 10) { row++; line = cursor; }
    return new Point(row, offset - line);
  }
  function issue(location, keyword, expected, path) {
    errors.push({ keyword, pointer: path, expected, span: location.span, link: location.link });
  }
  function visit(node, path, region = '') {
    const { start, end, type } = node;
    const kind = label(node);
    const begin = point(start);
    const children = [];
    let value;
    let key;
    if (kind === 'object') value = Object.create(null);
    if (kind === 'array') value = [];
    for (const child of node.children ?? []) {
      let at = path;
      if (kind === 'member' && key !== undefined) at = pointer(path, key);
      if (kind === 'array' && values.has(label(child))) at = pointer(path, value.length);
      const childRegion = kind === 'trailing_comma' ? (region === 'array' ? ']' : '}') : kind;
      const result = visit(child, at, childRegion);
      children.push(result.link);
      if (kind === 'object' && label(child) === 'member' && result.key !== undefined) value[result.key] = result.value;
      if (values.has(label(child))) {
        if (kind === 'array') value.push(result.value);
        else if (kind === 'member' && key === undefined) {
          key = result.value;
          keys.set(pointer(path, key), result);
        } else if (kind === 'member' || kind === 'document') value = result.value;
      }
      if ((kind === 'object' || kind === 'array') && child.end === end) ends.set(path, result);
    }
    const span = { start, end };
    const range = new SourceSpan(new ByteRange(start, end), begin, point(end));
    const flags = new LinkFlags({ isError: type === 'error', isMissing: type === 'missing',
      hasError: type === 'error' || type === 'missing' });
    if (type === 'token' || type === 'error') children.push(network.insertSourceToken('JSON', source(node), range, flags));
    const link = network.insertSyntaxNode('JSON', kind ?? type, children, { span: range, flags });
    const location = { link, span };
    if (type === 'missing') issue(location, 'syntax', [kind], path);
    if (type === 'error') {
      let expected = ['value'];
      if (region === 'trailing_region') expected = ['end of input'];
      if (region === '}' || region === ']') expected = [region];
      if (region === 'malformed_escape') expected = ['\\"', '\\\\', '\\/', '\\b', '\\f', '\\n', '\\r', '\\t', '\\u'];
      if (region === 'unescaped_control') expected = ['escaped character'];
      issue(location, 'syntax', expected, path);
    }
    if (values.has(kind)) {
      locations.set(path, location);
      if (kind !== 'array' && kind !== 'object' && kind !== 'invalid_value') {
        try {
          value = JSON.parse(source(node));
          if (typeof value === 'number' && !Number.isFinite(value) || typeof value === 'string' && !value.isWellFormed()) {
            issue(location, 'syntax', ['interoperable JSON value'], path);
            value = undefined;
          }
        } catch {
          // The recovery leaves carry the exact escape or truncation error.
          value = undefined;
        }
      }
    }
    return { ...location, key, value };
  }
  const offset = parsed.rejection?.offset ?? 0;
  const document = visit(parsed.ok ? parsed.tree : { type: 'node', kind: 'document', start: 0, end: bytes.length,
    children: [{ type: 'token', start: 0, end: offset }, { type: 'error', start: offset, end: bytes.length }] }, '');
  check(schema, document.value, '', (keyword, expected, path, field, parent) => {
    const at = field === 'key' ? keys.get(path) : field === 'close' ? ends.get(parent) : locations.get(path);
    issue(at ?? locations.get(parent) ?? document, keyword, expected, path);
  });
  errors.sort((a, b) => a.span.start - b.span.start);
  return { valid: errors.length === 0, network, root: document.link, errors };
}
