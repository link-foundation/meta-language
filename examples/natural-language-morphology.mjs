import { LinkNetwork, agreeWithNumber, analyzeMorphology, inflect } from '../js/src/index.js';

const source = 'Инженеры разработали новые сервисы и перевели их в облако.\n';
const network = LinkNetwork.parse(source, 'ru');
const lemmas = new Set(network.links().map((link) => link.metadata().term)
  .filter((term) => term?.startsWith('lemma:')).map((term) => term.slice(6)));
console.log('Lemmas', [...lemmas].join(', '));
console.log('Readings for сервисы', analyzeMorphology('сервисы', 'ru'));
console.log('Instrumental plural', inflect('сервис', { Case: 'Ins', Number: 'Plur' }, 'ru'));
for (const quantity of [1, 3, 5, 21, 25]) {
  console.log(`${quantity} ${agreeWithNumber('год', quantity, 'ru')}`);
}
