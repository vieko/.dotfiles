// GET: what this deployment is: its context fingerprint, its agents, and (with ?claims=1) the claims of its
// OIDC token and the address its requests leave from. gh-sts decides on both and a refusal bans the
// address, so they are read here and gh-sts is never called.
import { getVercelOidcToken } from '@vercel/oidc';
import { agents, clone, CONTEXT_HASH } from '../lib/agent.mjs';
import { json, route } from '../lib/http.mjs';

export const GET = route(async (_request, q) => {
  const info = { contextHash: CONTEXT_HASH, agents: [...agents.keys()], deployment: process.env.VERCEL_DEPLOYMENT_ID ?? 'local', env: process.env.VERCEL_ENV ?? 'local', region: process.env.VERCEL_REGION, ...(clone.info() ? { clone: clone.info() } : {}) };
  if (!q.get('claims')) return json(info);
  let claims;
  try {
    const payload = JSON.parse(Buffer.from((await getVercelOidcToken()).split('.')[1], 'base64url').toString('utf8'));
    claims = Object.fromEntries(['iss', 'sub', 'aud', 'owner', 'owner_id', 'project', 'project_id', 'environment'].map((k) => [k, payload[k]]));
  } catch (e) { claims = { error: e.message }; }
  const egress = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) }).then((r) => r.text(), (e) => `unknown (${e.message})`);
  return json({ ...info, claims, egress });
});
