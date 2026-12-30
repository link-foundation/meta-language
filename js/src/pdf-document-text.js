import { parsePdfContentCst, parsePdfCst } from './pdf-grammar.js';
import { decodePdfStream } from './pdf-stream-filters.js';
import { decodePdfGlyphs, pdfSimpleEncoding, readPdfString, readPdfUnicodeMap } from './pdf-text-encoding.js';

const stringTerms = ['literal_string', 'hex_string'];
const maximumStreamBytes = 16 * 1024 * 1024;
const maximumDocumentBytes = 64 * 1024 * 1024;
const pdfSpace = /[\0\t\n\f\r ]+/u;

// Content and font data derive from the same COS tree that supplies the
// lossless network. Retain the encoded extent whenever decoding changes it.
export function readPdfDocumentText(source, file, decodeStreams) {
  const objects = new Map();
  const streams = new Map();
  const derived = [];
  const segments = [];
  const decoded = new Map();
  let decodedBytes = 0;
  // Charge cached streams on every visit, including repeated Form XObjects.
  let remainingForms = 10000;
  let remainingTraversal = maximumDocumentBytes;
  let remainingOutput = maximumDocumentBytes;
  let exhausted = false;
  const read = ({ start, end }, plane = source) => plane.slice(start, end);
  const field = (node, name) => node?.children.find((child) => child.field === name);
  const name = (node, plane = source) => node?.term === 'name'
    ? read(node, plane).slice(1).replace(/#([\da-fA-F]{2})/gu, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    : undefined;
  const ref = (number, generation) => `${Number(number)} ${Number(generation)}`;
  for (const child of file.children) {
    if (child.term !== 'indirect_object') continue;
    const number = field(child, 'object_number');
    const generation = field(child, 'generation');
    const value = field(child, 'value');
    if (number && generation && value && !value.isMissing) {
      objects.set(ref(read(number), read(generation)), { node: value, plane: source });
    }
  }
  const resolve = (node, plane = source) => {
    const seen = new Set();
    while (node?.term === 'indirect_reference') {
      const numbers = node.children.filter((child) => child.term === 'integer');
      if (numbers.length !== 2) return undefined;
      const key = ref(read(numbers[0], plane), read(numbers[1], plane));
      if (seen.has(key) || seen.size === 64) return undefined;
      seen.add(key);
      ({ node, plane } = objects.get(key) ?? {});
    }
    return node && { node, plane };
  };
  const items = (value) => value?.node.term === 'array'
    ? value.node.children.filter((child) => child.named && !child.extra && !child.isError)
      .map((child) => resolve(child, value.plane)).filter(Boolean)
    : [];
  const get = (value, key) => {
    if (!value) return undefined;
    const dictionary = value.node.term === 'stream' ? field(value.node, 'dictionary') : value.node;
    for (const child of dictionary?.children ?? []) {
      if (child.term === 'dictionary_entry' && name(field(child, 'key'), value.plane) === key) {
        return resolve(field(child, 'value'), value.plane);
      }
    }
    return undefined;
  };
  const asName = (value) => value && name(value.node, value.plane);
  const asNumber = (value) => value?.node.term === 'integer' ? Number(read(value.node, value.plane)) : NaN;
  const streamText = (value) => {
    if (!value || value.node.term !== 'stream') return null;
    if (decoded.has(value.node)) return decoded.get(value.node);
    const data = field(value.node, 'data');
    if (!data) return null;
    const filter = get(value, 'Filter');
    const parameters = get(value, 'DecodeParms');
    const parameterValues = parameters?.node.term === 'array' ? items(parameters) : [parameters];
    let content = null;
    if (!filter) {
      content = read(data, value.plane);
    } else if (decodeStreams && !parameterValues.some((p) => asNumber(get(p, 'Predictor')) > 1)) {
      const filters = filter.node.term === 'array' ? items(filter).map(asName) : [asName(filter)];
      const maximum = Math.min(maximumStreamBytes, maximumDocumentBytes - decodedBytes);
      if (maximum > 0) {
        const earlyChanges = parameterValues.map((p) => {
          const value = get(p, 'EarlyChange');
          return value ? asNumber(value) : 1;
        });
        content = decodePdfStream(read(data, value.plane), filters, maximum, earlyChanges);
        if (content !== null) decodedBytes += content.length;
      }
    }
    const result = content === null ? null : { content, data, filtered: Boolean(filter) };
    decoded.set(value.node, result);
    return result;
  };

  // PDF 1.5+ writers can store page dictionaries, resources and fonts inside
  // an object stream. Each relative object offset is bounded by the payload.
  for (const value of [...objects.values()]) {
    if (value.node.term !== 'stream' || asName(get(value, 'Type')) !== 'ObjStm') continue;
    const first = asNumber(get(value, 'First'));
    const count = asNumber(get(value, 'N'));
    const body = streamText(value)?.content;
    if (!body || !Number.isSafeInteger(first) || first < 0 || first >= body.length
      || !Number.isSafeInteger(count) || count < 0 || count > 10000) continue;
    const header = body.slice(0, first).trim().split(pdfSpace).map(Number);
    if (header.length !== count * 2 || !header.every((number) => Number.isSafeInteger(number) && number >= 0)) continue;
    for (let index = 0; index < count; index += 1) {
      const start = first + header[index * 2 + 1];
      const end = index === count - 1 ? body.length : first + header[index * 2 + 3];
      if (start >= end || end > body.length) continue;
      const plane = `%PDF-1.7\n1 0 obj\n${body.slice(start, end)}\nendobj\n%%EOF\n`;
      const wrapped = parsePdfCst(plane).children.find((child) => child.term === 'indirect_object');
      const node = field(wrapped, 'value');
      if (node && !node.hasError && node.term !== 'stream') {
        const key = ref(header[index * 2], 0);
        if (!objects.has(key)) objects.set(key, { node, plane });
      }
    }
  }

  const fontDecoders = new Map();
  function fontDecoder(font) {
    const cached = fontDecoders.get(font?.node);
    if (cached) return cached;
    const encoding = get(font, 'Encoding');
    const identity = asName(get(font, 'Subtype')) === 'Type0';
    const baseFont = asName(get(font, 'BaseFont'))?.split('+').at(-1);
    const fallback = baseFont === 'Symbol' ? 'SymbolSetEncoding'
      : baseFont === 'ZapfDingbats' ? 'ZapfDingbatsEncoding' : 'StandardEncoding';
    const differences = new Map();
    let code = -1;
    for (const item of items(get(encoding, 'Differences'))) {
      if (item.node.term === 'integer') code = asNumber(item);
      else if (item.node.term === 'name' && code >= 0 && code <= 255) differences.set(code++, asName(item));
    }
    const simple = pdfSimpleEncoding(asName(encoding) ?? asName(get(encoding, 'BaseEncoding')) ?? fallback, differences);
    const cmap = streamText(get(font, 'ToUnicode'));
    const unicode = cmap ? readPdfUnicodeMap(cmap.content) : null;
    const decoder = (text) => decodePdfGlyphs(text, unicode, identity, simple);
    fontDecoders.set(font?.node, decoder);
    return decoder;
  }

  function content(value) {
    const body = streamText(value);
    if (!body) return null;
    remainingTraversal -= body.content.length;
    if (remainingTraversal < 0) {
      exhausted = true;
      return null;
    }
    if (streams.has(value.node)) return streams.get(value.node);
    const tree = body.data.term === 'content_stream' ? body.data : parsePdfContentCst(body.content);
    if (!tree) return null;
    const plane = body.data === tree ? value.plane : body.content;
    const shift = body.data === tree ? 0 : body.data.start;
    if (body.filtered) derived.push({ tree, text: plane, source: body.data });
    const stream = { ...body, plane, tree, shift };
    streams.set(value.node, stream);
    return stream;
  }

  let pending;
  function emit(text, anchor) {
    if (!text || exhausted) return;
    remainingOutput -= Buffer.byteLength(text) + (pending ? 1 : 0);
    if (remainingOutput < 0) {
      exhausted = true;
      return;
    }
    if (pending && segments.length) segments.push({ ...pending, text: pending.text });
    pending = undefined;
    segments.push({ ...anchor, text });
  }
  function traverseStream(value, resources, state, active) {
    if (exhausted || active.has(value.node) || active.size >= 32) return;
    if (active.size && --remainingForms < 0) {
      exhausted = true;
      return;
    }
    const data = content(value);
    if (!data) return;
    active.add(value.node);
    const { tree, plane, shift, filtered } = data;
    const anchor = (node) => filtered
      ? { range: data.data, origin: { name: 'PDF stream', start: node.start, end: node.end }, encoded: data.data }
      : { range: { start: node.start + shift, end: node.end + shift }, encoded: data.data };
    const line = (node) => { if (segments.length) pending = { ...anchor(node), text: '\n' }; };
    function show(token) {
      if (token && stringTerms.includes(token.term)) {
        emit(fontDecoder(state.font)(readPdfString(read(token, plane))), anchor(token));
      }
    }
    for (const operation of tree.children) {
      if (exhausted) break;
      if (operation.term !== 'operation') continue;
      const operator = field(operation, 'operator');
      if (!operator) continue;
      const word = read(operator, plane);
      const operands = operation.children.filter((child) => child.field === 'operand');
      if (word === 'q') {
        state.savedFonts.push(state.font);
      } else if (word === 'Q') {
        if (state.savedFonts.length) state.font = state.savedFonts.pop();
      } else if (word === 'Do') {
        const form = get(get(resources, 'XObject'), name(operands[0], plane));
        if (form && asName(get(form, 'Subtype')) === 'Form') {
          traverseStream(form, get(form, 'Resources') ?? resources, { ...state, savedFonts: [] }, active);
        }
      } else if (word === 'BT') {
        state.inText = true;
      } else if (word === 'ET') {
        state.inText = false;
        line(operator);
      } else if (state.inText) {
        switch (word) {
          case 'Tf': state.font = get(get(resources, 'Font'), name(operands[0], plane)); break;
          case 'Td': case 'TD':
            if (operands[1] && Number(read(operands[1], plane)) !== 0) line(operator);
            break;
          case 'Tm': {
            const baseline = operands[5] && Number(read(operands[5], plane));
            if (state.baseline !== undefined && baseline !== state.baseline) line(operator);
            state.baseline = baseline;
            break;
          }
          case 'T*': line(operator); break;
          case "'": case '"': line(operands.at(-1) ?? operator); show(operands.at(-1)); break;
          case 'Tj': show(operands[0]); break;
          case 'TJ':
            for (const item of operands[0]?.children ?? []) {
              if ((item.term === 'integer' || item.term === 'real') && Number(read(item, plane)) <= -250 && !pending) {
                pending = { ...anchor(item), text: ' ' };
              } else show(item);
            }
            break;
          default: break;
        }
      }
    }
    active.delete(value.node);
  }

  const pages = [];
  const visited = new Set();
  function visitPage(value, inherited, depth) {
    if (!value || depth >= 64 || visited.has(value.node)) return;
    visited.add(value.node);
    const resources = get(value, 'Resources') ?? inherited;
    if (asName(get(value, 'Type')) === 'Page') pages.push({ value, resources });
    else for (const child of items(get(value, 'Kids'))) visitPage(child, resources, depth + 1);
  }
  let catalog;
  for (const child of file.children.toReversed()) {
    const node = child.term === 'trailer' ? field(child, 'dictionary') : field(child, 'value');
    const trailer = node && { node, plane: source };
    if (child.term !== 'trailer' && asName(get(trailer, 'Type')) !== 'XRef') continue;
    catalog = get(trailer, 'Root');
    if (catalog) break;
  }
  catalog ??= [...objects.values()].find((value) => asName(get(value, 'Type')) === 'Catalog');
  visitPage(get(catalog, 'Pages'), undefined, 0);
  if (pages.length) {
    for (const { value, resources } of pages) {
      const contents = get(value, 'Contents');
      const state = { savedFonts: [] };
      const parts = contents?.node.term === 'array' ? items(contents) : contents ? [contents] : [];
      for (const part of parts) traverseStream(part, resources, state, new Set());
      if (segments.length) pending = { ...segments.at(-1), text: '\n' };
    }
  } else {
    for (const value of objects.values()) {
      if (value.node.term !== 'stream' || (get(value, 'Type') && asName(get(value, 'Subtype')) !== 'Form') || get(value, 'Length1')) continue;
      traverseStream(value, get(value, 'Resources'), { savedFonts: [] }, new Set());
    }
  }
  return { segments: exhausted ? [] : segments, derived };
}
