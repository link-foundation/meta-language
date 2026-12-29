// Search full-source scalar boundaries while running the selected production
// in the native grammar executor. Match and capture offsets use UTF-16.
import { readFileSync } from 'node:fs';
import { pestBuiltinExpression } from '../pest-built-ins.js';
import { LinkType } from '../primitives.js';
import { readStructuredDataLino } from '../structured-data-links.js';
import { decodeAt, encodeText, textOf } from './text.js';

let wordRanges;
function isWord(codePoint) {
  wordRanges ??= readStructuredDataLino(readFileSync(new URL('../data/grammar-search-word-properties.lino', import.meta.url), 'utf8'))
    .map(name => pestBuiltinExpression(name).items.map(({ start, end }) => [start.codePointAt(0), end.codePointAt(0)]));
  return wordRanges.some(ranges => {
    let low = 0;
    let high = ranges.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const [start, end] = ranges[middle];
      if (codePoint < start) high = middle;
      else if (codePoint > end) low = middle + 1;
      else return true;
    }
    return false;
  });
}

function scalarBoundary(bytes, position) {
  return position === bytes.length || (bytes[position] & 0xc0) !== 0x80;
}

function wordBoundary(bytes, position) {
  if (position === 0 || position === bytes.length) return true;
  let previous = position - 1;
  while (!scalarBoundary(bytes, previous)) previous -= 1;
  return !isWord(decodeAt(bytes, previous).codePoint) || !isWord(decodeAt(bytes, position).codePoint);
}

// Store one scalar-aligned checkpoint per page, extending the index only
// to the furthest offset requested. Nested capture spans can go backwards.
function utf16Offsets(bytes) {
  const pageSize = 256;
  const checkpoints = [[0, 0]];
  return offset => {
    const page = Math.floor(offset / pageSize);
    while (checkpoints.length <= page) {
      let [position, units] = checkpoints.at(-1);
      const next = checkpoints.length * pageSize;
      while (position < next) {
        const { codePoint, length } = decodeAt(bytes, position);
        if (position + length > next) break;
        position += length;
        units += codePoint > 0xffff ? 2 : 1;
      }
      checkpoints.push([position, units]);
    }
    let [position, units] = checkpoints[page];
    while (position < offset) {
      const { codePoint, length } = decodeAt(bytes, position);
      position += length;
      units += codePoint > 0xffff ? 2 : 1;
    }
    return units;
  };
}

export function searchGrammar(source, bytes, options, probe) {
  const hits = [];
  const offset = utf16Offsets(bytes);
  const permits = position => scalarBoundary(bytes, position) && (!options.wordBoundaries || wordBoundary(bytes, position));
  const span = (from, to) => {
    const start = offset(from);
    const end = offset(to);
    return { start, end, text: source.slice(start, end) };
  };
  for (let position = 0; position <= bytes.length;) {
    const outcome = permits(position) ? probe(position, permits) : null;
    if (outcome) {
      const captures = Object.fromEntries([...outcome.captures].map(([rule, ranges]) =>
        [rule, ranges.map(([start, end]) => span(start, end))]));
      const hit = { ...span(position, outcome.end), tree: outcome.tree, captures };
      if (outcome.sourcePlanes) hit.sourcePlanes = outcome.sourcePlanes;
      hits.push(hit);
      if (!options.overlapping && outcome.end > position) {
        position = outcome.end;
        continue;
      }
    }
    if (position === bytes.length) break;
    position += decodeAt(bytes, position).length;
  }
  return hits;
}

export function captureSearchRules(root, names, bytes) {
  const captures = new Map([...names].map(name => [name, []]));
  if (captures.size === 0) return captures;
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node.type === 'node' || node.type === 'token') {
      const ranges = captures.get(node.rule ?? node.kind);
      if (ranges && scalarBoundary(bytes, node.start) && scalarBoundary(bytes, node.end)) ranges.push([node.start, node.end]);
    }
    const children = node.sourceChildren ?? node.children ?? (node.root ? [node.root] : []);
    for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
  }
  return captures;
}

function ownedSourceText(network, root, language) {
  const foldLanguage = name => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());
  const sourceLanguage = foldLanguage(language);
  const active = new Set();
  const chunks = [];
  const pending = [[root.value, false]];
  while (pending.length > 0) {
    const [id, leaving] = pending.pop();
    if (leaving) {
      active.delete(id);
      continue;
    }
    if (active.has(id)) continue;
    const link = network.link(id);
    const metadata = link?.metadata();
    if (!metadata || metadata.flags.isMissing) continue;
    if (metadata.language !== undefined && metadata.language !== language
      && foldLanguage(metadata.language) !== sourceLanguage) continue;
    if (metadata.linkType === LinkType.SourceToken) {
      chunks.push(metadata.term ?? '');
      continue;
    }
    active.add(id);
    pending.push([id, true]);
    const children = [...new Set(link.references().map(reference => reference.value))];
    for (let index = children.length - 1; index >= 0; index -= 1) pending.push([children[index], false]);
  }
  return chunks.join('');
}

// Prefer text owned by the selected link. Links that only refer to a source
// interval share the reconstructed source for their language.
export function searchNetwork(network, query, options, findAll) {
  const sources = new Map();
  const hits = [];
  const seen = new Set();
  for (const match of network.find(query)) {
    const selected = options.capture === undefined ? [match.linkId] : match.captures.all(options.capture);
    for (const linkId of selected) {
      if (seen.has(linkId.value)) continue;
      seen.add(linkId.value);
      const metadata = network.link(linkId)?.metadata();
      if (!metadata || metadata.flags.isMissing) continue;
      let text = metadata.term;
      const container = metadata.linkType === LinkType.Syntax
        || metadata.linkType === LinkType.Document || metadata.linkType === LinkType.Region;
      if (container && metadata.language) text = ownedSourceText(network, linkId, metadata.language);
      if (metadata.linkType !== LinkType.SourceToken && metadata.span && metadata.language) {
        const { start, end } = metadata.span.byteRange;
        if (!container || encodeText(text).length !== end - start) {
          if (!sources.has(metadata.language)) sources.set(metadata.language, encodeText(network.renderSource(metadata.language)));
          const source = sources.get(metadata.language);
          text = end <= source.length && scalarBoundary(source, start) && scalarBoundary(source, end)
            ? textOf(source, start, end) ?? undefined : undefined;
        }
      }
      if (text === undefined) continue;
      for (const matched of findAll(text, options)) hits.push({ linkId, matched });
    }
  }
  return hits;
}
