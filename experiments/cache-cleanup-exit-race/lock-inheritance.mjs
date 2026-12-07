// Run with util-linux flock. Pass --no-fork to make the watched PID hold the lock.
// Reap only that PID to force the ordering where its child has yet to exit.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const directory = mkdtempSync(path.join(tmpdir(), 'meta-language-lock-inheritance-'));
const file = path.join(directory, 'cargo-lock');
const holder = spawn('flock', [...process.argv.slice(2), file, 'sh', '-c', 'echo ready; exec sleep 3']);
const exited = once(holder, 'exit');
const closed = new Promise((resolve) => holder.once('close', resolve));
try {
  const ready = once(holder.stdout, 'data').then(([chunk]) => chunk.toString().trim());
  assert.equal(await Promise.race([ready, exited]), 'ready');
  holder.kill('SIGKILL');
  await exited;
  const probe = spawnSync('flock', ['--nonblock', '--conflict-exit-code', '99', file, 'true']);
  assert.equal(probe.status, 0, 'reaping the watched PID releases the lock');
  console.log('The lock is free after the watched PID exits.');
} finally {
  await closed;
  rmSync(directory, { recursive: true, force: true });
}
