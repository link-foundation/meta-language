// Expected original spellings and prefixes are independent of runtime offset units.
import { writeProjectData } from '../../js/src/project-data-files.js';

const all = ['nfkc', 'quotes', 'case', 'dashes', 'yo', 'softHyphen', 'whitespace'];
const prefix = 'Опыт работы — ';
const phrase = '5 лет в «Примере», ведущий инженер';
const quote = '5 лет в "Примере", ведущий инженер';
const example = prefix + phrase + '.';
const hit = (before, text, names = [], edits = []) => [before, text, names, edits];
const lookup = (source, fragment, normalize, expected, maxEdits = 0, unit = 'grapheme') =>
  ({ source, fragment, normalize, expected, maxEdits, unit });
const pair = (left, right, n, normalize, expected) => ({ left, right, n, normalize, expected });

writeProjectData(new URL('../../parity/fixtures/span-lookup.lino', import.meta.url), {
  exact: [
    lookup(example, quote, [], []),
    lookup(example, quote, all, [hit(prefix, phrase, ['whitespace', 'quotes'])]),
    lookup(example, quote.replace(' ', ' '), ['quotes'], [hit(prefix, phrase, ['quotes'])]),
    lookup('📌Ёж—„Да“\r\n  ко­т', 'еж-"да" кот', all,
      [hit('📌', 'Ёж—„Да“\r\n  ко­т', ['softHyphen', 'whitespace', 'quotes', 'dashes', 'yo', 'case'])]),
    lookup('📌аАаА', 'аа', all, [hit('📌', 'аА', ['case']), hit('📌а', 'Аа', ['case']), hit('📌аА', 'аА', ['case'])]),
    lookup('е ё Е Ё', 'е', all, [hit('', 'е'), hit('е ', 'ё', ['yo']), hit('е ё ', 'Е', ['case']), hit('е ё Е ', 'Ё', ['yo', 'case'])]),
    lookup('ﬁ ＦＩ fi', 'fi', all, [hit('', 'ﬁ', ['nfkc']), hit('ﬁ ', 'ＦＩ', ['nfkc', 'case']), hit('ﬁ ＦＩ ', 'fi')]),
    lookup('ﬁ', 'f', ['nfkc'], []),
    lookup('e\u0301', 'é', ['nfkc'], [hit('', 'e\u0301', ['nfkc'])]),
    lookup('e\u00ad\u0301', 'é', all, [hit('', 'e\u00ad\u0301', ['softHyphen', 'nfkc'])]),
    lookup('a\u00adb', 'a', ['softHyphen'], [hit('', 'a'), hit('', 'a­', ['softHyphen'])]),
    lookup(' \u00ad ', ' ', ['softHyphen', 'whitespace'], [
      hit('', ' '), hit('', ' \u00ad', ['softHyphen']), hit('', ' \u00ad ', ['softHyphen', 'whitespace']),
      hit(' ', '\u00ad ', ['softHyphen']), hit(' \u00ad', ' '),
    ]),
    lookup('a  b', ' b', ['whitespace'], [hit('a', '  b', ['whitespace']), hit('a ', ' b')]),
    lookup('a', '­', all, []),
    lookup('а', 'a', all, []),
    lookup('A - b', 'a — b', ['case'], []),
    lookup('🌍 ΠΛΗΡΩΜΗ ΔΟΣΗΣ', 'πληρωμη δοσης', ['case'], [hit('🌍 ', 'ΠΛΗΡΩΜΗ ΔΟΣΗΣ', ['case'])]),
    lookup('🌿 Straße', 'STRASSE', ['case'], [hit('🌿 ', 'Straße', ['case'])]),
    lookup('🌿 STRASSE', 'Straße', ['case'], [hit('🌿 ', 'STRASSE', ['case'])]),
    lookup('ẞ', 'S', ['case'], []),
    lookup('ẞ', 'ss', ['case'], [hit('', 'ẞ', ['case'])]),
    lookup('ß', 'ss', [], []),
  ],
  grapheme: [
    lookup('📌a👩‍🔬z', 'a👨‍🚀z', [], [hit('📌', 'a👩‍🔬z', [], [['replace', 1, 1, '👩‍🔬', '👨‍🚀']])], 1),
    lookup('aXb', 'ab', [], [hit('', 'a', [], [['insert', 1, 1, '', 'b']]),
      hit('', 'aX', [], [['replace', 1, 1, 'X', 'b']]), hit('', 'aXb', [], [['delete', 1, 1, 'X', '']]),
      hit('a', 'Xb', [], [['replace', 0, 0, 'X', 'a']]), hit('aX', 'b', [], [['insert', 0, 0, '', 'a']])], 1),
    lookup('a', 'cat', [], [hit('', 'a', [], [['insert', 0, 0, '', 'c'], ['insert', 1, 2, '', 't']])], 2),
    lookup('a', 'cat', [], [], 1),
  ],
  word: [
    lookup('📌 Мой старый дом.', 'мой новый дом', all,
      [hit('📌 ', 'Мой старый дом', ['case'], [['replace', 1, 1, 'старый', 'новый']])], 1, 'word'),
    lookup('«abc»', 'abc', all, [hit('«', 'abc')], 1, 'word'),
    lookup('one,two', 'one two', [], [], 0, 'word'),
    lookup('one, two', 'one two', [], [hit('', 'one', [], [['insert', 1, 1, '', 'two']]),
      hit('', 'one, two'), hit('one, ', 'two', [], [['insert', 0, 0, '', 'one']])], 1, 'word'),
  ],
  overlap: [
    pair('📌 Кот, и кот и', 'кот и!', 2, ['case'], [['📌 ', 'Кот, и', '', 'кот и'], ['📌 Кот, и ', 'кот и', '', 'кот и']]),
    // The compatibility character expands to four words, never a partial source span.
    pair('ﷺ', 'صلى', 1, ['nfkc'], []),
    pair('ﷺ', 'صلى الله عليه وسلم', 4, ['nfkc'], [['', 'ﷺ', '', 'صلى الله عليه وسلم']]),
    pair('ab c', 'a bc', 2, [], []),
    pair("don't stop", 'don t stop', 2, [], []),
    pair('a a a', 'a a a', 2, [], [['', 'a a', '', 'a a'], ['', 'a a', 'a ', 'a a'],
      ['a ', 'a a', '', 'a a'], ['a ', 'a a', 'a ', 'a a']]),
    pair('cat', 'cat', 2, [], []),
    pair('🌍 Straße ΔΟΣΗΣ', 'STRASSE δοσης 🌿', 2, ['case'], [['🌍 ', 'Straße ΔΟΣΗΣ', '', 'STRASSE δοσης']]),
  ],
});
