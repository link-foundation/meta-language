import { inflateSync } from 'node:zlib';

// PDF white space, including NUL, is ignored by ASCII stream filters.
const whitespace = /[\0\t\n\f\r ]/gu;

export function decodePdfStream(source, filters, maximum, earlyChanges) {
  let value = source;
  for (const [index, filter] of filters.entries()) {
    switch (filter) {
      case 'FlateDecode': case 'Fl': {
        if (/[^\x00-\xff]/u.test(value)) return null;
        try {
          const compressed = Buffer.from(value, 'latin1');
          const decoded = inflateSync(compressed, { info: true, maxOutputLength: maximum });
          if (decoded.engine.bytesWritten !== compressed.length) return null;
          value = decoded.buffer.toString('latin1');
        } catch { return null; }
        break;
      }
      case 'ASCIIHexDecode': case 'AHx':
        value = asciiHex(value, maximum);
        break;
      case 'ASCII85Decode': case 'A85':
        value = ascii85(value, maximum);
        break;
      case 'LZWDecode': case 'LZW':
        value = lzw(value, maximum, earlyChanges[index] ?? 1);
        break;
      default:
        return null;
    }
    if (value === null) return null;
  }
  return value;
}

function lzw(input, maximum, earlyChange) {
  if ((earlyChange !== 0 && earlyChange !== 1) || /[^\x00-\xff]/u.test(input)) return null;
  const prefix = new Uint16Array(4096);
  const suffix = new Uint8Array(4096);
  const reversed = new Uint8Array(4096);
  let output = Buffer.allocUnsafe(Math.min(maximum, Math.max(256, input.length)));
  let written = 0;
  let position = 0;
  let buffered = 0;
  let bits = 0;
  let width = 9;
  let next = 258;
  let previous;
  while (true) {
    while (bits < width) {
      if (position === input.length) return null;
      buffered = (buffered << 8) | input.charCodeAt(position++);
      bits += 8;
    }
    bits -= width;
    const code = (buffered >>> bits) & ((1 << width) - 1);
    if (code === 257) return output.toString('latin1', 0, written);
    if (code === 256) {
      width = 9;
      next = 258;
      previous = undefined;
      continue;
    }
    if (code > next || (code === next && previous === undefined)) return null;
    const extended = code === next;
    let entry = extended ? previous : code;
    let size = 0;
    while (entry >= 258) {
      reversed[size++] = suffix[entry];
      entry = prefix[entry];
    }
    const first = entry;
    reversed[size++] = first;
    const required = written + size + Number(extended);
    if (required > maximum) return null;
    if (required > output.length) {
      const enlarged = Buffer.allocUnsafe(Math.min(maximum, Math.max(required, output.length * 2)));
      output.copy(enlarged, 0, 0, written);
      output = enlarged;
    }
    while (size > 0) output[written++] = reversed[--size];
    if (extended) output[written++] = first;
    if (previous !== undefined && next < 4096) {
      prefix[next] = previous;
      suffix[next] = first;
      next += 1;
      if (width < 12 && next + earlyChange === (1 << width)) width += 1;
    }
    previous = code;
  }
}

function asciiHex(input, maximum) {
  let hex = input.split('>', 1)[0].replace(whitespace, '');
  if (!/^[\da-fA-F]*$/u.test(hex) || Math.ceil(hex.length / 2) > maximum) return null;
  if (hex.length % 2) hex += '0';
  return Buffer.from(hex, 'hex').toString('latin1');
}

function ascii85(input, maximum) {
  const end = input.indexOf('~>');
  if (end < 0) return null;
  const encoded = input.slice(0, end).replace(whitespace, '');
  const bytes = Buffer.allocUnsafe(Math.min(maximum, encoded.length * 4));
  let written = 0;
  let value = 0;
  let digits = 0;
  const write = (value, count) => {
    if (value > 0xffffffff || written + count > bytes.length) return false;
    for (let shift = 24; count > 0; count -= 1, shift -= 8) bytes[written++] = (value >>> shift) & 255;
    return true;
  };
  for (const character of encoded) {
    if (character === 'z' && digits === 0) {
      if (!write(0, 4)) return null;
    } else {
      const digit = character.charCodeAt(0) - 33;
      if (digit < 0 || digit >= 85) return null;
      value = value * 85 + digit;
      digits += 1;
      if (digits === 5) {
        if (!write(value, 4)) return null;
        value = 0;
        digits = 0;
      }
    }
  }
  if (digits === 1) return null;
  if (digits > 1) {
    const count = digits - 1;
    for (; digits < 5; digits += 1) value = value * 85 + 84;
    if (!write(value, count)) return null;
  }
  return bytes.toString('latin1', 0, written);
}
