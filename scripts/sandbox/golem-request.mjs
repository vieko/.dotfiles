#!/usr/bin/env node
// golem-request.mjs: decide a golem's lane and, for the sandbox, write the
// controller's request (dotfiles#73). summon-golem.sh calls it with the anvil
// arguments it was given; the answer is one JSON line on stdout:
//   {"lane":"sandbox","request":"<dir>/request.json"}
//   {"lane":"local","reason":"<why the sandbox cannot take this run>"}
// The sandbox is the default lane; a run falls back to the Mac only for a
// reason the controller would refuse anyway, and the reason is logged.
//
// Usage: golem-request.mjs --name N --spec S --model M --out DIR [--dispatch ID] -- <anvil args...>
// Env (from ~/private/lanes/sandbox-golem.env): VERCEL_TEAM_ID, VERCEL_PROJECT_ID,
// ANVIL_SANDBOX_GH_STS_POLICY; optional ANVIL_SANDBOX_GH_STS_REPOS (default
// vercel/gtm), ANVIL_SANDBOX_VCPUS (4; 8 for vercel/gtm), ANVIL_SANDBOX_TIMEOUT_MS (7200000).
// No dependencies: the house checks run its test without an install.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VALUE_FLAGS = { '-C': 'dir', '--dir': 'dir', '--from': 'from', '--model': 'model', '-n': 'maxAttempts', '--max-attempts': 'maxAttempts', '--verify': 'verify', '--gate-timeout': 'gateTimeout', '--scope': 'scope', '--contract': 'contract' };
// summon-golem.sh adds these itself; harmless when repeated.
const IGNORED = new Set(['--json', '-v', '--verbose', '--reasoning']);
// Flags anvil takes that the controller does not pass to the remote run.
const LOCAL_ONLY = new Set(['--effort', '--gate-crash-pattern', '--no-baseline', '--link', '--no-install', '-q', '--quiet']);
const LOCAL_ONLY_WITH_VALUE = new Set(['--effort', '--gate-crash-pattern', '--link']);
const MAX_ATTEMPTS = 5; // the controller's cap
// A sandbox has 2 GB per vCPU. gtm's type-check gate is killed for memory at 4 vCPU / 8 GB
// (dotfiles#73), so it gets 8 vCPU / 16 GB. ANVIL_SANDBOX_VCPUS overrides for any repo.
const DEFAULT_VCPUS = 4;
const REPO_VCPUS = { 'vercel/gtm': 8 };
export const defaultVcpus = (slug) => REPO_VCPUS[String(slug).toLowerCase()] ?? DEFAULT_VCPUS;
const HOST_PATH = /(?:~\/|\/(?:Users|home|tmp|var|private|workspace|mnt|root|opt)\/)/;

class Local extends Error {}
const local = (reason) => { throw new Local(reason); };

/** Parse anvil run arguments into the fields the request needs. */
export function parseAnvilArgs(args) {
  const out = { verify: [], scope: [], contract: [] };
  for (let i = 0; i < args.length; i++) {
    let flag = args[i], value;
    const eq = flag.startsWith('--') ? flag.indexOf('=') : -1;
    if (eq > 0) { value = flag.slice(eq + 1); flag = flag.slice(0, eq); }
    if (IGNORED.has(flag)) continue;
    if (LOCAL_ONLY.has(flag)) local(`${flag} is not passed to the sandbox run`);
    const key = VALUE_FLAGS[flag];
    if (!key) local(`unknown anvil argument for the sandbox lane: ${flag}`);
    if (value === undefined) {
      if (i + 1 >= args.length) local(`${flag} has no value`);
      value = args[++i];
    }
    if (Array.isArray(out[key])) out[key].push(value); else out[key] = value;
  }
  return out;
}

/** owner/repo from an origin URL, or null when it is not GitHub. */
export function githubSlug(url) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export function normalizeGateTimeout(v) {
  if (v === undefined) return undefined;
  if (/^\d+$/.test(v)) return `${v}s`;
  if (/^\d+[smh]$/.test(v)) return v;
  local(`--gate-timeout ${v} is not a duration the controller accepts`);
}

const safeRelative = (x) => !!x.trim() && !x.startsWith('/') && !x.startsWith('-') && !x.split(/[\\/]/).includes('..') && !HOST_PATH.test(x);

/**
 * Plan a golem's lane. All effects come in through `probe` so the rules are
 * testable: probe.toplevel(dir), probe.revParse(dir, ref), probe.origin(dir),
 * probe.dirtyTracked(dir), probe.visibility(slug) -> 'PUBLIC' | 'PRIVATE' | null,
 * probe.exists(file).
 */
export function planGolem({ name, spec, model, cwd, env, args, dispatchId, probe }) {
  try {
    const a = parseAnvilArgs(args);
    if (!env.VERCEL_TEAM_ID || !env.VERCEL_PROJECT_ID) local('the sandbox lane env is not loaded (VERCEL_TEAM_ID, VERCEL_PROJECT_ID)');
    if (!a.verify.length) local('no --verify gate: the sandbox needs an explicit gate (anvil detects one only on the Mac)');
    for (const g of a.verify) if (HOST_PATH.test(g) || /(^|[\s=])--link(\s|$)/.test(g)) local(`gate command uses a host path or --link: ${g}`);
    for (const s of a.scope) if (!safeRelative(s)) local(`scope is not a safe relative glob: ${s}`);
    let maxAttempts;
    if (a.maxAttempts !== undefined) {
      maxAttempts = Number(a.maxAttempts);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS) local(`-n ${a.maxAttempts} is outside the sandbox cap of 1 to ${MAX_ATTEMPTS}`);
    }
    const gateTimeout = normalizeGateTimeout(a.gateTimeout);
    const repo = probe.toplevel(path.resolve(cwd, a.dir ?? '.'));
    if (!repo) local(`${a.dir ?? cwd} is not a git repository`);
    const slug = githubSlug(probe.origin(repo) ?? '');
    if (!slug) local('origin is not a GitHub repository');
    const owner = slug.split('/')[0];
    let ghStsPolicy;
    if (owner === 'vercel') {
      const allowed = (env.ANVIL_SANDBOX_GH_STS_REPOS ?? 'vercel/gtm').split(',').map(s => s.trim()).filter(Boolean);
      if (!allowed.includes(slug)) local(`${slug} is not in the sandbox's gh-sts clone list (${allowed.join(', ')})`);
      if (!env.ANVIL_SANDBOX_GH_STS_POLICY) local('ANVIL_SANDBOX_GH_STS_POLICY is not set for a vercel/* repo');
      ghStsPolicy = env.ANVIL_SANDBOX_GH_STS_POLICY;
    } else {
      const vis = probe.visibility(slug);
      if (vis === 'PRIVATE') local(`${slug} is private and outside vercel/*: the sandbox has no clone credential for it`);
      if (vis !== 'PUBLIC') local(`could not confirm that ${slug} is public`);
    }
    // anvil seeds a contract at its repo path on the Mac, but the controller
    // seeds it at .anvil-input/<name>. A contract runs in the sandbox only
    // when the gate was written for that location.
    for (const c of a.contract) {
      const base = path.basename(c);
      if (!a.verify.some(g => g.includes(`.anvil-input/${base}`))) local(`contract ${c} would move to .anvil-input/${base} in the sandbox, and no gate refers to it there`);
    }
    if (probe.dirtyTracked(repo)) local(`${repo} has uncommitted tracked changes; the controller needs a clean checkout`);
    const forkSha = probe.revParse(repo, a.from ?? 'HEAD');
    if (!forkSha) local(`cannot resolve ${a.from ?? 'HEAD'} in ${repo}`);
    const contracts = a.contract.map(c => {
      const abs = path.isAbsolute(c) ? c : path.resolve(repo, c);
      if (!probe.exists(abs)) local(`contract not found: ${c}`);
      return abs;
    });
    const names = contracts.map(c => path.basename(c));
    if (new Set(names).size !== names.length) local('two contracts share a file name');
    const specIsFile = probe.exists(spec);
    const request = {
      repoUrl: `https://github.com/${slug}.git`,
      forkSha,
      specPath: specIsFile ? path.basename(spec) : 'prompt-spec.md',
      gate: a.verify,
      scopes: a.scope,
      contracts: names,
      model: a.model ?? model,
      ...(gateTimeout ? { gateTimeout } : {}),
      teamId: env.VERCEL_TEAM_ID,
      projectId: env.VERCEL_PROJECT_ID,
      ...(ghStsPolicy ? { ghStsPolicy } : {}),
      vcpus: Number(env.ANVIL_SANDBOX_VCPUS || defaultVcpus(slug)),
      timeoutMs: Number(env.ANVIL_SANDBOX_TIMEOUT_MS ?? 7_200_000),
      localRepo: repo,
      dispatchId,
      // A repo with no snapshot gets one built on first use; a near match is still preferred.
      rebuildSnapshot: true,
      ...(maxAttempts ? { maxAttempts } : {}),
    };
    if (request.model.startsWith('-')) local(`model ${request.model} is option-like`);
    return { lane: 'sandbox', request, spec: { file: specIsFile ? spec : null, text: specIsFile ? null : spec, name: request.specPath }, contracts };
  } catch (e) {
    if (e instanceof Local) return { lane: 'local', reason: e.message };
    throw e;
  }
}

/** Write the request directory: request.json, the spec, and the contracts. */
export function writeRequest(plan, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const specDest = path.join(outDir, plan.spec.name);
  if (plan.spec.file) fs.copyFileSync(plan.spec.file, specDest); else fs.writeFileSync(specDest, `${plan.spec.text}\n`);
  for (const c of plan.contracts) fs.copyFileSync(c, path.join(outDir, path.basename(c)));
  const file = path.join(outDir, 'request.json');
  fs.writeFileSync(file, `${JSON.stringify(plan.request, null, 2)}\n`);
  return file;
}

const run = (cmd, argv, cwd) => {
  try { return execFileSync(cmd, argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
};

export const hostProbe = {
  toplevel: (dir) => run('git', ['-C', dir, 'rev-parse', '--show-toplevel']),
  revParse: (dir, ref) => run('git', ['-C', dir, 'rev-parse', '--verify', `${ref}^{commit}`]),
  origin: (dir) => run('git', ['-C', dir, 'remote', 'get-url', 'origin']),
  dirtyTracked: (dir) => (run('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=no']) ?? 'x') !== '',
  visibility: (slug) => run('gh', ['repo', 'view', slug, '--json', 'visibility', '-q', '.visibility']),
  exists: (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } },
};

function main(argv) {
  const sep = argv.indexOf('--');
  const own = sep < 0 ? argv : argv.slice(0, sep);
  const args = sep < 0 ? [] : argv.slice(sep + 1);
  const opt = {};
  for (let i = 0; i < own.length; i += 2) opt[own[i].replace(/^--/, '')] = own[i + 1];
  for (const k of ['name', 'spec', 'model', 'out']) if (!opt[k]) { console.error(`golem-request: --${k} is required`); return 2; }
  const dispatchId = opt.dispatch ?? opt.name;
  const plan = planGolem({ name: opt.name, spec: opt.spec, model: opt.model, cwd: process.cwd(), env: process.env, args, dispatchId, probe: hostProbe });
  if (plan.lane === 'local') { console.log(JSON.stringify(plan)); return 0; }
  console.log(JSON.stringify({ lane: 'sandbox', request: writeRequest(plan, opt.out) }));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
