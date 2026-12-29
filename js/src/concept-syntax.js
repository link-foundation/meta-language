import { parseLinoStatements } from './lino-serialization.js';

const LIMIT = 100_000;
const BYTE_LIMIT = 128 * 1024 * 1024;
const fail = message => { throw new TypeError('concept syntax: ' + message); };

// Named links declare concepts once. Their anonymous rows use references
// (including language names) so a repeated field never redefines a link.
function declarations(source) {
  if (Buffer.byteLength(source) > BYTE_LIMIT) fail('graph resource limit exceeded');
  const entries = new Map();
  let references = 0;
  for (const { id, values } of parseLinoStatements(source)) {
    if (!id || entries.has(id) || !values.length) fail('invalid or duplicate declaration ' + id);
    const rows = values.map(row => {
      references += row.values.length;
      if (references > LIMIT) fail('graph resource limit exceeded');
      if (row.id !== null || row.values.length < 2 ||
          row.values.some(value => !value.id || value.values.length)) fail('invalid row at ' + id);
      return row.values.map(value => value.id);
    });
    entries.set(id, rows);
  }
  return entries;
}

function materialize(name, rows, sequence, languages, resolved, budget) {
  const literal = rows[0][0] === 'literal';
  const spellings = new Map();
  if (sequence || literal) {
    if (rows.length !== 1 || (literal && rows[0].length !== 2)) fail('invalid expression at ' + name);
  } else {
    for (const row of rows) {
      if (row.length !== 2 || spellings.has(row[0])) fail('invalid spelling at ' + name);
      spellings.set(row[0], row[1]);
    }
    if (spellings.size !== languages.length) fail('incomplete mapping at ' + name);
  }
  const mappings = [];
  for (const group of languages) {
    const parts = sequence
      ? sequence.slice(1).map(target => resolved.get(target)[mappings.length][1])
      : [literal ? rows[0][1] : spellings.get(group[0])];
    if (!parts[0]) fail('missing spelling at ' + name + ' -> ' + group[0]);
    for (const part of parts) budget.remaining -= Buffer.byteLength(part) * group.length;
    for (const alias of group) budget.remaining -= Buffer.byteLength(alias);
    if (budget.remaining < 0) fail('graph resource limit exceeded');
    const text = parts.join('');
    for (const alias of group) mappings.push(Object.freeze([alias, text]));
  }
  return Object.freeze(mappings);
}

/**
 * Resolve a complete Links Notation syntax graph. Each concept maps to ordered
 * [language, text] pairs, including the aliases of each canonical language.
 */
export function resolveConceptSyntax(source) {
  const entries = declarations(source);
  const languages = entries.get('languages');
  entries.delete('languages');
  if (!languages || !entries.size) fail('missing languages or concepts');
  const aliases = languages.flat();
  if (new Set(aliases).size !== aliases.length ||
      languages.some(([name]) => name === 'literal' || name === 'sequence')) fail('ambiguous language');
  if (entries.size * aliases.length > LIMIT) fail('graph resource limit exceeded');

  // Traverse the graph once for all languages. A suspended frame retains its
  // child position, including when several occurrences share the same target.
  const resolved = new Map();
  const active = new Set();
  const budget = { remaining: BYTE_LIMIT };
  for (const root of entries.keys()) {
    if (resolved.has(root)) continue;
    const stack = [{ name: root, index: 0 }];
    while (stack.length) {
      const frame = stack.at(-1);
      const { name, index } = frame;
      const rows = entries.get(name);
      const sequence = rows[0][0] === 'sequence' ? rows[0] : null;
      if (sequence && index + 1 < sequence.length) {
        active.add(name);
        const target = sequence[index + 1];
        if (!entries.has(target) || active.has(target)) {
          const path = stack.map(item => item.name + '[' + item.index + ']').concat(target);
          fail((active.has(target) ? 'cycle' : 'unknown reference') + ' at ' + path.join(' -> '));
        }
        if (!resolved.has(target)) {
          stack.push({ name: target, index: 0 });
          continue;
        }
        frame.index++;
        continue;
      }

      resolved.set(name, materialize(name, rows, sequence, languages, resolved, budget));
      active.delete(name);
      stack.pop();
    }
  }
  return new Map(Array.from(entries.keys(), name => [name, resolved.get(name)]));
}
