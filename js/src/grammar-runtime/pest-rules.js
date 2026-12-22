import { pestBuiltinExpression, pestTriviaRuleNames } from '../pest-built-ins.js';

const reference = name => ({ kind: 'ref', name });
const sequence = items => ({ kind: 'seq', items });
const repeat = (item, min, max = null) => ({ kind: 'repeat', item, min, max });
const optional = item => ({ kind: 'optional', item });

function withSeparator(item, min, max, separator) {
  if (max === 0) return { kind: 'empty' };
  if (max === 1) return min === 0 ? optional(item) : item;
  const tail = repeat(sequence([separator, item]), Math.max(0, min - 1), max === null ? null : max - 1);
  const list = sequence([item, tail]);
  return min === 0 ? optional(list) : list;
}

/** Lowers Pest rule bodies for execution, leaving the interchange grammar intact. */
export function lowerPestRules(rules, externalTokens, mapChildren) {
  const [whitespace, comment] = pestTriviaRuleNames().map(name => rules.has(name) ? name : null);
  const lowered = new Map();
  const specializations = new Map();
  const builtins = new Map();
  let nextHelper = 0;
  const helperName = () => {
    let name;
    do { name = `#pest ${nextHelper++}`; } while (rules.has(name) || externalTokens.has(name));
    return name;
  };
  const whitespaceRun = whitespace && repeat(reference(whitespace), 0);
  let separator = whitespaceRun;
  let separatorRule = null;
  if (comment) {
    const commentUnit = whitespaceRun ? sequence([reference(comment), whitespaceRun]) : reference(comment);
    const commentRun = repeat(commentUnit, 0);
    separator = whitespaceRun ? sequence([whitespaceRun, commentRun]) : commentRun;
  }
  if (separator) {
    separatorRule = helperName();
    lowered.set(separatorRule, { name: separatorRule, kind: 'silent', expression: separator });
  }

  const hasOwnAtomicity = rule => rule.kind === 'atomic' || rule.kind === 'token'
    || rule.expression.kind === 'nonAtomicRule' || rule.name === whitespace || rule.name === comment;
  const lower = (expression, atomic) => {
    if (expression.kind === 'ref') {
      const target = rules.get(expression.name);
      if (target) {
        if (!separatorRule || !atomic || hasOwnAtomicity(target)) return expression;
        let name = specializations.get(target.name);
        if (name === undefined) {
          name = helperName();
          specializations.set(target.name, name);
        }
        return { ...expression, name };
      }
      if (!externalTokens.has(expression.name) && !builtins.has(expression.name)) {
        const body = pestBuiltinExpression(expression.name);
        if (body) builtins.set(expression.name, { name: expression.name,
          kind: expression.name === 'EOI' ? 'normal' : 'silent', expression: body });
      }
      return expression;
    }
    const body = mapChildren(expression, child => lower(child, atomic));
    if (atomic || !separatorRule) return body;
    const gap = reference(separatorRule);
    switch (body.kind) {
      case 'seq': return sequence(body.items.flatMap((item, index) => index === 0 ? [item] : [gap, item]));
      case 'repeat0': return withSeparator(body.item, 0, null, gap);
      case 'repeat1': return withSeparator(body.item, 1, null, gap);
      case 'repeat': return withSeparator(body.item, body.min, body.max, gap);
      default: return body;
    }
  };

  for (const [name, rule] of rules) {
    const nonAtomic = rule.expression.kind === 'nonAtomicRule';
    const expression = nonAtomic ? rule.expression.item : rule.expression;
    const atomic = name === whitespace || name === comment || (!nonAtomic && hasOwnAtomicity(rule));
    lowered.set(name, { ...rule, expression: lower(expression, atomic) });
  }
  // More atomic calls can be discovered while lowering a variant, including cycles.
  for (const [originalName, name] of specializations) {
    const rule = rules.get(originalName);
    lowered.set(name, { ...rule, name, pestNodeKind: originalName, expression: lower(rule.expression, true) });
  }
  for (const [name, rule] of builtins) lowered.set(name, rule);
  return lowered;
}
