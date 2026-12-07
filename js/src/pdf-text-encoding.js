import { documentCharacterMap, readDocumentCharacterRules } from './document-character-rules.js';

let fontRules;
const utf16 = new TextDecoder('utf-16be', { ignoreBOM: true });

export function pdfSimpleEncoding(base, differences) {
  if (!fontRules) {
    const { glyphs, sources, notices, ...encodings } = readDocumentCharacterRules(new URL('./data/pdf-font-encodings.lino', import.meta.url));
    fontRules = { glyphs: documentCharacterMap(glyphs), encodings };
  }
  const glyphs = fontRules.encodings[base] ?? fontRules.encodings.StandardEncoding;
  return (byte) => pdfGlyph(differences.get(byte) ?? glyphs[byte]?.id);
}

function pdfGlyph(name) {
  if (!name) return '\ufffd';
  name = name.split('.')[0];
  if (Object.hasOwn(fontRules.glyphs, name)) return fontRules.glyphs[name];
  if (name.includes('_')) return name.split('_').map(pdfGlyph).join('');
  if (/^uni(?:[0-9A-F]{4})+$/u.test(name)) return unicodeHex(name.slice(3));
  if (/^u[0-9A-F]{4,6}$/u.test(name)) {
    const scalar = Number.parseInt(name.slice(1), 16);
    if (scalar <= 0x10ffff && !(scalar >= 0xd800 && scalar <= 0xdfff)) return String.fromCodePoint(scalar);
  }
  return '\ufffd';
}

export function readPdfString(token) {
  if (token.startsWith('<')) return readHex(token.slice(1, -1)).toString('latin1');
  const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
  return token.slice(1, -1).replace(/\\(?:\r\n|[\r\n]|[0-7]{1,3}|[^])|\r\n?/gu, (spelling) => {
    if (spelling[0] !== '\\') return '\n';
    const tail = spelling.slice(1);
    if (tail === '\r\n' || tail === '\r' || tail === '\n') return '';
    if (/^[0-7]/u.test(tail)) return String.fromCharCode(Number.parseInt(tail, 8) & 255);
    return Object.hasOwn(escapes, tail) ? escapes[tail] : tail;
  });
}

function readHex(spelling) {
  const digits = stripHexWhitespace(spelling);
  return Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex');
}

function stripHexWhitespace(spelling) {
  return spelling.replace(/[\0\t\n\f\r ]/gu, '');
}

function unicodeHex(digits) {
  const bytes = readHex(digits);
  return utf16.decode(bytes);
}

// Preserve ranges rather than expanding every possible CID in a CMap.
export function readPdfUnicodeMap(source) {
  const ranges = new Map();
  const codespaces = new Map();
  const blocks = /begin(codespacerange|bfchar|bfrange)\b([^]*?)end\1\b/gu;
  for (const block of source.replace(/%[^\r\n]*/gu, '').matchAll(blocks)) {
    const tokens = [...block[2].matchAll(/<([\da-fA-F\0\t\n\f\r ]+)>|\[|\]/gu)];
    for (let index = 0; index < tokens.length;) {
      const start = stripHexWhitespace(tokens[index++]?.[1] ?? '');
      const other = stripHexWhitespace(tokens[index++]?.[1] ?? '');
      if (!start || !other) break;
      if (start.length > 8 || start.length % 2) break;
      const width = start.length / 2;
      const first = Number.parseInt(start, 16);
      if (block[1] === 'bfchar') {
        appendRange(ranges, width, [first, first, other]);
        continue;
      }
      if (other.length !== start.length) break;
      const last = Number.parseInt(other, 16);
      if (block[1] === 'codespacerange') {
        appendRange(codespaces, width, [first, last]);
        continue;
      }
      const target = tokens[index++];
      if (target?.[0] === '[') {
        const array = [];
        while (tokens[index]?.[1]) array.push(tokens[index++][1]);
        if (tokens[index++]?.[0] !== ']') break;
        appendRange(ranges, width, [first, last, array]);
      } else if (target?.[1]) {
        appendRange(ranges, width, [first, last, target[1]]);
      } else break;
    }
  }
  return { ranges, codespaces };
}

function appendRange(map, width, range) {
  if (!map.has(width)) map.set(width, []);
  map.get(width).push(range);
}

// Destination strings increment as big-endian byte sequences (which can hold
// UTF-16 surrogate pairs or several Unicode scalars).
function incrementHex(base, increment) {
  if (increment === 0) return base;
  const bytes = readHex(base);
  for (let index = bytes.length - 1; index >= 0 && increment; index -= 1) {
    increment += bytes[index];
    bytes[index] = increment & 255;
    increment = Math.floor(increment / 256);
  }
  return bytes.toString('hex');
}

export function decodePdfGlyphs(bytes, unicode, identity, simple) {
  if (!unicode && !identity && bytes.startsWith('\xfe\xff')) {
    return utf16.decode(Buffer.from(bytes.slice(2), 'latin1'));
  }
  const widths = unicode ? [...new Set([...unicode.codespaces.keys(), ...unicode.ranges.keys()])].sort((a, b) => a - b) : [];
  const output = [];
  for (let index = 0; index < bytes.length;) {
    let consumed = 0;
    let mapped;
    for (const width of widths) {
      if (index + width > bytes.length) continue;
      let code = 0;
      for (let i = 0; i < width; i += 1) code = code * 256 + bytes.charCodeAt(index + i);
      const codespace = unicode.codespaces.get(width);
      if (codespace && !codespace.some(([first, last]) => code >= first && code <= last)) continue;
      const range = unicode.ranges.get(width)?.findLast(([first, last]) => code >= first && code <= last);
      if (!range && !codespace) continue;
      if (range) {
        const [first, , target] = range;
        const hex = Array.isArray(target) ? target[code - first] : incrementHex(target, code - first);
        if (hex) mapped = unicodeHex(hex);
      }
      consumed = width;
      break;
    }
    const width = consumed || (identity ? Math.min(2, bytes.length - index) : 1);
    output.push(mapped ?? (identity ? '\ufffd' : simple(bytes.charCodeAt(index))));
    index += width;
  }
  return output.join('');
}
