import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneConfig, cloneRules, REFUSED_MARK } from '../lib/clone.mjs';
import { ALLOW, basicAuth } from '../lib/network.mjs';
import { privateBlocksHosted } from '../lib/hosted.mjs';

const CONFIG = { policy: 'p-production', repos: ['vercel/gtm'] };
const refusal = () => Object.assign(new Error('gh-sts policy p-production refused vercel/gtm (403): POLICY_DENIED'), { refused: true });

function rules({ state, token = async () => 'ghs_one', config = CONFIG } = {}) {
  const sent = [];
  const asked = [];
  const r = cloneRules({
    config,
    minter: config && { token: async (repo) => { asked.push(repo); return token(repo); } },
    inspect: async () => { if (state instanceof Error) throw state; return state; },
    send: async (id, text, kind) => { sent.push({ id, text, kind }); },
  });
  return { r, sent, asked };
}
const priv = (submissions = []) => ({ config: { familiar: 'f', repo: 'vercel/gtm', private: true }, submissions });

test('cloneConfig: needs a policy and a vercel repository; anything else mints nothing', () => {
  assert.equal(cloneConfig({}), undefined);
  assert.equal(cloneConfig({ HOSTED_FAMILIAR_GH_STS_POLICY: 'p' }), undefined);
  assert.equal(cloneConfig({ HOSTED_FAMILIAR_GH_STS_POLICY: 'p', HOSTED_FAMILIAR_GH_STS_REPOS: 'vieko/x, nonsense' }), undefined);
  assert.deepEqual(cloneConfig({ HOSTED_FAMILIAR_GH_STS_POLICY: ' p ', HOSTED_FAMILIAR_GH_STS_REPOS: 'vercel/gtm, vieko/x' }), { policy: 'p', repos: ['vercel/gtm'] });
});

test('network: a public session, or a repository outside the list, gets the plain list and no mint', async () => {
  for (const state of [{ config: { repo: 'vieko/pi-redact' }, submissions: [] }, { config: { repo: 'vercel/front', private: true }, submissions: [] }, {}]) {
    const { r, asked } = rules({ state });
    assert.deepEqual(await r.network({ sessionId: 's' }), { allow: ALLOW });
    assert.equal(asked.length, 0);
  }
});

test('network: a private repository on the list gets read rules with a minted token', async () => {
  const { r, asked, sent } = rules({ state: priv() });
  const policy = await r.network({ sessionId: 's' });
  assert.deepEqual(asked, ['vercel/gtm']);
  assert.equal(policy.allow['github.com'].length, 4);
  assert.equal(policy.allow['github.com'][0].transform[0].headers.Authorization, basicAuth('ghs_one'));
  assert.deepEqual(policy.allow['registry.npmjs.org'], []);
  assert.equal(sent.length, 0);
});

test('network: a refusal leaves one message in the session, and a session with that message is not minted for', async () => {
  const first = rules({ state: priv(), token: async () => { throw refusal(); } });
  assert.deepEqual(await first.r.network({ sessionId: 's' }), { allow: ALLOW });
  assert.equal(first.sent.length, 1);
  assert.equal(first.sent[0].kind, 'steer');
  assert.ok(first.sent[0].text.startsWith(REFUSED_MARK));
  const later = rules({ state: priv([{ text: 'go on' }, { text: first.sent[0].text }]) });
  assert.deepEqual(await later.r.network({ sessionId: 's' }), { allow: ALLOW });
  assert.equal(later.asked.length, 0);
});

test('network: no answer from gh-sts, or an unreadable session, is no credential this attach and no message', async () => {
  const timeout = rules({ state: priv(), token: async () => { throw new Error('The operation was aborted due to timeout'); } });
  assert.deepEqual(await timeout.r.network({ sessionId: 's' }), { allow: ALLOW });
  assert.equal(timeout.sent.length, 0);
  const unread = rules({ state: new Error('no such run') });
  assert.deepEqual(await unread.r.network({ sessionId: 's' }), { allow: ALLOW });
  assert.equal(unread.asked.length, 0);
});

test('check: one mint for a listed repository; a repository outside the list is refused without a mint', async () => {
  const ok = rules();
  await ok.r.check('Vercel/GTM');
  assert.deepEqual(ok.asked, ['Vercel/GTM']);
  const out = rules();
  await assert.rejects(out.r.check('vercel/front'), (e) => e.uncovered === true && /vercel\/gtm/.test(e.message));
  assert.equal(out.asked.length, 0);
  const off = rules({ config: null });
  await assert.rejects(off.r.check('vercel/gtm'), /none/);
  assert.equal(off.r.info(), undefined);
  const no = rules({ token: async () => { throw refusal(); } });
  await assert.rejects(no.r.check('vercel/gtm'), (e) => e.refused === true);
});

test('privateBlocksHosted: the deployment must list the repository, and one refusal on record stops every start', () => {
  assert.match(privateBlocksHosted('vercel/gtm', {}), /private repositories of: none; use the local driver/);
  assert.match(privateBlocksHosted('vercel/front', { clone: { repos: ['vercel/gtm'] } }), /of: vercel\/gtm/);
  assert.equal(privateBlocksHosted('Vercel/gtm', { clone: { repos: ['vercel/gtm'] } }), undefined);
  assert.match(privateBlocksHosted('vercel/gtm', { clone: { repos: ['vercel/gtm'] } }, { at: '2026-11-30T09:00:00Z', repo: 'vercel/gtm', error: 'POLICY_DENIED' }, '/x/hosted-sts-refused.json'), /refused.*POLICY_DENIED.*\/x\/hosted-sts-refused\.json is removed/);
});
