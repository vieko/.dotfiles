// POST { id, text, kind }: a message to a session (a 'prompt' starts a turn, a 'steer' goes into the running one).
// The Mac's driver has stamped the text with who sent it, and looks in the session's state before it sends a
// message again after a crash.
import { sessions } from '../lib/agent.mjs';
import { json, route } from '../lib/http.mjs';

export const POST = route(async (request) => {
  const { id, text, kind = 'prompt' } = await request.json().catch(() => ({}));
  if (!id || !String(text ?? '').trim() || !['prompt', 'steer', 'followUp'].includes(kind)) return json({ error: 'need id, text and kind (prompt, steer or followUp)' }, 400);
  return json({ submissionId: await sessions.send(id, text, kind) });
});
