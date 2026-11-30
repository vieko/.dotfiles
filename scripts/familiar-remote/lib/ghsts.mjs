// Read-only GitHub tokens from gh-sts for repos of the owners its policy
// covers (vercel/*), minted from this Vercel project's OIDC identity: one
// repo, contents: read, about an hour. The anvil sandbox lane uses the same
// policy (docs/agent-maintenance.md, vercel/infra #38908). gh-sts bans a
// source IP after repeated denials with no decay, so a denial is remembered
// for the life of the process and never asked again.

export const GH_STS_URL = 'https://gh-sts.vercel-infra.com/token';
export const STS_OWNERS = ['vercel'];
export const DEFAULT_POLICY = 'vieko-golem-sandbox-development';
/** A token with less than this left is minted again before it goes to a VM. */
export const MARGIN_MS = 10 * 60_000;

export const usesSts = (repo) => STS_OWNERS.includes(String(repo ?? '').split('/')[0].toLowerCase());

/**
 * @param {{ getOidc: () => Promise<string>, fetch?: typeof fetch, policy?: string, now?: () => number }} o
 */
export function stsMinter({ getOidc, fetch = globalThis.fetch, policy = DEFAULT_POLICY, now = Date.now }) {
  const tokens = new Map(); // repo -> { token, expiresAt }
  const inflight = new Map();
  const denied = new Map(); // repo -> Error
  async function mint(repo) {
    const [owner, name] = repo.split('/');
    const oidc = await getOidc();
    const res = await fetch(GH_STS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${oidc}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner, repo: name, permissions: { contents: 'read' }, policy }),
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      const err = new Error(`gh-sts policy ${policy} refused ${repo} (${res.status})${text.includes('POLICY_DENIED') ? ': POLICY_DENIED' : ''}; not asked again until the driver restarts`);
      // Any refusal counts: a retry loop on a 4xx or 5xx is how an IP gets banned.
      err.refused = true;
      denied.set(repo, err);
      throw err;
    }
    const body = await res.json();
    const expiresAt = Date.parse(body?.expires_at);
    if (typeof body?.token !== 'string' || !body.token || !Number.isFinite(expiresAt)) throw new Error('gh-sts returned no token or no expiry');
    if (expiresAt - now() < MARGIN_MS) throw new Error('gh-sts returned a token that expires within 10 minutes');
    const t = { token: body.token, expiresAt };
    tokens.set(repo, t);
    return t;
  }
  return {
    /** A token for `repo` with at least MARGIN_MS left. */
    async token(repo) {
      if (denied.has(repo)) throw denied.get(repo);
      const t = tokens.get(repo);
      if (t && t.expiresAt - now() >= MARGIN_MS) return t.token;
      if (!inflight.has(repo)) inflight.set(repo, mint(repo).finally(() => inflight.delete(repo)));
      return (await inflight.get(repo)).token;
    },
    /** Every token minted, for the publish checks that refuse a diff carrying one. */
    secrets: () => [...tokens.values()].map((t) => t.token),
  };
}
