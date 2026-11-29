// GET: who this deployment is to other services: the claims of its OIDC token (never the token) and the
// address its requests leave from. gh-sts decides on both, and a refusal there bans the address, so the
// spike reads them here and calls gh-sts never.
import { getVercelOidcToken } from '@vercel/oidc';
import { json, refuse } from '../lib/http.mjs';

export async function GET(request) {
  const no = refuse(request);
  if (no) return no;
  let claims;
  try {
    const payload = JSON.parse(Buffer.from((await getVercelOidcToken()).split('.')[1], 'base64url').toString('utf8'));
    claims = Object.fromEntries(['iss', 'sub', 'aud', 'owner', 'project', 'environment', 'scope'].map((k) => [k, payload[k]]));
    claims.expiresInMinutes = Math.round((payload.exp * 1000 - Date.now()) / 60_000);
  } catch (e) { claims = { error: e.message }; }
  const egress = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) }).then((r) => r.text(), (e) => `unknown (${e.message})`);
  return json({ claims, egress, region: process.env.VERCEL_REGION, deployment: process.env.VERCEL_DEPLOYMENT_ID, env: process.env.VERCEL_ENV });
}
