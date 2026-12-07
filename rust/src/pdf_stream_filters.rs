use crate::document_deflate::inflate;
use crate::pdf_text_encoding::{pdf_whitespace, read_hex};

pub fn decode(
    source: &str,
    filters: &[String],
    limit: usize,
    early_changes: &[usize],
) -> Option<String> {
    let mut value = source
        .chars()
        .map(|character| u8::try_from(u32::from(character)))
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    for (index, filter) in filters.iter().enumerate() {
        value = match filter.as_str() {
            "FlateDecode" | "Fl" => inflate(&value, true, limit)?,
            "ASCIIHexDecode" | "AHx" => ascii_hex(&value, limit)?,
            "ASCII85Decode" | "A85" => ascii_85(&value, limit)?,
            "LZWDecode" | "LZW" => lzw(&value, limit, *early_changes.get(index).unwrap_or(&1))?,
            _ => return None,
        };
    }
    Some(value.into_iter().map(char::from).collect())
}

fn lzw(input: &[u8], limit: usize, early_change: usize) -> Option<Vec<u8>> {
    if early_change > 1 {
        return None;
    }
    let mut prefix = vec![0; 4096].into_boxed_slice();
    let mut suffix = [0; 4096];
    let mut reversed = [0; 4096];
    let mut output = Vec::new();
    let mut input = input.iter();
    let (mut buffered, mut bits) = (0usize, 0);
    let (mut width, mut next) = (9, 258);
    let mut previous = None;
    loop {
        while bits < width {
            buffered = (buffered << 8) | usize::from(*input.next()?);
            bits += 8;
        }
        bits -= width;
        let code = (buffered >> bits) & ((1 << width) - 1);
        match code {
            257 => return Some(output),
            256 => {
                (width, next) = (9, 258);
                previous = None;
                continue;
            }
            code if code > next => return None,
            _ => {}
        }
        let extended = code == next;
        let mut entry = if extended { previous? } else { code };
        let mut size = 0;
        while entry >= 258 {
            reversed[size] = suffix[entry];
            size += 1;
            entry = prefix[entry];
        }
        let first = u8::try_from(entry).ok()?;
        reversed[size] = first;
        size += 1;
        if output.len() + size + usize::from(extended) > limit {
            return None;
        }
        output.extend(reversed[..size].iter().rev().copied());
        if extended {
            output.push(first);
        }
        if let Some(previous) = previous
            && next < 4096
        {
            prefix[next] = previous;
            suffix[next] = first;
            next += 1;
            if width < 12 && next + early_change == (1 << width) {
                width += 1;
            }
        }
        previous = Some(code);
    }
}

fn ascii_hex(input: &[u8], limit: usize) -> Option<Vec<u8>> {
    let bytes = input.split(|&byte| byte == b'>').next()?;
    if bytes
        .iter()
        .filter(|&&byte| !pdf_whitespace(byte))
        .count()
        .div_ceil(2)
        > limit
    {
        return None;
    }
    read_hex(std::str::from_utf8(bytes).ok()?)
}

fn ascii_85(input: &[u8], limit: usize) -> Option<Vec<u8>> {
    let end = input.windows(2).position(|pair| pair == b"~>")?;
    let mut bytes = Vec::new();
    let mut value = 0u64;
    let mut digits = 0;
    for &byte in input[..end].iter().filter(|&&byte| !pdf_whitespace(byte)) {
        if byte == b'z' && digits == 0 {
            push_group(&mut bytes, 0, 4, limit)?;
        } else {
            if !(b'!'..=b'u').contains(&byte) {
                return None;
            }
            value = value * 85 + u64::from(byte - b'!');
            digits += 1;
            if digits == 5 {
                push_group(&mut bytes, value, 4, limit)?;
                value = 0;
                digits = 0;
            }
        }
    }
    if digits == 1 {
        return None;
    }
    if digits > 1 {
        for _ in digits..5 {
            value = value * 85 + 84;
        }
        push_group(&mut bytes, value, digits - 1, limit)?;
    }
    Some(bytes)
}

fn push_group(bytes: &mut Vec<u8>, value: u64, count: usize, limit: usize) -> Option<()> {
    if bytes.len() + count > limit {
        return None;
    }
    bytes.extend_from_slice(&u32::try_from(value).ok()?.to_be_bytes()[..count]);
    Some(())
}
