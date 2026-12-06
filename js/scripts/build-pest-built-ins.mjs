// Run with v2.9.2's pest/src/unicode files from https://github.com/pest-parser/pest.
// Include LICENSE-MIT from the same tag and UNICODE-LICENSE from https://www.unicode.org/license.txt.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { structuredDataToLino } from '../src/structured-data-links.js';

const sourceHashes = {
  'mod.rs': '99ab177391d588f821e2da6fba9fdae9a3a01b882ed93893d50b36cd61f8708f',
  'binary.rs': 'f611e62e597f52683760ef87bb44d2f0bee7f92543894fa7cdb0caeb29bfeeca',
  'category.rs': '7f5a8c71fac1a900b58a865bed915c2f1a1675053b81bfa0af01df2184c9ecf0',
  'script.rs': '27256b5cc3ff6238b3e7614f42d8b6018cbaff862bfbb115359c85530527c1a3',
  'LICENSE-MIT': '23f18e03dc49df91622fe2a76176497404e46ced8a715d9d2b67a7446571cca3',
  'UNICODE-LICENSE': 'e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96',
};
const directory = process.argv[2];
if (!directory) throw new Error('Provide the pest 2.9.2 pest/src/unicode directory');

function read(name) {
  const bytes = readFileSync(join(directory, name));
  if (createHash('sha256').update(bytes).digest('hex') !== sourceHashes[name]) {
    throw new Error(`Unexpected pest 2.9.2 Unicode source ${name}`);
  }
  return bytes.toString('utf8');
}

// The three-level bitmap layout follows ucd-trie 0.1.7 TrieSet::contains.
function bitmap(fields, offset) {
  const block = offset >>> 6;
  if (offset < 0x800) return fields.tree1_level1[block];
  if (offset < 0x10000) return fields.tree2_level2[fields.tree2_level1[block - 0x20]];
  const page = fields.tree3_level1[(offset >>> 12) - 0x10];
  if (page === undefined) return 0n;
  return fields.tree3_level3[fields.tree3_level2[64 * Number(page) + (block & 63)]];
}

function ranges(fields) {
  const ranges = [];
  const append = (start, end) => {
    if (ranges.at(-1) === start) ranges[ranges.length - 1] = end;
    else ranges.push(start, end);
  };
  const full = (1n << 64n) - 1n;
  for (let offset = 0; offset < 0x110000; offset += 64) {
    // Rust char and the native UTF-8 matcher exclude surrogate code points.
    if (offset >= 0xd800 && offset < 0xe000) continue;
    const word = bitmap(fields, offset);
    if (!word) continue;
    if (word === full) append(offset, offset + 64);
    else for (let bit = 0; bit < 64; bit += 1) {
      if ((word >> BigInt(bit)) & 1n) append(offset + bit, offset + bit + 1);
    }
  }
  return ranges.map(value => value.toString(16)).join(' ');
}

const moduleSource = read('mod.rs');
const properties = {};
for (const family of ['binary', 'category', 'script']) {
  const names = moduleSource.match(new RegExp(`static ${family.toUpperCase()}_PROPERTY_NAMES = \\[([\\s\\S]*?)\\];`))[1];
  const publicNames = new Set(names.replace(/\/\/[^\n]*/g, '').match(/\b[A-Z][A-Z_0-9]+\b/g));
  // The Pest Book lists BIDI_MIRRORED, and the pinned data contains its trie.
  if (family === 'binary') publicNames.add('BIDI_MIRRORED');
  for (const [, name, trie] of read(`${family}.rs`).matchAll(/^pub const ([A-Z_0-9]+):[^\n]*TrieSet \{([\s\S]*?)^\};/gm)) {
    if (!publicNames.delete(name)) continue;
    const fields = Object.fromEntries([...trie.matchAll(/(tree\d_level\d): &\[([\s\S]*?)\]/g)].map(([, field, values]) => [
      field, (values.match(/0x[0-9A-F]+|\d+/g) ?? []).map(BigInt),
    ]));
    properties[name] = ranges(fields);
  }
  if (publicNames.size) throw new Error(`Missing ${family} tries: ${[...publicNames]}`);
}

const document = structuredDataToLino({
  pest: '2.9.2',
  unicode: '18.0.0',
  source: 'https://github.com/pest-parser/pest/tree/v2.9.2/pest/src/unicode',
  sourceHashes,
  licenses: { pest: read('LICENSE-MIT'), unicode: read('UNICODE-LICENSE') },
  ranges: {
    ASCII: '0 80',
    ASCII_DIGIT: '30 3a',
    ASCII_NONZERO_DIGIT: '31 3a',
    ASCII_BIN_DIGIT: '30 32',
    ASCII_OCT_DIGIT: '30 38',
    ASCII_HEX_DIGIT: '30 3a 41 47 61 67',
    ASCII_ALPHA_LOWER: '61 7b',
    ASCII_ALPHA_UPPER: '41 5b',
    ASCII_ALPHA: '41 5b 61 7b',
    ASCII_ALPHANUMERIC: '30 3a 41 5b 61 7b',
    ...properties,
  },
  literals: { NEWLINE: ['\n', '\r\n', '\r'] },
  unsupported: {
    PEEK: 'Peek', PEEK_ALL: 'PeekAll', POP: 'Pop', POP_ALL: 'PopAll', DROP: 'Drop', PUSH: 'Push',
  },
  trivia: ['WHITESPACE', 'COMMENT'],
});
for (const target of ['../src/data/', '../../rust/src/data/']) {
  writeFileSync(new URL(`${target}pest-built-ins.lino`, import.meta.url), document);
}
