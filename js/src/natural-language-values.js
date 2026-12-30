import { readProjectData } from './project-data-files.js';

let grammar;
function valueGrammar() {
  if (!grammar) {
    const data = readProjectData(new URL('./data/natural-language-values.lino', import.meta.url));
    grammar = {
      ...data,
      words: new Map(Object.entries(data.words).map(([name, entries]) => [name, new Map(Object.entries(entries))])),
      phrases: new Map(Object.entries(data.phrases)),
      tokenizer: new RegExp(data.tokenizer, 'gu'),
      currencies: new Set(data.currencies),
      rules: Object.entries(data.rules).map(([name, rule]) => [name, new RegExp(rule, 'gd')]),
    };
  }
  return grammar;
}

const pad = (part) => String(part).padStart(2, '0');

function calendar(year, month, day) {
  const leap = year === '-' || (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0));
  const limit = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
  if (!limit || (day !== undefined && !(day >= 1 && day <= limit))) return '';
  return year + '-' + pad(month) + (day === undefined ? '' : '-' + pad(day));
}

function numeric(surface, language) {
  if (/^[0-9]{4}$/u.test(surface)) return ['Y', surface];
  if (/^[0-9]{1,2}\.\d{4}$/u.test(surface)) {
    const month = Number(surface.split('.')[0]);
    if (month >= 1 && month <= 12) return ['X', surface];
  }
  if (surface.includes('-') || /^\d{1,2}\.\d{1,2}\.\d{4}$/u.test(surface)) {
    const [year, month, day] = surface.includes('-') ? surface.split('-') : surface.split('.').reverse();
    return ['D', calendar(year, Number(month), Number(day))];
  }
  const compact = surface.replace(/[   ]/gu, '');
  const parts = compact.split(/[.,]/u);
  const separator = compact.at(parts[0].length);
  const grouped = parts.length > 1 && parts[0].length <= 3 && parts[0] !== '0'
    && parts[1].length === 3 && (parts.length > 2 || separator !== (valueGrammar().commaDecimal.includes(language) ? ',' : '.'));
  if (!grouped) return parts.length <= 2 ? ['N', parts.join('.')] : ['?', ''];
  const decimal = compact.lastIndexOf(separator === ',' ? '.' : ',');
  const whole = decimal < 0 ? compact : compact.slice(0, decimal);
  if (decimal >= 0 && !/^[0-9]+$/u.test(compact.slice(decimal + 1))) return ['?', ''];
  if (whole.split(separator).slice(1).some(part => part.length !== 3)) return ['?', ''];
  return ['N', whole.replaceAll(separator, '') + (decimal < 0 ? '' : '.' + compact.slice(decimal + 1))];
}

function tokenize(text, language) {
  const { tokenizer, words, currencies, phrases } = valueGrammar();
  const tokens = [];
  let end = 0;
  let byte = 0;
  for (const match of text.matchAll(tokenizer)) {
    const surface = match[0];
    const word = surface.toLowerCase();
    const previous = tokens.at(-1);
    const phrase = phrases.get(previous?.word + ' ' + word);
    byte += Buffer.byteLength(text.slice(end, match.index));
    const start = phrase ? tokens.pop().start : byte;
    byte += Buffer.byteLength(surface);
    end = match.index + surface.length;
    const [kind, value] = phrase || phrases.has(word) ? [phrase || phrases.get(word), '']
      : /^[0-9]/u.test(surface) ? numeric(surface, language)
      : currencies.has(surface) ? ['C', surface]
      : words.get(language)?.get(word) ?? words.get('*').get(word) ?? ['?', ''];
    tokens.push({ kind, value, word, start, end: byte });
  }
  return tokens;
}

// Keep up to 18 fractional places through unit conversion. Only digit strings
// produced by the tokenizer and the shipped vocabulary reach the JSON writer.
const scale = 10n ** 18n;
function quantity(tokens, unit = '1') {
  let total = 0n;
  let group;
  for (const { kind, value } of tokens) {
    if (kind === 'A' || kind === 'P') continue;
    if (kind === 'H') group *= BigInt(value);
    else if ('SsQq'.includes(kind)) {
      total += (group ?? scale) * BigInt(value);
      group = undefined;
    } else {
      const [whole, fraction = ''] = value.split('.');
      if (whole.length > 16 || fraction.length > 18 || /[^0-9]/u.test(whole + fraction)) return undefined;
      group = (group ?? 0n) + BigInt(whole + fraction.padEnd(18, '0'));
    }
  }
  const amount = (total + (group ?? 0n)) * BigInt(unit);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER) * scale) return undefined;
  const fraction = String(amount % scale).padStart(18, '0').replace(/0+$/u, '');
  return JSON.rawJSON(String(amount / scale) + (fraction ? '.' + fraction : ''));
}

function date(parts) {
  if (parts[0].kind === 'X') {
    const [month, year] = parts[0].value.split('.');
    return calendar(year, Number(month));
  }
  if (parts.length === 1) return parts[0].value;
  if (parts[0].kind === 'Y') {
    return /^[0-9]{2}$/u.test(parts[2].value) ? calendar(parts[0].value, Number(parts[2].value)) : '';
  }
  const month = parts.find(token => token.kind === 'M').value;
  const day = parts.find(token => token.kind === 'N')?.value;
  if (day !== undefined && !/^[0-9]{1,2}$/u.test(day)) return '';
  return calendar(parts.at(-1).value, Number(month), day === undefined ? undefined : Number(day));
}

function interpret(action, groups, last, language) {
  const [first, second, third, fourth, fifth, sixth] = groups;
  switch (action) {
    case 'number': return ['number', quantity(first)];
    case 'range': return ['number-range', { min: quantity(first), max: quantity(second) }];
    case 'money': {
      const codes = new Set([...first, ...third, ...fourth, ...sixth].map(token => token.value));
      if (codes.size !== 1) return;
      const min = quantity(second);
      return ['money', { min, max: fifth.length ? quantity(fifth) : min, currency: [...codes][0] }];
    }
    case 'duration': {
      const months = quantity(second, last.value);
      return ['duration', first.length ? { months, comparison: first[0].kind === 'G' ? '>' : '<' } : { months }];
    }
    case 'date': return ['date', date(first)];
    case 'partial': {
      const parts = [first[0].value, second[0].value];
      if (!parts.every(part => /^\d{1,2}$/u.test(part))) return;
      const [month, day] = language === 'English' ? parts : parts.reverse();
      return ['date', calendar('-', Number(month), Number(day))];
    }
    case 'interval': return ['date-range', { from: date(first), to: second[0].kind === 'O' ? 'open' : date(second) }];
  }
}

export function* extractNaturalLanguageValues(text, language) {
  const tokens = tokenize(text, language);
  const stream = tokens.map(token => token.kind).join('');
  for (const [action, rule] of valueGrammar().rules) {
    for (const match of stream.matchAll(rule)) {
      const [[start, end], ...captures] = match.indices;
      const groups = captures.map(range => range ? tokens.slice(...range) : []);
      const result = interpret(action, groups, tokens[end - 1], language);
      if (!result) continue;
      const [kind, value] = result;
      if (value === undefined || value === '' ||
        Object.values(value).some(item => item === '' || item === undefined)) continue;
      yield { start: tokens[start].start, end: tokens[end - 1].end, term: 'value:' + kind + ' ' + JSON.stringify(value) };
    }
  }
}
