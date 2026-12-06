// Run with local copies of the three named upstream inputs. The repository
// ships only the resulting Links data, with its source and license notices.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [htmlPath, adobePath, pdfPath] = process.argv.slice(2);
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
write('document-markup-rules',
  row('source', quote('https://html.spec.whatwg.org/entities.json'))
  + row('hidden', 'head script style template')
  + row('blocks', 'address article aside blockquote caption dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td th thead tr ul')
  + declarations('entities', entities)
  + declarations('numericReplacements', replacements.map((c, i) => `${i + 128} ${values(c)}`)));
const glyphs = adobe.filter((line) => /^[^#;]+;[\dA-F ]+$/u.test(line)).map((row) => row.replace(';', ' '));
const names = ['StandardEncoding', 'WinAnsiEncoding', 'MacRomanEncoding', 'MacExpertEncoding', 'SymbolSetEncoding', 'ZapfDingbatsEncoding'];
write('pdf-font-encodings',
  row('sources', [quote('https://github.com/adobe-type-tools/agl-aglfn/blob/master/glyphlist.txt'), quote('https://github.com/mozilla/pdf.js/blob/v5.4.624/src/core/encodings.js')].join(' '))
  + row('notices', [quote(adobe.filter((line) => line.startsWith('#')).join('\n')), quote(readFileSync(pdfPath, 'utf8').split('*/')[0] + '*/')].join(' '))
  + declarations('glyphs', glyphs)
  + names.map((name) => row(name, getEncoding(name).map((glyph) => glyph || '-').join(' '))).join(''));
