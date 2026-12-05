// Lossless serialization of a link network to and from Links Notation text.
//
// Mirrors `rust/src/lino_serialization.rs`: every link becomes one statement
//
//   (<id>: <ref> ... (meta: (t: <type>) (n: <0|1>) (term: <pct>) ...))
//
// keyed by its numeric id. String payloads are percent-encoded as single
// reference tokens. A declared name is stored separately from the display term.
// Both runtimes write byte-identical text for the same network and read each
// other's output back into the same links, terms and metadata.

import { Parser } from 'links-notation';

import { metadataFields, parseStatusMasks } from './link-network-vocabulary.js';

import {
  ByteRange,
  LinkFlags,
  LinkId,
  LinkMetadata,
  LinkType,
  Point,
  SourceSpan,
} from './primitives.js';

import { LinoSerializationError, linkTypeFromToken, percentDecode, structureError } from './lino-serialization-write.js';
export { LinoSerializationError, linkTypeToken, linkTypeFromToken, percentEncode, percentDecode, encodeLinkStatement, encodeNetworkLino } from './lino-serialization-write.js';

/** Whether parsed Links Notation statements use the canonical `meta` sublink form. */
export function hasMetaSublinks(statements) {
  return statements.some((statement) => (
    (statement.values ?? []).some((value) => value.id === metadataFields.envelope && (value.values ?? []).length > 0)
  ));
}

/** Parses Links Notation text the way the canonical reader does (comments off). */
export function parseLinoStatements(source) {
  try {
    return new Parser({ comments: false }).parse(source);
  } catch (error) {
    throw new LinoSerializationError('parse', error.message);
  }
}

function parseNumber(value, message) {
  if (value === undefined || value === null || !/^\d+$/.test(String(value))) {
    throw structureError(message(value));
  }
  return Number(value);
}

function parseLinkId(value) {
  try {
    if (typeof value !== 'string' || !/^\d+$/u.test(value)) throw new TypeError('invalid numeric token');
    return LinkId.from(value).asU64();
  }
  catch { throw structureError(`invalid link id \`${value}\``); }
}

function numericIdentity(token) {
  return typeof token === 'string' && /^\d+$/u.test(token);
}

function startsWithNumber(token) {
  return /^[+-]?(?:\d|\.\d)/u.test(token);
}

function identityName(token) {
  if (startsWithNumber(token)) throw structureError(`invalid link id \`${token}\``);
  return token.startsWith('~') ? percentDecode(token.slice(1)) : token;
}

/** Whether the document uses symbolic identities anywhere in its flat links. */
export function hasNamedIdentities(statements) {
  const symbolic = token => typeof token === 'string' && !startsWithNumber(token);
  return statements.some(statement => symbolic(statement.id)
    || statement.values.some(value => value.values.length === 0 && symbolic(value.id)));
}

/** Resolve all declarations before connecting references, including cycles. */
export function decodeNamedStatements(statements) {
  const names = new Map();
  const used = new Set();
  const declared = new Set();
  for (const statement of statements) {
    if (typeof statement.id !== 'string' || statement.id.length === 0) {
      throw structureError('top-level statement must be an identified link');
    }
    const identity = numericIdentity(statement.id) ? parseLinkId(statement.id) : identityName(statement.id);
    if (declared.has(identity)) throw structureError(`duplicate link id \`${statement.id}\``);
    declared.add(identity);
    if (typeof identity === 'number') used.add(identity);
    for (const value of statement.values) {
      if (value.values.length === 0 && numericIdentity(value.id)) used.add(parseLinkId(value.id));
    }
  }
  let next = 1;
  for (const identity of declared) {
    if (typeof identity === 'number') continue;
    while (used.has(next)) next += 1;
    names.set(identity, next++);
  }
  const resolve = (token) => {
    if (numericIdentity(token)) return parseLinkId(token);
    const id = names.get(identityName(token));
    if (id === undefined) throw structureError(`unresolved link name \`${token}\``);
    return id;
  };
  return statements.map(statement => decodeStatement(statement, resolve, true));
}

/**
 * Decodes canonical statements into `{ id, references, metadata, registered, name }`
 * records. Throws `LinoSerializationError` on the same inputs Rust's
 * `LinkNetwork::from_lino` rejects.
 */
export function decodeCanonicalStatements(statements) {
  const records = statements.map(statement => decodeStatement(statement, parseLinkId, false));
  if (records.some(({ name }) => name !== undefined)) {
    const identifiers = new Set();
    const names = new Set();
    for (const { id, name } of records) {
      if (identifiers.has(id)) throw structureError(`duplicate link id \`${id}\``);
      identifiers.add(id);
      if (name === undefined) continue;
      if (names.has(name)) throw structureError(`duplicate declared name \`${name}\``);
      names.add(name);
    }
  }
  return records;
}

function decodeStatement(statement, resolve, namedProfile) {
  if (statement.id === null || statement.id === undefined || (!namedProfile && statement.values.length === 0)) {
    throw structureError('top-level statement must be an identified link');
  }
  const id = resolve(statement.id);
  const references = [];
  let metaFields;
  for (const value of statement.values) {
    if (value.values.length === 0 && value.id !== null) {
      references.push(resolve(value.id));
    } else if (value.id === metadataFields.envelope) {
      if (namedProfile && metaFields) throw structureError('duplicate meta sublink');
      metaFields = value.values;
    } else {
      throw structureError('statement values must be references or a meta sublink');
    }
  }
  const name = numericIdentity(statement.id) ? undefined : identityName(statement.id);
  if (metaFields) {
    const { metadata, registered, declaredName } = decodeMeta(metaFields, namedProfile);
    return { id, references, metadata, registered, name: name ?? declaredName };
  }
  if (!namedProfile) throw structureError('statement is missing its meta sublink');
  const registered = name !== undefined;
  let metadata = LinkMetadata.new().withLinkType(references.length ? LinkType.Relation : LinkType.Concept);
  if (registered) metadata = metadata.withNamed(true).withTerm(name);
  return { id, references, metadata, registered, name };
}

function decodeMeta(fields, namedProfile) {
  let metadata = LinkMetadata.new();
  let registered = false;
  let declaredName;
  let bits = 0;
  for (const field of fields) {
    if (field.id === null || field.id === undefined || field.values.length === 0) {
      throw structureError('meta field must be an identified link');
    }
    switch (field.id) {
      case metadataFields.role:
        metadata = metadata.withLinkType(linkTypeFromToken(singleReference(field)));
        break;
      case metadataFields.named:
        metadata = metadata.withNamed(singleReference(field) === '1');
        break;
      case metadataFields.term:
        metadata = metadata.withTerm(percentDecode(singleReference(field)));
        break;
      case metadataFields.definition:
        metadata = metadata.withDefinition(percentDecode(singleReference(field)));
        break;
      case metadataFields.language:
        metadata = metadata.withLanguage(percentDecode(singleReference(field)));
        break;
      case metadataFields.span:
        metadata = metadata.withSpan(parseSpan(field.values));
        break;
      case metadataFields.flags: {
        const text = singleReference(field);
        bits = /^\d+$/.test(text) ? Number(text) : Number.NaN;
        if (!Number.isInteger(bits) || bits > 255) {
          throw structureError(`invalid flags value \`${text}\``);
        }
        break;
      }
      case metadataFields.registered:
        registered = true;
        break;
      case metadataFields.declaredName:
        if (namedProfile || declaredName !== undefined) throw structureError('unexpected declared name field');
        declaredName = percentDecode(singleReference(field));
        break;
      default:
        throw structureError(`unknown meta field \`${field.id}\``);
    }
  }
  if (bits !== 0) {
    metadata = metadata.withFlags(new LinkFlags({
      isError: (bits & parseStatusMasks.isError) !== 0,
      hasError: (bits & (parseStatusMasks.isError | parseStatusMasks.hasError | parseStatusMasks.isMissing)) !== 0,
      isMissing: (bits & parseStatusMasks.isMissing) !== 0,
      isExtra: (bits & parseStatusMasks.isExtra) !== 0,
    }));
  }
  return { metadata, registered, declaredName };
}

function singleReference(field) {
  if (field.values.length !== 1 || field.values[0].values.length !== 0) {
    throw structureError('meta field must hold exactly one reference');
  }
  return field.values[0].id;
}

function parseSpan(values) {
  if (values.length !== 6) {
    throw structureError('span field requires six numbers');
  }
  const numbers = values.map((value) => {
    if (value.values.length !== 0) {
      throw structureError('span field values must be numbers');
    }
    return parseNumber(value.id, (text) => `invalid span number \`${text}\``);
  });
  return new SourceSpan(
    new ByteRange(numbers[0], numbers[1]),
    new Point(numbers[2], numbers[3]),
    new Point(numbers[4], numbers[5]),
  );
}
