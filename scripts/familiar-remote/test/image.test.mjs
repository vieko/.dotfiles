import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildImage, imageStatus, recipeHash, REGION, RECIPE } from '../lib/image.mjs';

const good = { snapshotId: 'snap_img', dhVersion: '0.0.2', region: REGION, recipe: recipeHash() };

test('imageStatus: a matching record is used; any mismatch falls back to the base with a reason', () => {
  assert.deepEqual(imageStatus(good, { dhVersion: '0.0.2' }), { ok: true, snapshot: 'snap_img' });
  for (const [rec, re] of [
    [null, /no familiar image/],
    [{ ...good, dhVersion: '0.0.1' }, /durable-harness 0\.0\.1.*0\.0\.2/],
    [{ ...good, region: 'sfo1' }, /sfo1/],
    [{ ...good, recipe: 'old' }, /recipe changed/],
  ]) {
    const st = imageStatus(rec, { dhVersion: '0.0.2' });
    assert.equal(st.ok, false);
    assert.match(st.reason, re);
  }
});

function fakeSandbox({ out = 'gcc 15\nGNU Make\nAGENT_TOOLCHAIN_OK\n', code = 0 } = {}) {
  const calls = [];
  const sb = {
    runCommand: async (o) => { calls.push(['run', o]); return { exitCode: code, output: async () => out }; },
    snapshot: async (o) => { calls.push(['snapshot', o]); return { snapshotId: 'snap_new' }; },
    stop: async () => { calls.push(['stop']); },
  };
  return { calls, Sandbox: { create: async (o) => { calls.push(['create', o]); return sb; } } };
}

test('buildImage: boots from the base, runs the recipe as root, snapshots with no expiry', async () => {
  const f = fakeSandbox();
  const rec = await buildImage({ Sandbox: f.Sandbox, prepareSandboxBase: async () => ({ snapshotId: 'snap_base', built: false }), dhVersion: '0.0.2' });
  const create = f.calls.find((c) => c[0] === 'create')[1];
  assert.deepEqual(create.source, { type: 'snapshot', snapshotId: 'snap_base' });
  const run = f.calls.find((c) => c[0] === 'run')[1];
  assert.deepEqual(run, { cmd: 'sudo', args: ['bash', '-c', RECIPE] });
  assert.deepEqual(f.calls.find((c) => c[0] === 'snapshot')[1], { expiration: 0 });
  assert.ok(!f.calls.some((c) => c[0] === 'stop'));
  assert.equal(rec.snapshotId, 'snap_new');
  assert.equal(rec.baseSnapshotId, 'snap_base');
  assert.deepEqual(imageStatus(rec, { dhVersion: '0.0.2' }), { ok: true, snapshot: 'snap_new' });
});

test('buildImage: a failed recipe, or one the agent user cannot use, stops the VM and records nothing', async () => {
  for (const opts of [{ code: 100 }, { out: 'gcc 15\n' }]) {
    const f = fakeSandbox(opts);
    await assert.rejects(buildImage({ Sandbox: f.Sandbox, prepareSandboxBase: async () => ({ snapshotId: 'snap_base' }), dhVersion: '0.0.2' }), /recipe failed/);
    assert.ok(f.calls.some((c) => c[0] === 'stop'));
    assert.ok(!f.calls.some((c) => c[0] === 'snapshot'));
  }
});
