import test from 'node:test';
import assert from 'node:assert/strict';
import { hostedClient, loginBlocksPublish, relayHostTools } from '../lib/hosted.mjs';

const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const client = (fetchFn, io = {}) => hostedClient({ base: 'https://h.example', secret: 's'.repeat(24), bypass: 'b' }, { fetch: fetchFn, sleep: async () => {}, ...io });
const turnEnd = { status: 'running', effectOrder: [{ name: 'model', status: 'completed', output: { content: [{ type: 'text' }] } }], eventCount: 9 };
const midTurn = { status: 'running', effectOrder: [{ name: 'model', status: 'completed', output: { content: [{ type: 'toolCall' }] } }], eventCount: 9 };

test('hosted: every request carries the route secret and the protection bypass', async () => {
  const seen = [];
  const c = client(async (url, init) => { seen.push({ url, init }); return answer({ contextHash: 'abc', agents: [] }); });
  assert.equal((await c.info()).contextHash, 'abc');
  assert.equal(seen[0].url, 'https://h.example/api/info');
  assert.equal(seen[0].init.headers['x-familiar-secret'], 's'.repeat(24));
  assert.equal(seen[0].init.headers['x-vercel-protection-bypass'], 'b');
});

test('hosted: inspect gives the driver Sets for placed and withdrawn', async () => {
  const c = client(async () => answer({ status: 'running', submissions: [{ id: 'a', kind: 'steer', text: 't' }], placed: ['a'], withdrawn: [], effectOrder: [] }));
  const st = await c.sessions.inspect('wrun_1');
  assert.ok(st.placed.has('a'));
  assert.equal(st.withdrawn.size, 0);
  assert.equal(st.submissions[0].text, 't');
});

test('hosted: a session that takes no more messages fails the send as HookNotFoundError', async () => {
  const c = client(async () => answer({ error: 'no hook', name: 'HookNotFoundError' }, 409));
  await assert.rejects(() => c.sessions.send('wrun_1', 'hi', 'prompt'), (e) => e.name === 'HookNotFoundError' && !e.transport);
});

test('hosted: no answer, and an answer that is not the app, are transport errors', async () => {
  const down = client(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); });
  await assert.rejects(() => down.info(), (e) => e.transport === true && /ENOTFOUND/.test(e.message));
  const wall = client(async () => ({ ok: false, status: 302, json: async () => { throw new SyntaxError('not json'); } }));
  await assert.rejects(() => wall.info(), (e) => e.transport === true && /302/.test(e.message));
});

test('hosted: after a request with no answer, the next ones wait, longer each time, until one gets through', async () => {
  let t = 0;
  const waits = [];
  let up = false;
  const c = client(async () => { if (!up) throw new TypeError('fetch failed'); return answer({ contextHash: 'x' }); }, { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
  for (let i = 0; i < 4; i++) await c.info().catch(() => {});
  assert.deepEqual(waits, [2000, 4000, 8000]);
  up = true;
  await c.info();
  await c.info();
  assert.deepEqual(waits, [2000, 4000, 8000, 16000], 'one more wait before the request that got through, none after it');
});

test('hosted: liveEntries reads on from the cursor and never throws on a failed request', async () => {
  const urls = [];
  const pages = [new Error('offline'), new Error('offline'), { entries: [{ value: { type: 'text', delta: 'a' }, cursor: 'c1' }], cursor: 'c1' }, new Error('offline'), { entries: [{ value: { type: 'idle' }, cursor: 'c2' }], cursor: 'c2' }];
  const logs = [];
  const c = client(async (url) => { urls.push(url); const p = pages.shift(); if (p instanceof Error) throw p; return answer(p); }, { log: (m) => logs.push(m) });
  const got = [];
  for await (const e of c.sessions.liveEntries('wrun_1', { cursor: 'c0' })) { got.push(e); if (e.value.type === 'idle') break; }
  assert.deepEqual(got.map((e) => e.cursor), ['c1', 'c2']);
  assert.match(urls[0], /cursor=c0/);
  assert.match(urls[3], /cursor=c1/, 'the retry after a failure keeps the cursor');
  assert.equal(logs.length, 2, 'one line for each run of failures (two runs, three failures), not one per try');
});

test('hosted: a run that failed without an event is found by the state check', async () => {
  const c = client(async (url) => (url.includes('/api/events') ? answer({ entries: [], cursor: 'c5' }) : answer({ status: 'failed', failure: { message: 'restarted too many times' }, effectOrder: [] })), { checkMs: 0 });
  const got = [];
  for await (const e of c.sessions.liveEntries('wrun_1', { cursor: 'c5' })) got.push(e);
  assert.deepEqual(got, [{ value: { type: 'failed', message: 'restarted too many times' }, cursor: 'c5' }]);
});

async function relay(events, { rec = {}, state = turnEnd, cursor, woke } = {}) {
  const ran = [];
  const record = { ...rec };
  const out = [];
  const entries = (async function* () { for (const [i, value] of events.entries()) yield { value, cursor: `c${i + 1}` }; })();
  for await (const e of relayHostTools(entries, {
    get: () => record, update: (patch) => Object.assign(record, patch), cursor,
    run: async (tool, input, how) => { ran.push({ tool, input, ...how }); return woke; },
    inspect: async () => (typeof state === 'function' ? state() : state), idleWait: { tries: 1, stepMs: 0 },
  })) out.push(e.value.type);
  return { ran, record, out };
}

test('relay: a report call runs the local report once, also when the events are read again', async () => {
  const call = { type: 'tool_start', name: 'report', toolCallId: 'toolu_1', args: { body: 'done' } };
  const first = await relay([call, { type: 'tool_end', name: 'report' }, { type: 'idle' }]);
  assert.deepEqual(first.ran, [{ tool: 'report', input: { body: 'done' } }]);
  assert.deepEqual(first.record.hostedHandled, ['toolu_1']);
  const again = await relay([call, { type: 'idle' }], { rec: first.record });
  assert.equal(again.ran.length, 0);
});

test('relay: a publish call waits for the end of its turn, not for a drive end', async () => {
  const call = { type: 'tool_start', name: 'request_publish', toolCallId: 'toolu_2', args: { title: 't', body: 'b' } };
  let looks = 0;
  const r = await relay([call, { type: 'idle' }, { type: 'text', delta: 'x' }, { type: 'idle' }], { state: () => (looks++ === 0 ? midTurn : turnEnd) });
  assert.deepEqual(r.ran, [{ tool: 'request_publish', input: { title: 't', body: 'b' }, resumed: false }]);
  assert.equal(looks, 2, 'the first idle was a drive end: the publish did not run there');
  assert.equal(r.record.hostedPublish, undefined);
  assert.deepEqual(r.record.hostedHandled, ['toolu_2']);
  assert.deepEqual(r.out, ['tool_start', 'idle', 'text', 'idle']);
});

test('relay: a publish call a stopped driver left behind runs at the start, marked as resumed if it had begun', async () => {
  const held = { hostedPublish: { id: 'toolu_3', input: { title: 't', body: 'b' }, started: true } };
  const r = await relay([], { rec: held, cursor: 'c9' });
  assert.deepEqual(r.ran, [{ tool: 'request_publish', input: { title: 't', body: 'b' }, resumed: true }]);
  assert.deepEqual(r.out, ['turn', 'idle'], 'the watcher gets the idle the last driver already read');
  const waiting = await relay([], { rec: { hostedPublish: { id: 'toolu_4', input: {} } }, state: midTurn });
  assert.equal(waiting.ran.length, 0, 'mid-turn: it waits for the idle');
});

test('hosted: an expired Vercel login stops a publish before the VM is read, and says what the user does', () => {
  assert.equal(loginBlocksPublish({ left: 240 }), undefined);
  assert.equal(loginBlocksPublish({ left: 5 }), undefined);
  for (const left of [0, 4]) {
    const result = loginBlocksPublish({ left });
    assert.match(result, /^error: /, 'the driver sends an error result to the familiar as a message');
    assert.match(result, /vercel logout && vercel login/);
    assert.match(result, /Nothing was pushed/);
  }
});

test('relay: a publish result that starts the next turn takes the ended turn\'s idle with it', async () => {
  const call = { type: 'tool_start', name: 'request_publish', toolCallId: 'toolu_5', args: { title: 't', body: 'b' } };
  // The order seen on the deployment: two idles at the end of the turn, then the next turn's first tool call.
  const events = [call, { type: 'tool_end' }, { type: 'text', delta: 'waiting' }, { type: 'idle' }, { type: 'idle' }, { type: 'tool_start', name: 'bash', toolCallId: 'toolu_9' }, { type: 'text', delta: 'fixed' }, { type: 'idle' }];
  const refused = await relay(events, { woke: true });
  assert.deepEqual(refused.out, ['tool_start', 'tool_end', 'text', 'tool_start', 'text', 'idle'], 'the watcher sees one idle: the end of the turn the result began');
  assert.equal(refused.ran.length, 1);
  const pending = await relay([call, { type: 'idle' }]);
  assert.deepEqual(pending.out, ['tool_start', 'idle'], 'a request that waits for the user: the idle goes on, and the watcher marks it waiting');
  const left = { hostedPublish: { id: 'toolu_6', input: {} } };
  assert.deepEqual((await relay([{ type: 'idle' }, { type: 'text', delta: 'x' }, { type: 'idle' }], { rec: left, woke: true })).out, ['text', 'idle'], 'the same for a call a stopped driver left behind');
});
