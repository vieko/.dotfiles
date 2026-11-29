import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveFailedWork, salvageNote } from '../lib/salvage.mjs';

const BASE = 'a'.repeat(40);
const vmWith = ({ patch = 'diff --git a/x b/x\n', code = 0, out = `BASE ${BASE}\n` } = {}) => async () => ({
  run: async (script) => { assert.match(script, /git add -A/, 'untracked files are staged into the diff'); return { code, out }; },
  readFile: async (path) => { assert.equal(path, '/tmp/rf.patch'); return Buffer.from(patch); },
});

test('salvage: the working tree\'s diff is saved under the familiar\'s log directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-salvage-'));
  try {
    const saved = await saveFailedWork({ vm: vmWith(), repoDir: '/workspace/repo', dir: join(dir, 'rfam-x'), now: () => new Date(2026, 10, 29, 11, 49, 39).getTime() });
    assert.equal(saved.path, join(dir, 'rfam-x', 'failed-20261129-114939.patch'));
    assert.equal(readFileSync(saved.path, 'utf8'), 'diff --git a/x b/x\n');
    assert.equal(saved.base, BASE);
    assert.match(salvageNote(saved, { name: 'x', repo: 'o/r' }), /Its work is saved: .*failed-20261129-114939\.patch \(19 bytes, against aaaaaaaaa\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('salvage: no changed file writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-salvage-'));
  try {
    assert.deepEqual(await saveFailedWork({ vm: vmWith({ patch: '' }), repoDir: '/workspace/repo', dir }), { empty: true });
    assert.deepEqual(readdirSync(dir), []);
    assert.match(salvageNote({ empty: true }, { name: 'x', repo: 'o/r' }), /changed no file/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('salvage: a VM that cannot be read gives the reason and never throws', async () => {
  const gone = await saveFailedWork({ vm: async () => { throw new Error('sandbox not found'); }, repoDir: '/workspace/repo', dir: '/nonexistent' });
  assert.deepEqual(gone, { error: 'sandbox not found' });
  const noClone = await saveFailedWork({ vm: vmWith({ code: 3, out: 'NO_BASE: origin/HEAD is not set' }), repoDir: '/workspace/repo', dir: '/nonexistent' });
  assert.match(noClone.error, /reading the working tree failed \(3\): NO_BASE/);
  assert.match(salvageNote(gone, { name: 'x', repo: 'o/r' }), /could not be saved \(sandbox not found\); the VM is kept until `cli\.mjs clean x`/);
});

test('salvage: a VM that does not answer is given up on', async () => {
  const saved = await saveFailedWork({ vm: () => new Promise(() => {}), repoDir: '/workspace/repo', dir: '/nonexistent', timeoutMs: 20 });
  assert.match(saved.error, /did not answer in 0 s/);
});
