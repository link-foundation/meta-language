import { documentCharacterMap, readDocumentCharacterRules } from './document-character-rules.js';
import { parseProgrammingLanguage } from './programming-language-parser.js';

let rules;
function documentMarkupRules() {
  if (!rules) {
    const source = readDocumentCharacterRules(new URL('./data/document-markup-rules.lino', import.meta.url));
    rules = {
      hidden: source.hidden.map(({ id }) => id), blocks: source.blocks.map(({ id }) => id),
      entities: documentCharacterMap(source.entities),
      numericReplacements: Object.fromEntries(Object.entries(documentCharacterMap(source.numericReplacements))
        .map(([decimal, text]) => [decimal, text.codePointAt(0)])),
    };
  }
  return rules;
}
const utf8 = new TextEncoder();
const xmlEntities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
const whitespace = /^[\t\n\f\r ]+$/u;

// The grammar adapters use UTF-8 bytes for spans matching between runtimes.
export function markupReader(parsed, source) {
  const bytes = utf8.encode(source);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const read = ({ span: { byteRange: { start, end } }, tokenIndex }) =>
    tokenIndex === undefined ? decoder.decode(bytes.subarray(start, end)) : parsed.tokens[tokenIndex].text;
  return { read };
}

export function projectHtml(parsed, source, options = {}) {
  const { read } = markupReader(parsed, source);
  const { hidden, blocks, entities, numericReplacements } = documentMarkupRules();
  const {
    collapseWhitespace = true, decodeEntities = true, nbsp = 'keep', blockSeparator = '\n', listBullet = '',
  } = options;
  const result = [];
  let pending;
  function boundary(node, separator = blockSeparator) {
    if (result.length) pending = { text: separator, range: node.span.byteRange };
  }
  function emit(text, range, collapse = collapseWhitespace) {
    if (text === '') return;
    if (nbsp === 'space') text = text.replaceAll('\u00a0', ' ');
    if (!collapse) {
      if (pending) result.push(pending);
      result.push({ text, range });
      pending = undefined;
      return;
    }
    let byte = range.start;
    // Entity and injected strings own the complete input range. Literal text
    // is split at whitespace so each surviving character keeps its byte span.
    const literal = utf8.encode(text).length === range.end - range.start;
    for (const match of text.matchAll(/[\t\n\f\r ]+|[^\t\n\f\r ]+/gu)) {
      const end = byte + utf8.encode(match[0]).length;
      const piece = literal ? { start: byte, end } : range;
      if (whitespace.test(match[0])) {
        if (!pending && result.length) pending = { text: ' ', range: piece };
      } else {
        if (pending) result.push(pending);
        result.push({ text: match[0], range: piece });
        pending = undefined;
      }
      byte = end;
    }
  }
  function readText(node) {
    const raw = read(node);
    if (!decodeEntities || !raw.includes('&')) {
      emit(raw, node.span.byteRange);
      return;
    }
    const base = node.span.byteRange.start;
    let offset = 0;
    let byte = base;
    // The grammar separates entity leaves when possible. Using the same
    // reference decoder in text leaves also handles semicolonless spellings.
    for (const candidate of raw.matchAll(/&(?:#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/gu)) {
      const reference = candidate[0];
      const found = decodeHtmlReference(reference, entities, numericReplacements);
      if (!found) continue;
      const before = raw.slice(offset, candidate.index);
      const start = byte + utf8.encode(before).length;
      emit(before, { start: byte, end: start });
      const [consumed, decoded] = found;
      byte = start + consumed; // references contain only ASCII
      emit(decoded, { start, end: byte });
      offset = candidate.index + consumed;
    }
    emit(raw.slice(offset), { start: byte, end: node.span.byteRange.end });
  }
  function visit(node) {
    switch (node.term) {
      case 'document':
        node.children.forEach(visit);
        break;
      case 'element': {
        const start = node.children.find((child) => child.term === 'start_tag' || child.term === 'self_closing_tag');
        const name = start?.children.find((child) => child.term === 'tag_name');
        const tag = name ? read(name).toLowerCase() : '';
        if (hidden.includes(tag)) return;
        if (tag === 'br') {
          boundary(start);
          node.children.forEach(visit);
        } else {
          if (blocks.includes(tag)) boundary(start);
          if (tag === 'li' && listBullet) emit(listBullet, start.span.byteRange, false);
          node.children.forEach(visit);
          const end = node.children.find((child) => child.term === 'end_tag');
          if (blocks.includes(tag) && end) boundary(end);
          else if (blocks.includes(tag) && result.length) {
            pending = { text: blockSeparator, range: { start: node.span.byteRange.end, end: node.span.byteRange.end } };
          }
        }
        break;
      }
      case 'text': case 'whitespace': case 'entity':
        readText(node);
        break;
      default:
        break;
    }
  }
  visit(parsed.tree);
  return result;
}

function decodeHtmlReference(reference, entities, numericReplacements) {
  if (reference.startsWith('&#')) {
    const hexadecimal = /^[xX]/u.test(reference[2]);
    const value = Number.parseInt(reference.slice(hexadecimal ? 3 : 2), hexadecimal ? 16 : 10);
    return [reference.length, numericEntity(value, numericReplacements)];
  }
  // WHATWG lists both full names and the historical semicolonless forms.
  for (let length = Math.min(33, reference.length); length > 1; length -= 1) {
    const value = entities[reference.slice(0, length)];
    if (typeof value === 'string') return [length, value];
  }
  return undefined;
}

function numericEntity(value, replacements = {}) {
  if (value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(replacements[value] ?? value);
}

export function readDocumentRelationships(source, owner) {
  const parsed = parseProgrammingLanguage(source, 'DOCX');
  if (parsed.tree.flags.hasError) return [];
  const { read } = markupReader(parsed, source);
  const tag = (node) => node?.children.find((child) => child.term === 'STag' || child.term === 'EmptyElemTag');
  const name = (node) => {
    const nodeName = node?.children.find((child) => child.term === 'Name');
    return nodeName && read(nodeName).split(':').at(-1);
  };
  const root = parsed.tree.children.find((child) => child.term === 'element');
  if (name(tag(root)) !== 'Relationships') return [];
  const entries = [];
  const children = root.children.find((child) => child.term === 'content')?.children ?? [];
  for (const child of children) {
    const relationship = tag(child);
    if (name(relationship) !== 'Relationship') continue;
    const attributes = new Map();
    for (const attribute of relationship.children.filter((node) => node.term === 'Attribute')) {
      const key = read(attribute.children.find((node) => node.term === 'Name'));
      const value = read(attribute.children.find((node) => node.term === 'AttValue')).slice(1, -1);
      attributes.set(key, value.replace(/&(amp|lt|gt|apos|quot);/gu, (_, entity) => xmlEntities[entity]));
    }
    const kind = /^(?:http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006|http:\/\/purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/([^/]+)$/u
      .exec(attributes.get('Type'))?.[1];
    const target = attributes.get('Target');
    if (!kind || !target || attributes.get('TargetMode') === 'External' || /[:?#\\]/u.test(target)) continue;
    const pieces = target.startsWith('/') ? [] : owner.split('/').slice(0, -1);
    let valid = true;
    for (const piece of target.replace(/^\//u, '').split('/')) {
      if (piece === '..' && !pieces.length) valid = false;
      else if (piece === '..') pieces.pop();
      else if (piece && piece !== '.') pieces.push(piece);
    }
    if (valid && pieces.length) entries.push({ kind, target: pieces.join('/') });
  }
  return entries;
}

export function projectWordprocessingMarkup(parsed, source) {
  const { read } = markupReader(parsed, source);
  const result = [];
  let pendingParagraph;
  const emit = (text, range) => {
    if (!text) return;
    if (pendingParagraph && result.length) result.push({ text: '\n', range: pendingParagraph });
    pendingParagraph = undefined;
    result.push({ text, range });
  };
  const wordNamespaces = new Set([
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'http://purl.oclc.org/ooxml/wordprocessingml/main',
  ]);
  function visit(node, namespaces, paragraph = false, run = false, text = false) {
    if (node.term === 'element') {
      const tag = node.children.find((child) => child.term === 'STag' || child.term === 'EmptyElemTag');
      const name = tag?.children.find((child) => child.term === 'Name');
      if (!name) return;
      const declarations = tag.children.filter((child) => child.term === 'Attribute');
      for (const attribute of declarations) {
        const key = read(attribute.children.find((child) => child.term === 'Name'));
        if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
        const value = read(attribute.children.find((child) => child.term === 'AttValue')).slice(1, -1);
        namespaces = { ...namespaces, [key === 'xmlns' ? '' : key.slice(6)]: value };
      }
      const spelling = read(name);
      const colon = spelling.indexOf(':');
      const prefix = colon < 0 ? '' : spelling.slice(0, colon);
      const local = wordNamespaces.has(namespaces[prefix]) ? spelling.slice(colon + 1) : '';
      if (local === 'del' || local === 'moveFrom') return;
      if (local === 'p') {
        paragraph = true;
        if (result.length) pendingParagraph = tag.span.byteRange;
      }
      if (local === 'r') run = paragraph;
      if (run && (local === 'tab' || local === 'br' || local === 'cr')) emit(local === 'tab' ? '\t' : '\n', tag.span.byteRange);
      for (const child of node.children) {
        if (child.term === 'content') visit(child, namespaces, paragraph, run, run && local === 't');
      }
      return;
    }
    if (node.term === 'document' || node.term === 'content') {
      node.children.forEach((child) => visit(child, namespaces, paragraph, run, text));
    } else if (text) {
      const range = node.span.byteRange;
      const raw = read(node);
      if (node.term === 'CharData') emit(raw, range);
      if (node.term === 'CDSect' && raw.startsWith('<![CDATA[') && raw.endsWith(']]>')) {
        emit(raw.slice(9, -3), { start: range.start + 9, end: range.end - 3 });
      }
      if (node.term === 'EntityRef' || node.term === 'CharRef') {
        const spelling = raw.slice(1, -1);
        let decoded = Object.hasOwn(xmlEntities, spelling) ? xmlEntities[spelling] : raw;
        if (/^#(?:x[0-9a-fA-F]+|[0-9]+)$/u.test(spelling)) {
          const hexadecimal = spelling.startsWith('#x');
          decoded = numericEntity(Number.parseInt(spelling.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10));
        }
        emit(decoded, range);
      }
    }
  }
  visit(parsed.tree, {});
  return result;
}
