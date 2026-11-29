// POST { name, repo, brief }: start one familiar. The drive is the queue's, never this request's.
import { agent, REPO_DIR } from '../lib/agent.mjs';
import { json, refuse } from '../lib/http.mjs';
import { firstPrompt } from '../shared/prompt.mjs';

export async function POST(request) {
  const no = refuse(request);
  if (no) return no;
  const { name, repo, brief } = await request.json().catch(() => ({}));
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !String(brief ?? '').trim()) return json({ error: 'need name, repo (owner/name) and brief' }, 400);
  const { sessionId } = await agent.sessions.start({ config: { familiar: name, repo } });
  await agent.sessions.send(sessionId, firstPrompt({ name, repo, brief: String(brief).slice(0, 20_000), repoDir: REPO_DIR }));
  return json({ sessionId, deployment: process.env.VERCEL_DEPLOYMENT_ID ?? 'local' });
}
