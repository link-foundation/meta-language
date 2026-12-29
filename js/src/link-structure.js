// The grammar merge's monotone partition refinement, applied to ordered link
// edges. Classes are local to the operation, so mutations need no cache repair.
import { linkTypeToken } from './lino-serialization-write.js';

const maximumWork = 4_000_000;

function partition(network, roots, proposed) {
  const positions = new Map();
  const pending = [];
  const nodes = [];
  let work = 0;
  const charge = (amount) => {
    work += amount;
    if (work > maximumWork) throw new RangeError('link structure work limit exceeded');
  };
  const positionOf = (id) => {
    const key = id.asU64();
    if (!positions.has(key)) {
      charge(1);
      positions.set(key, pending.length);
      pending.push(id);
    }
    return positions.get(key);
  };
  let cursor = 0;
  const connectPending = (allowMissing) => {
    for (; cursor < pending.length; cursor += 1) {
      const link = network.link(pending[cursor]);
      if (!link) {
        if (!allowMissing) throw new TypeError(`unresolved link reference ${pending[cursor]}`);
        nodes.push([null, []]);
        continue;
      }
      const references = link.references();
      charge(references.length);
      const role = link.metadata().linkType;
      nodes.push([role === undefined ? '' : linkTypeToken(role), references.map(positionOf)]);
    }
  };
  let proposal;
  if (proposed) {
    charge(proposed.references.length);
    proposal = [linkTypeToken(proposed.linkType), proposed.references.map(positionOf)];
    connectPending(false);
  }
  const positionsOfRoots = roots.map(positionOf);
  connectPending(proposed !== undefined);
  if (proposal) nodes.push(proposal);
  const passCost = nodes.reduce((cost, [, references]) => cost + 1 + references.length, 0);
  let classes = nodes.map(() => 0);
  let count = 0;
  for (;;) {
    charge(passCost);
    const ranks = new Map();
    classes = nodes.map(([role, references], index) => {
      const signature = JSON.stringify([role, classes[index], ...references.map(reference => classes[reference])]);
      if (!ranks.has(signature)) ranks.set(signature, ranks.size);
      return ranks.get(signature);
    });
    if (count === ranks.size) return { nodes, classes, positionsOfRoots };
    count = ranks.size;
  }
}

/** Renders the rooted bisimulation quotient in ordered breadth-first order. */
export function identifyLinkStructure(network, root) {
  const { nodes, classes } = partition(network, [root]);
  const numbers = new Map();
  const pending = [];
  const numberOf = (position) => {
    const group = classes[position];
    if (!numbers.has(group)) {
      numbers.set(group, pending.length);
      pending.push(position);
    }
    return numbers.get(group);
  };
  numberOf(0);
  const definitions = [];
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const [role, references] = nodes[pending[cursor]];
    definitions.push([role, ...references.map(numberOf)]);
  }
  return `link structure 1 ${JSON.stringify(definitions)}`;
}

/** Finds a reusable anonymous link without modifying the network. */
export function findEquivalentAnonymousLink(network, references, linkType, declared) {
  const candidates = [];
  for (const link of network.links()) {
    const metadata = link.metadata();
    if (metadata.linkType === linkType && link.references().length === references.length && !declared.has(link.id().asU64())
      && !metadata.named && metadata.term === undefined && metadata.definition === undefined
      && metadata.language === undefined && metadata.span === undefined && !metadata.flags.hasRecoveryIssue()
      && !metadata.flags.isExtra) candidates.push(link.id());
  }
  const { classes, positionsOfRoots } = partition(network, candidates, { references, linkType });
  return candidates.find((_, index) => classes[positionsOfRoots[index]] === classes.at(-1));
}
