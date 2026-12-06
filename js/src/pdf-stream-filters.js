import { inflateSync } from 'node:zlib';

// PDF white space, including NUL, is ignored by ASCII stream filters.
const whitespace = /[\0\t\n\f\r ]/gu;

export function decodePdfStream(source, filters, maximum) {
  let value = source;
  for (const filter of filters) {
    switch (filter) {
      case 'FlateDecode': case 'Fl':
        if (/[^\x00-\xff]/u.test(value)) return null;
        try {
          value = inflateSync(Buffer.from(value, 'latin1'), { maxOutputLength: maximum }).toString('latin1');
        } catch { return null; }
        break;
      case 'ASCIIHexDecode': case 'AHx':
        value = asciiHex(value, maximum);
        break;
      case 'ASCII85Decode': case 'A85':
        value = ascii85(value, maximum);
        break;
      default:
        return null;
    }
    if (value === null) return null;
  }
  return value;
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
