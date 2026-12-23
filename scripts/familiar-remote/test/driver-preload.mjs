// Loaded into the driver under test before driver.mjs (--import): a fast
// clock, a fetch that answers from the fixture, and a recorded caffeinate.
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

const ctl = process.env.DRIVER_TEST_DIR;
const record = (what, data = {}) => appendFileSync(join(ctl, 'calls.jsonl'), `${JSON.stringify({ what, ...data })}\n`);

// The clock and the long timers run at the same higher speed, so the wake gate and the expiries stay consistent.
const SPEED = 20;
const realNow = Date.now.bind(Date);
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * SPEED;
for (const name of ['setTimeout', 'setInterval']) {
  const real = globalThis[name];
  globalThis[name] = (fn, ms, ...args) => real(fn, ms >= 500 ? ms / SPEED : ms, ...args);
}

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.host === 'ai-gateway.vercel.sh') {
    const online = !existsSync(join(ctl, 'offline'));
    record('probe', { online });
    if (!online) throw new Error('offline');
    return new Response(null, { status: 200 });
  }
  const repo = /^\/repos\/([^/]+\/[^/]+)$/.exec(u.pathname)?.[1];
  if (u.host === 'api.github.com' && repo) return Response.json({ full_name: repo, private: false });
  if (u.host === 'api.github.com' && u.pathname.endsWith('/contents/AGENTS.md')) return new Response('', { status: 404 });
  record('unexpected-fetch', { url: String(url), method: init.method });
  throw new Error(`unexpected fetch ${url}`);
};

// The keep-awake path is macOS only: take it on every host, without the real caffeinate.
Object.defineProperty(process, 'platform', { value: 'darwin' });
const realSpawn = childProcess.spawn;
childProcess.spawn = (cmd, ...rest) => {
  if (cmd !== '/usr/bin/caffeinate') return realSpawn(cmd, ...rest);
  record('awake', { on: true });
  const child = new EventEmitter();
  child.kill = () => { record('awake', { on: false }); child.emit('exit'); };
  return child;
};
syncBuiltinESMExports();
