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
