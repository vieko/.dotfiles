// The VM's network policy. A private repository gets the driver's GitHub
// credential as a firewall header transform on git's read requests for that
// one repository (clone and fetch), so the VM can read it without ever
// holding the token. Push (git-receive-pack), other repositories and the
// API stay anonymous. The same shape as the anvil sandbox lane
// (scripts/sandbox/anvil-sandbox.mjs).

// nodejs.org: node-gyp downloads Node headers there for a native build (better-sqlite3 in vercel/gtm).
export const ALLOW = ['github.com', 'api.github.com', 'codeload.github.com', '*.githubusercontent.com', 'registry.npmjs.org', 'nodejs.org', 'fonts.googleapis.com', 'fonts.gstatic.com'];

/** The Authorization value git sends for a token over https. */
export const basicAuth = (token) => `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

/** Read rules for one repository: info/refs for upload-pack and the upload-pack POST, with and without `.git`. */
export function readRules(repo, authorization) {
  const transform = [{ headers: { Authorization: authorization } }];
  return [`/${repo}`, `/${repo}.git`].flatMap((p) => [
    { match: { path: { exact: `${p}/info/refs` }, method: ['GET'], queryString: [{ key: { exact: 'service' }, value: { exact: 'git-upload-pack' } }] }, transform },
    { match: { path: { exact: `${p}/git-upload-pack` }, method: ['POST'] }, transform },
  ]);
}

/**
 * The policy for one familiar: the plain allow list, or for a private
 * repository the same domains with read rules on github.com. An allowed
 * domain still admits every request; the rules only add the header.
 * @param {{ repo?: string, private?: boolean } | undefined} familiar
 * @param {(repo: string) => string | Promise<string>} token a token that can read the repo, asked only when needed
 */
export async function policyFor(familiar, token) {
  if (!familiar?.private || !familiar.repo) return { allow: ALLOW };
  const allow = Object.fromEntries(ALLOW.map((d) => [d, []]));
  allow['github.com'] = readRules(familiar.repo, basicAuth(await token(familiar.repo)));
  return { allow };
}
