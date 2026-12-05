import { readFileSync } from 'node:fs';

import { linkTypeFromToken, parseLinoStatements } from './lino-serialization.js';

let roots;

/** Read the packaged Links declarations once on first use. */
export function selfDescriptionRoots() {
  if (roots) return roots;
  const text = readFileSync(new URL('./data/self-description.lino', import.meta.url), 'utf8');
  const declarations = parseLinoStatements(text);
  const names = new Set(declarations.map(declaration => declaration.id));
  if (names.size !== declarations.length) throw new TypeError('duplicate self-description root');
  roots = Object.freeze(declarations.map(({ id: term, values: [role, ...references] }) => {
    if (!term || role?.id !== 'role' || role.values.length !== 1 || role.values[0].values.length !== 0
      || references.length === 0 || references.some(reference => reference.values.length || !names.has(reference.id))) {
      throw new TypeError('invalid self-description root');
    }
    return Object.freeze({
      term,
      linkType: linkTypeFromToken(role.values[0].id),
      references: Object.freeze(references.map(reference => reference.id)),
    });
  }));
  return roots;
}

/** Load the packaged vocabulary as groups of named declarations. */
export function linkNetworkVocabulary() {
  return parseLinoStatements(readFileSync(new URL('./data/link-network-vocabulary.lino', import.meta.url), 'utf8'));
}
