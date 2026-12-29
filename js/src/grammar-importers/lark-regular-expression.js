import { GrammarBuilder, choice, sequence } from '../grammar.js';
import { CharStream, errorAt, readEscape } from './lark-lexer.js';

const REGULAR_EXPRESSION_SOURCE = 'Lark regular expression ';
const MAXIMUM_GROUP_DEPTH = 64;
const MAXIMUM_REPEAT_COUNT = 1_000_000;
const WHITESPACE = [
  ['\t', '\r'], ['\u001c', ' '], ['\u0085'], ['\u00a0'], ['\u1680'],
  ['\u2000', '\u200a'], ['\u2028', '\u2029'], ['\u202f'], ['\u205f'], ['\u3000'],
].map(([start, end]) => (end === undefined ? characterItem(start) : rangeItem(start, end)));
const DIGIT = [{ kind: 'category', value: 'Nd' }];
const WORD = [
  { kind: 'category', value: 'L' }, { kind: 'category', value: 'N' }, characterItem('_'),
];
const SPECIAL_CASES = ['Iiİı', 'KkK', 'Ssſ', 'ßẞ'];
const SIMPLE_ESCAPES = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

export function lowerLarkRegularExpression(value, flags, offset) {
  const pattern = new LarkRegularExpression(value, flags, offset);
  const parsed = pattern.read();
  if (parsed.expression.kind === 'charClass' && value.startsWith('[') && flags === ''
    && parsed.expression.items.every((item) => item.kind === 'char' || item.kind === 'range')
    && pattern.bareClass) return parsed.expression;
  // Token context keeps trivia outside the regex and commits its greedy width.
  // The inner capture holds source spelling without adding a field to the CST.
  return {
    kind: 'token',
    item: GrammarBuilder.capture(REGULAR_EXPRESSION_SOURCE + '/' + value + '/' + flags, parsed.expression),
  };
}

export function larkRegularExpressionSource(expression) {
  if (expression.kind !== 'token' || expression.item.kind !== 'capture') return null;
  const label = expression.item.label;
  return label?.startsWith(REGULAR_EXPRESSION_SOURCE)
    ? label.slice(REGULAR_EXPRESSION_SOURCE.length)
    : null;
}

class LarkRegularExpression {
  constructor(value, flags, offset) {
    this.stream = new CharStream(value);
    this.offset = offset;
    this.flags = new Set();
    const flagsOffset = offset + this.stream.bytes.at(-1) + 2;
    for (const [index, flag] of [...flags].entries()) {
      if (!'isux'.includes(flag)) throw errorAt(flagsOffset + index, 'unsupported regex flag ' + flag);
      if (this.flags.has(flag)) throw errorAt(flagsOffset + index, 'duplicate regex flag ' + flag);
      this.flags.add(flag);
    }
    this.bareClass = false;
  }

  read() {
    const parsed = this.alternatives(0);
    if (!this.stream.isEnd()) throw this.error('unexpected regex group terminator');
    if (parsed.nullable) throw errorAt(this.offset, 'regex terminal must consume input');
    return parsed;
  }

  get position() {
    return this.offset + 1 + this.stream.offset;
  }

  error(message) {
    return errorAt(this.position, message);
  }

  consume(character) {
    if (this.stream.peekChar() !== character) return false;
    this.stream.advanceChar();
    return true;
  }

  skipVerboseText() {
    if (!this.flags.has('x')) return;
    for (;;) {
      while (isVerboseSpace(this.stream.peekChar())) this.stream.advanceChar();
      if (!this.consume('#')) return;
      while (!this.stream.isEnd() && this.stream.peekChar() !== '\n') this.stream.advanceChar();
    }
  }

  alternatives(depth) {
    const branches = [this.concatenation(depth)];
    while (this.stream.peekChar() === '|') {
      const position = this.position;
      this.stream.advanceChar();
      const branch = this.concatenation(depth);
      if (branches[0].width === null || branches[0].width !== branch.width) {
        throw errorAt(position, 'unsupported regex alternatives with different widths');
      }
      branches.push(branch);
    }
    if (branches.length === 1) return branches[0];
    return part(choice(branches.map(({ expression }) => expression)), branches[0].width,
      branches.some(({ nullable }) => nullable));
  }

  concatenation(depth) {
    const items = [];
    let width = 0;
    let nullable = true;
    for (;;) {
      this.skipVerboseText();
      const next = this.stream.peekChar();
      if (next === undefined || next === '|' || next === ')') break;
      const start = this.position;
      const item = this.quantified(depth);
      if (item.width === null && width === null) {
        throw errorAt(start, 'unsupported regex sequence with multiple variable-width terms');
      }
      width = item.width === null || width === null ? null : width + item.width;
      if (width !== null && width > MAXIMUM_REPEAT_COUNT) {
        throw errorAt(start, 'regex sequence is too wide');
      }
      nullable &&= item.nullable;
      items.push(item.expression);
    }
    return part(sequence(items), width, nullable);
  }

  quantified(depth) {
    const atom = this.atom(depth);
    this.skipVerboseText();
    const position = this.position;
    let bounds;
    if (this.consume('*')) bounds = [0, null];
    else if (this.consume('+')) bounds = [1, null];
    else if (this.consume('?')) bounds = [0, 1];
    else if (this.consume('{')) bounds = this.repeatBounds(position);
    else return atom;
    const [minimum, maximum] = bounds;
    this.skipVerboseText();
    if (['?', '+', '*', '{'].includes(this.stream.peekChar())) {
      throw this.error('unsupported regex quantifier modifier');
    }
    if (atom.width === null || atom.nullable) {
      throw errorAt(position, 'unsupported regex repetition of a variable-width or empty term');
    }
    const width = minimum === maximum ? atom.width * minimum : null;
    if (width !== null && width > MAXIMUM_REPEAT_COUNT) throw errorAt(position, 'regex repetition is too large');
    return part(GrammarBuilder.repeat(atom.expression, minimum, maximum), width, minimum === 0);
  }

  repeatBounds(position) {
    const minimum = this.repeatCount();
    const maximum = this.consume(',') ? this.repeatCount() : minimum;
    if (!this.consume('}') || (minimum === null && maximum === null)) {
      throw errorAt(position, 'invalid regex repetition bounds');
    }
    if (maximum !== null && maximum < (minimum ?? 0)) {
      throw errorAt(position, 'regex repetition maximum is below its minimum');
    }
    return [minimum ?? 0, maximum];
  }

  repeatCount() {
    const position = this.position;
    let count = null;
    while (/^[0-9]$/.test(this.stream.peekChar() ?? '')) {
      count = (count ?? 0) * 10 + Number(this.stream.advanceChar());
      if (count > MAXIMUM_REPEAT_COUNT) throw errorAt(position, 'regex repetition is too large');
    }
    return count;
  }

  atom(depth) {
    const position = this.position;
    const character = this.stream.advanceChar();
    switch (character) {
      case '(': return this.group(depth, position);
      case '[': {
        const result = this.characterClass(position);
        this.bareClass = position === this.offset + 1 && this.stream.isEnd();
        return part(result, 1);
      }
      case '\\': {
        const item = this.escape(false, position);
        return part(item.kind === 'char' ? this.literal(item.value, position) : item.expression, 1);
      }
      case '.': return part(this.flags.has('s') ? GrammarBuilder.any()
        : GrammarBuilder.charClass([characterItem('\n')], true), 1);
      case '^': case '$': throw errorAt(position, 'unsupported regex anchor');
      case '*': case '+': case '?': case '{': case '}': case ']':
        throw errorAt(position, 'unexpected regex metacharacter');
      default: return part(this.literal(character, position), 1);
    }
  }

  group(depth, position) {
    if (depth === MAXIMUM_GROUP_DEPTH) throw errorAt(position, 'regex groups are nested too deeply');
    const alreadyInsensitive = this.flags.has('i');
    if (this.consume('?') && !this.consume(':')) {
      if (!this.consume('i') || !this.consume(':')) throw errorAt(position, 'unsupported regex group');
      this.flags.add('i');
    }
    const result = this.alternatives(depth + 1);
    if (!this.consume(')')) throw errorAt(position, 'unterminated regex group');
    if (!alreadyInsensitive) this.flags.delete('i');
    return result;
  }

  characterClass(position) {
    const negated = this.consume('^');
    const items = [];
    let complement = null;
    if (this.consume(']')) items.push(characterItem(']'));
    for (;;) {
      const itemPosition = this.position;
      if (this.consume(']')) break;
      if (this.stream.isEnd()) throw errorAt(position, 'unterminated regex character class');
      const item = this.classItem(itemPosition);
      if (this.stream.peekChar() === '-' && this.stream.peekChar(1) !== ']') {
        this.stream.advanceChar();
        const end = this.classItem(this.position);
        if (item.kind !== 'char' || end.kind !== 'char') {
          throw errorAt(itemPosition, 'regex class range endpoints must be characters');
        }
        if (item.value.codePointAt(0) > end.value.codePointAt(0)) {
          throw errorAt(position, 'character class range start exceeds end');
        }
        items.push(...this.caseVariants(rangeItem(item.value, end.value), itemPosition));
      } else if (item.kind === 'char') {
        items.push(...this.caseVariants(item, itemPosition));
      } else if (item.expression.negated) {
        if (complement !== null) throw errorAt(itemPosition, 'unsupported union with a negated regex shorthand');
        complement = item.expression.items;
      } else {
        items.push(...item.expression.items);
      }
    }
    if (complement === null) return GrammarBuilder.charClass(items, negated);
    if (items.length !== 0) throw errorAt(position, 'unsupported union with a negated regex shorthand');
    return GrammarBuilder.charClass(complement, !negated);
  }

  classItem(position) {
    const character = this.stream.advanceChar();
    if (character === undefined) throw errorAt(position, 'unterminated regex character class');
    return character === '\\' ? this.escape(true, position) : characterItem(character);
  }

  escape(inClass, position) {
    const character = this.stream.peekChar();
    if (character === undefined) throw errorAt(position, 'unterminated regex escape');
    switch (character.toLowerCase()) {
      case 'd': case 's': case 'w': {
        this.stream.advanceChar();
        const items = { d: DIGIT, s: WHITESPACE, w: WORD }[character.toLowerCase()];
        return { kind: 'class', expression: GrammarBuilder.charClass(items, character !== character.toLowerCase()) };
      }
      default:
    }
    if ('xuU'.includes(character)) return characterItem(readEscape(
      this.stream, position, 'unterminated regex escape', this.offset + 1,
    ));
    this.stream.advanceChar();
    if (Object.hasOwn(SIMPLE_ESCAPES, character) && (character !== 'b' || inClass)) {
      return characterItem(SIMPLE_ESCAPES[character]);
    }
    if (/^[0-9A-Za-z]$/.test(character)) throw errorAt(position, 'unsupported regex escape');
    return characterItem(character);
  }

  literal(value, position) {
    const items = this.caseVariants(characterItem(value), position);
    return items.length === 1 ? GrammarBuilder.literal(value) : GrammarBuilder.charClass(items);
  }

  caseVariants(item, position) {
    if (!this.flags.has('i')) return [item];
    if (item.kind === 'char') {
      const special = SPECIAL_CASES.find((group) => group.includes(item.value));
      if (special) return [...special].map(characterItem);
      if (/^[a-z]$/i.test(item.value)) {
        return [characterItem(item.value.toLowerCase()), characterItem(item.value.toUpperCase())];
      }
      if (item.value.toLowerCase() !== item.value.toUpperCase()) {
        throw errorAt(position, 'unsupported case-insensitive regex character');
      }
      return [item];
    }
    if (item.end.codePointAt(0) > 0x7f) throw errorAt(position, 'unsupported case-insensitive regex range');
    const items = [item];
    for (const [low, high, offset] of [[65, 90, 32], [97, 122, -32]]) {
      const start = Math.max(low, item.start.codePointAt(0));
      const end = Math.min(high, item.end.codePointAt(0));
      if (start <= end) items.push(rangeItem(String.fromCodePoint(start + offset), String.fromCodePoint(end + offset)));
    }
    for (const group of SPECIAL_CASES) {
      if ([...group].some((value) => item.start <= value && value <= item.end)) {
        items.push(...[...group].filter((value) => value.codePointAt(0) > 0x7f).map(characterItem));
      }
    }
    return items;
  }
}

function part(expression, width, nullable = false) {
  return { expression, width, nullable };
}

function characterItem(value) {
  return { kind: 'char', value };
}

function rangeItem(start, end) {
  return { kind: 'range', start, end };
}

function isVerboseSpace(character) {
  return character !== undefined && ' \t\n\r\v\f'.includes(character);
}
