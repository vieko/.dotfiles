import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOW, basicAuth, policyFor, readRules } from '../lib/network.mjs';

test('a public repo, or a familiar not known yet, gets the plain allow list and no token read', async () => {
  const token = () => { throw new Error('token read'); };
  assert.deepEqual(await policyFor({ repo: 'vieko/pi-redact', private: false }, token), { allow: ALLOW });
  assert.deepEqual(await policyFor({ repo: 'vieko/pi-redact' }, token), { allow: ALLOW });
  assert.deepEqual(await policyFor(undefined, token), { allow: ALLOW });
});

test('a private repo keeps every domain and adds the credential to git reads of that repo only', async () => {
  let asked;
  const p = await policyFor({ repo: 'vieko/sandbox-python', private: true }, async (repo) => { asked = repo; return 'gho_test'; });
  assert.equal(asked, 'vieko/sandbox-python');
  assert.deepEqual(Object.keys(p.allow).sort(), [...ALLOW].sort());
  for (const d of ALLOW.filter((x) => x !== 'github.com')) assert.deepEqual(p.allow[d], []);
  const rules = p.allow['github.com'];
  assert.equal(rules.length, 4);
  const auth = basicAuth('gho_test');
  assert.equal(auth, `Basic ${Buffer.from('x-access-token:gho_test').toString('base64')}`);
  for (const r of rules) assert.deepEqual(r.transform, [{ headers: { Authorization: auth } }]);
  const paths = rules.map((r) => r.match.path.exact).sort();
  assert.deepEqual(paths, [
    '/vieko/sandbox-python.git/git-upload-pack', '/vieko/sandbox-python.git/info/refs',
    '/vieko/sandbox-python/git-upload-pack', '/vieko/sandbox-python/info/refs',
  ]);
  // Never push: no rule names receive-pack, and info/refs only for the upload-pack service.
  assert.ok(!JSON.stringify(rules).includes('receive-pack'));
  for (const r of rules.filter((x) => x.match.path.exact.endsWith('/info/refs'))) {
    assert.deepEqual(r.match.method, ['GET']);
    assert.deepEqual(r.match.queryString, [{ key: { exact: 'service' }, value: { exact: 'git-upload-pack' } }]);
  }
  for (const r of rules.filter((x) => x.match.path.exact.endsWith('/git-upload-pack'))) assert.deepEqual(r.match.method, ['POST']);
});

test('readRules matches the exact repo path', () => {
  const rules = readRules('o/r', 'Basic x');
  assert.ok(rules.every((r) => r.match.path.exact.startsWith('/o/r')));
});
