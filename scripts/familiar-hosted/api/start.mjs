// POST { agent, name, repo, prompt }: start one familiar on the named agent with its first message. The
// Mac's driver writes the prompt (it reads the repository's AGENTS.md). The drive is the queue's.
import { agents, CONTEXT_HASH, sessionsOf } from '../lib/agent.mjs';
import { json, route } from '../lib/http.mjs';

export const POST = route(async (request) => {
  const { agent, name, repo, prompt } = await request.json().catch(() => ({}));
  const sessions = sessionsOf(agent);
  if (!sessions) return json({ error: `no agent ${agent}; this deployment has: ${[...agents.keys()].join(', ')}` }, 400);
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(name ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !String(prompt ?? '').trim()) return json({ error: 'need name, repo (owner/name) and prompt' }, 400);
  const { sessionId } = await sessions.start({ config: { familiar: name, repo } });
  await sessions.send(sessionId, String(prompt).slice(0, 120_000));
  return json({ sessionId, agent, contextHash: CONTEXT_HASH });
});
