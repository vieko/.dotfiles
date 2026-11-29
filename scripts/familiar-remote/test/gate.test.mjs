import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatedHandler, gatedStream, probeOnline, wakeGate } from '../lib/gate.mjs';

const flush = () => new Promise((r) => setImmediate(r));

/** A gate on a hand-moved clock; `run(ms)` moves it in one-second beats, as the driver's timer does. */
function harness({ online = true, ...options } = {}) {
  const h = { t: 1_000_000, online, probes: 0, lines: [] };
  h.gate = wakeGate({ probe: async () => { h.probes++; return h.online; }, now: () => h.t, log: (l) => h.lines.push(l), ...options });
  h.run = async (ms) => { for (let i = 0; i < ms / 1000; i++) { h.t += 1000; h.gate.beat(); await flush(); } };
  h.sleep = (ms) => { h.t += ms; };
  return h;
}

test('gate: open while the clock runs evenly, and no probe is made', async () => {
  const h = harness();
  await h.run(60_000);
  assert.equal(await h.gate.ready(), true);
  assert.equal(h.probes, 0);
});

test('gate: a wall-clock jump closes it at once, also before the timer has seen it', async () => {
  const h = harness();
  h.sleep(17 * 60_000);
  assert.equal(h.gate.open, false);
  let ready = false;
  h.gate.ready().then(() => { ready = true; });
  await flush();
  assert.equal(ready, false);
  assert.match(h.lines[0], /did not run for 1020 s/);
});

test('gate: it opens after the settle time and a probe that passes', async () => {
  const h = harness({ settleMs: 30_000 });
  h.sleep(60_000);
  let ready = false;
  h.gate.ready().then((v) => { ready = v; });
  await h.run(29_000);
  assert.equal(ready, false);
  assert.equal(h.probes, 0, 'no probe while it settles');
  await h.run(2_000);
  assert.equal(ready, true);
  assert.equal(h.probes, 1);
  assert.match(h.lines.at(-1), /resuming after/);
});

test('gate: short wakes between sleeps never open it (dark wakes)', async () => {
  const h = harness({ settleMs: 30_000 });
  let ready = false;
  h.sleep(9 * 60_000);
  h.gate.ready().then(() => { ready = true; });
  for (let i = 0; i < 5; i++) {
    await h.run(12_000); // the longest dark wake seen
    h.sleep(17 * 60_000);
  }
  await h.run(29_000);
  assert.equal(ready, false);
  assert.equal(h.probes, 0);
  await h.run(2_000);
  assert.equal(ready, true);
});

test('gate: awake but offline stays closed, and the probe is tried again', async () => {
  const h = harness({ online: false, settleMs: 30_000, retryMs: 5_000 });
  h.sleep(60_000);
  let ready = false;
  h.gate.ready().then(() => { ready = true; });
  await h.run(60_000);
  assert.equal(ready, false);
  assert.ok(h.probes >= 5 && h.probes <= 7, `probes: ${h.probes}`);
  h.online = true;
  await h.run(6_000);
  assert.equal(ready, true);
});

test('gate: a failed model call closes it until a probe passes, with no settle time', async () => {
  const h = harness({ online: false });
  h.gate.suspect('a model call failed (Connection error.)');
  await flush();
  assert.equal(h.gate.open, false);
  assert.equal(h.probes, 1, 'probed at once');
  let ready = false;
  h.gate.ready().then(() => { ready = true; });
  await h.run(10_000);
  assert.equal(ready, false);
  h.online = true;
  await h.run(6_000);
  assert.equal(ready, true);
  assert.match(h.lines[0], /Connection error/);
});

test('gate: a probe answered across a sleep does not open it', async () => {
  const h = harness({ settleMs: 30_000 });
  let answer;
  h.gate = wakeGate({ probe: () => new Promise((r) => { answer = r; }), now: () => h.t, settleMs: 30_000 });
  h.sleep(60_000);
  let ready = false;
  h.gate.ready().then(() => { ready = true; });
  await h.run(31_000);
  assert.equal(typeof answer, 'function', 'the probe is in flight');
  h.sleep(10 * 60_000); // asleep again before it answers
  answer(true);
  await flush();
  assert.equal(ready, false);
});

test('gate: ready(signal) gives up when the signal aborts', async () => {
  const h = harness();
  h.sleep(60_000);
  const ac = new AbortController();
  const p = h.gate.ready(ac.signal);
  ac.abort();
  assert.equal(await p, false);
});

test('gatedHandler: a delivery waits at the gate', async () => {
  const h = harness();
  const seen = [];
  const handler = gatedHandler(async (req) => { seen.push(req); return 'ok'; }, h.gate);
  h.sleep(60_000);
  const p = handler('m1');
  await h.run(10_000);
  assert.deepEqual(seen, []);
  await h.run(25_000);
  assert.equal(await p, 'ok');
  assert.deepEqual(seen, ['m1']);
});

const streamOf = (result) => ({ result: () => Promise.resolve(result) });

test('gatedStream: passes the stream through, and waits at a closed gate', async () => {
  const h = harness();
  const calls = [];
  const good = streamOf({ stopReason: 'stop' });
  const fn = gatedStream(async (...a) => { calls.push(a); return good; }, h.gate, { sleep: async () => {} });
  assert.equal(await fn('m', 'ctx', {}), good);
  h.sleep(60_000);
  const p = fn('m', 'ctx', {});
  await h.run(10_000);
  assert.equal(calls.length, 1, 'held');
  await h.run(25_000);
  assert.equal(await p, good);
  assert.deepEqual(calls[1], ['m', 'ctx', {}]);
});

test('gatedStream: an error result puts the network in doubt and slows the next attempts', async () => {
  const h = harness({ online: false });
  const waits = [];
  let next = streamOf({ stopReason: 'error', errorMessage: 'Connection error.' });
  const fn = gatedStream(async () => next, h.gate, { sleep: async (ms) => { waits.push(ms); } });
  await fn('m', 'ctx', {});
  await flush();
  assert.equal(h.gate.open, false, 'the next attempt waits for the network');
  let started = false;
  const second = fn('m', 'ctx', {}).then((s) => { started = true; return s; });
  await h.run(8_000);
  assert.equal(started, false);
  h.online = true;
  await h.run(6_000);
  await second;
  assert.deepEqual(waits, [1_000]);
  await flush();
  // Still failing while online (the gateway's trouble): each attempt waits longer, up to 30 s.
  for (let i = 0; i < 6; i++) { const p = fn('m', 'ctx', {}); await h.run(6_000); await p; await flush(); }
  assert.deepEqual(waits, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  next = streamOf({ stopReason: 'stop' });
  { const p = fn('m', 'ctx', {}); await h.run(6_000); await p; await flush(); }
  waits.length = 0;
  await fn('m', 'ctx', {});
  assert.deepEqual(waits, [], 'a success clears the slow-down');
});

test('gatedStream: an aborted call goes through without waiting', async () => {
  const h = harness();
  h.sleep(60_000);
  const ac = new AbortController();
  ac.abort();
  const s = streamOf({ stopReason: 'aborted' });
  const fn = gatedStream(async () => s, h.gate);
  assert.equal(await fn('m', 'ctx', { signal: ac.signal }), s);
});

test('probeOnline: any HTTP answer is online, a transport error is not', async () => {
  assert.equal(await probeOnline({ fetch: async () => ({ status: 404 }) })(), true);
  assert.equal(await probeOnline({ fetch: async () => { throw new TypeError('fetch failed'); } })(), false);
});
