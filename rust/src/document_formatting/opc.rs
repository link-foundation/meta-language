//! OPC (Open Packaging Conventions) binary layer for real `.docx` packages.
//!
//! A DOCX file is a ZIP container of OOXML parts. The text content layer in
//! [`super::docx`] models the primary `word/document.xml` part; this module
//! wraps that part — together with the fixed packaging parts a conformant reader
//! requires — into a valid ZIP archive, and reads `word/document.xml` back out
//! of such an archive.
//!
//! Packages are written with stored ZIP entries. Reading also accepts
//! DEFLATE-compressed XML parts and central-directory sizes for streamed ZIPs.

use std::{borrow::Cow, collections::BTreeSet};

use crate::document_deflate::{MAXIMUM_DOCUMENT_BYTES, MAXIMUM_PART_BYTES, inflate};
use crate::document_markup::{DocumentRelationship, read_document_relationships};

use super::document::FormattingDocument;
use super::docx::{parse_docx_document, render_docx_document};

const DOCUMENT_PART: &str = "word/document.xml";

// --- fixed packaging parts -------------------------------------------------

const CONTENT_TYPES: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
<Default Extension=\"xml\" ContentType=\"application/xml\"/>\
<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>\
<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>\
<Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/>\
</Types>\n";

const ROOT_RELS: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>\
</Relationships>\n";

const DOCUMENT_RELS: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/>\
</Relationships>\n";

const STYLES: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
<w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading2\"><w:name w:val=\"heading 2\"/><w:pPr><w:outlineLvl w:val=\"1\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading3\"><w:name w:val=\"heading 3\"/><w:pPr><w:outlineLvl w:val=\"2\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading4\"><w:name w:val=\"heading 4\"/><w:pPr><w:outlineLvl w:val=\"3\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading5\"><w:name w:val=\"heading 5\"/><w:pPr><w:outlineLvl w:val=\"4\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading6\"><w:name w:val=\"heading 6\"/><w:pPr><w:outlineLvl w:val=\"5\"/></w:pPr></w:style>\
</w:styles>\n";

const NUMBERING: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<w:numbering xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
<w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:numFmt w:val=\"bullet\"/><w:lvlText w:val=\"\u{2022}\"/></w:lvl></w:abstractNum>\
<w:abstractNum w:abstractNumId=\"1\"><w:lvl w:ilvl=\"0\"><w:numFmt w:val=\"decimal\"/><w:lvlText w:val=\"%1.\"/></w:lvl></w:abstractNum>\
<w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>\
<w:num w:numId=\"2\"><w:abstractNumId w:val=\"1\"/></w:num>\
</w:numbering>\n";

// --- public API ------------------------------------------------------------

/// Renders a language-free [`FormattingDocument`] into a valid `.docx` (OPC ZIP)
/// package in the documented stored-entry profile.
#[must_use]
pub fn render_docx_package(document: &FormattingDocument) -> Vec<u8> {
    let document_xml = render_docx_document(document);
    let entries: [(&str, &[u8]); 6] = [
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        (DOCUMENT_PART, document_xml.as_bytes()),
        ("word/_rels/document.xml.rels", DOCUMENT_RELS.as_bytes()),
        ("word/styles.xml", STYLES.as_bytes()),
        ("word/numbering.xml", NUMBERING.as_bytes()),
    ];
    write_zip(&entries)
}

/// Parses the main WordprocessingML part into the language-free concept layer.
#[must_use]
pub fn parse_docx_package(bytes: &[u8]) -> FormattingDocument {
    if let Some(parts) = read_document_package(bytes) {
        let (_, entries) = package_relationships(&parts);
        let name = main_part_name(&entries);
        if let Some(part) = parts.iter().find(|part| part.name == name) {
            return parse_docx_document(&part.text);
        }
    }
    read_stored_document_part(bytes).map_or_else(FormattingDocument::default, parse_docx_document)
}

/// Whether the package's main WordprocessingML part carries a recognized block.
#[must_use]
pub fn docx_package_is_recognized(bytes: &[u8]) -> bool {
    !parse_docx_package(bytes).blocks.is_empty()
}

// --- ZIP writer (stored entries) -------------------------------------------

const LOCAL_HEADER_SIGNATURE: u32 = 0x0403_4b50;
const CENTRAL_HEADER_SIGNATURE: u32 = 0x0201_4b50;
const END_OF_CENTRAL_SIGNATURE: u32 = 0x0605_4b50;
const VERSION: u16 = 20;

fn write_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut output = Vec::new();
    let mut central = Vec::new();
    let mut offsets = Vec::with_capacity(entries.len());

    for (name, data) in entries {
        offsets.push(u32::try_from(output.len()).expect("archive offset fits in u32"));
        let crc = crc32(data);
        let size = u32::try_from(data.len()).expect("entry length fits in u32");
        let name_len = u16::try_from(name.len()).expect("name length fits in u16");

        // Local file header.
        push_u32(&mut output, LOCAL_HEADER_SIGNATURE);
        push_u16(&mut output, VERSION);
        push_u16(&mut output, 0); // general purpose flags
        push_u16(&mut output, 0); // method: stored
        push_u16(&mut output, 0); // mod time
        push_u16(&mut output, 0); // mod date
        push_u32(&mut output, crc);
        push_u32(&mut output, size); // compressed size
        push_u32(&mut output, size); // uncompressed size
        push_u16(&mut output, name_len);
        push_u16(&mut output, 0); // extra length
        output.extend_from_slice(name.as_bytes());
        output.extend_from_slice(data);

        // Central directory header (deferred).
        push_u32(&mut central, CENTRAL_HEADER_SIGNATURE);
        push_u16(&mut central, VERSION); // version made by
        push_u16(&mut central, VERSION); // version needed
        push_u16(&mut central, 0);
        push_u16(&mut central, 0); // method: stored
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u32(&mut central, crc);
        push_u32(&mut central, size);
        push_u32(&mut central, size);
        push_u16(&mut central, name_len);
        push_u16(&mut central, 0); // extra
        push_u16(&mut central, 0); // comment
        push_u16(&mut central, 0); // disk number
        push_u16(&mut central, 0); // internal attrs
        push_u32(&mut central, 0); // external attrs
        push_u32(&mut central, *offsets.last().expect("offset pushed above"));
        central.extend_from_slice(name.as_bytes());
    }

    let central_offset = u32::try_from(output.len()).expect("central offset fits in u32");
    let central_size = u32::try_from(central.len()).expect("central size fits in u32");
    let count = u16::try_from(entries.len()).expect("entry count fits in u16");
    output.extend_from_slice(&central);

    // End of central directory record.
    push_u32(&mut output, END_OF_CENTRAL_SIGNATURE);
    push_u16(&mut output, 0); // disk number
    push_u16(&mut output, 0); // disk with central dir
    push_u16(&mut output, count);
    push_u16(&mut output, count);
    push_u32(&mut output, central_size);
    push_u32(&mut output, central_offset);
    push_u16(&mut output, 0); // comment length

    output
}

// --- ZIP reader -----------------------------------------------------------

pub(crate) struct DocumentPart<'a> {
    pub name: &'a str,
    pub text: String,
    pub start: usize,
    pub end: usize,
    pub text_start: Option<usize>,
}

pub(crate) fn package_relationships<'part, 'name>(
    parts: &'part [DocumentPart<'name>],
) -> (
    Option<&'part DocumentPart<'name>>,
    Vec<DocumentRelationship<'part>>,
) {
    let part = parts.iter().find(|part| part.name == "_rels/.rels");
    let entries = part.map_or_else(Vec::new, |part| read_document_relationships(&part.text, ""));
    (part, entries)
}

pub(crate) fn main_part_name<'a>(entries: &'a [DocumentRelationship<'_>]) -> &'a str {
    entries
        .iter()
        .find(|entry| entry.kind == "officeDocument")
        .map_or(DOCUMENT_PART, |entry| entry.target.as_str())
}

pub(crate) fn read_document_package(bytes: &[u8]) -> Option<Vec<DocumentPart<'_>>> {
    let last = bytes.len().checked_sub(22)?;
    let end = (last.saturating_sub(65535)..=last).rev().find(|&at| {
        read_u32(bytes, at) == Some(END_OF_CENTRAL_SIGNATURE)
            && read_u16(bytes, at + 20)
                .is_some_and(|size| at + 22 + usize::from(size) == bytes.len())
    })?;
    if read_u16(bytes, end + 4)? != 0 || read_u16(bytes, end + 6)? != 0 {
        return None;
    }
    let count = read_u16(bytes, end + 10)?;
    let start = read_u32(bytes, end + 16)? as usize;
    if count == u16::MAX
        || count != read_u16(bytes, end + 8)?
        || start.checked_add(read_u32(bytes, end + 12)? as usize)? != end
    {
        return None;
    }
    let mut parts = Vec::new();
    let mut names = BTreeSet::new();
    let mut cursor = start;
    let mut remaining = MAXIMUM_DOCUMENT_BYTES;
    for _ in 0..count {
        let entry = read_entry(bytes, cursor, start, end)?;
        cursor = entry.next;
        let Ok(name) = std::str::from_utf8(entry.name) else {
            continue;
        };
        let suffix = name.rsplit_once('.').map(|(_, suffix)| suffix);
        if !suffix.is_some_and(|suffix| {
            suffix.eq_ignore_ascii_case("xml") || suffix.eq_ignore_ascii_case("rels")
        }) {
            continue;
        }
        if !names.insert(name)
            || name.contains('\\')
            || name
                .split('/')
                .any(|piece| matches!(piece, "" | "." | ".."))
            || entry.flags & 0x2041 != 0
            || entry.size > MAXIMUM_PART_BYTES
        {
            return None;
        }
        remaining = remaining.checked_sub(entry.size)?;
        let encoded = &bytes[entry.start..entry.end];
        let decoded = match entry.method {
            0 if encoded.len() == entry.size => Cow::Borrowed(encoded),
            8 => Cow::Owned(inflate(encoded, false, entry.size)?),
            _ => return None,
        };
        if decoded.len() != entry.size || crc32(&decoded) != entry.checksum {
            return None;
        }
        let (text, byte_offset) = decode_xml(&decoded)?;
        let text_start = if entry.method == 0 {
            byte_offset.map(|offset| entry.start + offset)
        } else {
            None
        };
        parts.push(DocumentPart {
            name,
            text,
            start: entry.start,
            end: entry.end,
            text_start,
        });
    }
    (cursor == end && names.contains("[Content_Types].xml")).then_some(parts)
}

// Formatting previously accepted a main part from local headers alone.
fn read_stored_document_part(bytes: &[u8]) -> Option<&str> {
    let mut cursor = 0;
    while read_u32(bytes, cursor)? == LOCAL_HEADER_SIGNATURE {
        let method = read_u16(bytes, cursor + 8)?;
        let size = read_u32(bytes, cursor + 18)? as usize;
        let name_length = usize::from(read_u16(bytes, cursor + 26)?);
        let extra_length = usize::from(read_u16(bytes, cursor + 28)?);
        let name_start = cursor + 30;
        let name_end = name_start + name_length;
        let start = name_end + extra_length;
        let end = start.checked_add(size)?;
        let body = bytes.get(start..end)?;
        if bytes.get(name_start..name_end)? == DOCUMENT_PART.as_bytes() && method == 0 {
            return std::str::from_utf8(body).ok();
        }
        cursor = end;
    }
    None
}

struct DirectoryEntry<'a> {
    name: &'a [u8],
    next: usize,
    start: usize,
    end: usize,
    size: usize,
    checksum: u32,
    flags: u16,
    method: u16,
}

fn read_entry(
    bytes: &[u8],
    cursor: usize,
    directory: usize,
    end: usize,
) -> Option<DirectoryEntry<'_>> {
    if cursor + 46 > end
        || read_u32(bytes, cursor)? != CENTRAL_HEADER_SIGNATURE
        || read_u16(bytes, cursor + 34)? != 0
    {
        return None;
    }
    let flags = read_u16(bytes, cursor + 8)?;
    let method = read_u16(bytes, cursor + 10)?;
    let checksum = read_u32(bytes, cursor + 16)?;
    let compressed = read_u32(bytes, cursor + 20)?;
    let size = read_u32(bytes, cursor + 24)?;
    let name_length = usize::from(read_u16(bytes, cursor + 28)?);
    let name_end = cursor + 46 + name_length;
    let next = name_end
        + usize::from(read_u16(bytes, cursor + 30)?)
        + usize::from(read_u16(bytes, cursor + 32)?);
    let name = bytes.get(cursor + 46..name_end)?;
    let local = read_u32(bytes, cursor + 42)? as usize;
    if next > end
        || local.checked_add(30)? > directory
        || read_u32(bytes, local)? != LOCAL_HEADER_SIGNATURE
        || read_u16(bytes, local + 6)? != flags
        || read_u16(bytes, local + 8)? != method
        || usize::from(read_u16(bytes, local + 26)?) != name_length
        || bytes.get(local + 30..local + 30 + name_length)? != name
    {
        return None;
    }
    if flags & 8 == 0
        && (read_u32(bytes, local + 14)? != checksum
            || read_u32(bytes, local + 18)? != compressed
            || read_u32(bytes, local + 22)? != size)
    {
        return None;
    }
    let start = local + 30 + name_length + usize::from(read_u16(bytes, local + 28)?);
    let payload_end = start.checked_add(compressed as usize)?;
    (payload_end <= directory).then_some(DirectoryEntry {
        name,
        next,
        start,
        end: payload_end,
        size: size as usize,
        checksum,
        flags,
        method,
    })
}

fn decode_xml(bytes: &[u8]) -> Option<(String, Option<usize>)> {
    let (little_endian, body) = match bytes {
        [0xFF, 0xFE, body @ ..] => (true, body),
        [0xFE, 0xFF, body @ ..] => (false, body),
        [b'<', 0, ..] => (true, bytes),
        [0, b'<', ..] => (false, bytes),
        _ => {
            let (body, byte_offset) = bytes
                .strip_prefix(&[0xEF, 0xBB, 0xBF])
                .map_or((bytes, 0), |body| (body, 3));
            return Some((
                std::str::from_utf8(body).ok()?.to_owned(),
                Some(byte_offset),
            ));
        }
    };
    if !body.len().is_multiple_of(2) {
        return None;
    }
    let units = body.chunks_exact(2).map(|pair| {
        let pair = [pair[0], pair[1]];
        if little_endian {
            u16::from_le_bytes(pair)
        } else {
            u16::from_be_bytes(pair)
        }
    });
    String::from_utf16(&units.collect::<Vec<_>>())
        .ok()
        .map(|text| (text, None))
}

// --- little-endian helpers -------------------------------------------------

fn push_u16(buffer: &mut Vec<u8>, value: u16) {
    buffer.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(buffer: &mut Vec<u8>, value: u32) {
    buffer.extend_from_slice(&value.to_le_bytes());
}

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

// --- CRC-32 (IEEE 802.3, polynomial 0xEDB88320) ----------------------------

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}
