import { deflateRawSync, deflateSync } from 'node:zlib';
import { writeProjectData } from '../../js/scripts/project-data.mjs';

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
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> >>',
  page,
  page.replace('5 0 R', '6 0 R'),
  pdfStream(deflateSync(buffer('BT\0/F1 12 Tf <00010002000300040005> Tj T* /F2 12 Tf [(caf\\351) -300 (noir)] TJ ET')), '/FlateDecode'),
  pdfStream(buffer('BT\0/F2 12 Tf 12 0 (plain) " 0 -18 Td (\\200) Tj ET')),
  '<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [10 0 R] /ToUnicode 9 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [128 /Euro] >> >>',
  pdfStream(deflateSync(buffer(unicode)), '/FlateDecode'),
  '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>',
];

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

function zip(method) {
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

const html = '<p>  Привет &mdash; &NotEqualTilde; &#x1F680; &#128; &nbsp; x<br>tail</p><!--gone--><template>hidden</template><style>hidden</style><script>hidden</script><ul><li>one<li>two</ul>';
const text = 'Café & 🚀\tA\nB\nSecond';
writeProjectData(new URL('../../parity/fixtures/document-text.lino', import.meta.url), {
  html: { source: html, text: 'Привет — ≂̸ 🚀 € \u00a0 x\ntail\none\ntwo', alternate: 'Привет — ≂̸ 🚀 € x|tail|• one|• two' },
  pdf: { bytes: pdf(pdfObjects).toString('hex'), text: 'ΩAB🚀fi\ncafé noir\nplain\n€', disabled: 'plain\n€' },
  docx: { stored: zip(0), deflated: zip(8), text: `${text}\nHeader\nFooter\nFootnote`, parts: entries.map(([name]) => name), markup: main, markupText: text },
});
