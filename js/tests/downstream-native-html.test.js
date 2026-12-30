import assert from 'node:assert/strict';
import test from 'node:test';
import { LinkNetwork, LinkType } from 'meta-language';

test('the package entry point exposes native HTML elements, attributes, text and UTF-8 spans', () => {
  const source = '<article lang="fr" hidden>été <em>🙂</em> &amp;<br></article>\n';
  const network = LinkNetwork.parse(source, 'HTML');

  assert.ok(network.parseGrammars().some(({ id }) => id === 'native-html'));
  assert.ok(network.verifyFullMatch().isClean());
  assert.equal(network.reconstructText(), source);

  const isHtmlNode = (link) => {
    const { linkType, language, named } = link.metadata();
    return linkType === LinkType.Syntax && language === 'HTML' && named;
  };
  const children = (link) => link.references().map((id) => network.link(id)).filter(isHtmlNode);
  const kind = (link) => link.metadata().term;
  const raw = (link) => network.capturedText(link.id());
  const child = (link, term) => children(link).find((node) => kind(node) === term);
  const [document] = network.links().filter((link) => isHtmlNode(link) && kind(link) === 'document');
  const [article] = children(document);
  assert.equal(kind(article), 'element');

  const [opening, text, emphasis, entity, lineBreak, closing] = children(article);
  assert.deepEqual(children(article).map(kind), ['start_tag', 'text', 'element', 'entity', 'element', 'end_tag']);
  assert.equal(raw(child(opening, 'tag_name')), 'article');
  assert.equal(raw(child(closing, 'tag_name')), 'article');
  const attributes = children(opening).filter((link) => kind(link) === 'attribute');
  assert.deepEqual(attributes.map((link) => children(link).map(kind)), [
    ['attribute_name', 'quoted_attribute_value'], ['attribute_name'],
  ]);
  assert.deepEqual(attributes.map((link) => raw(child(link, 'attribute_name'))), ['lang', 'hidden']);
  assert.equal(raw(child(child(attributes[0], 'quoted_attribute_value'), 'attribute_value')), 'fr');
  assert.equal(raw(text), 'été');
  assert.equal(raw(entity), '&amp;');
  assert.deepEqual(children(lineBreak).map(kind), ['start_tag']);
  assert.equal(raw(child(child(lineBreak, 'start_tag'), 'tag_name')), 'br');

  const emphasisOpening = child(emphasis, 'start_tag');
  assert.equal(raw(child(emphasisOpening, 'tag_name')), 'em');
  const emoji = child(emphasis, 'text');
  const span = emoji.metadata().span;
  assert.deepEqual([span.byteRange.start, span.byteRange.end], [36, 40]);
  assert.deepEqual([span.start.row, span.start.column, span.end.row, span.end.column], [0, 36, 0, 40]);
  const bytes = Buffer.from(source, 'utf8');
  const toStringOffset = (offset) => bytes.subarray(0, offset).toString('utf8').length;
  const stringOffsets = [toStringOffset(span.byteRange.start), toStringOffset(span.byteRange.end)];
  assert.deepEqual(stringOffsets, [34, 36]);
  assert.equal(source.slice(...stringOffsets), '🙂');
  assert.equal(raw(emoji), '🙂');
  assert.deepEqual([document.metadata().span.end.row, document.metadata().span.end.column], [1, 0]);
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed grammar API parses, emits and searches recursive syntax offline', async () => {
  const { createGrammarParser, importEbnf, emitGbnf, importGbnf, LinkQuery } = await import('meta-language');
  const grammar = importEbnf('root = "x" | "(", root, ")" ;');
  const parser = createGrammarParser(grammar);
  const emitted = createGrammarParser(importGbnf(emitGbnf(grammar).source));
  for (const candidate of [parser, emitted]) {
    assert.equal(candidate.parseTree('((x))').ok, true);
    assert.equal(candidate.parseTree('((x)').ok, false);
  }
  const network = new LinkNetwork();
  const token = network.insertSourceToken('Markdown', 'a ((x)) b');
  const hits = parser.findAllInNetwork(network, LinkQuery.byType(LinkType.SourceToken));
  assert.deepEqual(hits.map(({ linkId, matched }) => [linkId, matched.start, matched.end, matched.text]),
    [[token, 2, 7, '((x))']]);
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed package locates JSON violations and repairs only permitted syntax', async () => {
  const { validateJson, recoverJson, createGrammarParser, importJsonSchema, emitGbnf, importGbnf } =
    await import('meta-language');
  const schema = {
    type: 'object', required: ['status', 'evidence'], additionalProperties: false,
    properties: { status: { enum: ['met', 'not_met', 'unknown'] }, evidence: { type: 'string' } },
  };
  const invalid = '{"evidence":"лет","status":"partially","extra":1}';
  const { valid, network, errors } = validateJson(invalid, schema);
  assert.equal(valid, false);
  assert.equal(network.reconstructText(), invalid);
  assert.deepEqual(errors.map(({ keyword, pointer }) => [keyword, pointer]),
    [['enum', '/status'], ['additionalProperties', '/extra']]);
  for (const issue of errors) {
    assert.deepEqual({ ...network.link(issue.link).metadata().span.byteRange }, issue.span);
  }
  const { start, end } = errors[0].span;
  assert.equal(Buffer.from(invalid).toString('utf8', start, end), '"partially"');

  const malformed = '{"status":"met","evidence":"five years",}';
  assert.equal(validateJson(malformed, schema).valid, false);
  assert.equal(recoverJson(malformed, { schema, allow: [] }).complete, false);
  const repair = recoverJson(malformed, { schema, allow: ['dropTrailingCommas'] });
  assert.equal(repair.complete, true);
  assert.deepEqual(repair.edits.map(({ kind, removed }) => [kind, removed]), [['dropTrailingCommas', ',']]);
  assert.equal(validateJson(repair.text, schema).valid, true);
  const truncated = recoverJson('{"status":"met"', { schema });
  assert.equal(truncated.complete, false);
  assert.ok(truncated.issues.some(issue => issue.pointer === '/evidence'));
  const parser = createGrammarParser(importGbnf(emitGbnf(importJsonSchema(schema)).source));
  assert.equal(parser.parseTree(repair.text).ok, true);
  assert.equal(parser.parseTree(invalid).ok, false);
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed package extracts typed values and captured phrases inside free text', async () => {
  const { createGrammarParser, importEbnf } = await import('meta-language');
  const source = '📌 Зарплата от 150 000 до 200 000 руб. в месяц.';
  const network = LinkNetwork.parse(source, 'Russian');
  const amount = network.links().map(link => link.metadata()).find(({ linkType, term }) =>
    linkType === LinkType.Semantic && term === 'value:money {"min":150000,"max":200000,"currency":"RUB"}');
  const { start, end } = amount.span.byteRange;
  const price = Buffer.from(source).toString('utf8', start, end);
  assert.equal(price, 'от 150 000 до 200 000 руб.');
  const grammar = importEbnf([
    'price = "от ", amount, " до ", amount, " ", currency ;',
    'amount = digit, {digit}, " ", digit, digit, digit ;',
    'currency = "руб." | "₽" ;',
    'digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" ;',
  ].join('\n'));
  const hits = createGrammarParser(grammar).findAll(source, { wordBoundaries: true, captures: ['amount', 'currency'] });
  assert.equal(hits.length, 1);
  assert.equal(source.slice(hits[0].start, hits[0].end), price);
  assert.deepEqual(hits[0].captures.amount.map(({ text }) => text), ['150 000', '200 000']);
  assert.equal(hits[0].captures.currency[0].text, 'руб.');
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed package locates a typographic quote and rejects a changed number', async () => {
  const { locate } = await import('meta-language');
  const source = '📌 5 лет в «Примере»';
  const network = new LinkNetwork();
  network.insertSourceToken('Russian', source);
  const options = { normalize: ['whitespace', 'quotes'] };
  const [hit] = locate(network, '5\u00a0лет в "Примере"', options);
  assert.equal(source.slice(hit.start, hit.end), '5 лет в «Примере»');
  assert.deepEqual(hit.normalizations, options.normalize);
  assert.deepEqual(locate(network, '6 лет в "Примере"', options), []);
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed package identifies Russian and English and analyzes inflected nouns', async () => {
  const { identifyLanguage, analyzeMorphology, agreeWithNumber } = await import('meta-language');
  for (const [source, language, word, lemma] of [
    ['Мы разрабатываем новые сервисы для работы с текстом.', 'Russian', 'сервисы', 'сервис'],
    ['The engineers are working on a new software project.', 'English', 'engineers', 'engineer'],
  ]) {
    assert.equal(identifyLanguage(source).language, language);
    const readings = analyzeMorphology(word, language);
    assert.ok(readings.some(reading => reading.lemma === lemma && reading.upos === 'NOUN'), word);
  }
  assert.equal(identifyLanguage('Да').language, null);
  assert.equal(agreeWithNumber('год', 5, 'ru'), 'лет');
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});

test('the installed package reports and parses its offline grammar assets', async () => {
  const { checkLanguageAvailability } = await import('meta-language');
  for (const [name, source] of [
    ['Markdown', '# Title\n\n- **item**\n'],
    ['YAML', 'key: value\n'],
    ['Kotlin', 'val x = 1\n'],
    ['Swift', 'let x = "🙂"\n'],
  ]) {
    assert.deepEqual(checkLanguageAvailability(name), { name, available: true, unavailableGrammarIds: [] });
    const network = LinkNetwork.parse(source, name);
    assert.equal(network.verifyFullMatch().isClean(), true, name);
    assert.equal(network.reconstructText(), source, name);
  }
  assert.deepEqual(globalThis.__issue195NetworkAttempts ?? [], []);
});
