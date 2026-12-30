import { writeProjectData } from '../../js/scripts/project-data.mjs';

// One ASCII terminal per token. Indices into this stream select original byte spans.
const words = {};
function add(language, terminal, value, forms) {
  const dictionary = words[language] ??= {};
  for (const form of forms.split(' ')) dictionary[form] = [terminal, String(value)];
}
const common = (...args) => add('*', ...args);
const english = (...args) => add('English', ...args);
const russian = (...args) => add('Russian', ...args);
common('R', '', '– — to до по');
common('P', '', '-');
common('J', '', ',');
common('F', '', 'from от с');
common('S', 1000, 'k к тыс тыс. тысяч тысячам тысячами тысячах');
common('Q', 1000000, 'millions млн млн. миллионов миллионам миллионами миллионах');
// Mark singular scale words that can stand alone with an implicit coefficient of one.
common('s', 1000, 'thousand тысяча тысячи тысяче тысячу тысячей тысячью тысячею');
common('q', 1000000, 'million миллион миллиона миллиону миллионом миллионе');
common('O', '', 'present now сегодня');
for (const [code, signs] of Object.entries({
  USD: '$ dollar dollars', RUB: '₽ руб руб. рубль рублей рубля рублю рублям рублём рублем рублями рубле рублях',
  EUR: '€ euro euros евро', GBP: '£', JPY: '¥', INR: '₹', UAH: '₴', KZT: '₸', TRY: '₺',
  KRW: '₩', ILS: '₪', THB: '฿', VND: '₫', PHP: '₱', NGN: '₦', BDT: '৳', PKR: '₨',
})) common('C', code, signs);
common('U', 12, 'year years год года году годом годы годах годам годами лет');
common('U', 1, 'month months месяц месяца месяцу месяцев месяцем месяцам месяцами месяцах месяце');
common('G', '', 'более больше');
common('L', '', 'менее меньше');
english('G', '', 'over');
english('L', '', 'under');
english('A', '', 'and');
english('H', 100, 'hundred');
const months = [
  'january январь января январе', 'february февраль февраля феврале', 'march март марта марте',
  'april апрель апреля апреле', 'may май мая мае', 'june июнь июня июне', 'july июль июля июле',
  'august август августа августе', 'september сентябрь сентября сентябре',
  'october октябрь октября октябре', 'november ноябрь ноября ноябре', 'december декабрь декабря декабре',
];
months.forEach((names, index) => common('M', index + 1, names));
function cardinal(value, forms, register) {
  register(value >= 100 ? 'B' : value >= 20 ? 'T' : value >= 10 ? 'E' : 'W', value, forms);
}
'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety'
  .split(' ').forEach((word, i) => cardinal(i < 20 ? i : (i - 18) * 10, word, english));
[
  'ноль нуль ноля нуля нолём нулём ноле нуле нолю нулю',
  'один одна одно одну одни одного одной одному одним одних одними одном одною',
  'два две двух двум двумя', 'три трёх трех трём трем тремя',
  'четыре четырёх четырех четырём четырем четырьмя',
].forEach((forms, i) => cardinal(i, forms, russian));
russian('W', 1.5, 'полтора полторы полутора');
'пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать тридцать'
  .split(' ').forEach((word, i) => {
    const stem = word === 'восемь' ? 'восьм' : word.slice(0, -1);
    cardinal(i === 16 ? 30 : i + 5, [word, stem + 'и', word + 'ю'].join(' '), russian);
  });
russian('W', 8, 'восьмью');
russian('T', 80, 'восьмьюдесятью');
russian('B', 800, 'восьмьюстами');
russian('B', 150, 'полтораста полутораста');
russian('T', 40, 'сорок сорока');
russian('T', 90, 'девяносто девяноста');
russian('B', 100, 'сто ста');
russian('B', 200, 'двести двухсот двумстам двумястами двухстах');
russian('B', 300, 'триста трёхсот трёмстам тремястами трёхстах трехсот тремстам трехстах');
russian('B', 400, 'четыреста четырёхсот четырёмстам четырьмястами четырёхстах четырехсот четыремстам четырехстах');
for (const [i, stem] of ['пят', 'шест', 'сем', 'восем', 'девят'].entries()) {
  const base = stem + 'ь';
  const oblique = (i === 3 ? 'восьм' : stem) + 'и';
  if (i < 4) russian('T', (5 + i) * 10, [base + 'десят', oblique + 'десяти', base + 'юдесятью'].join(' '));
  russian('B', (5 + i) * 100, [base + 'сот', oblique + 'сот', oblique + 'стам', base + 'юстами', oblique + 'стах'].join(' '));
}
for (const [language, names] of Object.entries({
  French: 'zéro un deux trois quatre cinq six sept huit neuf dix',
  Spanish: 'cero uno dos tres cuatro cinco seis siete ocho nueve diez',
  Portuguese: 'zero um dois três quatro cinco seis sete oito nove dez',
})) names.split(' ').forEach((word, i) => cardinal(i, word, (...args) => add(language, ...args)));
add('French', 'U', 12, 'ans an années année');
add('French', 'U', 1, 'mois');
add('Spanish', 'U', 12, 'año años');
add('Spanish', 'U', 1, 'mes meses');
add('Portuguese', 'U', 12, 'ano anos');
add('Portuguese', 'U', 1, 'mês meses');

// Rules search independently, including ambiguous readings of the same tokens.
const small = '(?:T(?:P?W)?|[WE])';
// X is both a decimal and a month.year date.
const cardinalGroup = '(?:[NYX]|(?:WH|B)(?:A?' + small + ')?|' + small + ')';
const thousands = '(?:(?:' + cardinalGroup + '[Ss]|s)(?:A?' + cardinalGroup + ')?|' + cardinalGroup + ')';
const count = '(?:(?:' + cardinalGroup + '[Qq]|q)(?:A?' + thousands + ')?|' + thousands + ')';
const date = '(?:MNJ?Y|NMY|MY|YPN|[YDX])';
const rules = {
  number: '(' + count + ')',
  range: 'F?(' + count + ')[RP](' + count + ')',
  money: 'F?(C?)(' + count + ')(C?)(?:[RP](C?)(' + count + ')(C?))?',
  duration: '([GL]?)(' + count + ')U',
  date: '(' + date + ')',
  partial: '(N)P(N)',
  interval: 'F?(' + date + ')[RP](' + date + '|O)',
};
// The patterns consume terminal codes only. P is a hyphen, R any other
// range connector, J a comma, D a numeric date and Y a four-digit year.
// A currency can appear on either amount. The action checks agreement.
const grammar = {
  tokenizer: String.raw`[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[.][0-9]{1,2}[.][0-9]{4}|[0-9]{1,3}(?:[   ][0-9]{3})+(?:[.,][0-9]+)?|[0-9]+(?:[.,][0-9]+)*|[нН][.] *[вВ][.]|[рР][уУ][бБ][.]|[тТ][ыЫ][сС][.]|[мМ][лЛ][нН][.]|[\p{L}\p{M}_]+|[^\p{White_Space}]`,
  commaDecimal: ['Russian', 'French', 'Spanish', 'Portuguese'],
  phrases: { 'more than': 'G', 'less than': 'L', 'настоящее время': 'O', 'н.в.': 'O', 'н. в.': 'O' },
  // Snapshot of ISO 4217 alphabetic codes, including fund and metal codes.
  currencies: 'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED VES VND VUV WST XAD XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW ZWG ZWL'.split(' '),
  words, rules,
};
for (const runtime of ['js', 'rust']) writeProjectData(runtime + '/src/data/natural-language-values.lino', grammar);
