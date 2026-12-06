import { markupReader, projectHtml, projectWordprocessingMarkup } from './document-markup.js';
import { readDocumentPackage } from './open-packaging-conventions.js';
import { readPdfDocumentText } from './pdf-document-text.js';
import { canonicalProgrammingLanguage, parseProgrammingLanguage } from './programming-language-parser.js';
import { ByteRange, LinkFlags, LinkMetadata, LinkType, Point, SourceSpan } from './primitives.js';
import { sourceBoundaries } from './source-boundaries.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const projectedText = 'document text segment';
const projectedOrigin = 'document text origin';

function semantic(network, terms, references, span, flags) {
  const [term, definition, language] = terms;
  return network.insertLink(references, new LinkMetadata({
    linkType: LinkType.Semantic, term, definition, language, span, flags, named: true,
  }));
}

function byteSpan(start, end) {
  return new SourceSpan(new ByteRange(start, end), new Point(0, start), new Point(0, end));
}

function spanOf(bounds, { start, end }) {
  const from = bounds.get(start);
  const to = bounds.get(end);
  return new SourceSpan(new ByteRange(from.byte, to.byte), new Point(from.row, from.column), new Point(to.row, to.column));
}

function insertDerivedTree(network, tree, read, span, parent) {
  const visit = (node) => {
    const kind = node.term;
    const value = node.children.length === 0 ? read(node) : undefined;
    const children = node.children.map(visit);
    if (node === tree) children.unshift(parent);
    const id = semantic(network, [kind, value], children, span(node));
    for (const [index, child] of node.children.entries()) {
      if (child.field) network.insertFieldRelation(id, child.field, children[index + (node === tree ? 1 : 0)]);
    }
    return id;
  };
  return visit(tree);
}

function insertText(network, document, language, segments, span, sourceFor) {
  for (const { text, range, origin, encoded } of segments) {
    const source = encoded ? sourceFor(encoded) : document;
    const refs = source ? [source] : [];
    if (origin) refs.push(semantic(network, [projectedOrigin, origin.name], refs, byteSpan(origin.start, origin.end)));
    semantic(network, [projectedText, text, language], refs, span(range));
  }
}

export function attachPdfDocumentText(network, root, source, decode, byteString) {
  const { derived, segments } = readPdfDocumentText(source, decode, byteString);
  if (!derived.length && !segments.length) return;
  const bounds = sourceBoundaries(source, byteString);
  const span = (range) => spanOf(bounds, range);
  const originals = new Map();
  for (const link of network.links()) {
    const { linkType, term, span } = link.metadata();
    if (linkType === LinkType.Syntax && (term === 'stream_data' || term === 'content_stream')) {
      originals.set(span.byteRange.start, link.id());
    }
  }
  const originFor = (data) => originals.get(span(data).byteRange.start) ?? root;
  for (const item of derived) {
    const nodeBounds = sourceBoundaries(item.text);
    insertDerivedTree(network, item.tree, ({ start, end }) => item.text.slice(start, end),
      (range) => spanOf(nodeBounds, range), originFor(item.source));
  }
  insertText(network, root, 'PDF', segments, span, originFor);
}

export function parseDocumentPackage(network, source, bytes, language) {
  const languageLink = network.insertTypedPoint(LinkType.Language, language);
  const archive = network.insertLink([languageLink], new LinkMetadata({
    linkType: LinkType.Document, term: 'document package', language, named: true,
    span: byteSpan(0, bytes.length),
  }));
  const raw = network.insertSourceToken(language, source, byteSpan(0, bytes.length));
  const parts = readDocumentPackage(bytes);
  if (!parts) {
    semantic(network, ['ERROR', 'Invalid or unsupported OPC ZIP package', language], [archive, raw],
      byteSpan(0, bytes.length), LinkFlags.error());
    return network;
  }
  const textParts = parts.filter(({ name }) => /^word\/(?:document|header[^/]*|footer[^/]*|footnotes|endnotes)\.xml$/iu.test(name));
  const rank = ({ name }) => name === 'word/document.xml' ? 0
    : /\/header/iu.test(name) ? 1 : /\/footer/iu.test(name) ? 2 : 3;
  textParts.sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name === b.name ? 0 : 1));
  const sourceLinks = new Map();
  for (const part of parts) {
    sourceLinks.set(part, semantic(network, ['document part', part.name, language], [archive, raw], byteSpan(part.start, part.end)));
  }
  let previousPart;
  for (const part of textParts) {
    const partLink = sourceLinks.get(part);
    const parsed = parseProgrammingLanguage(part.text, 'DOCX');
    if (parsed.tree.flags.hasError) {
      semantic(network, ['ERROR', 'Malformed WordprocessingML part', language], [partLink],
        byteSpan(part.start, part.end), LinkFlags.error());
      continue;
    }
    const { read } = markupReader(parsed, part.text);
    insertDerivedTree(network, parsed.tree, read, (node) => node.span, partLink);
    const projection = projectWordprocessingMarkup(parsed, part.text);
    if (!projection.length) continue;
    if (previousPart) {
      semantic(network, [projectedText, '\n', 'DOCX'], [partLink], byteSpan(part.start, part.start));
    }
    const segments = projection.map(({ text, range }) => ({ text, range,
      origin: { name: part.name, start: range.start, end: range.end } }));
    insertText(network, partLink, 'DOCX', segments, ({ start, end }) => part.direct
      ? byteSpan(part.start + start, part.start + end) : byteSpan(part.start, part.end));
    previousPart = part;
  }
  return network;
}

export function isDocumentPackage(source) {
  return source.startsWith('PK\x03\x04') || source.startsWith('PK\x05\x06');
}

export function documentByteString(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

export function documentText(network, options) {
  const links = network.links();
  const stored = links.filter((link) => {
    const { linkType, term } = link.metadata();
    return linkType === LinkType.Semantic && term === projectedText;
  });
  let segments;
  if (stored.length) {
    segments = stored.map((link) => {
      const { definition: text, span } = link.metadata();
      const origin = link.references().map((id) => network.link(id)?.metadata()).find((meta) => meta?.term === projectedOrigin);
      return { text, range: span.byteRange,
        origin: origin && { name: origin.definition, ...origin.span.byteRange } };
    });
  } else {
    const [grammar] = network.parseGrammars();
    const language = grammar && canonicalProgrammingLanguage(grammar.language);
    if (language !== 'HTML' && language !== 'DOCX') return { text: '', map: [] };
    const source = network.reconstructText();
    if (language === 'DOCX' && isDocumentPackage(source)) return { text: '', map: [] };
    const parsed = parseProgrammingLanguage(source, language);
    segments = language === 'HTML' ? projectHtml(parsed, source, options) : projectWordprocessingMarkup(parsed, source);
  }
  let offset = 0;
  const map = [];
  const text = segments.map((segment) => {
    const end = offset + encoder.encode(segment.text).length;
    if (end > offset) map.push({ textStart: offset, textEnd: end,
      sourceStart: segment.range.start, sourceEnd: segment.range.end,
      ...(segment.origin && { origin: segment.origin }) });
    offset = end;
    return segment.text;
  }).join('');
  return { text, map };
}

export function decodeDocumentMarkup(bytes) {
  return decoder.decode(bytes);
}
