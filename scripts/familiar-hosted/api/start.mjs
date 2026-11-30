// POST { agent, name, repo, prompt, private? }: start one familiar on the named agent with its first message.
// The Mac's driver writes the prompt (it reads the repository's AGENTS.md). The drive is the queue's. A private
// repository gets one mint of its clone credential first: 403 with `refused` when gh-sts says no, and the
// Mac's driver then starts no private familiar here until the user clears it.
import { agents, clone, CONTEXT_HASH, sessionsOf } from '../lib/agent.mjs';
import { json, route } from '../lib/http.mjs';

export const POST = route(async (request) => {
  const { agent, name, repo, prompt, private: isPrivate } = await request.json().catch(() => ({}));
  const sessions = sessionsOf(agent);
  if (!sessions) return json({ error: `no agent ${agent}; this deployment has: ${[...agents.keys()].join(', ')}` }, 400);
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(name ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !String(prompt ?? '').trim()) return json({ error: 'need name, repo (owner/name) and prompt' }, 400);
  if (isPrivate) {
    try { await clone.check(repo); } catch (e) {
      return json({ error: String(e?.message ?? e).slice(0, 500), ...(e?.refused ? { refused: true } : {}) }, e?.refused ? 403 : e?.uncovered ? 400 : 502);
    }
  }
  const { sessionId } = await sessions.start({ config: { familiar: name, repo, ...(isPrivate ? { private: true } : {}) } });
  await sessions.send(sessionId, String(prompt).slice(0, 120_000));
  return json({ sessionId, agent, contextHash: CONTEXT_HASH });
});
