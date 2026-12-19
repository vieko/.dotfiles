import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planGolem, parseAnvilArgs, githubSlug, writeRequest } from './golem-request.mjs';

const SHA = 'a'.repeat(40);
const env = { VERCEL_TEAM_ID: 'team_x', VERCEL_PROJECT_ID: 'prj_x', ANVIL_SANDBOX_GH_STS_POLICY: 'vieko-constructs-development' };
const probe = (over = {}) => ({
  toplevel: () => '/r/gtm',
  revParse: () => SHA,
  origin: () => 'git@github.com:vercel/gtm.git',
  dirtyTracked: () => false,
  visibility: () => 'PUBLIC',
  exists: (f) => f.endsWith('.md') || f.includes('gate'),
  ...over,
});
const plan = (args, over = {}, envOver = {}) => planGolem({ name: 'g', spec: '/s/x-spec.md', model: 'sol', cwd: '/r/gtm', env: { ...env, ...envOver }, args, dispatchId: 'g-1', probe: probe(over) });

test('a gtm run with a gate goes to the sandbox', () => {
  const p = plan(['-C', '/r/gtm', '--verify', 'pnpm -F x test', '--scope', 'packages/x/**', '--from', 'main', '-n', '2', '--gate-timeout', '900']);
  assert.equal(p.lane, 'sandbox');
  assert.deepEqual(p.request.gate, ['pnpm -F x test']);
  assert.deepEqual(p.request.scopes, ['packages/x/**']);
  assert.equal(p.request.repoUrl, 'https://github.com/vercel/gtm.git');
  assert.equal(p.request.ghStsPolicy, 'vieko-constructs-development');
  assert.equal(p.request.maxAttempts, 2);
  assert.equal(p.request.gateTimeout, '900s');
  assert.equal(p.request.specPath, 'x-spec.md');
  assert.equal(p.request.rebuildSnapshot, true);
});

test('vercel/gtm gets 8 vCPU by default, other repos 4, and ANVIL_SANDBOX_VCPUS overrides both', () => {
  const gate = ['--verify', 'pnpm test'];
  assert.equal(plan(gate).request.vcpus, 8);
  assert.equal(plan(gate, { origin: () => 'https://github.com/Vercel/GTM.git' }, { ANVIL_SANDBOX_GH_STS_REPOS: 'Vercel/GTM' }).request.vcpus, 8);
  assert.equal(plan(gate, { origin: () => 'https://github.com/vieko/anvil.git' }).request.vcpus, 4);
  assert.equal(plan(gate, {}, { ANVIL_SANDBOX_VCPUS: '4' }).request.vcpus, 4);
  assert.equal(plan(gate, { origin: () => 'https://github.com/vieko/anvil.git' }, { ANVIL_SANDBOX_VCPUS: '16' }).request.vcpus, 16);
  assert.equal(plan(gate, {}, { ANVIL_SANDBOX_VCPUS: '' }).request.vcpus, 8);
});

test('no gate falls back with a reason', () => {
  const p = plan(['--scope', 'apps/index/']);
  assert.equal(p.lane, 'local');
  assert.match(p.reason, /no --verify gate/);
});

test('flags the controller does not pass fall back', () => {
  for (const f of [['--effort', 'max'], ['--no-install'], ['--link', '**/.env.local'], ['--gate-crash-pattern=x']]) {
    const p = plan(['--verify', 'npm test', ...f]);
    assert.equal(p.lane, 'local', f.join(' '));
  }
});

test('private repos outside vercel/* and unlisted vercel repos fall back', () => {
  assert.match(plan(['--verify', 'npm test'], { origin: () => 'https://github.com/vieko/sigil', visibility: () => 'PRIVATE' }).reason, /private/);
  assert.match(plan(['--verify', 'npm test'], { origin: () => 'https://github.com/vercel/infra.git' }).reason, /clone list/);
  const pub = plan(['--verify', 'npm test'], { origin: () => 'https://github.com/vieko/.dotfiles.git' });
  assert.equal(pub.lane, 'sandbox');
  assert.equal(pub.request.ghStsPolicy, undefined);
});

test('a dirty checkout falls back', () => {
  assert.match(plan(['--verify', 'npm test'], { dirtyTracked: () => true }).reason, /uncommitted/);
});

test('a repo-path contract falls back; a sandbox-shaped contract goes through', () => {
  assert.match(plan(['--verify', 'pnpm test', '--contract', 'apps/x/route.test.ts']).reason, /\.anvil-input/);
  const p = plan(['--verify', 'bash .anvil-input/x-gate.sh', '--contract', '/s/x-gate.sh']);
  assert.equal(p.lane, 'sandbox');
  assert.deepEqual(p.request.contracts, ['x-gate.sh']);
});

test('host paths in a gate and a missing lane env fall back', () => {
  assert.match(plan(['--verify', 'bash /Users/v/gate.sh']).reason, /host path/);
  assert.match(plan(['--verify', 'npm test'], {}, { VERCEL_TEAM_ID: '' }).reason, /lane env/);
});

test('-n above the cap falls back', () => {
  assert.match(plan(['--verify', 'npm test', '-n', '6']).reason, /cap/);
});

test('parse helpers', () => {
  assert.deepEqual(parseAnvilArgs(['--verify=a', '--json', '-v', '--scope', 'b']).verify, ['a']);
  assert.equal(githubSlug('https://github.com/vercel/gtm.git'), 'vercel/gtm');
  assert.equal(githubSlug('ssh://git@github.com/vieko/x'), 'vieko/x');
  assert.equal(githubSlug('https://gitlab.com/a/b'), null);
});

test('writeRequest writes the spec, a literal prompt, and contracts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-'));
  const src = path.join(dir, 'src'); fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'x-gate.sh'), 'true\n');
  const p = planGolem({ name: 'g', spec: 'fix the thing', model: 'sol', cwd: '/r', env, args: ['--verify', 'bash .anvil-input/x-gate.sh', '--contract', path.join(src, 'x-gate.sh')], dispatchId: 'g-1', probe: probe({ exists: (f) => f.startsWith(src) }) });
  assert.equal(p.lane, 'sandbox');
  const out = path.join(dir, 'req');
  const file = writeRequest(p, out);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).specPath, 'prompt-spec.md');
  assert.equal(fs.readFileSync(path.join(out, 'prompt-spec.md'), 'utf8'), 'fix the thing\n');
  assert.ok(fs.existsSync(path.join(out, 'x-gate.sh')));
});
