import { createGrammarParser, importEbnf, LinkNetwork, LinkQuery } from '../js/src/index.js';

const grammar = importEbnf([
  'price = "от", ws, amount, [ws, "до", ws, amount], [ws, currency] ;',
  'amount = digit, {digit | " "} ;',
  'currency = "руб." | "₽" ;',
  'ws = " ", {" "} ;',
  'digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" ;',
].join('\n'));
const parser = createGrammarParser(grammar);
const options = { rule: 'price', wordBoundaries: true, captures: ['amount', 'currency'] };
const paragraph = 'Бюджет обсуждаем: от 150 000 руб., для старших — от 200 000 до 250 000 ₽.';

function priceOf({ start, end, text, captures }) {
  const [from, to = null] = captures.amount.map(amount => Number(amount.text.replaceAll(' ', '')));
  return { start, end, text, from, to, currency: captures.currency.length ? 'RUB' : null };
}

console.log(parser.findAll(paragraph, options).map(priceOf));

const markdown = LinkNetwork.parse(`# Оценка\n\n${paragraph}\n`, 'Markdown');
const query = LinkQuery.fromSexpression('(paragraph) @body').withLanguage('Markdown');
console.log(parser.findAllInNetwork(markdown, query, { ...options, capture: 'body' })
  .map(({ linkId, matched }) => ({ linkId, ...priceOf(matched) })));
