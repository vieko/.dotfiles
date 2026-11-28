// The familiar image: durable-harness's base snapshot plus a C toolchain, so
// native modules with no prebuilt binary (better-sqlite3 in vercel/gtm) build
// in the VM. The model's user has no sudo, so the toolchain has to be in the
// image. The snapshot never expires; it goes stale only when durable-harness
// changes (its relay is in the base), and then the driver falls back to the
// plain base until `remote-familiar image build` runs again.

import { createHash } from 'node:crypto';

export const REGION = 'iad1';
export const PACKAGES = ['build-essential', 'python3', 'pkg-config'];
export const RECIPE = [
  'set -euo pipefail',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update -qq >/dev/null',
  `apt-get install -y -qq --no-install-recommends ${PACKAGES.join(' ')} >/dev/null`,
  'apt-get clean && rm -rf /var/lib/apt/lists/*',
  'gcc --version | head -1; make --version | head -1',
  // The model's user must be able to run it.
  "sudo -u agent -H -- bash -c 'cc --version >/dev/null && make --version >/dev/null && echo AGENT_TOOLCHAIN_OK'",
].join('\n');
export const recipeHash = () => createHash('sha256').update(RECIPE).digest('hex').slice(0, 16);

/**
 * Whether a recorded image fits this driver.
 * @returns {{ ok: true, snapshot: string } | { ok: false, reason: string }}
 */
export function imageStatus(record, { dhVersion, region = REGION }) {
  if (!record?.snapshotId) return { ok: false, reason: 'no familiar image is built' };
  if (record.dhVersion !== dhVersion) return { ok: false, reason: `the image is for durable-harness ${record.dhVersion}, the driver has ${dhVersion}` };
  if (record.region !== region) return { ok: false, reason: `the image is in ${record.region}, familiars run in ${region}` };
  if (record.recipe !== recipeHash()) return { ok: false, reason: 'the image recipe changed' };
  return { ok: true, snapshot: record.snapshotId };
}

/**
 * Build the image: a VM from the base, the recipe as root, then a snapshot with no expiry.
 * The build VM has open egress for apt; no model ever runs in it.
 */
export async function buildImage({ Sandbox, prepareSandboxBase, dhVersion, region = REGION, log = () => {} }) {
  const base = await prepareSandboxBase({ region });
  log(`base ${base.snapshotId}${base.built ? ' (built now)' : ''}`);
  const sb = await Sandbox.create({ source: { type: 'snapshot', snapshotId: base.snapshotId }, region, resources: { vcpus: 2 }, timeout: 20 * 60_000, networkPolicy: 'allow-all' });
  let snapshotted = false;
  try {
    const r = await sb.runCommand({ cmd: 'sudo', args: ['bash', '-c', RECIPE] });
    const out = String(await r.output('both'));
    if (r.exitCode !== 0 || !out.includes('AGENT_TOOLCHAIN_OK')) throw new Error(`the image recipe failed (${r.exitCode}): ${out.slice(-1500)}`);
    log(out.trim());
    const snap = await sb.snapshot({ expiration: 0 });
    snapshotted = true;
    return { snapshotId: snap.snapshotId, baseSnapshotId: base.snapshotId, dhVersion, region, recipe: recipeHash(), packages: PACKAGES, builtAt: Date.now() };
  } finally {
    // A snapshot stops the VM itself.
    if (!snapshotted) await sb.stop().catch(() => {});
  }
}
