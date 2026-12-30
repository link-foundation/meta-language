import { documentCharacterMap, readDocumentCharacterRules } from './document-character-rules.js';
import { parseProgrammingLanguage } from './programming-language-parser.js';
import { LinkType } from './primitives.js';

let rules;
function documentMarkupRules() {
  if (!rules) {
    const source = readDocumentCharacterRules(new URL('./data/document-markup-rules.lino', import.meta.url));
    rules = {
      hidden: source.hidden.map(({ id }) => id), blocks: source.blocks.map(({ id }) => id),
      markdownBlocks: source.markdownBlocks.map(({ id }) => id),
      markdownLabels: source.markdownLabels.map(({ id }) => id),
      markdownHidden: source.markdownHidden.map(({ id }) => id),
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

function markupProjection({ collapseWhitespace = true, nbsp = 'keep', blockSeparator = '\n' }) {
  const result = [];
  let pending;
  let afterBullet = false;
  let lineBreak = false;
  function boundary(range, explicit = false) {
    if (!result.length || afterBullet) return;
    if (lineBreak) {
      if (!explicit) return;
      result.push(pending);
    }
    pending = { text: blockSeparator, range };
    lineBreak = explicit;
  }
  function bullet(text, range) {
    emit(text, range, false);
    afterBullet = true;
  }
  function endItem() {
    afterBullet = false;
  }
  function append(text, range) {
    if (pending) result.push(pending);
    result.push({ text, range });
    pending = undefined;
    lineBreak = false;
    afterBullet = false;
  }
  function emit(text, range, collapse = collapseWhitespace) {
    if (text === '') return;
    // Split literal NBSP before replacement changes the byte length. Decoded
    // entities and injected strings continue to own their complete source.
    if (nbsp === 'space' && text.includes('\u00a0')) {
      if (text.length > 1 && utf8.encode(text).length === range.end - range.start) {
        let start = range.start;
        for (const part of text.split(/(\u00a0)/u)) {
          const end = start + utf8.encode(part).length;
          emit(part, { start, end }, collapse);
          start = end;
        }
        return;
      }
      text = text.replaceAll('\u00a0', ' ');
    }
    if (!collapse) {
      append(text, range);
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
        if (!pending && result.length && !afterBullet) pending = { text: ' ', range: piece };
      } else {
        append(match[0], piece);
      }
      byte = end;
    }
  }
  return { result, boundary, emit, bullet, endItem };
}

export function projectHtml(parsed, source, options = {}) {
  const { read } = markupReader(parsed, source);
  const { hidden, blocks, entities, numericReplacements } = documentMarkupRules();
  const { decodeEntities = true, listBullet = '' } = options;
  const { result, boundary, emit, bullet, endItem } = markupProjection(options);
  function readText(raw, range) {
    if (!decodeEntities || !raw.includes('&')) {
      emit(raw, range);
      return;
    }
    const base = range.start;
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
    emit(raw.slice(offset), { start: byte, end: range.end });
  }
  function children({ children: nodes }) {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const next = nodes[index + 1];
      // The grammar can split long names, names with digits and numeric
      // references. Never combine across a tag, a comment or a source gap.
      if (decodeEntities && node.term === 'entity' && next?.term === 'text'
          && node.span.byteRange.end === next.span.byteRange.start && !read(node).endsWith(';')) {
        readText(read(node) + read(next), { start: node.span.byteRange.start, end: next.span.byteRange.end });
        index += 1;
      } else {
        visit(node);
      }
    }
  }
  function visit(node) {
    switch (node.term) {
      case 'document':
        children(node);
        break;
      case 'element': {
        const start = node.children.find((child) => child.term === 'start_tag' || child.term === 'self_closing_tag');
        const name = start?.children.find((child) => child.term === 'tag_name');
        const tag = name ? read(name).toLowerCase() : '';
        if (hidden.includes(tag)) return;
        if (tag === 'br') {
          boundary(start.span.byteRange, true);
          children(node);
        } else {
          if (blocks.includes(tag)) boundary(start.span.byteRange);
          if (tag === 'li' && listBullet) bullet(listBullet, start.span.byteRange);
          children(node);
          if (tag === 'li') endItem();
          const end = node.children.find((child) => child.term === 'end_tag');
          if (blocks.includes(tag) && end) boundary(end.span.byteRange);
          else if (blocks.includes(tag) && result.length) {
            boundary({ start: node.span.byteRange.end, end: node.span.byteRange.end });
          }
        }
        break;
      }
      case 'text': case 'whitespace': case 'entity':
        readText(read(node), node.span.byteRange);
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
  let hiddenRun = false;
  function visit(node, namespaces, paragraph = false, run = false, text = false, properties = false) {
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
      if (local === 'r') {
        run = paragraph;
        hiddenRun = false;
      }
      if (properties && local === 'vanish') {
        const value = declarations.find((attribute) => {
          const [prefix, key] = read(attribute.children.find((child) => child.term === 'Name')).split(':');
          return key === 'val' && wordNamespaces.has(namespaces[prefix]);
        });
        const setting = value && read(value.children.find((child) => child.term === 'AttValue')).slice(1, -1);
        hiddenRun = !['0', 'false', 'off'].includes(setting);
      }
      if (run && hiddenRun) return;
      if (run && (local === 'tab' || local === 'br' || local === 'cr')) emit(local === 'tab' ? '\t' : '\n', tag.span.byteRange);
      for (const child of node.children) {
        if (child.term === 'content') visit(child, namespaces, paragraph, run, run && local === 't', run && local === 'rPr');
      }
      return;
    }
    if (node.term === 'document' || node.term === 'content') {
      node.children.forEach((child) => visit(child, namespaces, paragraph, run, text, properties));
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

// Follow only the original block and inline tree. Embedded language trees
// can cover the same bytes and would duplicate code or raw HTML.
export function projectMarkdown(network, source, options) {
  const { markdownBlocks, markdownLabels, markdownHidden, hidden, blocks, entities, numericReplacements } = documentMarkupRules();
  const { result, boundary, emit } = markupProjection(options);
  const bytes = utf8.encode(source);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const root = network.links().find((link) => {
    const { linkType, term, language } = link.metadata();
    return linkType === LinkType.Syntax && term === 'document' && /^(?:markdown|md)$/iu.test(language);
  });
  const stack = root ? [[root, false]] : [];
  const seen = new Set();
  const suppressed = [];
  let marker;
  let quoteEnd = 0;
  let skipSpace = -1;
  let headingEnd = 0;
  let closing = 0;
  while (stack.length) {
    const [link, inline] = stack.pop();
    if (!link || seen.has(link)) continue;
    seen.add(link);
    const { linkType, term, span } = link.metadata();
    if (!span) continue;
    const range = span.byteRange;
    const { start, end } = range;
    const raw = () => decoder.decode(bytes.subarray(start, end));
    if (linkType === LinkType.Token) {
      if (inline && !suppressed.length) {
        const from = start === skipSpace && [9, 32].includes(bytes[start]) ? start + 1 : start;
        const to = start < headingEnd ? Math.min(end, closing) : end;
        if (from < to) emit(decoder.decode(bytes.subarray(from, to)), { start: from, end: to });
      }
      continue;
    }
    if (linkType !== LinkType.Syntax || markdownHidden.includes(term)) continue;
    // The inline grammar can leave the first continuation and the closing
    // heading sequence as ordinary punctuation. Restrict both to their block.
    if (term === 'block_quote') quoteEnd = Math.max(quoteEnd, end);
    if (term === '>' && start < quoteEnd) {
      let before = start;
      while (before && [9, 32].includes(bytes[before - 1])) before -= 1;
      if (bytes[before - 1] === 10) {
        skipSpace = end;
        continue;
      }
    }
    if (term === 'atx_heading') {
      headingEnd = end;
      closing = end;
    }
    if (term === 'inline' && start < headingEnd) {
      let cursor = end;
      while (cursor > start && [9, 32].includes(bytes[cursor - 1])) cursor -= 1;
      const last = cursor;
      while (cursor > start && bytes[cursor - 1] === 35) cursor -= 1;
      if (cursor < last && (cursor === start || [9, 32].includes(bytes[cursor - 1]))) {
        while (cursor > start && [9, 32].includes(bytes[cursor - 1])) cursor -= 1;
        closing = cursor;
      }
    }
    if (term === 'html_tag') {
      const match = /^<(\/?)([a-z][a-z0-9-]*)\b/iu.exec(raw());
      if (!match) continue;
      const tag = match[2].toLowerCase();
      if (hidden.includes(tag)) {
        if (!match[1]) suppressed.push(tag);
        else if (suppressed.at(-1) === tag) suppressed.pop();
      } else if (!suppressed.length && (tag === 'br' || blocks.includes(tag))) boundary(range, tag === 'br');
      continue;
    }
    if (term.startsWith('list_marker_')) {
      marker = range;
      continue;
    }
    const block = markdownBlocks.includes(term);
    if (block && !suppressed.length) {
      boundary(marker ?? { start, end: start });
      if (marker && options.listBullet) emit(options.listBullet, marker, false);
      marker = undefined;
    }
    if (term === 'html_block') {
      const html = raw();
      const parts = projectHtml(parseProgrammingLanguage(html, 'HTML'), html, options);
      if (!suppressed.length) {
        for (const part of parts) {
          emit(part.text, { start: start + part.range.start, end: start + part.range.end }, false);
        }
      }
      continue;
    }
    if (term === 'hard_line_break') {
      if (!suppressed.length) boundary(range, true);
      continue;
    }
    if (term === 'entity_reference' || term === 'numeric_character_reference') {
      const spelling = raw();
      const decoded = options.decodeEntities !== false && decodeHtmlReference(spelling, entities, numericReplacements);
      if (!suppressed.length) emit(decoded && decoded[0] === spelling.length ? decoded[1] : spelling, range);
      continue;
    }
    if (term === 'backslash_escape' || term === 'uri_autolink' || term === 'email_autolink') {
      const inner = { start: start + 1, end: term === 'backslash_escape' ? end : end - 1 };
      if (!suppressed.length) emit(decoder.decode(bytes.subarray(inner.start, inner.end)), inner);
      continue;
    }
    const labelsOnly = markdownLabels.includes(term);
    const children = link.references();
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = network.link(children[index]);
      if (labelsOnly && !['link_text', 'image_description'].includes(child?.metadata().term)) continue;
      stack.push([child, inline || block]);
    }
  }
  return result;
}
