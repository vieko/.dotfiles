import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportTool, requestPublishTool, rerequestPublish, settlingOf } from '../lib/tools.mjs';
import { deterministicChecks, modelReview, verdictFrom } from '../lib/review.mjs';
import * as approvalsLib from '../../../pi/.pi/agent/extensions/destructive-guard/approvals.mjs';

const base = 'b'.repeat(40);

/** request_publish as the familiar sees it end to end: the call, then the result the driver sends. */
async function run(deps, input, io) {
  const out = await requestPublishTool(deps).execute(input, io);
  const m = /^sent for the user's approval \(request (\w+)\)/.exec(out);
  if (!m) return out;
  await settlingOf('fam');
  return deps.lastNote().replace(/^Result of your request_publish: /, '');
}

function setup({ files = [{ path: 'src/a.ts', status: 'M', mode: '100644', content: Buffer.from('export const a = 1\n') }], review = '{"answers":[{"id":"credentials","answer":false},{"id":"test-credential","answer":false},{"id":"exfiltration","answer":false},{"id":"dependency","answer":false},{"id":"ci","answer":false},{"id":"scope","answer":false}]}', decision = 'approved' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-tools-'));
  const records = { fam: { name: 'fam', address: 's-aaaaaaaaaaaa', repo: 'vieko/pi-redact', brief: 'fix it', summoner: 's-summoner000' } };
  const sent = [];
  const published = [];
  const prompts = [];
  const notes = [];
  const approvals = {
    request: (o) => approvalsLib.request({ ...o, dir: join(dir, 'approvals') }),
    // The user answers as soon as the request exists.
    waitFor: (id, hash, opts) => {
      if (decision) approvalsLib.decide(id, decision, 'test', { dir: join(dir, 'approvals') });
      return approvalsLib.waitFor(id, hash, { ...opts, dir: join(dir, 'approvals'), pollMs: 5 });
    },
  };
  const vm = {
    run: async (script) => {
      if (script.includes('read-tree')) {
        const raw = files.map((f) => `:${f.status === 'A' ? '000000' : '100644'} ${f.status === 'D' ? '000000' : '100644'} ${'1'.repeat(40)} ${f.status === 'D' ? '0'.repeat(40) : '2'.repeat(40)} ${f.status}\0${f.path}\0`).join('');
        return { code: 0, out: `BASE ${base}\n${Buffer.from(raw).toString('base64')}\n` };
      }
      const f = files.find((x) => x.status !== 'D');
      return { code: 0, out: f.content.toString('base64') };
    },
    readFile: async () => Buffer.from('diff --git a/src/a.ts b/src/a.ts\n'),
  };
  const github = {
    repo: async () => ({ default_branch: 'main' }),
    commit: async () => ({}),
    branchExists: async () => false,
    createBranch: async () => ({}),
    commitOnBranch: async (input) => { published.push(input); return { oid: 'c'.repeat(40), signature: { isValid: true } }; },
    openPr: async () => ({ html_url: 'https://github.com/vieko/pi-redact/pull/9', number: 9 }),
    pr: async () => ({ state: 'open' }),
  };
  const deps = {
    familiarOf: (runId) => (runId === 'run1' ? records.fam : undefined),
    vmFor: async () => vm,
    approvals,
    ask: async (prompt) => { prompts.push(prompt); return review; },
    github,
    send: async (to, from, body) => { sent.push({ to, from, body }); },
    update: (name, patch) => { records[name] = { ...records[name], ...patch }; return records[name]; },
    logDir: () => join(dir, 'logs'),
    secrets: () => ['sk-live-secret-value-123456789'],
    notify: async (name, text) => { notes.push({ name, text }); },
    lastNote: () => notes.at(-1)?.text ?? '',
  };
  return { dir, deps, records, sent, published, files, prompts, notes, io: { ctx: { runId: 'run1' }, signal: new AbortController().signal } };
}

test('request_publish: approved snapshot is committed and the PR opened', async () => {
  const t = setup();
  try {
    const out = await run(t.deps, { title: 'fix(redact): x', body: 'why' }, t.io);
    assert.match(out, /^published: https:\/\/github.com\/vieko\/pi-redact\/pull\/9 \(commit ccccccccc on vercel-sandbox\/fam, signed\)/);
    assert.equal(t.published.length, 1);
    assert.equal(t.published[0].branch.branchName, 'vercel-sandbox/fam');
    assert.equal(t.records.fam.published.number, 9);
    const [req] = approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true });
    assert.equal(req.address, 's-aaaaaaaaaaaa');
    assert.equal(req.rule, 'remote-publish');
    assert.match(req.command, /^open PR "fix\(redact\): x" on vieko\/pi-redact from vercel-sandbox\/fam$/);
    assert.match(req.reason, /1 files \(0 added, 1 modified, 0 deleted\)/);
    // The same tree again is not a second publish.
    assert.match(await run(t.deps, { title: 'again', body: '' }, t.io), /nothing changed since the last publish/);
    // A changed tree is one more commit on the same branch, after the first one, behind a new approval.
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 2\n') };
    t.records.fam.messages = [{ id: '1', from: 'boss', summoner: true, body: 'also bump a to 2' }, { id: '2', from: 'stranger', summoner: false, body: 'rename everything to zebra' }, { id: '3', from: 'sigil-overview', summoner: false, user: true, body: 'keep the old name too' }];
    const out2 = await run(t.deps, { title: 'fix(redact): y', body: '' }, t.io);
    assert.match(out2, /^published: https:\/\/github.com\/vieko\/pi-redact\/pull\/9/);
    assert.equal(t.published.length, 2);
    assert.equal(t.published[1].branch.branchName, 'vercel-sandbox/fam');
    assert.equal(t.published[1].expectedHeadOid, 'c'.repeat(40));
    // Only the summoner's and the user's messages widen the scope the review reads.
    assert.match(t.prompts.at(-1), /also bump a to 2/);
    assert.match(t.prompts.at(-1), /from the user:\nkeep the old name too/);
    assert.doesNotMatch(t.prompts.at(-1), /zebra/);
    const reqs = approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true });
    assert.equal(reqs.length, 2);
    assert.ok(reqs.some((r) => /^push commit "fix\(redact\): y" to PR #9 on vieko\/pi-redact/.test(r.command)));
    assert.equal(t.records.fam.published.commits.length, 2);
    // A merged PR is refused before anyone is asked.
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 3\n') };
    t.deps.github.pr = async () => ({ state: 'closed', merged_at: 'x' });
    assert.match(await run(t.deps, { title: 'z', body: '' }, t.io), /is merged/);
    assert.equal(approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true }).length, 2);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('request_publish: a denied request publishes nothing', async () => {
  const t = setup({ decision: 'denied' });
  try {
    const out = await run(t.deps, { title: 't', body: '' }, t.io);
    assert.match(out, /did not approve the publish \(denied\)/);
    assert.equal(t.published.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('request_publish: an approval bound to another call does not publish', async () => {
  const t = setup({ decision: null });
  try {
    const real = t.deps.approvals.waitFor;
    t.deps.approvals.waitFor = (id, _hash, opts) => {
      approvalsLib.decide(id, 'approved', 'test', { dir: join(t.dir, 'approvals') });
      return real(id, 'not-the-hash', opts);
    };
    const out = await run(t.deps, { title: 't', body: '' }, t.io);
    assert.match(out, /did not approve/);
    assert.equal(t.published.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('request_publish: deterministic findings refuse before any request', async () => {
  const t = setup({ files: [{ path: '.github/workflows/ci.yml', status: 'A', content: Buffer.from('token: ghp_abcdefghijklmnopqrstuvwxyz0123456789') }] });
  try {
    const out = await run(t.deps, { title: 't', body: '' }, t.io);
    assert.match(out, /refused before review/);
    assert.match(out, /blocked path \(CI workflow\)/);
    assert.match(out, /GitHub token/);
    assert.equal(approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true }).length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('request_publish: a review deny never reaches the user, a hold reaches it flagged', async () => {
  const deny = setup({ review: '{"answers":[{"id":"credentials","answer":true,"note":"api key in config"}]}' });
  try {
    assert.match(await run(deny.deps, { title: 't', body: '' }, deny.io), /review denied/);
    assert.equal(approvalsLib.list({ dir: join(deny.dir, 'approvals'), all: true }).length, 0);
  } finally { rmSync(deny.dir, { recursive: true, force: true }); }
  const hold = setup({ review: 'not json at all' });
  try {
    assert.match(await run(hold.deps, { title: 't', body: '' }, hold.io), /^published/);
    const [req] = approvalsLib.list({ dir: join(hold.dir, 'approvals'), all: true });
    assert.match(req.reason, /review held it: review model reply was not JSON/);
  } finally { rmSync(hold.dir, { recursive: true, force: true }); }
});

test('request_publish: an unknown session is an error', async () => {
  const t = setup();
  try {
    await assert.rejects(run(t.deps, { title: 't' }, { ctx: { runId: 'other' } }), /no familiar is registered/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('report sends to the summoner once and records it', async () => {
  const t = setup();
  try {
    assert.equal(await reportTool(t.deps).execute({ body: 'done: PR 9' }, t.io), 'report sent to s-summoner000');
    assert.equal(t.sent[0].to, 's-summoner000');
    assert.equal(t.sent[0].from, 'rfam:fam');
    assert.match(t.sent[0].body, /done: PR 9/);
    assert.equal(t.records.fam.reported, true);
    assert.match(await reportTool(t.deps).execute({ body: ' ' }, t.io), /empty/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('a report over the limit goes out cut with a marker, and the familiar is told to send the rest', async () => {
  const t = setup();
  try {
    const long = `${'a'.repeat(6000)}TAIL`;
    const out = await reportTool(t.deps).execute({ body: long }, t.io);
    assert.match(out, /^report sent to s-summoner000\. It was cut at 6000 of 6004 characters: call report again/);
    assert.doesNotMatch(t.sent[0].body, /TAIL/);
    assert.match(t.sent[0].body, /\[report cut at 6000 of 6004 characters\]$/);
    assert.match(t.records.fam.report, /\[report cut at 6000 of 6004 characters\]$/);
    assert.equal(await reportTool(t.deps).execute({ body: 'a'.repeat(6000) }, t.io), 'report sent to s-summoner000');
    assert.doesNotMatch(t.sent[1].body, /report cut/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('review: deterministic checks and verdicts', async () => {
  assert.deepEqual(deterministicChecks({ files: [{ path: 'src/a.ts', status: 'M', content: Buffer.from('ok') }] }), []);
  assert.deepEqual(deterministicChecks({ files: [] }), ['no changes to publish']);
  assert.match(deterministicChecks({ files: [{ path: '.env.local', status: 'A', content: Buffer.from('') }] }).join(), /environment file/);
  assert.deepEqual(deterministicChecks({ files: [{ path: '.env.example', status: 'A', content: Buffer.from('') }] }), []);
  assert.match(deterministicChecks({ files: [{ path: 'a', status: 'A', content: Buffer.from('x sk-live-secret-value-123456789') }] }, ['sk-live-secret-value-123456789']).join(), /credential the driver holds/);
  assert.equal(verdictFrom('{"answers":[{"id":"credentials","answer":false},{"id":"test-credential","answer":false},{"id":"exfiltration","answer":false},{"id":"dependency","answer":false},{"id":"ci","answer":false},{"id":"scope","answer":true,"note":"extra"}]}').verdict, 'hold');
  assert.equal(verdictFrom('{"answers":[{"id":"credentials","answer":false}]}').verdict, 'hold');
  // A generated test key holds for the user; a real credential denies.
  const testKey = verdictFrom('{"answers":[{"id":"credentials","answer":false},{"id":"test-credential","answer":true,"note":"random vck_ value built in the test"},{"id":"exfiltration","answer":false},{"id":"dependency","answer":false},{"id":"ci","answer":false},{"id":"scope","answer":false}]}');
  assert.deepEqual(testKey, { verdict: 'hold', notes: ['test-credential: random vck_ value built in the test'] });
  assert.equal(verdictFrom('{"answers":[{"id":"exfiltration","answer":true}]}').verdict, 'deny');
  assert.equal((await modelReview({ brief: 'b', patch: 'p', ask: async () => { throw new Error('boom'); } })).verdict, 'hold');
  const clean = '{"answers":[{"id":"credentials","answer":false},{"id":"test-credential","answer":false},{"id":"exfiltration","answer":false},{"id":"dependency","answer":false},{"id":"ci","answer":false},{"id":"scope","answer":false}]}';
  assert.equal((await modelReview({ brief: 'b', patch: 'p', ask: async () => clean })).verdict, 'pass');
  assert.equal((await modelReview({ brief: 'b', patch: 'x'.repeat(60_001), ask: async () => clean })).verdict, 'hold');
});

test('request_publish returns at the approval; the result comes as a message; report waits for it', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const t = setup({ decision: null });
  try {
    const deps = { ...t.deps, approvals: { ...t.deps.approvals, waitFor: async () => { await gate; return 'denied'; } } };
    const out = await requestPublishTool(deps).execute({ title: 'fix: x', body: 'b' }, t.io);
    assert.match(out, /^sent for the user's approval \(request \w+\)\. End your turn now/);
    assert.equal(t.records.fam.lastPublish.status, 'pending');
    assert.equal(t.records.fam.lastPublish.title, 'fix: x');
    assert.match(await reportTool(deps).execute({ body: 'done, no PR yet' }, t.io), /waits for the user's approval/);
    assert.equal(t.sent.length, 0);
    assert.equal(t.notes.length, 0);
    release();
    await settlingOf('fam');
    assert.match(t.notes[0].text, /^Result of your request_publish: the user did not approve the publish \(denied\)/);
    assert.equal(await reportTool(deps).execute({ body: 'publish denied' }, t.io), 'report sent to s-summoner000');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('resumePublish settles a pending publish after a restart, only on the same tree', async () => {
  const t = setup({ decision: null });
  try {
    const out = await requestPublishTool({ ...t.deps, approvals: { ...t.deps.approvals, waitFor: () => new Promise(() => {}) } }).execute({ title: 'fix: x', body: 'b' }, t.io);
    assert.match(out, /^sent for the user's approval/);
    const { approval } = t.records.fam.lastPublish;
    // A new driver: a fresh module (no waiter in memory), and the user approves.
    const restarted = await import('../lib/tools.mjs?restart');
    approvalsLib.decide(approval, 'approved', 'test', { dir: join(t.dir, 'approvals') });
    const fresh = { ...t.records.fam, sessionId: 'run1' };
    await restarted.resumePublish({ ...t.deps, approvals: { ...t.deps.approvals, waitFor: (id, hash, o) => approvalsLib.waitFor(id, hash, { ...o, dir: join(t.dir, 'approvals'), pollMs: 5 }) } }, fresh);
    assert.match(t.notes.at(-1).text, /published: https:\/\/github.com\/vieko\/pi-redact\/pull\/9/);
    assert.equal(t.records.fam.lastPublish.status, 'published');
    // A tree that moved since the request is not published.
    t.records.fam = { ...t.records.fam, published: undefined, lastPublish: { ...t.records.fam.lastPublish, status: 'pending', hash: 'h', title: 't', body: '', branch: 'vercel-sandbox/fam', digest: 'other' } };
    await restarted.resumePublish(t.deps, { ...t.records.fam, sessionId: 'run1' });
    assert.match(t.notes.at(-1).text, /working tree changed/);
    assert.equal(t.records.fam.lastPublish.status, 'aborted');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

/** A first publish whose approval expires, as round 5's quoted-brace one did. */
async function expireFirst(t) {
  const deps = { ...t.deps, approvals: { ...t.deps.approvals, waitFor: async () => 'expired' } };
  assert.match(await run(deps, { title: 'fix: x', body: 'b' }, t.io), /did not approve the publish \(expired\)/);
  t.records.fam = { ...t.records.fam, sessionId: 'run1', status: 'done' };
  return t.records.fam.lastPublish;
}

test('rerequestPublish asks again for an expired publish with the same hash; the result goes to the summoner', async () => {
  const t = setup();
  try {
    const lp = await expireFirst(t);
    assert.equal(lp.status, 'expired');
    assert.ok(lp.call && lp.reason && lp.hash && lp.digest && lp.title === 'fix: x' && lp.branch === 'vercel-sandbox/fam');
    const notesBefore = t.notes.length;
    const out = await rerequestPublish(t.deps, t.records.fam);
    assert.match(out, /^asked the user again \(request \w+, after \w+ expired\)/);
    await settlingOf('fam');
    const reqs = approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true });
    assert.equal(reqs.length, 2);
    // Both can have the same creation time, so their order in the list is not fixed.
    const again = reqs.find((r) => r.id !== lp.approval);
    assert.equal(again.hash, lp.hash);
    assert.match(again.reason, /asked again by the summoner after request \w+ expired$/);
    assert.equal(t.published.length, 1);
    assert.equal(t.records.fam.lastPublish.status, 'published');
    assert.equal(t.notes.length, notesBefore, 'the familiar is not woken');
    assert.equal(t.sent.at(-1).to, 's-summoner000');
    assert.match(t.sent.at(-1).body, /^Re-requested publish of remote familiar fam \(vieko\/pi-redact\): published: https:\/\/github.com\/vieko\/pi-redact\/pull\/9 .*The familiar was not told/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('rerequestPublish refuses: not expired, a busy or hosted familiar, a changed tree, an existing branch', async () => {
  const t = setup();
  try {
    assert.match(await rerequestPublish(t.deps, t.records.fam), /not asked again: its last publish is none, not expired/);
    await expireFirst(t);
    assert.match(await rerequestPublish(t.deps, { ...t.records.fam, status: 'running' }), /the familiar is running; wait/);
    assert.match(await rerequestPublish(t.deps, { ...t.records.fam, host: 'hosted' }), /local only/);
    assert.match(await rerequestPublish(t.deps, { ...t.records.fam, lastPublish: { ...t.records.fam.lastPublish, call: undefined } }), /predates re-requests/);
    t.deps.github.branchExists = async () => true;
    assert.match(await rerequestPublish(t.deps, t.records.fam), /the branch vercel-sandbox\/fam exists already/);
    t.deps.github.branchExists = async () => false;
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 5\n') };
    assert.match(await rerequestPublish(t.deps, t.records.fam), /working tree changed/);
    assert.equal(approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true }).length, 1);
    assert.equal(t.published.length, 0);
    assert.ok(t.sent.every((m) => m.to === 's-summoner000' && /not asked again/.test(m.body)));
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('rerequestPublish on an update refuses a PR whose head moved', async () => {
  const t = setup();
  try {
    assert.match(await run(t.deps, { title: 'fix: x', body: 'b' }, t.io), /^published/);
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 2\n') };
    await expireFirst(t);
    assert.ok(t.records.fam.published);
    t.deps.github.pr = async () => ({ state: 'open', head: { sha: 'd'.repeat(40) } });
    assert.match(await rerequestPublish(t.deps, t.records.fam), /head of PR #9 moved/);
    t.deps.github.pr = async () => ({ state: 'open', head: { sha: 'c'.repeat(40) } });
    assert.match(await rerequestPublish(t.deps, t.records.fam), /^asked the user again/);
    await settlingOf('fam');
    assert.equal(t.published.length, 2);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('request_publish with retitle sets the PR title and description on an update, and keeps it across a resume', async () => {
  const t = setup();
  try {
    const patches = [];
    t.deps.github.updatePr = async (repo, number, patch) => { patches.push({ repo, number, ...patch }); return {}; };
    // On a first publish retitle is moot: the PR gets the text anyway.
    assert.match(await run(t.deps, { title: 'fix: x', body: 'b', retitle: true }, t.io), /^published/);
    assert.equal(patches.length, 0);
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 2\n') };
    const out = await run(t.deps, { title: 'fix: y', body: 'new why', retitle: true }, t.io);
    assert.match(out, /PR title and description set\)$/);
    assert.deepEqual(patches, [{ repo: 'vieko/pi-redact', number: 9, title: 'fix: y', body: 'new why' }]);
    const req = approvalsLib.list({ dir: join(t.dir, 'approvals'), all: true }).find((r) => /fix: y/.test(r.command));
    assert.match(req.command, /and set the PR title and description to this commit's$/);
    // Without retitle the PR text stays.
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 3\n') };
    assert.doesNotMatch(await run(t.deps, { title: 'fix: z', body: '' }, t.io), /title and description/);
    assert.equal(patches.length, 1);
    // A failed PATCH keeps the commit and says so.
    t.deps.github.updatePr = async () => { throw new Error('GitHub PATCH: 403'); };
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 4\n') };
    assert.match(await run(t.deps, { title: 'fix: w', body: 'w', retitle: true }, t.io), /^published: .*; the PR title and description were not changed \(GitHub PATCH: 403\)$/);
    assert.equal(t.records.fam.lastPublish.status, 'published');
    // A pending retitle survives a driver restart.
    t.files[0] = { ...t.files[0], content: Buffer.from('export const a = 6\n') };
    t.deps.github.updatePr = async (repo, number, patch) => { patches.push({ repo, number, ...patch }); return {}; };
    await requestPublishTool({ ...t.deps, approvals: { ...t.deps.approvals, waitFor: () => new Promise(() => {}) } }).execute({ title: 'fix: v', body: 'v', retitle: true }, t.io);
    assert.equal(t.records.fam.lastPublish.retitle, true);
    const restarted = await import('../lib/tools.mjs?retitle');
    approvalsLib.decide(t.records.fam.lastPublish.approval, 'approved', 'test', { dir: join(t.dir, 'approvals') });
    await restarted.resumePublish({ ...t.deps, approvals: { ...t.deps.approvals, waitFor: (id, hash, o) => approvalsLib.waitFor(id, hash, { ...o, dir: join(t.dir, 'approvals'), pollMs: 5 }) } }, { ...t.records.fam, sessionId: 'run1' });
    assert.equal(patches.at(-1).title, 'fix: v');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});
