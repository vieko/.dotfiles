import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idleKind, settleIdle } from '../lib/idle.mjs';

const model = (status, ...parts) => ({ name: 'model', status, ...(status === 'completed' ? { output: { content: parts.map((type) => ({ type })) } } : {}) });
const tool = (status) => ({ name: 'tool.bash', status });
const state = (effectOrder, more = {}) => ({ status: 'running', effectOrder, eventCount: effectOrder.length, ...more });

test('idle: a last answer without a tool call is the end of a turn', () => {
  assert.deepEqual(idleKind(state([model('completed', 'toolCall'), tool('completed'), model('completed', 'text')])), { kind: 'turn-end' });
});

test('idle: a drive that ended before the tool ran, or before the next model call, is mid-turn', () => {
  // gtmeng-5236 at ten minutes: the model asked for bash, the drive ended, and the driver sent "continue".
  assert.equal(idleKind(state([model('completed', 'text', 'toolCall')])).kind, 'mid-turn');
  assert.equal(idleKind(state([model('completed', 'toolCall'), tool('completed')])).kind, 'mid-turn');
  assert.equal(idleKind(state([model('completed', 'toolCall'), tool('failed')])).kind, 'mid-turn');
});

test('idle: work still running, or released for a rerun, is mid-turn', () => {
  assert.equal(idleKind(state([model('completed', 'toolCall'), tool('running')])).kind, 'mid-turn');
  assert.equal(idleKind(state([model('completed', 'toolCall'), tool('completed'), model('running')])).kind, 'mid-turn');
  assert.equal(idleKind(state([model('completed', 'toolCall'), tool('completed'), model('pending')])).kind, 'mid-turn');
  assert.equal(idleKind(state([])).kind, 'mid-turn');
});

test('idle: durable-harness\'s own steps do not count as running work', () => {
  assert.deepEqual(idleKind(state([model('completed', 'text'), { name: 'recover', status: 'running' }])), { kind: 'turn-end' });
});

test('idle: a model call that failed ends the turn; a failed run is failed', () => {
  assert.deepEqual(idleKind(state([model('completed', 'toolCall'), tool('completed'), model('failed')])), { kind: 'turn-end' });
  assert.deepEqual(idleKind(state([model('completed', 'toolCall')], { status: 'failed', failure: { message: 'restarted too many times' } })), { kind: 'failed', message: 'restarted too many times' });
});

test('settleIdle: waits for the log at a real turn end', async () => {
  const states = [state([model('completed', 'toolCall'), tool('completed'), model('running')]), state([model('completed', 'toolCall'), tool('completed'), model('completed', 'text')])];
  let looks = 0;
  const kind = await settleIdle(async () => states[Math.min(looks++, 1)], { sleep: async () => {} });
  assert.equal(kind.kind, 'turn-end');
  assert.equal(looks, 2);
});

test('settleIdle: the next drive writing means a drive end, and so does a log that stays put', async () => {
  const before = state([model('completed', 'toolCall')]);
  const after = state([model('completed', 'toolCall'), tool('running')]);
  let looks = 0;
  assert.equal((await settleIdle(async () => (looks++ ? after : before), { sleep: async () => {} })).kind, 'mid-turn');
  assert.equal(looks, 2);
  looks = 0;
  assert.equal((await settleIdle(async () => { looks++; return before; }, { tries: 4, sleep: async () => {} })).kind, 'mid-turn');
  assert.equal(looks, 4);
});

test('settleIdle: a run that fails right after the drive end is reported as failed', async () => {
  const before = state([model('completed', 'toolCall')]);
  const failed = state([model('completed', 'toolCall')], { status: 'failed', failure: { message: 'boom' }, eventCount: 2 });
  let looks = 0;
  assert.deepEqual(await settleIdle(async () => (looks++ ? failed : before), { sleep: async () => {} }), { kind: 'failed', message: 'boom' });
});
