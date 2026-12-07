import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { canonicalNaturalLanguage } from './natural-language-catalog.js';

const languageCodes = new Map([
  ['Modern Standard Arabic', 'ar'],
  ['Bengali', 'bn'],
  ['English', 'en'],
  ['Spanish', 'es'],
  ['French', 'fr'],
  ['Hindi', 'hi'],
  ['Portuguese', 'pt'],
  ['Russian', 'ru'],
  ['Urdu', 'ur'],
  ['Mandarin Chinese', 'zh'],
]);
const loadedMorphology = new Map();
const wordCharacter = '[\\p{L}\\p{N}]';
const wordContinuation = '[\\p{L}\\p{M}\\p{N}\\u200c\\u200d]*';
const word = wordCharacter + wordContinuation;
const lexicalWord = `${word}(?:['’‐-]${word})*`;
const tokenPattern = new RegExp(`${lexicalWord}|[^\\p{White_Space}]`, 'gu');
const wordPattern = new RegExp(`^${lexicalWord}(?![\\s\\S])`, 'u');
const hanRun = /\p{Script=Han}+|\P{Script=Han}+/gu;
const containsHan = /\p{Script=Han}/u;
const han = /^\p{Script=Han}/u;
const number = /^\p{N}+$/u;
const punctuation = /^\p{P}$/u;
const symbol = /^\p{S}$/u;
const hasLetter = /\p{L}/u;
const maximumSuffixLength = 5;
const maximumHanWordLength = 8;
const encoder = new TextEncoder();

function append(index, key, value) {
  const values = index.get(key);
  if (values) values.push(value);
  else index.set(key, [value]);
}

function loadMorphology(language) {
  const code = languageCodes.get(language);
  if (code === undefined) return undefined;
  if (loadedMorphology.has(code)) return loadedMorphology.get(code);
  const source = [code, `${code}-suffixes`].map((name) => {
    const bytes = readFileSync(new URL(`./data/natural-language-morphology/${name}.lino.gz`, import.meta.url));
    return gunzipSync(bytes).toString('utf8').trimEnd();
  }).join('\n');
  const surfaces = new Map();
  const lemmas = new Map();
  const analyses = new Map();
  const inflections = new Map();

  // These generated flat Links records use quoted atoms separated by tabs.
  // The writer restricts fields to literal atoms without escapes.
  for (const line of source.split('\n')) {
    if (line.startsWith('#')) continue;
    const [kind, ...fields] = line.slice(1, -1).split('\t');
    const [key, change, replacement, upos, bundle, weight] = fields.map((field) => field.slice(1, -1));
    const features = bundle === '_' ? [] : bundle.split('|');
    const entry = { replacement, upos, features, weight: Number(weight) };
    if (kind === 'reading') {
      append(surfaces, key, entry);
      append(lemmas, replacement, { ...entry, replacement: key });
    } else {
      append(kind === 'analysis' ? analyses : inflections, key, { ...entry, change });
    }
  }
  const data = { surfaces, lemmas, analyses, inflections };
  loadedMorphology.set(code, data);
  return data;
}

function normalizeMorphologyWord(word, language) {
  word = word.normalize('NFC');
  if (language === 'Modern Standard Arabic' || language === 'Urdu') word = word.replace(/[\u0610-\u061a\u064b-\u065f\u0670]/gu, '');
  // Lowercase scalar by scalar to avoid context-dependent final sigma and
  // preserve the same normalization as the native runtime.
  return Array.from(word, (character) => character.toLowerCase()).join('').normalize('NFC');
}

function analysisReadings(entries, source) {
  const weightTotal = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const scale = source === 'suffix' ? 600 : 1000;
  return entries.map(({ replacement, upos, features, weight }) => ({
    lemma: replacement, upos, features: [...features],
    score: Math.floor(weight * scale / weightTotal), source,
  }));
}

function suffixes(word) {
  const tail = [];
  for (let index = word.length; index > 0 && tail.length < maximumSuffixLength;) {
    index -= 1;
    const unit = word.charCodeAt(index);
    if (unit >= 0xdc00 && unit <= 0xdfff && index > 0) index -= 1;
    tail.push(word.slice(index));
  }
  return tail.reverse();
}

function replaceSuffix(word, change, replacement) {
  return word.slice(0, word.length - change.length) + replacement;
}

/** Returns ordered, independently scored readings for one surface form. */
export function analyzeMorphology(surface, language = 'Russian') {
  const canonical = canonicalNaturalLanguage(language);
  if (!canonical) return [];
  const normalized = normalizeMorphologyWord(surface, canonical);
  if (!wordPattern.test(normalized)) return [];
  if (number.test(normalized)) {
    return [{ lemma: normalized, upos: 'NUM', features: ['NumType=Card'], score: 1000, source: 'number' }];
  }
  const data = loadMorphology(canonical);
  const exact = data.surfaces.get(normalized);
  if (exact) return analysisReadings(exact, 'dictionary');

  for (const suffix of suffixes(normalized)) {
    const rules = data.analyses.get(suffix)?.filter((rule) => rule.change.length < normalized.length);
    if (!rules?.length) continue;
    return analysisReadings(rules.map((rule) => ({
      ...rule, replacement: replaceSuffix(normalized, rule.change, rule.replacement),
    })), 'suffix');
  }
  return [{ lemma: normalized, upos: 'X', features: [], score: 0, source: 'unknown' }];
}

/** Returns a recorded or regularly inflected form satisfying all requested UD features. */
export function inflect(lemma, features, language = 'Russian') {
  const canonical = canonicalNaturalLanguage(language);
  if (!canonical) return undefined;
  const normalized = normalizeMorphologyWord(lemma, canonical);
  if (!wordPattern.test(normalized) || !hasLetter.test(normalized)) return undefined;
  const requested = Object.entries(features).map(([name, value]) => `${name}=${value}`);
  if (requested.length === 0) return normalized;
  const data = loadMorphology(canonical);
  const matches = (entry) => requested.every((feature) => entry.features.includes(feature));
  const forms = data.lemmas.get(normalized) ?? [];
  let exact;
  for (const entry of forms) {
    if (matches(entry) && (exact === undefined || entry.weight > exact.weight)) exact = entry;
  }
  if (exact) return exact.replacement;

  const known = new Set(forms.map(({ upos }) => upos));
  for (const suffix of [...suffixes(normalized), '']) {
    const rule = data.inflections.get(suffix)?.find((entry) =>
      entry.change.length < normalized.length && (known.size === 0 || known.has(entry.upos)) && matches(entry));
    if (rule) return replaceSuffix(normalized, rule.change, rule.replacement);
  }
  return undefined;
}

/** Returns the nominal form used after an isolated cardinal number. */
export function agreeWithNumber(lemma, quantity, language = 'Russian') {
  if (!Number.isFinite(quantity) || Math.abs(quantity) > Number.MAX_SAFE_INTEGER) return undefined;
  const canonical = canonicalNaturalLanguage(language);
  const magnitude = Math.abs(quantity);
  if (canonical === 'Russian') {
    const last = magnitude % 10;
    const lastTwo = magnitude % 100;
    const teens = lastTwo >= 11 && lastTwo <= 14;
    if (!Number.isInteger(magnitude)) return inflect(lemma, { Case: 'Gen', Number: 'Sing' }, canonical);
    if (last === 1 && !teens) return inflect(lemma, { Case: 'Nom', Number: 'Sing' }, canonical);
    if (last >= 2 && last <= 4 && !teens) return inflect(lemma, { Case: 'Gen', Number: 'Sing' }, canonical);
    return inflect(lemma, { Case: 'Gen', Number: 'Plur' }, canonical);
  }
  if (canonical === 'Mandarin Chinese') return inflect(lemma, {}, canonical);
  if (!canonical) return undefined;
  if (canonical === 'Modern Standard Arabic' && magnitude === 2) {
    return inflect(lemma, { Number: 'Dual' }, canonical);
  }
  const singular = canonical === 'French' || canonical === 'Portuguese'
    ? Math.floor(magnitude) === 0 || magnitude === 1
    : magnitude === 1;
  return inflect(lemma, { Number: singular ? 'Sing' : 'Plur' }, canonical);
}

function* segmentHan(text, surfaces) {
  const characters = [...text];
  for (let start = 0; start < characters.length;) {
    let end = Math.min(start + maximumHanWordLength, characters.length);
    let slice = characters.slice(start, end).join('');
    while (end > start + 1 && !surfaces.has(slice)) {
      end -= 1;
      slice = characters.slice(start, end).join('');
    }
    yield slice;
    start = end;
  }
}

/** Shared shapes for morphology occurrences. Offsets measure original UTF-8 bytes. */
export function* morphologyTokens(text, language) {
  let index = 0;
  let byte = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const token = match[0];
    byte += encoder.encode(text.slice(index, match.index)).length;
    index = match.index + token.length;
    const pieces = language === 'Mandarin Chinese' && containsHan.test(token)
      ? splitMandarinToken(token, language) : [token];
    for (const piece of pieces) {
      const end = byte + encoder.encode(piece).length;
      const upos = punctuation.test(piece) ? 'PUNCT' : symbol.test(piece) ? 'SYM' : undefined;
      yield { text: piece, start: byte, end, upos };
      byte = end;
    }
  }
}

function* splitMandarinToken(token, language) {
  for (const match of token.matchAll(hanRun)) {
    const run = match[0];
    if (han.test(run)) yield* segmentHan(run, loadMorphology(language).surfaces);
    else for (const piece of run.matchAll(tokenPattern)) yield piece[0];
  }
}
