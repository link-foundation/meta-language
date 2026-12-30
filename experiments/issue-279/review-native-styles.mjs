// Reproduce the reviewed source edits from the archived Rust lint job.
// Run from the repository root with the unmodified job log as the argument.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeProjectData } from '../../js/scripts/project-data.mjs';

const headRevision = 'a97140dadc1388d720ad998117fff49ea81e6fa5';
const sourceRevision = 'c1b0639a649d6ea1070a593de486b0220214a309';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const log = readFileSync(process.argv[2]);
const lines = log.toString().replace(/\x1b\[[0-9;]*m/gu, '').split('\n');
assert.ok(lines[556].includes('Merge ' + headRevision + ' into '));
assert.ok(lines[559].includes(sourceRevision));
assert.ok(lines[861].includes('rustc 1.101.0'));
const sources = new Map();
const diagnostics = [];
const files = new Map();
for (const [index, message] of lines.entries()) {
  const error = /Z error: (.*)$/u.exec(message);
  if (!error) continue;
  const location = /--> (src\/\S+\.rs):(\d+):(\d+)$/u.exec(lines[index + 1]);
  if (!location) continue;
  const path = 'rust/' + location[1];
  // The visibility declarations and the emitter itself are hand-written.
  if (['rust/src/concept_ontology.rs', 'rust/src/concept_ontology/syntax.rs',
    'rust/src/translation/emit_javascript.rs'].includes(path)) continue;
  const line = Number(location[2]), column = Number(location[3]), logLine = index + 1;
  diagnostics.push({ logLine, path, line, column, message: error[1] });
  if (!sources.has(path)) {
    const source = execFileSync('git', ['show', headRevision + ':' + path], { encoding: 'utf8' });
    assert.match(source, /^\/\/ Generated /u);
    sources.set(path, source);
    files.set(path, { path, sha256: sha256(source), edits: [] });
  }
  const source = sources.get(path);
  const rows = source.split('\n');
  const start = rows.slice(0, line - 1).join('\n').length + column;
  const edits = files.get(path).edits;
  if (error[1].startsWith('unnecessary closure')) {
    const from = '.unwrap_or_else(|| -1f64)';
    // Nested lookups can report the outer expression first. Require the
    // rendered replacement to identify its own occurrence on the input line.
    const suggestion = /Z (\d+) \+ (.*\.unwrap_or\(-1f64\).*)/u.exec(lines.slice(index, index + 20).join('\n'));
    const target = Number(suggestion[1]);
    const before = rows[target - 1], after = suggestion[2];
    const column = after.indexOf('.unwrap_or(-1f64)');
    assert.equal(before.slice(0, column) + '.unwrap_or(-1f64)' + before.slice(column + from.length), after);
    const offset = rows.slice(0, target - 1).join('\n').length + 1 + column;
    assert.ok(offset >= start && source.startsWith(from, offset));
    edits.push({ offset, from, to: '.unwrap_or(-1f64)', logLine });
    continue;
  }
  assert.match(error[1], /logical && expression/u);
  const indent = rows[line - 1].match(/^ */u)[0];
  const chained = rows[line - 1].trimStart().startsWith('} else if ');
  const suffix = '\n' + indent + '} else {\n' + indent + '    false\n' + indent + '}';
  const stop = source.indexOf(suffix, start);
  assert.ok(stop > start && source.startsWith('if ', start));
  const from = source.slice(start, stop + suffix.length);
  const boundary = from.indexOf('{\n');
  assert.ok(boundary > 3);
  const condition = from.slice(3, boundary).trim();
  const body = source.slice(start + boundary + 2, stop).trim();
  // Preserve the short circuit, the right operand's scope and the precedence
  // of each disjunction. A preceding else still needs a block.
  const operand = text => text.includes('||') && !text.startsWith('{') && !text.startsWith('if ')
    ? '(' + text + ')' : text;
  const expression = operand(condition) + ' && ' + (logLine === 1521 ? body : operand(body));
  // Both classifiers have a leading success branch. Combine it with the
  // newly exposed predicate to preserve the same short circuit in both arms.
  if ([2604, 2841].includes(logLine)) {
    const offset = source.lastIndexOf('\n    if ', start) + 5;
    const prefix = source.slice(offset, start);
    const match = /^if (.*) \{\n        true\n    \} else $/u.exec(prefix);
    assert.ok(match);
    edits.push({ offset, from: prefix + from, to: match[1] + ' || (' + expression + ')', logLine });
  } else {
    edits.push({ offset: start, from, to: chained ? '{ ' + expression + ' }' : expression, logLine });
  }
}
assert.equal(diagnostics.length, 74);
assert.equal(files.size, 23);
for (const file of files.values()) file.edits.sort((left, right) => left.offset - right.offset);
writeProjectData('parity/self-translation/native-source-style-review-160872127373.lino', {
  schemaVersion: 1,
  reviewKind: 'Reviewed rendered CI diagnostics. No machine applicability metadata was reported or invented.',
  sourceRevision, headRevision,
  capture: { run: 52023407560, job: 160872127373, rustVersion: '1.101.0', logSha256: sha256(log), logBytes: log.length },
  diagnostics, files: [...files.values()],
});
