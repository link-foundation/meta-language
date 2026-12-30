import { createRequire } from 'node:module';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { documentCharacterMap, readDocumentCharacterRules } from '../../js/src/document-character-rules.js';
import { writeProjectData } from '../../js/scripts/project-data.mjs';

const require = createRequire(new URL('../../js/package.json', import.meta.url));
const { PDFDocument, StandardFonts } = require('pdf-lib');
const buffer = (text) => Buffer.from(text, 'latin1');
const pdfStream = (bytes, filter = '', extra = '') => Buffer.concat([
  buffer(`<< /Length ${bytes.length}${filter ? ` /Filter ${filter}` : ''} ${extra} >>\nstream\n`),
  bytes, buffer('\nendstream'),
]);

function pdf(objects) {
  const buffers = [buffer('%PDF-1.7\n%\xff\xfe\xfb\x80\n')];
  let offset = buffers[0].length;
  const entries = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    entries.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
    const piece = Buffer.concat([buffer(`${index + 1} 0 obj\n`), Buffer.isBuffer(object) ? object : buffer(object), buffer('\nendobj\n')]);
    buffers.push(piece);
    offset += piece.length;
  }
  buffers.push(buffer(`xref\n0 ${entries.length}\n${entries.join('')}trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(buffers);
}

const unicode = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /FixtureUnicode def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 beginbfchar
<0001> <03A9>
endbfchar
2 beginbfrange
<0002> <0003> <0041>
<0004> <0005> [<D83DDE80> <00660069>]
endbfrange
endcmap
CMapName currentdict /CMap defineresource pop
end
end
`;
const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>';
const pdfObjects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 7 0 R /F2 8 0 R /F3 11 0 R >> >> >>',
  page,
  page.replace('5 0 R', '6 0 R'),
  pdfStream(deflateSync(buffer('BT\0/F1 12 Tf <00010002000300040005> Tj T* /F2 12 Tf [(caf\\351) -300 (noir)] TJ ET')), '/FlateDecode'),
  pdfStream(buffer('BT\0/F2 12 Tf 12 0 (plain) " 0 -18 Td (\\200) Tj /F3 12 Tf (!) Tj ET')),
  '<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [10 0 R] /ToUnicode 9 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [128 /Euro] >> >>',
  pdfStream(deflateSync(buffer(unicode)), '/FlateDecode'),
  '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>',
];

const mappedGlyphObjects = [...pdfObjects];
mappedGlyphObjects[4] = pdfStream(deflateSync(buffer('BT /F1 12 Tf <FEFF0001> Tj ET')), '/FlateDecode');
mappedGlyphObjects[8] = pdfStream(deflateSync(buffer(unicode.replace(
  '1 beginbfchar\n<0001> <03A9>',
  '2 beginbfchar\n<FEFF> <6C34>\n<00\x0001> <03A9>',
))), '/FlateDecode');

function literalLzw(bytes) {
  const codes = [256, ...bytes.slice(0, 259), 256, ...bytes.slice(259), 257];
  let bit = 0;
  let width = 9;
  const result = Buffer.alloc(codes.length * 2);
  let next = 258;
  let previous = false;
  for (const code of codes) {
    for (let shift = width - 1; shift >= 0; shift -= 1, bit += 1) {
      result[bit >> 3] |= ((code >> shift) & 1) << (7 - (bit & 7));
    }
    if (code === 256) {
      width = 9;
      next = 258;
      previous = false;
    } else {
      if (previous && ++next === (1 << width)) width += 1;
      previous = true;
    }
  }
  return result.subarray(0, Math.ceil(bit / 8));
}

function ascii85(bytes) {
  let result = '';
  for (let index = 0; index < bytes.length; index += 4) {
    const chunk = bytes.subarray(index, index + 4);
    let value = Buffer.concat([chunk, Buffer.alloc(4 - chunk.length)]).readUInt32BE();
    let group = '';
    for (let digit = 0; digit < 5; digit += 1) {
      group = String.fromCharCode(33 + value % 85) + group;
      value = Math.floor(value / 85);
    }
    result += group.slice(0, chunk.length + 1);
  }
  return buffer(`${result}~>`);
}

const optionalFilters = pdf([
  ...pdfObjects.slice(0, 3).map((value) => value.replace('/Kids [3 0 R 4 0 R] /Count 2', '/Kids [3 0 R] /Count 1')
    .replace('/Contents 5 0 R', '/Contents [4 0 R 5 0 R 6 0 R]')),
  pdfStream(buffer(`${buffer('BT (Hex) Tj ET').toString('hex')}>`), '/ASCIIHexDecode'),
  pdfStream(ascii85(deflateSync(buffer('BT T* (ASCII85) Tj ET'))), '[/ASCII85Decode /FlateDecode]'),
  pdfStream(literalLzw(buffer(`%${'padding'.repeat(40)}\nBT T* (LZW) Tj ET`)), '/LZWDecode', '/DecodeParms << /EarlyChange 0 >>'),
]);

const objectStreamText = 'Object stream Café';
const objectStreamDocument = await PDFDocument.create({ updateMetadata: false });
const font = await objectStreamDocument.embedFont(StandardFonts.Helvetica);
objectStreamDocument.addPage().drawText(objectStreamText, { font });
const objectStreamPdf = await objectStreamDocument.save({ useObjectStreams: true });

const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const main = `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Café &amp; 🚀</w:t><w:tab/><w:t>A</w:t><w:br/><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p></w:body></w:document>`;
const part = (tag, content) => `<x:${tag} xmlns:x="${namespace}"><x:p><x:r><x:t>${content}</x:t></x:r></x:p></x:${tag}>`;
const entries = [
  ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ['word/document.xml', main],
  ['word/footer1.xml', part('ftr', 'Footer')],
  ['word/footnotes.xml', `<x:footnotes xmlns:x="${namespace}"><x:footnote x:id="1"><x:p><x:r><x:t>Footnote</x:t></x:r></x:p></x:footnote></x:footnotes>`],
  ['word/header1.xml', part('hdr', 'Header')],
];

const relationships = (parts) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${parts.map(([kind, target], index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
const relatedEntries = [
  [entries[0][0], entries[0][1].replace('word/document.xml', 'office/main.xml')],
  ['_rels/.rels', relationships([['officeDocument', '/office/main.xml']])],
  ['office/main.xml', main],
  ['office/_rels/main.xml.rels', relationships([['header', '../text/top.xml'], ['footer', '/text/bottom.xml'], ['footnotes', '../text/notes.xml']])],
  ['text/top.xml', entries[5][1]],
  ['text/bottom.xml', entries[3][1]],
  ['text/notes.xml', entries[4][1]],
];
const withMainMarkup = (markup) => entries.map(([name, text]) =>
  [name, name === 'word/document.xml' ? markup : text]);

function zip(method, entries) {
  const local = [];
  const central = [];
  let offset = 0;
  let directorySize = 0;
  for (const [path, markup] of entries) {
    const name = Buffer.from(path);
    const bytes = Buffer.from(markup);
    const encoded = method ? deflateRawSync(bytes) : bytes;
    const crc = crc32(bytes);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(encoded.length, 18);
    localHeader.writeUInt32LE(bytes.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    local.push(localHeader, name, encoded);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(encoded.length, 20);
    centralHeader.writeUInt32LE(bytes.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, name);
    offset += localHeader.length + name.length + encoded.length;
    directorySize += centralHeader.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]).toString('hex');
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Exercise the entire named table through the public parsers. Keep each
// input small, and separate references so adjacent names cannot coalesce.
const rules = readDocumentCharacterRules(new URL('../../js/src/data/document-markup-rules.lino', import.meta.url));
const names = Object.entries(documentCharacterMap(rules.entities));
const references = [];
for (let index = 0; index < names.length; index += 32) {
  const group = names.slice(index, index + 32);
  references.push({ source: group.map(([name]) => name).join('|'), text: group.map(([, value]) => value).join('|') });
}
const html = '<p>  Привет &mdash; &NotEqualTilde; &#x1F680; &#128; &nbsp; x<br>tail</p><!--gone--><template>hidden</template><style>hidden</style><script>hidden</script><ul><li>one<li>two</ul>';
const text = 'Café & 🚀\tA\nB\nSecond';
writeProjectData(new URL('../../parity/fixtures/document-text.lino', import.meta.url), {
  html: { source: html, text: 'Привет — ≂̸ 🚀 € \u00a0 x\ntail\none\ntwo', alternate: 'Привет — ≂̸ 🚀 € x|tail|• one|• two' },
  pdf: { bytes: pdf(pdfObjects).toString('hex'), text: 'ΩAB🚀fi\ncafé noir\nplain\n€✁', disabled: 'plain\n€✁', malformed: '%PDF-1.7\n1 0 obj\n(ab\0d)\n%%EOF\n',
    optionalFilters: optionalFilters.toString('hex'), optionalText: 'Hex\nASCII85\nLZW',
    objectStream: Buffer.from(objectStreamPdf).toString('hex'), objectStreamText,
    mappedGlyphs: pdf(mappedGlyphObjects).toString('hex'), mappedGlyphText: '水Ω\nplain\n€✁' },
  docx: { stored: zip(0, entries), deflated: zip(8, entries), relocated: zip(8, relatedEntries),
    utf8Bom: zip(0, withMainMarkup(`\ufeff${main}`)), utf16: zip(0, withMainMarkup(Buffer.from(`\ufeff${main}`, 'utf16le'))),
    text: `${text}\nHeader\nFooter\nFootnote`, parts: entries.map(([name]) => name), markup: main, markupText: text },
  references,
  visible: {
    html: '<h2>Условия</h2><p>Оплата от 200&nbsp;000 руб. &mdash; <b>ежемесячно</b>.</p><ul><li>Java&nbsp;17</li><li>Code&#32;review</li></ul>',
    markdown: '# Условия\n\nОплата от 200&nbsp;000 руб. &mdash; **ежемесячно**.\n\n- Java&nbsp;17\n- Code&#32;review\n',
    text: 'Условия\nОплата от 200 000 руб. — ежемесячно.\nJava 17\nCode review',
    alternate: 'Условия|Оплата от 200\u00a0000 руб. — ежемесячно.|• Java\u00a017|• Code review',
    rich: '> [**Go**](https://example.org) ![alt](img) `&amp;`  \n> next\\!\n\nHere <b>ok</b><script>hidden</script><br>yes\n\n<div>A &amp; B</div>\n\n```\nx < y\n```\n',
    richText: 'Go alt &amp;\nnext!\nHere ok\nyes\nA & B\nx < y',
  },
});
