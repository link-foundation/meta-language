#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Parser } from 'links-notation';

const root = new URL('../../', import.meta.url);
const inputDirectory = process.argv.find((argument) => argument.startsWith('--inputs='))?.slice(9);
const check = process.argv.includes('--check');
const treebanks = [
  ['ar', 'Arabic-PUD', 'ar_pud-ud-test', '3.0', 'befc6dd18b5b8803644ae8208e2e5f52c0957a36437627c05110914ec42281a3'],
  ['bn', 'Bengali-BRU', 'bn_bru-ud-test', '4.0', '8030755486fed8ec345138092b26cab8bae26744c9271037022f44774bdba9a3'],
  ['en', 'English-EWT', 'en_ewt-ud-train', '4.0', '6fe5692f2e02198262483daba0626efe346dd19f0ce6c3ee7728b08af9b90a9c'],
  ['es', 'Spanish-AnCora', 'es_ancora-ud-train', 'BY 4.0', 'f235c5dcad8a2c48e71459d66433bbab9e867d13c25c32cd5bc20e7c57f34bca'],
  ['fr', 'French-GSD', 'fr_gsd-ud-train', '4.0', '1f34be40a4c21a7576c30010398a1b52c88e6b15654ba900bd334b406eaa7ba4'],
  ['hi', 'Hindi-PUD', 'hi_pud-ud-test', '3.0', '3562b7f49420912acad70a45a483f683dcb44624ea92f82e21b29f2ee41a9dff'],
  ['pt', 'Portuguese-Bosque', 'pt_bosque-ud-train', '4.0', 'b56d7124af821e2968302c38298904ec67af342304a33ae8a9dc4fa57df89648'],
  ['ru', 'Russian-GSD', 'ru_gsd-ud-train', '4.0', '0ae33a4bbda12697e2eb0a32af4971bda73af5852c8521744a974a316c02bab5'],
  ['ru', 'Russian-Taiga', 'ru_taiga-ud-train-a', '4.0', 'd12f8d99e1370fad142fdbd5aea387715249bc34bf5494c5d6dd63c795dfa85e'],
  ['zh', 'Chinese-GSDSimp', 'zh_gsdsimp-ud-train', '4.0', '956636fe612a1166e8b19e7413fee2e73d68231aca2f0455be2c616b947d629d'],
];
const paradigms = [
  ['bn', 'ben', '55a44fa60e9b7a3a5ff7acbed66b07571ceefa79', 'b0f1e2d005bce183dfcc2a570de1ce3d4d9a17feafa6c222b3f72b3e6ff894b2'],
  ['hi', 'hin', 'ae6231f736fa5a08205c768ca23ff6c19e80d25e', '3c9228053925a69fa5c20c5bafc880268c294afd8d267504258ee405597fb18a'],
  ['ur', 'urd', '17b2fb34fac79ba7bc4b90f8e10e6a25bac3d396', '3a3129d858c7c02d0ec5c8971f5b60842813dbe2513efaf7effd22842dcff4a3'],
];
const urduWiktionaryUrl = 'https://kaikki.org/dictionary/Urdu/kaikki.org-dictionary-Urdu.jsonl.gz';
const urduWiktionaryHash = 'a4cb8cf507a61dee879695deb795d123066a6523d44fc40d6b98a029a3bc0e1e';
const urduSnapshot = new URL('./morphology-source/urdu-wiktionary.lino.gz', import.meta.url);
const ontologyRevision = 'e73ce6bf092d3dc32d4200b00a6e08bb69a23876';
const ontologyUrl = `https://raw.githubusercontent.com/link-foundation/meta-ontology/${ontologyRevision}/networks/grammar/ru.lino`;
const ontologyHash = '82defc6fbcb67087e325d1e9d6c3b0587fd1166b70dec0467f326c0f58333191';
const sourcePartsOfSpeech = new Map(Object.entries({
  N: 'NOUN', V: 'VERB', ADJ: 'ADJ', ADV: 'ADV', PRO: 'PRON',
  PRON: 'PRON', DET: 'DET', NUM: 'NUM', AUX: 'AUX', PROPN: 'PROPN',
}));
const featureTranslation = new Map(Object.entries({
  NOM: 'Case=Nom', ACC: 'Case=Acc', GEN: 'Case=Gen', LOC: 'Case=Loc',
  DAT: 'Case=Dat', INS: 'Case=Ins', ABL: 'Case=Abl', ERG: 'Case=Erg', VOC: 'Case=Voc',
  SG: 'Number=Sing', PL: 'Number=Plur', DU: 'Number=Dual',
  MASC: 'Gender=Masc', FEM: 'Gender=Fem', NEUT: 'Gender=Neut',
  '1': 'Person=1', '2': 'Person=2', '3': 'Person=3', PST: 'Tense=Past',
  PRS: 'Tense=Pres', FUT: 'Tense=Fut', PFV: 'Aspect=Perf', IPFV: 'Aspect=Imp',
  IMP: 'Mood=Imp', SBJV: 'Mood=Sub', IND: 'Mood=Ind', DEF: 'Definite=Def',
  NDEF: 'Definite=Ind', 'V.PTCP': 'VerbForm=Part', 'V.CVB': 'VerbForm=Conv',
}));
const lexicalAtom = /^[\p{L}\p{M}\p{N}\u200c\u200d'’‐-]+$/u;
const openClasses = new Set(['ADJ', 'ADV', 'NOUN', 'VERB']);
const retainedExactRows = 38_000;
const maximumSuffixLength = 5;
const compare = (left, right) => left < right ? -1 : Number(left > right);
const normalize = (text) => [...text.normalize('NFC')].map((character) =>
  character.toLowerCase()).join('').normalize('NFC');

async function input(url, expectedHash, compressed = false) {
  let bytes;
  if (inputDirectory) bytes = await readFile(join(inputDirectory, basename(url)));
  else {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} while reading ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  return checkedSource(bytes, url, expectedHash, compressed);
}

function checkedSource(bytes, url, expectedHash, compressed = false) {
  if (createHash('sha256').update(bytes).digest('hex') !== expectedHash) {
    throw new Error(`morphology source hash changed for ${url}`);
  }
  return (compressed ? gunzipSync(bytes) : bytes).toString('utf8');
}

function addReading(readings, surface, lemma, upos, bundle, weight = 1) {
  surface = normalize(surface);
  lemma = normalize(lemma);
  if (!lexicalAtom.test(surface) || !lexicalAtom.test(lemma)) return;
  const key = [surface, lemma, upos, bundle].join('\t');
  readings.set(key, (readings.get(key) ?? 0) + weight);
}

function readTreebank(readings, source) {
  for (const line of source.split('\n')) {
    if (!/^[0-9]+\t/u.test(line)) continue;
    const [, surface, lemma, upos, , features] = line.split('\t', 7);
    if (upos === 'PUNCT' || upos === 'SYM' || upos === 'X' || upos === '_') continue;
    addReading(readings, surface, lemma, upos, features.split('|').sort().join('|'));
  }
}

function readUniMorph(readings, source) {
  for (const line of source.split('\n')) {
    if (line.trim() === '') continue;
    const [lemma, surface, tags] = line.trim().split('\t');
    if (!tags) continue;
    const [pos, ...features] = tags.split(';');
    const upos = sourcePartsOfSpeech.get(pos);
    if (!upos) continue;
    const bundle = [...new Set(features.map((tag) => featureTranslation.get(tag)).filter(Boolean))].sort();
    addReading(readings, removeArabicVowels(surface), removeArabicVowels(lemma), upos, bundle.join('|') || '_');
  }
}

function removeArabicVowels(text) {
  return text.normalize('NFC').replace(/[\u0610-\u061a\u064b-\u065f\u0670]/gu, '');
}

function extractUrduWiktionary(source) {
  const partOfSpeech = new Map(Object.entries({
    noun: 'NOUN', name: 'PROPN', verb: 'VERB', adj: 'ADJ', adv: 'ADV', pron: 'PRON',
    num: 'NUM', conj: 'CCONJ', postp: 'ADP', intj: 'INTJ', particle: 'PART',
  }));
  const mappedTags = new Map(Object.entries({
    direct: 'Case=Nom', oblique: 'Case=Acc', vocative: 'Case=Voc',
    singular: 'Number=Sing', plural: 'Number=Plur', masculine: 'Gender=Masc', feminine: 'Gender=Fem',
  }));
  const unique = new Map();
  for (const line of source.trimEnd().split('\n')) {
    const { word, pos, forms = [], senses = [] } = JSON.parse(line);
    const upos = partOfSpeech.get(pos);
    if (!upos) continue;
    const surface = removeArabicVowels(word);
    const lemmas = senses.flatMap(({ form_of: bases }) => bases ?? []);
    if (lemmas.length) {
      for (const lemma of lemmas) addReading(unique, surface, removeArabicVowels(lemma.word), upos, '_');
      continue;
    }
    addReading(unique, surface, surface, upos, '_');
    for (const { form, tags = [] } of forms) {
      if (!tags.some((tag) => tag === 'singular' || tag === 'plural')) continue;
      const bundle = tags.map((tag) => mappedTags.get(tag)).filter(Boolean).sort().join('|');
      addReading(unique, removeArabicVowels(form), surface, upos, bundle);
    }
  }
  return [...unique.keys()].sort().map((key) => linkedLine('wiktionary', key.split('\t'), 1));
}

async function addUrduWiktionary(readings) {
  const rows = gunzipSync(await readFile(urduSnapshot)).toString('utf8');
  for (const line of rows.trimEnd().split('\n')) {
    if (!line.startsWith('(wiktionary\t')) continue;
    const [, ...fields] = line.slice(1, -1).split('\t');
    const [surface, lemma, upos, bundle] = fields.map((field) => JSON.parse(field));
    addReading(readings, surface, lemma, upos, bundle);
  }
}

// Reuses meta-ontology's Russian lexical category facts. The Russian grammar
// treats these exact forms as nominative or accusative nouns and adjectives.
// Import only the matching UD lexical reading, keeping its lemma and UD tags.
async function useOntologyCategories(readings) {
  const constraints = new Map([
    ['russian.nominative-noun', ['NOUN', 'Case=Nom']],
    ['russian.accusative-noun', ['NOUN', 'Case=Acc']],
    ['russian.nominative-adjective', ['ADJ', 'Case=Nom']],
    ['russian.accusative-adjective', ['ADJ', 'Case=Acc']],
  ]);
  const bytes = await readFile(new URL('./morphology-source/meta-ontology-russian-grammar.lino', import.meta.url));
  const parsed = new Parser().parse(checkedSource(bytes, ontologyUrl, ontologyHash));
  const terms = new Map();
  for (const { values: [word, property] } of parsed) {
    if (word?.values.length !== 1 || property?.values[0]?.id !== 'category') continue;
    const constraint = constraints.get(property.values[1]?.id);
    if (constraint) terms.set(word.values[0].id, constraint);
  }
  if (terms.size === 0) throw new Error('meta-ontology Russian grammar has no supported lexical category facts');
  let matches = 0;
  for (const [key, count] of readings) {
    const [surface, , upos, bundle] = key.split('\t');
    const constraint = terms.get(surface);
    if (constraint?.[0] === upos && bundle.split('|').includes(constraint[1])) {
      readings.set(key, count + 1);
      matches += 1;
    }
  }
  if (matches === 0) throw new Error('meta-ontology Russian category facts matched no UD readings');
}

function changeTails(surface, lemma) {
  const word = [...surface];
  const base = [...lemma];
  let shared = 0;
  while (word[shared] !== undefined && word[shared] === base[shared]) shared += 1;
  if (shared < 2 || word.length - shared > 4 || base.length - shared > 4) return undefined;
  return [word, base, word.slice(shared).join(''), base.slice(shared).join('')];
}

// A sorted pass counts distinct example lemmas rather than occurrences.
function collectRule(index, word, change, replacement, upos, bundle, lemma, includeEmpty) {
  const minimumLength = Math.max([...change].length, includeEmpty ? 0 : 1);
  for (let length = minimumLength; length <= maximumSuffixLength && length < word.length; length += 1) {
    const key = [word.slice(word.length - length).join(''), change, replacement, upos, bundle].join('\t');
    const previous = index.get(key);
    if (previous?.lemma === lemma) continue;
    index.set(key, { lemma, support: (previous?.support ?? 0) + 1 });
  }
}

function rankedRows(rows) {
  return [...rows].sort(([left, lc], [right, rc]) => rc - lc || compare(left, right));
}

function linkedLine(kind, fields, weight) {
  if (fields.some((field) => /["\\\t\r\n]/u.test(field))) throw new Error('morphology atom needs escaping');
  return `(${kind}\t${fields.map(JSON.stringify).join('\t')}\t"${weight}")`;
}

function buildRows(readings) {
  const analysis = new Map();
  const inflection = new Map();
  const orderedByLemma = [...readings.keys()].map((key) => key.split('\t'))
    .sort((left, right) => compare(left[1], right[1]));
  for (const [surface, lemma, upos, bundle] of orderedByLemma) {
    if (!openClasses.has(upos)) continue;
    const change = changeTails(surface, lemma);
    if (!change) continue;
    const [word, base, surfaceTail, lemmaTail] = change;
    collectRule(analysis, word, surfaceTail, lemmaTail, upos, bundle, lemma, false);
    collectRule(inflection, base, lemmaTail, surfaceTail, upos, bundle, lemma, true);
  }
  const exact = new Set(rankedRows(readings).slice(0, retainedExactRows).map(([key]) => key.split('\t')[0]));
  const lexicalRows = rankedRows(readings).flatMap(([key, weight]) => {
    const [surface, lemma, upos, bundle] = key.split('\t');
    return exact.has(surface) ? [linkedLine('reading', [surface, '', lemma, upos, bundle], weight)] : [];
  });
  const suffixRows = [];
  const retained = new Map();
  for (const [key, support] of rankedRows([...analysis].map(([key, value]) => [key, value.support]))) {
    const [suffix, ...fields] = key.split('\t');
    const count = retained.get(suffix) ?? 0;
    if (support < 2 || count >= 5) continue;
    retained.set(suffix, count + 1);
    suffixRows.push(linkedLine('analysis', [suffix, ...fields], support));
  }
  retained.clear();
  for (const [key, support] of rankedRows([...inflection].map(([key, value]) => [key, value.support]))) {
    const [suffix, change, replacement, upos, bundle] = key.split('\t');
    const bucket = [suffix, upos, bundle].join('\t');
    if (support < 3 || retained.has(bucket)) continue;
    retained.set(bucket, true);
    suffixRows.push(linkedLine('inflection', [suffix, change, replacement, upos, bundle], support));
  }
  return { lexicalRows, suffixRows };
}

async function generate(code) {
  const readings = new Map();
  const provenance = [];
  for (const [, project, filename, version, hash] of treebanks.filter(([language]) => language === code)) {
    const repository = `UniversalDependencies/UD_${project}`;
    const url = `https://raw.githubusercontent.com/${repository}/r2.17/${filename}.conllu`;
    const license = version.startsWith('BY ') ? `CC ${version}` : `CC BY-SA ${version}`;
    let source = await input(url, hash);
    if (code === 'ar') source = removeArabicVowels(source);
    readTreebank(readings, source);
    provenance.push(`# ${project} contributors, ${license}. https://github.com/${repository}/tree/r2.17 ${hash}`);
  }
  for (const [, label, revision, hash] of paradigms.filter(([language]) => language === code)) {
    readUniMorph(readings, await input(`https://raw.githubusercontent.com/unimorph/${label}/${revision}/${label}`, hash));
    provenance.push(`# UniMorph ${label} contributors, CC BY-SA 3.0. https://github.com/unimorph/${label}/tree/${revision} ${hash}`);
  }
  if (code === 'ur') {
    await addUrduWiktionary(readings);
    provenance.push(`# English Wiktionary contributors, CC BY-SA 4.0, via Kaikki/Wiktextract 2026-10-30. https://en.wiktionary.org/wiki/Category:Urdu_language ${urduWiktionaryHash}`);
  }
  if (code === 'ru') {
    await useOntologyCategories(readings);
    provenance.push(`# meta-ontology contributors, Unlicense. ${ontologyUrl} ${ontologyHash}`);
  }
  const additions = await readFile(new URL('./morphology-supplement.lino', import.meta.url), 'utf8');
  for (const line of additions.split('\n').filter((line) => line.startsWith(`(${code}\t`))) {
    const [, surface, lemma, upos, features] = line.slice(1, -1).split('\t');
    addReading(readings, surface, lemma, upos, features, 512);
  }
  const { lexicalRows, suffixRows } = buildRows(readings);
  const header = [
    '# Generated by build-natural-language-morphology.mjs.',
    '# Morphology data adaptations preserve their source license and attribution.',
    ...provenance,
  ];
  let compressedBytes = 0;
  for (const [name, rows] of [[code, lexicalRows], [`${code}-suffixes`, suffixRows]]) {
    const text = [...header, ...rows, ''].join('\n');
    const bytes = gzipSync(text, { level: 9 });
    compressedBytes += bytes.length;
    for (const packageName of ['js', 'rust']) {
      const directory = new URL(`${packageName}/src/data/natural-language-morphology/`, root);
      const target = new URL(`${name}.lino.gz`, directory);
      if (check) {
        const existing = await readFile(target);
        // DEFLATE block boundaries can differ between zlib versions.
        if (gunzipSync(existing).toString('utf8') !== text) throw new Error(`stale morphology data: ${fileURLToPath(target)}`);
      } else {
        await mkdir(directory, { recursive: true });
        await writeFile(target, bytes);
      }
    }
  }
  console.log(`${code}: ${readings.size} input readings, ${compressedBytes} compressed bytes`);
}

const selected = process.argv.find((argument) => argument.startsWith('--language='))?.slice(11);
const codes = new Set([...treebanks, ...paradigms].map(([code]) => code));
if (process.argv.includes('--capture-urdu-wiktionary')) {
  const source = await input(urduWiktionaryUrl, urduWiktionaryHash, true);
  const snapshot = [
    '# Urdu lexical readings extracted from English Wiktionary, CC BY-SA 4.0.',
    `# Kaikki/Wiktextract 2026-10-30. ${urduWiktionaryUrl} ${urduWiktionaryHash}`,
    ...extractUrduWiktionary(source),
    '',
  ].join('\n');
  await writeFile(urduSnapshot, gzipSync(snapshot, { level: 9 }));
} else {
  if (selected && !codes.has(selected)) throw new Error(`unknown morphology language ${selected}`);
  for (const code of [...codes].sort()) {
    if (!selected || code === selected) await generate(code);
  }
}
