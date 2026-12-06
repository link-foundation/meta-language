import { inflateRawSync } from 'node:zlib';

// Limits apply to the decoded document, including all XML parts retained in
// the network. The central directory supplies sizes even with data descriptors.
const maximumPartBytes = 16 * 1024 * 1024;
const maximumDecodedBytes = 64 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value;
});

export function readDocumentPackage(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const short = (at) => data.getUint16(at, true);
  const word = (at) => data.getUint32(at, true);
  const minimum = Math.max(0, bytes.length - 22 - 65535);
  let end = bytes.length - 22;
  while (end >= minimum && (word(end) !== 0x06054b50 || end + 22 + short(end + 20) !== bytes.length)) end -= 1;
  if (end < minimum || short(end + 4) !== 0 || short(end + 6) !== 0) return null;
  const count = short(end + 10);
  if (count !== short(end + 8) || count === 65535) return null;
  const start = word(end + 16);
  if (start + word(end + 12) !== end) return null;

  const parts = [];
  const names = new Set();
  let decodedBytes = 0;
  let cursor = start;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || word(cursor) !== 0x02014b50 || short(cursor + 34) !== 0) return null;
    const flags = short(cursor + 8);
    const method = short(cursor + 10);
    const checksum = word(cursor + 16);
    const compressedSize = word(cursor + 20);
    const size = word(cursor + 24);
    const nameSize = short(cursor + 28);
    const local = word(cursor + 42);
    const nameStart = cursor + 46;
    cursor = nameStart + nameSize + short(cursor + 30) + short(cursor + 32);
    if (cursor > end || local + 30 > start || word(local) !== 0x04034b50) return null;
    if (short(local + 6) !== flags || short(local + 8) !== method || short(local + 26) !== nameSize) return null;
    const encodedName = bytes.subarray(nameStart, nameStart + nameSize);
    const payload = local + 30 + nameSize + short(local + 28);
    const payloadEnd = payload + compressedSize;
    if (payloadEnd > start || encodedName.some((value, i) => value !== bytes[local + 30 + i])) return null;
    if (!(flags & 8) && (word(local + 14) !== checksum || word(local + 18) !== compressedSize || word(local + 22) !== size)) return null;
    // OPC XML part names use URI spellings. Non-XML payloads stay in the
    // original ZIP byte layer, so images and fonts need no allocation here.
    let name;
    try { name = utf8.decode(encodedName); } catch { continue; }
    if (!/\.(?:xml|rels)$/iu.test(name)) continue;
    if (names.has(name) || /(^|\/)(?:\.{0,2})(?:\/|$)/u.test(name) || name.includes('\\')) return null;
    names.add(name);
    if ((flags & 0x2041) || size > maximumPartBytes || decodedBytes + size > maximumDecodedBytes) return null;
    const encoded = bytes.subarray(payload, payloadEnd);
    const content = decodePart(encoded, method, size);
    if (content === null || crc32(content) !== checksum) return null;
    const decoded = decodeXml(content);
    if (decoded === null) return null;
    decodedBytes += size;
    parts.push({ name, text: decoded.text, start: payload, end: payloadEnd,
      textStart: method === 0 && decoded.byteOffset !== undefined ? payload + decoded.byteOffset : undefined });
  }
  return cursor === end && names.has('[Content_Types].xml') ? parts : null;
}

function decodePart(encoded, method, size) {
  if (method === 0) return encoded.length === size ? encoded : null;
  if (method !== 8) return null;
  try {
    const { buffer, engine } = inflateRawSync(encoded, { maxOutputLength: Math.max(1, size), info: true });
    return buffer.length === size && engine.bytesWritten === encoded.length ? buffer : null;
  } catch {
    return null;
  }
}

function decodeXml(bytes) {
  let encoding;
  if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0)) encoding = 'utf-16le';
  if ((bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60)) encoding = 'utf-16be';
  try {
    if (encoding) return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes) };
    const byteOffset = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    return { text: utf8.decode(bytes.subarray(byteOffset)), byteOffset };
  } catch {
    return null;
  }
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
