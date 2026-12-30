// Pass local copies of WHATWG entities.json and LICENSE, Adobe glyphlist.txt,
// then pdf.js encodings.js, glyphlist.js, and LICENSE in that order.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [htmlPath, htmlLicensePath, adobePath, pdfPath, pdfGlyphPath, pdfLicensePath] = process.argv.slice(2);
const { getEncoding } = await import(pathToFileURL(pdfPath));
const adobe = readFileSync(adobePath, 'utf8').split(/\r?\n/u);
const html = JSON.parse(readFileSync(htmlPath, 'utf8'));
const values = (text) => [...text].map((c) => c.codePointAt(0).toString(16)).join(' ');
const declarations = (id, entries) => `(${id}:\n${entries.map((entry) => `  (${entry})`).join('\n')}\n)\n`;
const row = (id, content) => `(${id}: ${content})\n`;
const quote = (text) => `'${encodeURIComponent(text).replaceAll("'", '%27')}'`;
function write(name, content) {
  const file = new URL(`../../js/src/data/${name}.lino`, import.meta.url);
  writeFileSync(file, content);
  copyFileSync(file, new URL(`../../rust/src/data/${name}.lino`, import.meta.url));
}
const entities = Object.entries(html).map(([name, value]) => `${quote(name)} ${values(value.characters)}`);
const replacements = [...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 32 }, (_, i) => 128 + i))];
const htmlLicense = readFileSync(htmlLicensePath, 'utf8');
const htmlCopyright = htmlLicense.split('\n')[0];
const htmlTerms = htmlLicense.slice(htmlLicense.lastIndexOf('\nBSD 3-Clause License\n')).trim();
write('document-markup-rules',
  row('source', quote('https://html.spec.whatwg.org/entities.json'))
  + row('notice', quote(`${htmlCopyright}\n\n${htmlTerms}`))
  + row('hidden', 'head script style template')
  + row('blocks', 'address article aside blockquote caption dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td th thead tr ul')
  + row('markdownBlocks', 'inline pipe_table_cell code_fence_content indented_code_block html_block')
  + row('markdownLabels', 'inline_link full_reference_link collapsed_reference_link shortcut_link image')
  + row('markdownHidden', 'link_reference_definition emphasis_delimiter code_span_delimiter block_continuation info_string')
  + declarations('entities', entities)
  + declarations('numericReplacements', replacements.map((c, i) => `${i + 128} ${values(c)}`)));
const glyphs = adobe.filter((line) => /^[^#;]+;[\dA-F ]+$/u.test(line)).map((row) => row.replace(';', ' '));
const pdfGlyphs = readFileSync(pdfGlyphPath, 'utf8');
const dingbats = pdfGlyphs.split('const getDingbatsGlyphsUnicode =')[1].split('});')[0];
for (const [, name, scalar] of dingbats.matchAll(/t\.(a\d+) = 0x([\da-f]+);/gu)) glyphs.push(`${name} ${scalar}`);
const names = ['StandardEncoding', 'WinAnsiEncoding', 'MacRomanEncoding', 'MacExpertEncoding', 'SymbolSetEncoding', 'ZapfDingbatsEncoding'];
const pdfRepository = 'https://github.com/mozilla/pdf.js/blob/v5.4.624';
write('pdf-font-encodings',
  row('sources', ['https://github.com/adobe-type-tools/agl-aglfn/blob/master/glyphlist.txt', `${pdfRepository}/src/core/encodings.js`, `${pdfRepository}/src/core/glyphlist.js`].map(quote).join(' '))
  + row('notices', [
    adobe.filter((line) => line.startsWith('#')).join('\n'),
    readFileSync(pdfPath, 'utf8').split('*/')[0] + '*/',
    readFileSync(pdfLicensePath, 'utf8'),
  ].map(quote).join(' '))
  + declarations('glyphs', glyphs)
  + names.map((name) => row(name, getEncoding(name).map((glyph) => glyph || '-').join(' '))).join(''));
