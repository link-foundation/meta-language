import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProjectData } from '../scripts/project-data.mjs';
import { LinkNetwork, LinkType, ParseConfiguration } from '../src/index.js';

import { recordIssue195Observations } from './support/issue-195-observations.js';

const fixtureFile = 'parity/fixtures/document-text.lino';
const fixture = readProjectData(new URL(`../../${fixtureFile}`, import.meta.url));

function record(requirementId, fixture, assertion, testName) {
  recordIssue195Observations({ requirementId, suffix: 'behavior', fixtureId: `document-text:${fixture}`,
    fixtureFile, assertions: [assertion], testName });
}
const encoder = new TextEncoder();
const utf8 = (text) => encoder.encode(text);
const fromHex = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const kinds = (network, linkType, term) => network.links().filter((link) =>
  link.metadata().linkType === linkType && link.metadata().term === term);

function assertCoverage(projection, length, monotone = false) {
  let outputEnd = 0;
  let sourceStart = 0;
  let sourceEnd = 0;
  for (const span of projection.map) {
    assert.equal(span.textStart, outputEnd);
    assert.ok(span.textEnd > span.textStart);
    assert.ok(span.sourceStart >= 0 && span.sourceEnd >= span.sourceStart && span.sourceEnd <= length);
    if (monotone) {
      assert.ok(span.sourceStart >= sourceStart);
      assert.ok(span.sourceEnd >= sourceEnd);
    }
    outputEnd = span.textEnd;
    sourceStart = span.sourceStart;
    sourceEnd = span.sourceEnd;
  }
  assert.equal(outputEnd, utf8(projection.text).length);
}

test('HTML visible text decodes references, excludes hidden markup, and anchors UTF-8 output', (context) => {
  const { source, text, alternate } = fixture.html;
  const bytes = utf8(source);
  const network = LinkNetwork.parseDocumentBytes(bytes, 'HTML');
  assert.equal(network.reconstructText(), source);
  assert.deepEqual(network.reconstructBytes(), bytes);
  for (const [options, expected] of [[{}, text], [{ nbsp: 'space', blockSeparator: '|', listBullet: '• ' }, alternate]]) {
    const projection = network.visibleText(options);
    assert.equal(projection.text, expected);
    assertCoverage(projection, bytes.length, true);
    for (const [output, spelling] of [['🚀', '&#x1F680;'], ['≂̸', '&NotEqualTilde;'], ['Привет', 'Привет']]) {
      const start = utf8(expected.slice(0, expected.indexOf(output))).length;
      const span = projection.map.find(({ textStart }) => textStart === start);
      assert.equal(Buffer.from(bytes.slice(span.sourceStart, span.sourceEnd)).toString(), spelling);
    }
    const gapStart = utf8(source.slice(0, source.indexOf(' &mdash;'))).length;
    const textStart = utf8('Привет').length;
    const gap = projection.map.find((span) => span.textStart === textStart);
    assert.deepEqual([gap.textEnd, gap.sourceStart, gap.sourceEnd], [textStart + 1, gapStart, gapStart + 1]);
  }
  assert.equal(LinkNetwork.parse('<p> a   b &amp; </p>', 'HTML').visibleText({
    collapseWhitespace: false, decodeEntities: false,
  }).text, ' a   b &amp; ');
  record('I195-DOCUMENT-HTML-TEXT', 'html', 'htmlVisibleTextAndOptions', context.name);
  record('I195-DOCUMENT-TEXT-OFFSETS-HTML', 'html', 'documentTextByteOffsets', context.name);
});

test('PDF extracts mapped show-text operators from ordered page streams and retains their encoded source', (context) => {
  const { bytes: hex, text, disabled, malformed } = fixture.pdf;
  const bytes = fromHex(hex);
  assert.ok(bytes.includes(0));
  const network = LinkNetwork.parseDocumentBytes(bytes, 'PDF');
  assert.deepEqual(network.reconstructBytes(), bytes);
  assert.ok(network.links().every((link) => !link.metadata().flags.hasError));
  const syntax = kinds(network, LinkType.Syntax, 'pdf_file')[0].metadata();
  assert.equal(syntax.span.byteRange.end, bytes.length);
  const projection = network.visibleText();
  assert.equal(projection.text, text);
  assertCoverage(projection, bytes.length);
  const reopened = LinkNetwork.fromLino(network.toLino());
  assert.deepEqual(reopened.reconstructBytes(), bytes);
  assert.deepEqual(reopened.visibleText(), projection);
  const origin = projection.map[0];
  assert.deepEqual(origin.origin, { name: 'PDF stream', start: 13, end: 35 });
  assert.equal(bytes[origin.sourceStart], 0x78);
  const stream = kinds(network, LinkType.Semantic, 'content_stream')[0];
  assert.ok(stream.references().map((id) => network.link(id)).some((link) => link.metadata().term === 'stream_data'));
  const optOut = LinkNetwork.parseDocumentBytes(bytes, 'pdf', ParseConfiguration.default().withDocumentStreamDecoding(false));
  assert.equal(optOut.visibleText().text, disabled);
  assert.equal(kinds(optOut, LinkType.Semantic, 'content_stream').length, 0);
  assert.deepEqual(optOut.reconstructBytes(), bytes);
  const damaged = LinkNetwork.parse(malformed, 'PDF');
  assert.equal(damaged.verifyFullMatch().isClean(), false);
  assert.ok(kinds(damaged, LinkType.Syntax, 'endobj').some((link) => link.metadata().flags.isMissing));
  const filtered = LinkNetwork.parseDocumentBytes(fromHex(fixture.pdf.optionalFilters), 'PDF');
  assert.equal(filtered.visibleText().text, fixture.pdf.optionalText);
  assert.equal(kinds(filtered, LinkType.Semantic, 'content_stream').length, 3);
  const objectBytes = fromHex(fixture.pdf.objectStream);
  const objectStream = LinkNetwork.parseDocumentBytes(objectBytes, 'PDF');
  assert.ok(objectStream.verifyFullMatch().isClean());
  assert.deepEqual(objectStream.reconstructBytes(), objectBytes);
  assert.equal(objectStream.visibleText().text, fixture.pdf.objectStreamText);
  const mappedBytes = fromHex(fixture.pdf.mappedGlyphs);
  const mappedGlyphs = LinkNetwork.parseDocumentBytes(mappedBytes, 'PDF');
  assert.deepEqual(mappedGlyphs.reconstructBytes(), mappedBytes);
  assert.equal(mappedGlyphs.visibleText().text, fixture.pdf.mappedGlyphText);
  record('I195-DOCUMENT-PDF-BINARY', 'pdf', 'pdfBinaryAndRecoveryLinks', context.name);
  record('I195-DOCUMENT-PDF-FILTER', 'pdf', 'pdfFlateProjectionAndOptOut', context.name);
  record('I195-DOCUMENT-PDF-ADDITIONAL-FILTERS', 'pdf', 'pdfAsciiAndLzwProjection', context.name);
  record('I195-DOCUMENT-PDF-FONTS', 'pdf', 'pdfUnicodeInReadingOrder', context.name);
  record('I195-DOCUMENT-TEXT-OFFSETS-PDF', 'pdf', 'documentTextByteOffsets', context.name);
});

test('stored and deflated DOCX packages expose related parts and preserve binary source', (context) => {
  const { stored, deflated, utf8Bom, utf16, text, parts, markup, markupText } = fixture.docx;
  for (const [hex, direct] of [[stored, true], [deflated, false], [utf8Bom, true], [utf16, false]]) {
    const bytes = fromHex(hex);
    const network = LinkNetwork.parseDocumentBytes(bytes, 'DOCX');
    assert.deepEqual(network.reconstructBytes(), bytes);
    assert.ok(network.links().every((link) => !link.metadata().flags.hasError));
    assert.deepEqual(kinds(network, LinkType.Semantic, 'document part').map((link) => link.metadata().definition), parts);
    const projection = network.visibleText();
    assert.equal(projection.text, text);
    assertCoverage(projection, bytes.length);
    const reopened = LinkNetwork.fromLino(network.toLino());
    assert.deepEqual(reopened.reconstructBytes(), bytes);
    assert.deepEqual(reopened.visibleText(), projection);
    const first = projection.map[0];
    assert.equal(first.origin.name, 'word/document.xml');
    assert.equal(Buffer.from(utf8(markup).slice(first.origin.start, first.origin.end)).toString(), 'Café ');
    const source = bytes.slice(first.sourceStart, first.sourceEnd);
    if (direct) assert.equal(Buffer.from(source).toString(), 'Café ');
    else assert.ok(source.length > first.origin.end - first.origin.start);
    const linkedTrees = kinds(network, LinkType.Semantic, 'document')
      .flatMap((link) => link.references().map((id) => network.link(id).metadata()))
      .filter(({ term }) => term === 'document part').map(({ definition }) => definition).sort();
    assert.deepEqual(linkedTrees, parts.filter((name) => name.startsWith('word/')).sort());
    assert.equal(LinkNetwork.parse(Buffer.from(bytes).toString('latin1'), 'DOCX').visibleText().text, text);
    const invalid = LinkNetwork.parseDocumentBytes(bytes.slice(0, -1), 'DOCX');
    assert.ok(kinds(invalid, LinkType.Semantic, 'ERROR')[0].metadata().flags.isError);
  }
  assert.equal(LinkNetwork.parse(markup, 'DOCX').visibleText().text, markupText);
  const nonBinaryMarkup = 'PK\x03\x04🧉';
  assert.equal(LinkNetwork.parse(nonBinaryMarkup, 'DOCX').reconstructText(), nonBinaryMarkup);
  const relocated = LinkNetwork.parseDocumentBytes(fromHex(fixture.docx.relocated), 'DOCX');
  assert.equal(relocated.visibleText().text, text);
  assert.equal(relocated.visibleText().map[0].origin.name, 'office/main.xml');
  assert.deepEqual(kinds(relocated, LinkType.Semantic, 'document part relationship')
    .map((link) => relocated.link(link.references()[1]).metadata().definition),
  ['office/main.xml', 'text/top.xml', 'text/bottom.xml', 'text/notes.xml']);
  record('I195-DOCUMENT-OPC-PARTS', 'docx', 'docxStoredAndDeflatedParts', context.name);
  record('I195-DOCUMENT-OPC-RELATIONSHIPS', 'docx', 'docxProjectPartsThroughRelationships', context.name);
  record('I195-DOCUMENT-DOCX-TEXT', 'docx', 'docxWordprocessingText', context.name);
  record('I195-DOCUMENT-TEXT-OFFSETS-DOCX', 'docx', 'documentTextByteOffsets', context.name);
});

test('HTML and Markdown map the same visible sentence back to the original spellings', (context) => {
  const { html, markdown, text, alternate, rich, richText } = fixture.visible;
  for (const [language, source] of [['HTML', html], ['Markdown', markdown]]) {
    const network = LinkNetwork.parse(source, language, ParseConfiguration.default());
    const bytes = Buffer.from(source);
    const projection = network.visibleText({ nbsp: 'space' });
    assert.equal(projection.text, text);
    assertCoverage(projection, bytes.length, true);
    for (const [word, spelling] of [['—', '&mdash;'], ['ежемесячно', 'ежемесячно'], [' ', '&nbsp;'], [' ', '&#32;']]) {
      const span = projection.map.find(({ sourceStart, sourceEnd }) =>
        bytes.subarray(sourceStart, sourceEnd).toString() === spelling);
      assert.equal(Buffer.from(text).subarray(span.textStart, span.textEnd).toString(), word);
    }
    const original = LinkNetwork.parseDocumentBytes(bytes, language);
    const restored = LinkNetwork.fromLino(original.toLino());
    assert.deepEqual(restored.reconstructBytes(), utf8(source));
    const bullets = restored.visibleText({ blockSeparator: '|', listBullet: '• ', nbsp: 'keep' });
    assert.equal(bullets.text, alternate);
    assertCoverage(bullets, bytes.length, true);
  }
  const formatted = LinkNetwork.parse(rich, 'md').visibleText();
  assert.equal(formatted.text, richText);
  assertCoverage(formatted, utf8(rich).length, true);
  assert.equal(LinkNetwork.parse('a   b &amp;', 'md').visibleText({
    decodeEntities: false, collapseWhitespace: false,
  }).text, 'a   b &amp;');
  record('I195-VISIBLE-TEXT-HTML', 'visible', 'htmlInlineText', context.name);
  record('I195-VISIBLE-TEXT-MARKDOWN', 'visible', 'markdownVisibleText', context.name);
  record('I195-VISIBLE-TEXT-OFFSETS', 'visible', 'visibleTextByteRanges', context.name);
});

test('literal nonbreaking spaces retain exact source bytes when normalized', () => {
  for (const collapseWhitespace of [true, false]) {
    const { text, map } = LinkNetwork.parse('<p>a\u00a0b</p>', 'HTML').visibleText({ nbsp: 'space', collapseWhitespace });
    assert.equal(text, 'a b');
    assert.deepEqual(map.map(({ sourceStart, sourceEnd }) => [sourceStart, sourceEnd]), [[3, 4], [4, 6], [6, 7]]);
  }
});

test('HTML decodes the complete named table and split numeric references', (context) => {
  let count = 0;
  for (const { source, text } of fixture.references) {
    const projection = LinkNetwork.parse(source, 'HTML').visibleText({ collapseWhitespace: false });
    assert.equal(projection.text, text);
    assertCoverage(projection, source.length, true);
    assert.deepEqual(projection.map.map(({ sourceStart, sourceEnd }) => source.slice(sourceStart, sourceEnd))
      .filter((name) => name !== '|'), source.split('|'));
    count += source.split('|').length;
  }
  assert.equal(count, 2231);
  const source = '&frac12;&#000000000000065;&#x00001F680;&#0;&#xD800;&#1114112;';
  const network = LinkNetwork.parse(source, 'HTML');
  const projection = network.visibleText();
  assert.equal(projection.text, '½A🚀���');
  assert.deepEqual(projection.map.map(({ sourceStart, sourceEnd }) => source.slice(sourceStart, sourceEnd)),
    source.match(/&[^;]+;/gu));
  assert.equal(network.visibleText({ decodeEntities: false }).text, source);
  assert.equal(LinkNetwork.parse('&frac<!-- gap -->12;', 'HTML').visibleText().text, '&frac12;');
  record('I195-VISIBLE-TEXT-REFERENCES', 'references', 'htmlCharacterReferences', context.name);
});

test('list bullets stay with their text and repeated breaks keep their own anchors', () => {
  const source = '<ul><li> First</li><li><p>Second</p></li></ul>a<br><br>b';
  const projection = LinkNetwork.parse(source, 'HTML').visibleText({ listBullet: '• ' });
  assert.equal(projection.text, '• First\n• Second\na\n\nb');
  assertCoverage(projection, source.length, true);
  assert.deepEqual(projection.map.slice(-3, -1).map(({ sourceStart, sourceEnd }) =>
    source.slice(sourceStart, sourceEnd)), ['<br>', '<br>']);
});

test('Markdown omits closing heading and continued quote markers only in context', () => {
  const source = '# Café ###\n\n> first\n> second\n\nC# > C ###';
  const network = LinkNetwork.parse(source, 'Markdown');
  assert.equal(network.visibleText().text, 'Café\nfirst second\nC# > C ###');
  const projection = network.visibleText({ collapseWhitespace: false });
  assert.equal(projection.text, 'Café\nfirst\nsecond\nC# > C ###');
  assertCoverage(projection, utf8(source).length, true);
});

function pdfStream(number, resources, content) {
  return `${number} 0 obj\n<< /Length ${content.length} ${resources} >>\nstream\n${content}\nendstream\nendobj\n`;
}

test('PDF restores the saved font after changing encodings', () => {
  const resources = '/Resources << /Font << /A << /Encoding << /Differences [65 /B] >> >> /B << /Encoding << /Differences [65 /C] >> >> >> >>';
  const content = 'BT /A 12 Tf ET q BT /B 12 Tf (A) Tj ET Q BT (A) Tj ET';
  const source = `%PDF-1.7\n${pdfStream(1, resources, content)}%%EOF\n`;
  assert.equal(LinkNetwork.parse(source, 'PDF').visibleText().text, 'C\nB');
});

test('PDF counts repeated form visits across the document and discards incomplete text', () => {
  function project(count) {
    const resources = '/Resources << /XObject << /F 2 0 R >> >>';
    const source = '%PDF-1.7\n4 0 obj << /Type /Catalog /Pages 5 0 R >> endobj\n'
      + '5 0 obj << /Type /Pages /Kids [6 0 R] /Count 1 >> endobj\n'
      + `6 0 obj << /Type /Page /Parent 5 0 R /Contents 1 0 R ${resources} >> endobj\n`
      + pdfStream(1, '', 'BT (start) Tj ET ' + '/F Do '.repeat(count))
      + pdfStream(2, '/Type /XObject /Subtype /Form /Resources << /XObject << /G 3 0 R >> >>', '/G Do '.repeat(count))
      + pdfStream(3, '/Type /XObject /Subtype /Form', 'BT (end) Tj ET') + '%%EOF\n';
    return LinkNetwork.parse(source, 'PDF').visibleText().text;
  }
  assert.equal(project(2), 'start\nend\nend\nend\nend');
  assert.equal(project(100), '');
});

test('WordprocessingML skips explicitly hidden runs including tabs and breaks', () => {
  const source = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>'
    + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t><w:tab/><w:br/></w:r>'
    + '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>shown</w:t></w:r>'
    + '<w:r><w:t>!</w:t></w:r></w:p></w:body></w:document>';
  assert.equal(LinkNetwork.parse(source, 'DOCX').visibleText().text, 'shown!');
});
