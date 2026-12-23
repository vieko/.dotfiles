// Runs the real driver.mjs as its own process, in a temp copy of its folder
// whose node_modules are fakes (driver-fakes.mjs) and with a temp HOME: no
// network, VM, model call, or access to the launchd driver's state.
// $FAMILIAR_DRIVER replaces driver.mjs (driver-mutants.mjs uses it).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addressOf } from '../lib/state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const APPROVALS = 'pi/.pi/agent/extensions/destructive-guard/approvals.mjs';
export const SUMMONER = 's-aaaaaaaaaaaa';
const WAIT_MS = Number(process.env.DRIVER_TEST_WAIT_MS || 15_000);
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const read = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };
const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : []);
/** Whole or not at all: the driver polls these folders. */
const put = (path, value) => { writeFileSync(`${path}.tmp`, JSON.stringify(value)); renameSync(`${path}.tmp`, path); };

const MODEL_DONE = [{ name: 'model', status: 'completed', output: { content: [{ type: 'text' }] } }];
export const MODEL_WANTS_TOOL = [{ name: 'model', status: 'completed', output: { content: [{ type: 'toolCall' }] } }];

export function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-driver-'));
  const home = join(dir, 'home');
  const ctl = join(dir, 'ctl');
  const app = join(dir, 'repo', 'scripts', 'familiar-remote');
  const state = join(home, '.local', 'state', 'remote-familiars');
  const post = join(home, '.pi', 'agent', 'post');
  const bin = join(dir, 'bin');
  for (const d of [join(ctl, 'sessions'), join(ctl, 'commands'), join(app, 'node_modules'), join(state, 'requests'), join(state, 'familiars'), join(post, 'bin'), join(home, '.scripts'), bin]) mkdirSync(d, { recursive: true });

  cpSync(process.env.FAMILIAR_DRIVER || join(ROOT, 'driver.mjs'), join(app, 'driver.mjs'));
  cpSync(join(ROOT, 'lib'), join(app, 'lib'), { recursive: true });
  mkdirSync(dirname(join(dir, 'repo', APPROVALS)), { recursive: true });
  cpSync(join(ROOT, '..', '..', APPROVALS), join(dir, 'repo', APPROVALS));
  cpSync(join(here, 'driver-fakes.mjs'), join(app, 'node_modules', 'fakes.mjs'));
  for (const [name, subpaths] of Object.entries({ 'durable-harness': ['.', './pi', './sandbox'], '@workflow/world-local': ['.'], '@vercel/sandbox': ['.'], '@vercel/oidc': ['.'], '@earendil-works/pi-ai': ['.', './providers/vercel-ai-gateway'] })) {
    const pkg = join(app, 'node_modules', name);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '0.0.0-fake', type: 'module', exports: Object.fromEntries(subpaths.map((s) => [s, './index.js'])) }));
    writeFileSync(join(pkg, 'index.js'), `export * from '${name.startsWith('@') ? '../..' : '..'}/fakes.mjs';\n`);
  }
  const script = (path, text) => { writeFileSync(path, text); chmodSync(path, 0o755); };
  script(join(bin, 'gh'), '#!/bin/sh\necho fake-gh-token\n');
  script(join(home, '.scripts', 'approvals'), '#!/bin/sh\nexit 0\n');
  script(join(post, 'bin', 'pi-post'), `#!${process.execPath}\nconst fs = require('fs');\nfs.appendFileSync(${JSON.stringify(join(ctl, 'posts.jsonl'))}, JSON.stringify({ to: process.argv[4], from: process.argv[6], body: fs.readFileSync(0, 'utf8') }) + '\\n');\n`);

  let log = '';
  let child;
  const runs = [];
  const f = {
    dir, home, ctl,
    get log() { return log; },
    calls: (what) => lines(join(ctl, 'calls.jsonl')).filter((c) => c.what === what),
    order: () => lines(join(ctl, 'calls.jsonl')),
    posts: () => lines(join(ctl, 'posts.jsonl')),
    flag: (name, on = true) => (on ? writeFileSync(join(ctl, name), '') : rmSync(join(ctl, name), { force: true })),
    driverFile: join(state, 'driver.json'),
    driverRecord: () => read(join(state, 'driver.json')),
    rec: (name = 'fam') => read(join(state, 'familiars', `${name}.json`)),
    putRec: (rec) => put(join(state, 'familiars', `${rec.name}.json`), rec),
    registry: (name = 'fam') => read(join(post, 'registry', `${f.rec(name)?.address}.json`)),
    request: (req) => put(join(state, 'requests', `${req.name}.json`), { repo: 'vieko/demo', brief: 'Fix the bug.', summoner: SUMMONER, ...req }),

    async until(check, what) {
      const end = Date.now() + WAIT_MS;
      for (;;) {
        const v = await check();
        if (v) return v;
        if (Date.now() > end) assert.fail(`timed out: ${what}\n--- driver log\n${log.slice(-3000)}\n--- record\n${JSON.stringify(f.rec(), null, 1)}`);
        await pause(15);
      }
    },

    /** Start the driver. Resolves when it is up, or with its exit code when it stops first. */
    async start(env = {}) {
      const before = f.calls('world-start').length;
      const c = spawn(process.execPath, ['--import', join(here, 'driver-preload.mjs'), join(app, 'driver.mjs')], {
        env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, DRIVER_TEST_DIR: ctl, AI_GATEWAY_API_KEY: 'fake-gateway-key', ...env },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      const run = { child: c, code: undefined };
      run.exited = new Promise((r) => c.on('close', (code) => { run.code = code; r(code); }));
      c.stderr.on('data', (d) => { log += d; });
      runs.push(run);
      // Up: the World runs and the first tick has written the heartbeat.
      await f.until(() => run.code !== undefined || (f.calls('world-start').length > before && f.driverRecord()?.pid === c.pid), 'the driver starts');
      child = run;
      return run;
    },
    async stop(signal = 'SIGTERM') { child.child.kill(signal); return f.exit(child); },
    /** The exit code of a driver that must stop (null after a signal). */
    exit: async (run) => { await f.until(() => run.code !== undefined, 'the driver exits'); return run.code; },

    /** Ask for a familiar and wait until it works on its brief. */
    async familiar(req = {}) {
      const name = req.name ?? 'fam';
      f.request({ name, ...req });
      await f.until(() => f.rec(name)?.status === 'running' && f.sent(name).length === 1 && f.calls('watch').some((w) => w.sessionId === f.rec(name).sessionId), `${name} runs`);
      return f.rec(name);
    },
    sent: (name = 'fam') => lines(join(ctl, 'sessions', `${f.rec(name)?.sessionId}.sent.jsonl`)),
    setState: (s, name = 'fam') => put(join(ctl, 'sessions', `${f.rec(name).sessionId}.state.json`), s),
    emit: (events, name = 'fam') => appendFileSync(join(ctl, 'sessions', `${f.rec(name).sessionId}.events.jsonl`), events.map((e) => `${JSON.stringify(e)}\n`).join('')),
    /** The model's turn ends, with a last text or with none. */
    endTurn(text, { name = 'fam', ...s } = {}) {
      f.setState({ effectOrder: MODEL_DONE, ...s }, name);
      f.emit([{ type: 'turn' }, ...(text ? [{ type: 'text', delta: text }] : []), { type: 'idle' }], name);
    },
    /** A call the harness makes into the driver: a host tool, a model call, a queue message. */
    call(op, data = {}) {
      const path = join(ctl, 'commands', `${op}-${Math.random().toString(36).slice(2)}.json`);
      put(path, { op, ...data });
      return { done: () => existsSync(`${path}.done`), result: async () => (await f.until(() => read(`${path}.done`), `${op} returns`)).result };
    },
    tool: (name, input) => f.call('tool', { name, input, sessionId: f.rec().sessionId }).result(),

    /** A pi-post message in the familiar's inbox; consumed() says whether the driver took it. */
    message(body, { id = `m-${Math.random().toString(36).slice(2)}`, address = SUMMONER, name = 'fam' } = {}) {
      const inbox = join(post, 'inbox', f.rec(name).address);
      mkdirSync(inbox, { recursive: true });
      put(join(inbox, `${id}.json`), { v: 1, id, sentAt: Date.now(), from: { kind: 'session', address, name: 'boss' }, replyTo: address, body });
      return { id, consumed: () => !existsSync(join(inbox, `${id}.json`)) };
    },
    approvals: () => { const d = join(home, '.local', 'state', 'approvals'); return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => read(join(d, n))) : []; },
    approvalsDir: join(home, '.local', 'state', 'approvals'),
    /** A record as an earlier driver left it. */
    oldRecord: (over = {}) => {
      const sessionId = over.sessionId ?? 'run-old';
      const rec = { name: 'fam', repo: 'vieko/demo', brief: 'b', summoner: SUMMONER, status: 'running', startedAt: Date.now(), sessionId, address: addressOf(sessionId), ...over };
      f.putRec(rec);
      return rec;
    },
  };
  t.after(async () => {
    for (const r of runs) { r.child.kill('SIGKILL'); await r.exited; }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return f;
}
