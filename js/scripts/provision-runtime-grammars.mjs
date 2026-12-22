import { downloadExternalGrammarAssets } from './external-grammar-cache.mjs';
import { readProjectData } from './project-data.mjs';

const lock = readProjectData(new URL('../src/vendor/grammars/grammar-lock.lino', import.meta.url));
const assets = Object.entries(lock.grammars)
  .filter(([, grammar]) => !grammar.oracle)
  .map(([id]) => `js/src/vendor/grammars/${id}.wasm.gz`);

const prepared = await downloadExternalGrammarAssets({ assets, materialize: true });
console.log(`Prepared ${prepared.length} pinned runtime grammar binaries.`);
