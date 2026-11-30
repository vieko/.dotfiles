// The hosted driver's clone credential for a private repository (dotfiles#50); ../familiar-hosted uses this
// file through its shared/ copy. The deployment mints a read token for one
// repository from its own OIDC identity (gh-sts) and puts it in the VM's network rule; the VM never holds
// it, and it is not stored: every attach mints, or reuses what this process has.
//
// gh-sts counts refusals per source address and blocks the address with no decay (30 policy refusals, 3
// failed authentications), and a Function has a new process, and often a new address, on each invocation.
// So a refusal is written into the session as a message, and a session with that message is never minted
// for again. A refusal at start goes to the Mac's driver, which starts no private hosted familiar after it.

import { usesSts } from './ghsts.mjs';
import { policyFor } from './network.mjs';

/** The first words of the message a refusal leaves in the session. */
export const REFUSED_MARK = '[driver] gh-sts refused the clone credential';

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** `{ policy, repos }` from the environment; no policy or no repository means the deployment mints nothing. */
export function cloneConfig(env = process.env) {
  const policy = (env.HOSTED_FAMILIAR_GH_STS_POLICY ?? '').trim();
  const repos = (env.HOSTED_FAMILIAR_GH_STS_REPOS ?? '').split(',').map((s) => s.trim()).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r) && usesSts(r));
  return policy && repos.length ? { policy, repos } : undefined;
}

/**
 * @param {{ config?: { policy: string, repos: string[] }, minter?: { token: (repo: string) => Promise<string> }, inspect: (sessionId: string) => Promise<any>, send: (sessionId: string, text: string, kind: string) => Promise<unknown>, log?: (m: string) => void }} o
 */
export function cloneRules({ config, minter, inspect, send, log = () => {} }) {
  const covers = (repo) => Boolean(config && minter && config.repos.some((r) => same(r, repo)));
  const open = () => policyFor({ private: false });
  return {
    /** What `/api/info` tells the Mac's driver: the repositories a private hosted familiar may name. */
    info: () => (config ? { policy: config.policy, repos: config.repos } : undefined),
    covers,
    /** One mint before a session starts, so a refusal fails the start; throws with `refused` set on a refusal. */
    async check(repo) {
      if (!covers(repo)) throw Object.assign(new Error(`${repo} is private, and this deployment clones private repositories of: ${config?.repos.join(', ') || 'none'}`), { uncovered: true });
      await minter.token(repo);
    },
    /** The VM's network policy; durable-harness calls it on every attach. It never throws. */
    async network({ sessionId }) {
      let state;
      try { state = await inspect(sessionId); } catch (e) {
        log(`clone rule: cannot read session ${sessionId} (${String(e?.message ?? e).slice(0, 200)}); no credential this attach`);
        return open();
      }
      const { repo, private: isPrivate } = state?.config ?? {};
      if (!isPrivate || !covers(repo)) return open();
      if ((state.submissions ?? []).some((s) => String(s.text ?? '').startsWith(REFUSED_MARK))) return open();
      try {
        return await policyFor({ repo, private: true }, minter.token);
      } catch (e) {
        const why = String(e?.message ?? e).slice(0, 300);
        log(`clone rule for ${repo}: ${why}`);
        // Only an answer from gh-sts is a refusal; no answer (a timeout) is tried again at the next attach.
        if (e?.refused) await send(sessionId, `${REFUSED_MARK} for ${repo}: ${why}. git cannot read ${repo} from now on, and the driver does not ask again for this familiar. Finish what needs no fetch, then report this.`, 'steer').catch((err) => log(`clone rule: the refusal was not recorded: ${String(err?.message ?? err).slice(0, 200)}`));
        return open();
      }
    },
  };
}
