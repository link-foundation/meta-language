import { readProjectData } from './project-data-files.js';

const rules = readProjectData(new URL('./data/span-lookup.lino', import.meta.url));
const words = new RegExp(rules.words, 'gu');
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

function normalizations(requested = []) {
  if (!Array.isArray(requested) || requested.some(name => !rules.order.includes(name))) {
    throw new TypeError('Unknown span normalization');
  }
  return rules.order.filter(name => requested.includes(name));
}

function fold(text, names) {
  for (const name of names) {
    if (name === 'nfkc') text = text.normalize('NFKC');
    else if (name === 'case') text = Array.from(text, c => c.toLowerCase()).join('').replaceAll('ς', 'σ');
    else if (name === 'whitespace') text = text.replace(/\p{White_Space}/gu, ' ');
    else text = Array.from(text, c => rules[name][c] ?? c).join('');
  }
  return text;
}

// Each projected unit retains its first and last original grapheme. In
// particular, a ligature can contribute several units, and a run of spaces one.
function project(text, names, unit) {
  const boundaries = [];
  const pieces = [];
  // Remove discretionary hyphens before segmentation. A hyphen between
  // a base and a combining mark must not prevent their composition.
  const strip = names.includes('softHyphen') && text.includes('\u00ad');
  const visible = strip ? fold(text, ['softHyphen']) : text;
  let original = 0;
  for (const { segment } of graphemes.segment(visible)) {
    while (strip && text[original] === '\u00ad') boundaries.push(original++);
    const position = boundaries.push(original) - 1;
    if (strip) {
      for (const character of segment) {
        while (text[original] === '\u00ad') original++;
        original += character.length;
      }
    } else original += segment.length;
    const folded = fold(segment, names);
    const units = folded === segment || folded.length === 1 ? [{ segment: folded }] : graphemes.segment(folded);
    for (const { segment: value } of units) {
      if (value === ' ' && names.includes('whitespace') && pieces.at(-1)?.value === ' ') {
        pieces.at(-1).last = position;
      } else {
        pieces.push({ value, first: position, last: position });
      }
    }
  }
  while (original < text.length) boundaries.push(original++);
  boundaries.push(text.length);
  if (unit === 'grapheme') return { boundaries, tokens: pieces };
  const tokens = [];
  let offset = 0;
  let cursor = 0;
  for (const { index, 0: value } of pieces.map(piece => piece.value).join('').matchAll(words)) {
    while (offset + pieces[cursor].value.length <= index) offset += pieces[cursor++].value.length;
    const first = pieces[cursor].first;
    while (offset + pieces[cursor].value.length < index + value.length) offset += pieces[cursor++].value.length;
    tokens.push({ value, first, last: pieces[cursor].last });
  }
  return { boundaries, tokens };
}

function wholeSpan(tokens, i, j) {
  return tokens[i - 1]?.last !== tokens[i].first && tokens[j]?.first !== tokens[j - 1].last;
}

function* exact(source, target) {
  // Prefix fallback preserves overlapping hits without rescanning the source.
  const prefix = new Uint32Array(target.length);
  function advance(length, value) {
    while (length && target[length].value !== value) length = prefix[length - 1];
    return length + Number(target[length].value === value);
  }
  for (let i = 1; i < target.length; i++) prefix[i] = advance(prefix[i - 1], target[i].value);
  let length = 0;
  for (let i = 0; i < source.length; i++) {
    length = advance(length, source[i].value);
    if (length === target.length) {
      yield [i + 1 - length, i + 1, []];
      length = prefix[length - 1];
    }
  }
}

// Align a source prefix to the fragment inside the edit band. Keep just two
// rows of costs and one direction per visited cell for deterministic traceback.
function* align(source, start, target, budget) {
  const limit = Math.min(source.length - start, target.length + budget);
  const width = 2 * budget + 3;
  if ((limit + 1) * width > rules.cells) throw new RangeError('Edit band too large');
  const path = new Uint8Array((limit + 1) * width);
  let previous = new Uint32Array(width).fill(budget + 1);
  let current = previous.slice();
  const center = budget + 1;
  for (let j = 0; j <= budget; j++) {
    previous[center + j] = j;
    path[center + j] = 3;
  }
  for (let i = 1; i <= limit; i++) {
    current.fill(budget + 1);
    let best = budget + 1;
    for (let j = Math.max(0, i - budget); j <= Math.min(target.length, i + budget); j++) {
      const column = center + j - i;
      const same = j && source[start + i - 1].value === target[j - 1].value;
      const diagonal = j ? previous[column] + (same ? 0 : 1) : budget + 2;
      const remove = previous[column + 1] + 1;
      const insert = current[column - 1] + 1;
      const cost = Math.min(diagonal, remove, insert);
      current[column] = cost;
      best = Math.min(best, cost);
      path[i * width + column] = cost === diagonal ? (same ? 0 : 1) : cost === remove ? 2 : 3;
    }
    if (best > budget) break;
    if (Math.abs(target.length - i) <= budget && current[center + target.length - i] <= budget) {
      const edits = [];
      let row = i;
      let j = target.length;
      while (row || j) {
        const direction = path[row * width + center + j - row];
        if (direction !== 3) row--;
        if (direction !== 2) j--;
        if (direction) edits.push({
          operation: ['equal', 'replace', 'delete', 'insert'][direction],
          sourceIndex: row, fragmentIndex: j,
          from: direction === 3 ? '' : source[start + row].value,
          to: direction === 2 ? '' : target[j].value,
        });
      }
      yield [start, start + i, edits.reverse()];
    }
    [previous, current] = [current, previous];
  }
}

function* candidates(source, target, budget) {
  if (!budget) yield* exact(source, target);
  else for (let start = 0; start + Math.max(1, target.length - budget) <= source.length; start++) {
    yield* align(source, start, target, budget);
  }
}

// Remove redundant rules on this pair only. A change applied identically to
// both strings is no evidence that the match needed that change.
function explain(text, fragment, names, unit, edits) {
  if (text === fragment) return { normalizations: [], edits: [] };
  for (const name of names) {
    const fewer = names.filter(item => item !== name);
    const left = project(text, fewer, unit).tokens;
    const right = project(fragment, fewer, unit).tokens;
    if (!left.length || !right.length || Math.abs(left.length - right.length) > edits.length) continue;
    if (!edits.length) {
      if (left.every((token, i) => token.value === right[i].value)) names = fewer;
    } else {
      for (const [, end, script] of align(left, 0, right, edits.length)) {
        if (end === left.length) {
          edits = script;
          names = fewer;
        }
      }
    }
  }
  return { normalizations: names, edits };
}

function append(results, item) {
  if (results.length >= rules.results) throw new RangeError('Too many matching spans');
  results.push(item);
}

/** Find original network spans with half-open UTF-16 offsets. */
export function locate(network, fragment, { normalize, maxEdits = 0, unit = 'grapheme' } = {}) {
  if (typeof fragment !== 'string' || !['grapheme', 'word'].includes(unit)) throw new TypeError('Invalid fragment or edit unit');
  if (!Number.isSafeInteger(maxEdits) || maxEdits < 0) throw new RangeError('Invalid edit budget');
  const names = normalizations(normalize);
  if (!maxEdits) unit = 'grapheme';
  const target = project(fragment, names, unit).tokens;
  if (!target.length) return [];
  if (maxEdits > rules.cells / 2) throw new RangeError('Edit band too large');
  const text = network.reconstructText();
  const { boundaries, tokens } = project(text, names, unit);
  const hits = [];
  for (const [i, j, edits] of candidates(tokens, target, maxEdits)) {
    const first = tokens[i];
    const last = tokens[j - 1];
    if (!wholeSpan(tokens, i, j)) continue;
    // Exact search includes every source spelling, even optional ignored
    // edge characters and subranges of a collapsed whitespace run.
    const low = maxEdits ? first.first : (tokens[i - 1]?.last ?? -1) + 1;
    const high = maxEdits ? last.last + 1 : tokens[j]?.first ?? boundaries.length - 1;
    for (let a = low; a <= (maxEdits ? low : first.last); a++) {
      for (let b = maxEdits ? high : Math.max(a, last.first) + 1; b <= high; b++) {
        const start = boundaries[a];
        const end = boundaries[b];
        const original = text.slice(start, end);
        if (a > first.first && b <= last.last && !original.replaceAll('\u00ad', '')) continue;
        append(hits, { start, end, text: original, ...explain(original, fragment, names, unit, edits) });
      }
    }
  }
  return hits;
}

/** Return every pair of equal contiguous word n-grams in two texts. */
export function wordNgramOverlap(left, right, n, { normalize } = {}) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Invalid word count');
  const names = normalizations(normalize);
  function* windows(text) {
    const { tokens, boundaries } = project(text, names, 'word');
    if (tokens.length < n) return;
    // Index slices of one spelling per text. A space cannot occur in a word.
    const joined = tokens.map(token => token.value).join(' ');
    const offsets = [0];
    for (const token of tokens) offsets.push(offsets.at(-1) + token.value.length + 1);
    for (let i = 0; i + n <= tokens.length; i++) {
      if (!wholeSpan(tokens, i, i + n)) continue;
      const start = boundaries[tokens[i].first];
      const end = boundaries[tokens[i + n - 1].last + 1];
      yield [joined.slice(offsets[i], offsets[i + n] - 1), { start, end, text: text.slice(start, end) }];
    }
  }
  const index = new Map();
  for (const [key, span] of windows(right)) {
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(span);
  }
  const pairs = [];
  for (const [key, span] of windows(left)) {
    for (const other of index.get(key) ?? []) append(pairs, { left: span, right: other });
  }
  return pairs;
}
