import { writeProjectData } from '../../js/scripts/project-data.mjs';

const cases = {};
function add(group, language, source, kind, value) {
  (cases[group] ??= []).push([language, source, 'value:' + kind + ' ' + JSON.stringify(value)]);
}
for (const source of ['150 000', '150 000', '150 000', '150.000']) add('digits', 'Russian', source, 'number', 150000);
add('digits', 'English', '150,000', 'number', 150000);
add('digits', 'French', '1 200,50', 'number', 1200.5);
add('digits', 'Russian', '1.234.567,89', 'number', 1234567.89);
for (const source of ['два', 'две', 'двух', 'двум', 'двумя']) add('words', 'Russian', source, 'number', 2);
for (const source of ['полтора', 'полторы', 'полутора']) add('words', 'Russian', source, 'number', 1.5);
add('words', 'Russian', 'двадцати трёх', 'number', 23);
add('words', 'English', 'one hundred and twenty five', 'number', 125);
add('money', 'Russian', 'от 150 000 до 200 000 руб.', 'money', { min: 150000, max: 200000, currency: 'RUB' });
add('money', 'Russian', '200 тыс. ₽', 'money', { min: 200000, max: 200000, currency: 'RUB' });
add('money', 'English', '$5k–7k', 'money', { min: 5000, max: 7000, currency: 'USD' });
add('money', 'Russian', '1,5 млн EUR', 'money', { min: 1500000, max: 1500000, currency: 'EUR' });
add('money', 'Spanish', 'CHF 20 to 30', 'money', { min: 20, max: 30, currency: 'CHF' });
for (const [source, months] of [['3,5 года', 42], ['полтора года', 18], ['три года', 36], ['двух лет', 24]]) {
  add('duration', 'Russian', source, 'duration', { months });
}
add('duration', 'English', 'more than five years', 'duration', { months: 60, comparison: '>' });
add('duration', 'French', 'trois mois', 'duration', { months: 3 });
add('dates', 'Russian', '29.02.2024', 'date', '2024-02-29');
add('dates', 'English', '2024-05-01', 'date', '2024-05-01');
add('dates', 'English', 'March 5, 2020', 'date', '2020-03-05');
add('dates', 'Russian', '5 марта 2020', 'date', '2020-03-05');
add('dates', 'English', 'March 2020', 'date', '2020-03');
for (const end of ['н. в.', 'настоящее время']) add('interval', 'Russian', 'с 03.2019 по ' + end, 'date-range', { from: '2019-03', to: 'open' });
add('interval', 'English', 'March 2020 – present', 'date-range', { from: '2020-03', to: 'open' });
add('interval', 'English', '2019–2024', 'date-range', { from: '2019', to: '2024' });
add('ambiguity', 'English', '5-7', 'number-range', { min: 5, max: 7 });
add('ambiguity', 'English', '5-7', 'date', '--05-07');
add('duration', 'English', '1.1 years', 'duration', { months: 13.2 });
add('duration', 'English', 'twenty-five years', 'duration', { months: 300 });
add('money', 'English', 'two thousand five hundred dollars', 'money', { min: 2500, max: 2500, currency: 'USD' });
add('money', 'Russian', '0,0000001 млн ₽', 'money', { min: 0.1, max: 0.1, currency: 'RUB' });
add('interval', 'English', '2019-03 – present', 'date-range', { from: '2019-03', to: 'open' });
add('digits', 'Spanish', '150.000', 'number', 150000);
writeProjectData('parity/fixtures/natural-language-values.lino', cases);
