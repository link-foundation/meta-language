// Canonical link writing and scalar escaping without a parser dependency.
import { LinkFlags, LinkId } from './primitives.js';
import { linkTypeTokens, metadataFields, parseStatusMasks } from './link-network-vocabulary.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const linkTypesByToken = new Map(
  Object.entries(linkTypeTokens).map(([linkType, token]) => [token, linkType]),
);

export class LinoSerializationError extends Error {
  constructor(kind, message) {
    super(kind === 'parse'
      ? `links-notation parse error: ${message}`
      : `serialization structure error: ${message}`);
    this.name = 'LinoSerializationError';
    this.kind = kind;
  }
}

export function structureError(message) {
  return new LinoSerializationError('structure', message);
}

/** The canonical token of a link type, as Rust's `Display for LinkType` writes it. */
export function linkTypeToken(linkType) {
  return Object.hasOwn(linkTypeTokens, linkType) ? linkTypeTokens[linkType] : String(linkType).toLowerCase();
}

/** The link type of a canonical token; throws on an unknown token. */
export function linkTypeFromToken(token) {
  const linkType = linkTypesByToken.get(token);
  if (linkType === undefined) {
    throw structureError(`unknown link type \`${token}\``);
  }
  return linkType;
}

/** Percent-encodes a string into a single escape-free Links Notation token. */
export function percentEncode(value) {
  const source = String(value);
  if (source.length === 0) {
    return '%';
  }
  if (/^[0-9A-Za-z_.-]+$/u.test(source)) return source;
  let encoded = '';
  for (const byte of textEncoder.encode(source)) {
    const unreserved = (byte >= 0x30 && byte <= 0x39)
      || (byte >= 0x41 && byte <= 0x5a)
      || (byte >= 0x61 && byte <= 0x7a)
      || byte === 0x2d || byte === 0x5f || byte === 0x2e;
    encoded += unreserved
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return encoded;
}

/** Reverses `percentEncode`. */
export function percentDecode(value) {
  if (value === '%') {
    return '';
  }
  if (typeof value === 'string' && /^[0-9A-Za-z_.-]+$/u.test(value)) return value;
  const bytes = [];
  for (let index = 0; index < value.length;) {
    if (value[index] === '%') {
      if (index + 2 >= value.length) {
        throw structureError('truncated percent escape');
      }
      const hex = value.slice(index + 1, index + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
        throw structureError('invalid percent escape digit');
      }
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
    } else {
      bytes.push(...textEncoder.encode(value[index]));
      index += 1;
    }
  }
  try {
    return textDecoder.decode(Uint8Array.from(bytes));
  } catch {
    throw structureError('percent escape is not valid UTF-8');
  }
}

function flagBits(flags) {
  return (flags.isError ? parseStatusMasks.isError : 0)
    | (flags.hasError ? parseStatusMasks.hasError : 0)
    | (flags.isMissing ? parseStatusMasks.isMissing : 0)
    | (flags.isExtra ? parseStatusMasks.isExtra : 0);
}

/** Writes one `(<id>: <refs> (meta: ...))` statement. */
export function encodeLinkStatement(id, references, metadata, registered = false) {
  return writeLinkStatement(id, references, metadata, registered, numericToken);
}

const numericToken = id => LinkId.from(id).asU64();

function writeLinkStatement(id, references, metadata, registered, tokenOf, declaredName) {
  let output = `(${tokenOf(id)}:`;
  for (const reference of references) {
    output += ` ${tokenOf(reference)}`;
  }
  output += ` (${metadataFields.envelope}:`;
  if (metadata.linkType !== undefined) {
    output += ` (${metadataFields.role}: ${linkTypeToken(metadata.linkType)})`;
  }
  output += ` (${metadataFields.named}: ${metadata.named ? 1 : 0})`;
  if (metadata.term !== undefined) {
    output += ` (${metadataFields.term}: ${percentEncode(metadata.term)})`;
  }
  if (metadata.definition !== undefined) {
    output += ` (${metadataFields.definition}: ${percentEncode(metadata.definition)})`;
  }
  if (metadata.language !== undefined) {
    output += ` (${metadataFields.language}: ${percentEncode(metadata.language)})`;
  }
  if (metadata.span) {
    const { byteRange, start, end } = metadata.span;
    output += ` (${metadataFields.span}: ${byteRange.start} ${byteRange.end} ${start.row} ${start.column} ${end.row} ${end.column})`;
  }
  const bits = flagBits(metadata.flags ?? LinkFlags.clean());
  if (bits !== 0) {
    output += ` (${metadataFields.flags}: ${bits})`;
  }
  if (registered) {
    output += ` (${metadataFields.registered}: 1)`;
  }
  if (declaredName !== undefined) {
    output += ` (${metadataFields.declaredName}: ${percentEncode(declaredName)})`;
  }
  return `${output}))`;
}

/** Serializes every link of a network, one statement per line, in id order. */
export function encodeNetworkLino(links, registeredIds, namedIdentifiers = false, declaredNames = new Map()) {
  const names = new Map();
  const encodeName = term => /^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(term) ? term : `~${percentEncode(term)}`;
  for (const [name, id] of declaredNames) {
    names.set(id.asU64(), namedIdentifiers ? encodeName(name) : name);
  }
  if (namedIdentifiers) {
    const usedNames = new Set(declaredNames.keys());
    for (const link of links) {
      const id = link.id().asU64();
      const term = link.metadata().term;
      if (names.has(id) || !registeredIds.has(id) || term === undefined || usedNames.has(term)) continue;
      usedNames.add(term);
      names.set(id, encodeName(term));
    }
  }
  const tokenOf = namedIdentifiers ? id => names.get(numericToken(id)) ?? numericToken(id) : numericToken;
  const chunks = [];
  let lines = [];
  for (const link of links) {
    const id = link.id().asU64();
    const declaredName = namedIdentifiers ? undefined : names.get(id);
    lines.push(`${writeLinkStatement(id, link.references(), link.metadata(), registeredIds.has(id), tokenOf, declaredName)}\n`);
    if (lines.length === 512) {
      chunks.push(lines.join(''));
      lines = [];
    }
  }
  if (lines.length > 0) chunks.push(lines.join(''));
  return chunks.join('');
}

