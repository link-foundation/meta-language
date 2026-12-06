import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProjectData } from '../scripts/project-data.mjs';
import { LinkNetwork, LinkType, ParseConfiguration } from '../src/index.js';

const fixture = readProjectData(new URL('../../parity/fixtures/document-text.lino', import.meta.url));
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

test('HTML visible text decodes references, excludes hidden markup, and anchors UTF-8 output', () => {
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
  }
  assert.equal(LinkNetwork.parse('<p> a   b &amp; </p>', 'HTML').visibleText({
    collapseWhitespace: false, decodeEntities: false,
  }).text, ' a   b &amp; ');
});

test('PDF extracts mapped show-text operators from ordered page streams and retains their encoded source', () => {
  const { bytes: hex, text, disabled } = fixture.pdf;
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
  const origin = projection.map[0];
  assert.deepEqual(origin.origin, { name: 'PDF stream', start: 13, end: 35 });
  assert.equal(bytes[origin.sourceStart], 0x78);
  const stream = kinds(network, LinkType.Semantic, 'content_stream')[0];
  assert.ok(stream.references().map((id) => network.link(id)).some((link) => link.metadata().term === 'stream_data'));
  const optOut = LinkNetwork.parseDocumentBytes(bytes, 'pdf', ParseConfiguration.default().withDocumentStreamDecoding(false));
  assert.equal(optOut.visibleText().text, disabled);
  assert.equal(kinds(optOut, LinkType.Semantic, 'content_stream').length, 0);
  assert.deepEqual(optOut.reconstructBytes(), bytes);
});

test('stored and deflated DOCX packages expose related parts and preserve binary source', () => {
  const { stored, deflated, text, parts, markup, markupText } = fixture.docx;
  for (const [hex, compressed] of [[stored, false], [deflated, true]]) {
    const bytes = fromHex(hex);
    const network = LinkNetwork.parseDocumentBytes(bytes, 'DOCX');
    assert.deepEqual(network.reconstructBytes(), bytes);
    assert.ok(network.links().every((link) => !link.metadata().flags.hasError));
    assert.deepEqual(kinds(network, LinkType.Semantic, 'document part').map((link) => link.metadata().definition), parts);
    const projection = network.visibleText();
    assert.equal(projection.text, text);
    assertCoverage(projection, bytes.length);
    const first = projection.map[0];
    assert.equal(first.origin.name, 'word/document.xml');
    assert.equal(Buffer.from(utf8(markup).slice(first.origin.start, first.origin.end)).toString(), 'Café ');
    const source = bytes.slice(first.sourceStart, first.sourceEnd);
    if (compressed) assert.ok(source.length > first.origin.end - first.origin.start);
    else assert.equal(Buffer.from(source).toString(), 'Café ');
    assert.ok(kinds(network, LinkType.Semantic, 'document').some((link) => link.references()
      .map((id) => network.link(id)).some((child) => child.metadata().definition === 'word/document.xml')));
    assert.equal(LinkNetwork.parse(Buffer.from(bytes).toString('latin1'), 'DOCX').visibleText().text, text);
    const invalid = LinkNetwork.parseDocumentBytes(bytes.slice(0, -1), 'DOCX');
    assert.ok(kinds(invalid, LinkType.Semantic, 'ERROR')[0].metadata().flags.isError);
  }
  assert.equal(LinkNetwork.parse(markup, 'DOCX').visibleText().text, markupText);
});
