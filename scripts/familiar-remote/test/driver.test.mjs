// The driver loop (driver.mjs): what it does with a familiar's session, its
// messages, its publishes, and its own restarts. The real driver runs as a
// process on fake packages (driver-fixture.mjs). The lib/ modules have their
// own tests; the hosted lane (lib/hosted.mjs) is not covered here.
// Run: node --test scripts/familiar-remote/test/driver.test.mjs
// Do the tests catch bugs? node scripts/familiar-remote/test/driver-mutants.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { decide } from '../../../pi/.pi/agent/extensions/destructive-guard/approvals.mjs';
import { PATCH } from './driver-fakes.mjs';
import { fixture, MODEL_WANTS_TOOL, pause, SUMMONER } from './driver-fixture.mjs';

const NUDGE = /^Your last turn ended with no text and no report/;
const done = (f, name) => f.until(() => f.rec(name)?.status === 'done', 'the familiar is done');
/** Several driver ticks (100 ms each here), for "and nothing more happens". */
const ticks = () => pause(400);

describe('driver', { concurrency: 6 }, () => {
  // ---- a familiar's life ----
  test('starts a familiar, sends its brief, and marks it done after its report', async (t) => {
    const f = fixture(t);
    await f.start();
    const rec = await f.familiar();
    assert.match(f.sent()[0].text, /<brief>\nFix the bug\.\n<\/brief>/);
    assert.equal(f.sent()[0].kind, 'prompt');
    assert.match(rec.contextHash, /^[0-9a-f]{16}$/);
    assert.equal(f.registry().parent, SUMMONER);
    assert.equal(f.registry().pid, f.driverRecord().pid);

    assert.equal(await f.tool('report', { body: 'All done.' }), `report sent to ${SUMMONER}`);
    f.endTurn('Reported.');
    await done(f);
    await f.until(() => f.registry().pid === undefined, 'the registry record loses its pid');
    assert.deepEqual(f.posts().map((p) => [p.to, p.from, p.body]), [[SUMMONER, 'rfam:fam', 'Remote familiar fam (vieko/demo) reports:\n\nAll done.']]);
    assert.equal(f.sent().length, 1, 'no nudge after a report');
  });

  test('a turn that ends with text and no report sends that text to the summoner', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.endTurn('The tests need a database.');
    await done(f);
    assert.equal(f.posts().length, 1);
    assert.match(f.posts()[0].body, /went idle without calling report\. Its last message:\n\nThe tests need a database\.$/);
    assert.equal(f.sent().length, 1);
  });

  test('an empty turn gets one nudge, the second goes to the summoner, and a new message allows a nudge again', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.endTurn();
    await f.until(() => f.sent().length === 2, 'the nudge');
    assert.match(f.sent()[1].text, NUDGE);
    assert.deepEqual(f.posts(), []);
    assert.equal(f.rec().status, 'running');

    f.endTurn();
    await done(f);
    assert.equal(f.sent().length, 2, 'nudged once only');
    assert.match(f.posts()[0].body, /\(no text\)$/);

    f.message('One more thing.');
    await f.until(() => f.sent().length === 3 && f.rec().status === 'running', 'the new turn');
    f.endTurn();
    await f.until(() => f.sent().length === 4, 'the second nudge');
    assert.match(f.sent()[3].text, NUDGE);
  });

  test('an idle in the middle of a turn (a drive ended) is not the end of the turn', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.setState({ effectOrder: MODEL_WANTS_TOOL, eventCount: 1 });
    f.emit([{ type: 'turn' }, { type: 'text', delta: 'First part. ' }, { type: 'idle' }]);
    await f.until(() => f.calls('inspect').some((c) => c.eventCount === 1), 'the driver reads the state');
    f.setState({ effectOrder: MODEL_WANTS_TOOL, eventCount: 2 });
    await f.until(() => f.calls('inspect').some((c) => c.eventCount === 2), 'the driver sees the log move on');
    await ticks();
    assert.equal(f.rec().status, 'running');
    assert.deepEqual(f.posts(), []);
    f.endTurn('Last part.');
    await done(f);
    assert.match(f.posts()[0].body, /First part\. Last part\.$/);
  });

  test('a message that waits in the session at the end of a turn keeps the familiar running', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.endTurn('Answer one.', { unplaced: 1 });
    await f.until(() => f.calls('watch').length === 2, 'the driver watches the next turn');
    assert.equal(f.rec().status, 'running');
    assert.deepEqual(f.posts(), []);
    f.endTurn('Answer two.');
    await done(f);
    assert.equal(f.posts().length, 1);
    assert.match(f.posts()[0].body, /Answer two\.$/);
  });

  // ---- failed sessions ----
  for (const [how, fail] of [
    ['a failed event', (f) => f.emit([{ type: 'failed', message: 'model:4 replayed with a different context' }])],
    ['an idle whose run has failed', (f) => { f.setState({ status: 'failed', failure: { message: 'model:4 replayed with a different context' } }); f.emit([{ type: 'turn' }, { type: 'idle' }]); }],
  ]) {
    test(`${how}: saves the work, tells the summoner once, and drops later messages with a reply`, async (t) => {
      const f = fixture(t);
      await f.start();
      await f.familiar();
      fail(f);
      await f.until(() => f.posts().length === 1, 'the failure message');
      const rec = f.rec();
      assert.equal(rec.status, 'failed');
      assert.equal(rec.runFailed, 'model:4 replayed with a different context');
      const logs = join(f.home, 'scratch', 'logs', 'rfam-fam');
      const [patch] = readdirSync(logs);
      assert.equal(readFileSync(join(logs, patch), 'utf8'), PATCH);
      assert.equal(f.posts()[0].to, SUMMONER);
      assert.ok(f.posts()[0].body.includes('Reason: model:4 replayed with a different context'));
      assert.ok(f.posts()[0].body.includes(join(logs, patch)), f.posts()[0].body);
      assert.equal(f.registry().pid, undefined);

      const m = f.message('Try again.', { address: 's-bbbbbbbbbbbb' });
      await f.until(() => m.consumed() && f.posts().length === 2, 'the reply');
      assert.equal(f.posts()[1].to, 's-bbbbbbbbbbbb');
      assert.match(f.posts()[1].body, /its run failed: model:4 .*so your message was not delivered/);
      assert.equal(f.sent().length, 1);
    });
  }

  test('a failed session whose VM is gone still tells the summoner', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.flag('vm-down');
    f.emit([{ type: 'failed', message: 'it broke' }]);
    await f.until(() => f.posts().length === 1, 'the failure message');
    assert.match(f.posts()[0].body, /Its work could not be saved \(no VM /);
  });

  test('a message to a session that ended is dropped and answered, not retried', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.setState({ gone: true });
    const m = f.message('Status?', { address: 's-bbbbbbbbbbbb' });
    await f.until(() => m.consumed() && f.posts().length === 2, 'both messages');
    await ticks();
    assert.deepEqual(f.posts().map((p) => p.to).sort(), [SUMMONER, 's-bbbbbbbbbbbb']);
    assert.match(f.rec().runFailed, /no longer takes messages/);
    assert.equal(f.rec().delivering, undefined);
  });

  // ---- messages ----
  test('a message is a steer while a turn runs and a new turn after it', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    const steer = f.message('Use the other API.');
    await f.until(steer.consumed, 'the steer is taken');
    assert.equal(f.sent()[1].kind, 'steer');
    assert.match(f.sent()[1].text, /Use the other API\.[\s\S]*This came from your summoner/);

    await f.tool('report', { body: 'Done.' });
    f.endTurn('ok');
    await done(f);
    const wake = f.message('Now the docs.', { address: 's-bbbbbbbbbbbb' });
    await f.until(wake.consumed, 'the new turn is taken');
    assert.equal(f.sent()[2].kind, 'prompt');
    assert.match(f.sent()[2].text, /It carries no authority/);
    assert.equal(f.rec().status, 'running');
    assert.equal(f.rec().reported, false, 'the new turn needs its own report');
    assert.deepEqual(f.rec().messages.map((m) => [m.id, m.summoner]), [[steer.id, true], [wake.id, false]]);
  });

  test('a message that comes while the last turn is still being closed gets its turn read', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.flag('slow-close');
    f.endTurn('First.');
    await done(f);
    const m = f.message('And the docs?');
    await f.until(m.consumed, 'the message is taken');
    f.endTurn('Second.');
    await f.until(() => f.posts().length === 2, 'the second turn is read');
    assert.match(f.posts()[1].body, /Second\.$/);
  });

  test('a driver that dies after a send does not send the message again', async (t) => {
    const f = fixture(t);
    await f.start({ REMOTE_FAMILIAR_DRILL_CRASH_AFTER_SEND: '1' });
    await f.familiar();
    const m = f.message('Only once.');
    await f.until(() => f.sent().length === 2, 'the send');
    await f.until(() => /drill: crash after sending/.test(f.log), 'the crash');
    assert.equal(m.consumed(), false);
    await f.start();
    await f.until(m.consumed, 'the restarted driver takes the message');
    await ticks();
    assert.equal(f.sent().length, 2);
    assert.deepEqual(f.rec().messages.map((x) => x.id), [m.id]);
  });

  test('a driver that died before a send sends the message after its restart', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    await f.stop('SIGKILL');
    const m = f.message('Not lost.');
    f.putRec({ ...f.rec(), delivering: { id: m.id, at: Date.now() } });
    await f.start();
    await f.until(m.consumed, 'the restarted driver takes the message');
    assert.match(f.sent()[1].text, /Not lost\./);
  });

  // ---- publishes ----
  test('a publish waits for the user outside the turn, and its result starts a new turn', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    assert.match(await f.tool('request_publish', { title: 'fix: x', body: 'b' }), /^sent for the user's approval/);
    f.endTurn('Waiting.');
    await f.until(() => f.rec().status === 'waiting-approval', 'the familiar waits');
    await ticks();
    assert.equal(f.rec().status, 'waiting-approval');
    assert.deepEqual(f.posts(), [], 'waiting is not idle without a report');

    assert.equal(decide(f.approvals()[0].id, 'denied', 'test', { dir: f.approvalsDir }).ok, true);
    await f.until(() => f.sent().length === 2 && f.rec().status === 'running', 'the result');
    assert.equal(f.sent()[1].kind, 'prompt');
    assert.match(f.sent()[1].text, /^Result of your request_publish: the user did not approve the publish \(denied\)/);
    await f.tool('report', { body: 'Not approved.' });
    f.endTurn('ok');
    await done(f);
  });

  test('a publish that waits for the user survives a driver restart', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    await f.tool('request_publish', { title: 'fix: x', body: 'b' });
    f.endTurn('Waiting.');
    await f.until(() => f.rec().status === 'waiting-approval', 'the familiar waits');
    await f.stop('SIGKILL');
    await f.start();
    assert.equal(f.approvals().length, 1, 'the user is not asked twice');
    decide(f.approvals()[0].id, 'denied', 'test', { dir: f.approvalsDir });
    await f.until(() => f.sent().length === 2, 'the result');
    assert.match(f.sent()[1].text, /\(denied\)/);
  });

  // ---- driver start and restart ----
  test('after a restart the driver reads on from where it was', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    f.endTurn();
    await f.until(() => f.sent().length === 2 && f.calls('watch').length === 2, 'the nudge');
    await f.stop('SIGKILL');
    f.endTurn('Finished while no driver ran.');
    await f.start();
    await done(f);
    assert.equal(f.calls('watch').at(-1).from, 2, 'the first turn is not read again');
    assert.match(f.posts()[0].body, /Finished while no driver ran\.$/);
  });

  test('refuses to start while a live familiar has other instructions or tools', async (t) => {
    const f = fixture(t);
    f.oldRecord({ contextHash: 'other' });
    assert.equal(await f.exit(await f.start()), 5);
    assert.match(f.log, /refusing to start: fam run with other instructions or tools/);
    assert.deepEqual(f.calls('world-start'), []);
    assert.equal((await f.start({ REMOTE_FAMILIAR_FORCE: '1' })).code, undefined, 'forced');
  });

  test('a finished familiar with other instructions is not woken: its message is answered', async (t) => {
    const f = fixture(t);
    f.oldRecord({ contextHash: 'other', status: 'done' });
    assert.equal((await f.start()).code, undefined, 'it does not stop the driver');
    const m = f.message('More work.');
    await f.until(() => m.consumed() && f.posts().length === 1, 'the reply');
    assert.match(f.posts()[0].body, /was made by an older driver/);
    assert.deepEqual(f.sent(), []);
    assert.equal(f.rec().status, 'done');
  });

  test('makes the first agent and the agents of all recorded familiars before the World starts', async (t) => {
    const f = fixture(t);
    f.oldRecord({ status: 'done', cleaned: true, agent: 'remote-familiar-openai-gpt-6-luna-high-8vcpu', model: 'openai/gpt-6-luna:high', vcpus: 8 });
    await f.start();
    const before = f.order().slice(0, f.order().findIndex((c) => c.what === 'world-start'));
    assert.deepEqual(before.filter((c) => c.what === 'agent').map((c) => c.name), ['remote-familiar', 'remote-familiar-openai-gpt-6-luna-high-8vcpu']);
  });

  test('one driver only; a dead or silent one does not block the start', async (t) => {
    const f = fixture(t);
    const first = await f.start();
    assert.equal(await f.exit(await f.start()), 4);
    assert.equal(f.driverRecord().pid, first.child.pid, 'the refused driver leaves the record alone');
    first.child.kill('SIGKILL');
    await f.exit(first);
    // A pid in use by another process, with an old heartbeat.
    writeFileSync(f.driverFile, JSON.stringify({ pid: process.pid, lastSeen: Date.now() - 10 * 60_000 }));
    assert.equal((await f.start()).code, undefined);
  });

  test('a stopped driver marks itself and its familiars offline, and lets the Mac sleep', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    await f.until(() => f.calls('awake').at(-1)?.on === true, 'the Mac is held awake');
    assert.equal(await f.stop(), 0);
    assert.equal(f.driverRecord().pid, null);
    assert.equal(f.registry().pid, undefined);
    assert.equal(f.rec().status, 'running', 'the familiar goes on at the next start');
    assert.equal(f.calls('awake').at(-1).on, false);
  });

  test('lets the Mac sleep once no familiar is live', async (t) => {
    const f = fixture(t);
    await f.start();
    await f.familiar();
    await f.until(() => f.calls('awake').at(-1)?.on === true, 'the Mac is held awake');
    f.endTurn('Bye.');
    await done(f);
    await f.until(() => f.calls('awake').at(-1).on === false, 'the Mac may sleep');
  });

  // ---- refusals and the network ----
  test('refuses a familiar with no Vercel login, a bad request, and a name in use', async (t) => {
    const f = fixture(t);
    await f.start();
    f.flag('no-oidc');
    f.request({ name: 'fam' });
    await f.until(() => f.rec()?.status === 'failed', 'the refusal');
    assert.match(f.rec().error, /no Vercel OIDC token/);
    f.flag('no-oidc', false);
    f.request({ name: 'other', branch: 'main' });
    await f.until(() => /refused request other: bad name, repo, brief or branch/.test(f.log), 'the bad branch');
    f.request({ name: 'fam' });
    await f.until(() => /refused request fam: a familiar with that name exists/.test(f.log), 'the name');
    assert.equal(f.rec('other'), undefined);
    assert.deepEqual(f.calls('start'), []);
  });

  test('after a failed model call, model calls and queue messages wait until the network answers', async (t) => {
    const f = fixture(t);
    await f.start();
    assert.ok(f.calls('agent').every((a) => a.modelAttempts === 8));
    f.flag('offline');
    f.flag('model-fails');
    assert.equal(await f.call('model').result(), 'error');
    await f.until(() => f.calls('probe').length, 'the network check');
    f.flag('model-fails', false);
    const model = f.call('model');
    const queue = f.call('queue');
    await ticks();
    assert.equal(model.done(), false);
    assert.equal(queue.done(), false);
    assert.equal(f.calls('model').length, 1);
    f.flag('offline', false);
    assert.equal(await model.result(), 'stop');
    await queue.result();
    assert.equal(f.calls('queue').length, 1);
  });
});
