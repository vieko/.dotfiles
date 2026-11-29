// GET ?id=<sessionId>: the session's state. DELETE ?id=: close it and delete its VM and Drive.
import { deleteSessionSandbox } from 'durable-harness/sandbox';
import { sessions } from '../lib/agent.mjs';
import { json, route, wireState } from '../lib/http.mjs';

export const GET = route(async (_request, q) => json(wireState(await sessions.inspect(q.get('id') ?? ''))));

export const DELETE = route(async (_request, q) => {
  const id = q.get('id') ?? '';
  // A session that waits for a message is still open, and its VM is deleted only once it is closed.
  const closed = await sessions.close(id).then(() => true, (e) => e.message);
  return json({ closed, ...(await deleteSessionSandbox(id, { force: true })) });
});
