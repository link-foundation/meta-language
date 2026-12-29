import { readFileSync } from 'node:fs';
import { Parser } from 'links-notation';

export function readDocumentCharacterRules(file) {
  const links = new Parser({ comments: false }).parse(readFileSync(file, 'utf8'));
  return Object.fromEntries(links.map(({ id, values }) => [id, values]));
}

export function documentCharacterMap(links) {
  return Object.fromEntries(links.map(({ values: [name, ...scalars] }) => [
    decodeURIComponent(name.id), String.fromCodePoint(...scalars.map(({ id }) => Number.parseInt(id, 16))),
  ]));
}
