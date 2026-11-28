import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY, GH_STS_URL, MARGIN_MS, stsMinter, usesSts } from '../lib/ghsts.mjs';

function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses.shift();
    return { ok: r.status === 200, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  return { calls, fetch };
}
const T0 = Date.parse('2026-11-28T12:00:00Z');
const ok = (token, minutes = 60) => ({ status: 200, body: { token, expires_at: new Date(T0 + minutes * 60_000).toISOString() } });

test('usesSts: vercel/* only', () => {
  assert.equal(usesSts('vercel/gtm'), true);
  assert.equal(usesSts('Vercel/gtm'), true);
  assert.equal(usesSts('vieko/sandbox-python'), false);
  assert.equal(usesSts(undefined), false);
});

test('mints a contents:read token for one repo with the OIDC identity, and reuses it until the margin', async () => {
  let now = T0;
  const f = fakeFetch([ok('ghs_one'), ok('ghs_two', 120)]);
  const m = stsMinter({ getOidc: async () => 'oidc-jwt', fetch: f.fetch, now: () => now });
  assert.equal(await m.token('vercel/gtm'), 'ghs_one');
  assert.equal(await m.token('vercel/gtm'), 'ghs_one');
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.url, GH_STS_URL);
  assert.equal(c.init.headers.Authorization, 'Bearer oidc-jwt');
  assert.deepEqual(c.body, { owner: 'vercel', repo: 'gtm', permissions: { contents: 'read' }, policy: DEFAULT_POLICY });
  now = T0 + 60 * 60_000 - MARGIN_MS + 1;
  assert.equal(await m.token('vercel/gtm'), 'ghs_two');
  assert.equal(f.calls.length, 2);
  assert.deepEqual(m.secrets(), ['ghs_two']);
});

test('concurrent asks share one mint', async () => {
  const f = fakeFetch([ok('ghs_one')]);
  const m = stsMinter({ getOidc: async () => 'o', fetch: f.fetch, now: () => T0 });
  assert.deepEqual(await Promise.all([m.token('vercel/gtm'), m.token('vercel/gtm')]), ['ghs_one', 'ghs_one']);
  assert.equal(f.calls.length, 1);
});

test('a refusal is never asked again in this process', async () => {
  const f = fakeFetch([{ status: 403, body: { error: 'POLICY_DENIED' } }]);
  const m = stsMinter({ getOidc: async () => 'o', fetch: f.fetch, now: () => T0 });
  await assert.rejects(m.token('vercel/secret'), /refused vercel\/secret \(403\): POLICY_DENIED/);
  await assert.rejects(m.token('vercel/secret'), /refused/);
  assert.equal(f.calls.length, 1);
});

test('a token that expires within the margin is refused', async () => {
  const f = fakeFetch([ok('ghs_short', 5)]);
  const m = stsMinter({ getOidc: async () => 'o', fetch: f.fetch, now: () => T0 });
  await assert.rejects(m.token('vercel/gtm'), /expires within 10 minutes/);
});
