import { readFileSync } from 'node:fs';
import { readStructuredDataLino } from './structured-data-links.js';

let definitions;

function pestDefinitions() {
  return definitions ??= readStructuredDataLino(readFileSync(new URL('./data/pest-built-ins.lino', import.meta.url), 'utf8'));
}

export function pestBuiltinName(name) {
  if (name === 'ANY' || name === 'SOI' || name === 'EOI') return true;
  const { ranges, literals } = pestDefinitions();
  return Object.hasOwn(ranges, name) || Object.hasOwn(literals, name);
}

export function pestStackConstruct(name) {
  const { unsupported } = pestDefinitions();
  return Object.hasOwn(unsupported, name) ? unsupported[name] : null;
}

export function pestTriviaRuleNames() {
  return pestDefinitions().trivia;
}

export function pestBuiltinExpression(name) {
  if (name === 'ANY') return { kind: 'any' };
  if (name === 'SOI') return { kind: 'pestInputStart' };
  if (name === 'EOI') return { kind: 'not', item: { kind: 'any' } };
  const { ranges, literals } = pestDefinitions();
  if (Object.hasOwn(literals, name)) {
    return { kind: 'choice', ordered: true, items: literals[name].map(value => ({ kind: 'literal', value })) };
  }
  if (!Object.hasOwn(ranges, name)) return null;
  const bounds = ranges[name] === '' ? [] : ranges[name].split(' ');
  const items = [];
  for (let index = 0; index < bounds.length; index += 2) {
    items.push({ kind: 'range', start: String.fromCodePoint(parseInt(bounds[index], 16)),
      end: String.fromCodePoint(parseInt(bounds[index + 1], 16) - 1) });
  }
  return { kind: 'charClass', negated: false, items };
}
