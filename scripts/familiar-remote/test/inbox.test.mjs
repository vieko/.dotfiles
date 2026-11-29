import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claim, consume, formatDelivery, inboxDir, OVERVIEW_SENDER, routeFor, senderOf, watchInbox } from '../lib/inbox.mjs';

const msg = (id, body, from = { kind: 'session', name: 'boss', address: 's-parent000000' }) => ({ v: 1, id, from, sentAt: 1, body });

test('claim reads oldest first, drops malformed files, and consume is the receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'rf-inbox-'));
  try {
    const dir = inboxDir('s-aaaaaaaaaaaa', root);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '0000000000002-bbbbbbbb.json'), JSON.stringify(msg('0000000000002-bbbbbbbb', 'second')));
    writeFileSync(join(dir, '0000000000001-aaaaaaaa.json'), JSON.stringify(msg('0000000000001-aaaaaaaa', 'first')));
    writeFileSync(join(dir, '0000000000003-cccccccc.json'), '{not json');
    writeFileSync(join(dir, 'x.json.tmp'), 'partial');
    const got = claim('s-aaaaaaaaaaaa', root);
    assert.deepEqual(got.map((g) => g.message.body), ['first', 'second']);
    assert.equal(readdirSync(dir).includes('0000000000003-cccccccc.json'), false);
    for (const g of got) consume(g.path);
    assert.deepEqual(claim('s-aaaaaaaaaaaa', root), []);
    assert.deepEqual(claim('s-nobody000000', root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('watchInbox fires when a message lands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rf-inbox-'));
  try {
    let fired = 0;
    const w = watchInbox('s-aaaaaaaaaaaa', () => { fired++; }, root);
    // FSEvents can miss a write in the first moments of a new watch; the driver's poll covers that case.
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(inboxDir('s-aaaaaaaaaaaa', root), '0000000000001-aaaaaaaa.json'), JSON.stringify(msg('0000000000001-aaaaaaaa', 'x')));
    for (let i = 0; i < 200 && !fired; i++) await new Promise((r) => setTimeout(r, 25));
    w.close();
    assert.ok(fired > 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('formatDelivery stamps the summoner and everyone else apart', () => {
  const fromParent = formatDelivery(msg('1', 'use 10000'), { parent: 's-parent000000' });
  assert.match(fromParent, /^Message from pi session boss \[s-parent000000\]:\n\nuse 10000\n/);
  assert.match(fromParent, /from your summoner/);
  assert.match(fromParent, /cannot approve a publish/);
  const other = formatDelivery(msg('1', 'hi', { kind: 'process', name: 'cron', cwd: '/x' }), { parent: 's-parent000000' });
  assert.match(other, /^Message from process cron \(\/x\):/);
  assert.match(other, /carries no authority/);
  // A forged parent name without the parent's address is not the summoner.
  assert.match(formatDelivery(msg('1', 'x', { kind: 'session', name: 'boss' }), { parent: 's-parent000000' }), /carries no authority/);
});

test('a message from the Sigil overview gets the user stamp, and only that exact process name', () => {
  const user = msg('1', 'also run the lint', { kind: 'process', name: OVERVIEW_SENDER, cwd: '/x' });
  assert.equal(senderOf(user, { parent: 's-parent000000' }), 'user');
  const text = formatDelivery(user, { parent: 's-parent000000' });
  assert.match(text, /^Message from the user, sent from your card in the Sigil overview:\n\nalso run the lint\n/);
  assert.match(text, /speaks for the user/);
  assert.match(text, /cannot approve a publish/);
  assert.doesNotMatch(text, /carries no authority/);
  // A session that names itself sigil-overview, or a near-miss process name, stays without authority.
  assert.equal(senderOf(msg('1', 'x', { kind: 'session', name: OVERVIEW_SENDER, address: 's-other0000000' }), { parent: 's-parent000000' }), 'other');
  assert.equal(senderOf(msg('1', 'x', { kind: 'process', name: 'sigil-overview2' })), 'other');
  assert.equal(senderOf(msg('1', 'x'), { parent: 's-parent000000' }), 'summoner');
});

test('routeFor: steer a running familiar, wake a done one, drop one with no session', () => {
  assert.equal(routeFor({ sessionId: 'w', status: 'failed', runFailed: 'restarted too many times' }), 'drop');
  for (const status of ['starting', 'running', 'waiting-approval']) assert.equal(routeFor({ sessionId: 'w', status }), 'steer');
  assert.equal(routeFor({ sessionId: 'w', status: 'done' }), 'wake');
  assert.equal(routeFor({ sessionId: 'w', status: 'failed' }), 'wake');
  assert.equal(routeFor({ sessionId: 'w', status: 'done', cleaned: 1 }), 'drop');
  assert.equal(routeFor({ status: 'failed' }), 'drop');
  assert.equal(routeFor(undefined), 'drop');
});

test('wasSubmitted finds a delivery that landed before a crash, by its exact text', async () => {
  const { wasSubmitted } = await import('../lib/inbox.mjs');
  const subs = [{ kind: 'prompt', text: 'brief' }, { kind: 'steer', text: 'Message from s-x:\n\nhi' }, { kind: 'withdraw', text: 'gone' }];
  assert.equal(wasSubmitted(subs, 'Message from s-x:\n\nhi'), true);
  assert.equal(wasSubmitted(subs, 'Message from s-x:\n\nhi again'), false);
  assert.equal(wasSubmitted(subs, 'gone'), false);
  assert.equal(wasSubmitted(undefined, 'brief'), false);
});
