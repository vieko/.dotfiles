// GET ?id=<sessionId>: where the session is, its report, and what failed. DELETE ?id=: close it and delete its VM and Drive.
import { deleteSessionSandbox } from 'durable-harness/sandbox';
import { agent } from '../lib/agent.mjs';
import { json, refuse, summary } from '../lib/http.mjs';

const idOf = (request) => new URL(request.url).searchParams.get('id') ?? '';

export async function GET(request) {
  const no = refuse(request);
  if (no) return no;
  try { return json(summary(await agent.sessions.inspect(idOf(request)))); }
  catch (e) { return json({ error: e.message }, 404); }
}

export async function DELETE(request) {
  const no = refuse(request);
  if (no) return no;
  const id = idOf(request);
  // A session that waits for a message is still open, and its VM is deleted only once it is closed.
  const closed = await agent.sessions.close(id).then(() => true, (e) => e.message);
  try { return json({ closed, ...(await deleteSessionSandbox(id, { force: true })) }); }
  catch (e) { return json({ error: e.message }, 500); }
}
