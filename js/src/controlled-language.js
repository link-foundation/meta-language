import { readFileSync } from 'node:fs';
import { canonicalNaturalLanguage } from './natural-language.js';
import { sourceBoundaries } from './source-boundaries.js';
import { readStructuredDataLino } from './structured-data-links.js';
import { parseNaturalLanguageCst } from './text-grammar.js';

const partsOfSpeech = new Set('ADJ ADP ADV AUX CCONJ DET INTJ NOUN NUM PART PRON PROPN PUNCT SCONJ SYM VERB X'.split(' '));
const whitespace = /^\p{White_Space}*$/u;
const integer = /^[0-9]+$/u;
const numeric = /^[0-9]+(?:[.,][0-9]+)?$/u;
const wordJoiners = new Set(["'", '’', '-']);
const diagnostics = {
  'unknown-word': 'Use a word from the approved vocabulary.',
  'unapproved-word-use': 'Use this word with an approved part of speech and meaning.',
  'forbidden-word': 'Replace this forbidden word.',
  'sentence-length': 'Shorten this sentence.',
  'active-voice': 'Use the active voice.',
  'one-instruction': 'Write each instruction in its own sentence.',
  'noun-cluster': 'Break up this noun cluster, for example with a preposition.',
};

function normalize(text) {
  return text.normalize('NFC').toLowerCase().normalize('NFC');
}

function requireRecord(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !fields.includes(key))) {
    throw new TypeError('Invalid controlled language record');
  }
}

function requireText(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || whitespace.test(value)) {
    throw new TypeError('Expected nonempty, well-formed controlled language text');
  }
  return value;
}

function readList(value, read) {
  if (!Array.isArray(value)) throw new TypeError('Expected a controlled language list');
  return Array.from(value, read);
}

function requirePartOfSpeech(value) {
  if (!partsOfSpeech.has(value)) throw new TypeError('Expected a Universal Dependencies part of speech');
  return value;
}

function readAnalysis(value) {
  requireRecord(value, ['lemma', 'partOfSpeech', 'meaning', 'features']);
  return {
    lemma: normalize(requireText(value.lemma)),
    partOfSpeech: requirePartOfSpeech(value.partOfSpeech),
    meaning: value.meaning == null ? undefined : requireText(value.meaning),
    features: readList(value.features === undefined ? [] : value.features, requireText),
  };
}

function addUnique(entries, key, value) {
  if (entries.has(key)) throw new TypeError(`Duplicate controlled language entry: ${key}`);
  entries.set(key, value);
}

function compileProfile(profile) {
  requireRecord(profile, ['language', 'approved', 'forbidden', 'forms', 'rules']);
  const language = canonicalNaturalLanguage(requireText(profile.language));
  if (!language) throw new RangeError('Unsupported controlled language');
  const approved = new Map();
  readList(profile.approved, (entry) => {
    requireRecord(entry, ['lemma', 'partOfSpeech', 'meaning']);
    const analysis = readAnalysis(entry);
    const uses = approved.get(analysis.lemma) ?? [];
    uses.push(analysis);
    approved.set(analysis.lemma, uses);
  });
  const forbidden = new Map();
  readList(profile.forbidden === undefined ? [] : profile.forbidden, (entry) => {
    requireRecord(entry, ['lemma', 'replacement', 'surfaceReplacements']);
    const lemma = normalize(requireText(entry.lemma));
    const replacement = requireText(entry.replacement);
    const surfaces = new Map();
    readList(entry.surfaceReplacements === undefined ? [] : entry.surfaceReplacements, (surface) => {
      requireRecord(surface, ['surface', 'replacement']);
      addUnique(surfaces, normalize(requireText(surface.surface)), requireText(surface.replacement));
    });
    addUnique(forbidden, lemma, { replacement, surfaces });
  });
  const forms = new Map();
  readList(profile.forms === undefined ? [] : profile.forms, (entry) => {
    requireRecord(entry, ['surface', 'analyses']);
    const analyses = readList(entry.analyses, readAnalysis);
    if (!analyses.length) throw new TypeError('Expected at least one analysis for a word form');
    addUnique(forms, normalize(requireText(entry.surface)), analyses);
  });
  const { rules } = profile;
  requireRecord(rules, ['maximumSentenceWords', 'maximumNounCluster', 'activeVoice',
    'oneInstructionPerSentence', 'passiveAuxiliaries', 'baseVerbInstructions', 'instructionConnectors']);
  for (const limit of [rules.maximumSentenceWords, rules.maximumNounCluster]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Expected a positive word limit');
  }
  for (const toggle of [rules.activeVoice, rules.oneInstructionPerSentence,
    rules.baseVerbInstructions === undefined ? false : rules.baseVerbInstructions]) {
    if (typeof toggle !== 'boolean') throw new TypeError('Expected a controlled language rule toggle');
  }
  const words = (value) => new Set(readList(value === undefined ? [] : value, (word) => normalize(requireText(word))));
  return { language, approved, forbidden, forms, rules, passiveAuxiliaries: words(rules.passiveAuxiliaries),
    instructionConnectors: words(rules.instructionConnectors) };
}

/** Read a controlled language profile from structured Links Notation. */
export function parseControlledLanguageProfile(text) {
  const profile = readStructuredDataLino(text);
  compileProfile(profile);
  return profile;
}

/** Load a fresh copy of the bundled English or Russian example profile. */
export function loadControlledLanguageProfile(language) {
  const canonical = canonicalNaturalLanguage(requireText(language));
  const file = canonical === 'English' ? 'english' : canonical === 'Russian' ? 'russian' : undefined;
  if (!file) throw new RangeError('No bundled controlled language profile for this language');
  return parseControlledLanguageProfile(readFileSync(new URL(`./data/controlled-language-${file}.lino`, import.meta.url), 'utf8'));
}

function sentenceWords(source, sentence, boundaries) {
  const words = [];
  for (const { term, start, end } of sentence.children) {
    if (term !== 'word') continue;
    const text = source.slice(start, end);
    const preceding = words.at(-1);
    const gap = preceding ? source.slice(preceding.endOffset, start) : '';
    const decimal = (gap === '.' || gap === ',') && preceding.integer && integer.test(text);
    if (wordJoiners.has(gap) || decimal) {
      preceding.endOffset = end;
      preceding.end = boundaries.get(end).byte;
      preceding.integer = false;
    } else {
      words.push({ start: boundaries.get(start).byte, end: boundaries.get(end).byte,
        startOffset: start, endOffset: end, integer: integer.test(text), gap });
    }
  }
  return words.map(({ startOffset, endOffset, start, end, gap }) =>
    ({ text: source.slice(startOffset, endOffset), start, end, gap }));
}

function addDiagnostic(result, ruleId, first, last = first, replacement = null) {
  result.push({ ruleId, start: first.start, end: last.end, message: diagnostics[ruleId], replacement });
}

function checkVocabulary(result, word, profile) {
  if (numeric.test(word.text)) return;
  const { surface, analyses } = word;
  const forbidden = profile.forbidden.get(surface);
  const matching = forbidden ? [forbidden] : analyses.map(({ lemma }) => profile.forbidden.get(lemma));
  if (matching.length && matching.every(Boolean)) {
    const replacements = new Set(matching.map(({ surfaces, replacement }) => surfaces.get(surface) ?? replacement));
    addDiagnostic(result, 'forbidden-word', word, word, replacements.size === 1 ? replacements.values().next().value : null);
    return;
  }
  if (analyses.some(({ lemma, partOfSpeech, meaning }) => profile.approved.get(lemma)?.some((use) =>
    use.partOfSpeech === partOfSpeech && (use.meaning === undefined || use.meaning === meaning)))) return;
  const known = profile.approved.has(surface) || analyses.some(({ lemma }) => profile.approved.has(lemma));
  addDiagnostic(result, known ? 'unapproved-word-use' : 'unknown-word', word);
}

function everyAnalysis(word, predicate) {
  return word.analyses.length > 0 && word.analyses.every(predicate);
}

function isNoun(word) {
  return everyAnalysis(word, ({ partOfSpeech }) => partOfSpeech === 'NOUN' || partOfSpeech === 'PROPN');
}

function checkSentence(result, words, profile) {
  const { rules, passiveAuxiliaries, instructionConnectors } = profile;
  if (words.length > rules.maximumSentenceWords) {
    addDiagnostic(result, 'sentence-length', words[0], words.at(-1));
  }
  let auxiliary;
  let firstCommand;
  let lastCommand;
  let firstNoun = 0;
  let nounCount = 0;
  let baseVerbPosition = true;
  for (const [index, word] of words.entries()) {
    checkVocabulary(result, word, profile);
    const separated = !whitespace.test(word.gap);
    if (separated) auxiliary = undefined;
    const noun = isNoun(word);
    if (!noun || separated) nounCount = 0;
    if (noun) {
      if (nounCount === 0) firstNoun = index;
      nounCount += 1;
      const next = words[index + 1];
      if (nounCount > rules.maximumNounCluster && (!next || !whitespace.test(next.gap) || !isNoun(next))) {
        addDiagnostic(result, 'noun-cluster', words[firstNoun], word);
      }
    }
    if (rules.activeVoice) {
      if (everyAnalysis(word, ({ partOfSpeech, features }) => partOfSpeech === 'VERB' &&
          (features.includes('Voice=Pass') || (auxiliary &&
            features.includes('VerbForm=Part') && features.includes('Tense=Past'))))) {
        addDiagnostic(result, 'active-voice', auxiliary ?? word, word);
        auxiliary = undefined;
      } else if (everyAnalysis(word, ({ lemma, partOfSpeech }) =>
        passiveAuxiliaries.has(lemma) && (partOfSpeech === 'AUX' || partOfSpeech === 'VERB'))) {
        auxiliary = word;
      } else if (!everyAnalysis(word, ({ partOfSpeech }) => partOfSpeech === 'ADV' || partOfSpeech === 'PART')) {
        auxiliary = undefined;
      }
    }
    baseVerbPosition ||= firstCommand !== undefined && /^[,;]\p{White_Space}*$/u.test(word.gap);
    if (rules.oneInstructionPerSentence && everyAnalysis(word, ({ partOfSpeech, features }) =>
      partOfSpeech === 'VERB' && (features.includes('Mood=Imp') ||
        (rules.baseVerbInstructions && baseVerbPosition && features.includes('VerbForm=Inf'))))) {
      firstCommand ??= word;
      lastCommand = word;
      baseVerbPosition = false;
    } else if (firstCommand && instructionConnectors.has(word.surface)) {
      baseVerbPosition = true;
    } else if (!everyAnalysis(word, ({ lemma, partOfSpeech, features }) =>
      partOfSpeech === 'ADV' || (partOfSpeech === 'AUX' && lemma === 'do') ||
      (partOfSpeech === 'PART' && features.includes('Polarity=Neg')))) {
      baseVerbPosition = false;
    }
  }
  if (firstCommand !== lastCommand) addDiagnostic(result, 'one-instruction', firstCommand, lastCommand);
}

/** Check text using the profile's lexicon and rules. The result uses UTF-8 byte offsets. */
export function checkControlledLanguage(source, profile) {
  return checkControlledLanguageWithMorphology(source, profile, (words) => words.map(() => []));
}

/** Check text with contextual analyses, in the same order as the supplied sentence words. */
export function checkControlledLanguageWithMorphology(source, profile, analyzeSentence) {
  if (typeof source !== 'string' || !source.isWellFormed() || typeof analyzeSentence !== 'function') {
    throw new TypeError('Expected well-formed text and a sentence morphology function');
  }
  const compiled = compileProfile(profile);
  const tree = parseNaturalLanguageCst(source, compiled.language);
  if (tree.isError || tree.hasError) throw new RangeError('The natural language parser could not analyze the complete text');
  const boundaries = sourceBoundaries(source);
  const result = [];
  for (const sentence of tree.children) {
    const words = sentenceWords(source, sentence, boundaries);
    if (!words.length) continue;
    const analyses = analyzeSentence(words.map(({ text, start, end }) => ({ text, start, end })));
    if (!Array.isArray(analyses) || analyses.length !== words.length) {
      throw new TypeError('Expected one morphology list per sentence word');
    }
    const analyzed = words.map((word, index) => {
      const surface = normalize(word.text);
      const readings = readList(analyses[index], (entry) => readAnalysis(entry));
      return { ...word, surface, analyses: readings.length ? readings :
        compiled.forms.get(surface) ?? compiled.approved.get(surface)?.map((use) =>
          ({ ...use, meaning: undefined })) ?? [] };
    });
    checkSentence(result, analyzed, compiled);
  }
  return result.sort((left, right) => left.start - right.start || left.end - right.end ||
    (left.ruleId < right.ruleId ? -1 : Number(left.ruleId !== right.ruleId)));
}
