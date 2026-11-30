// GET ?id=<sessionId>&cursor=<cursor>: the session's live events after the cursor, as the local driver's
// watcher reads them, with a cursor on each. It waits up to WAIT_MS for the first one, then returns what
// has come (text deltas joined), so the driver polls in a loop and a sleeping Mac loses nothing.
import { sessions } from '../lib/agent.mjs';
import { json, route } from '../lib/http.mjs';

const WAIT_MS = 20_000;
const SETTLE_MS = 400;
const MAX = 400;

export const GET = route(async (_request, q) => {
  const id = q.get('id') ?? '';
  const cursor = q.get('cursor') || undefined;
  const stop = new AbortController();
  let timer = setTimeout(() => stop.abort(), WAIT_MS);
  const entries = [];
  try {
    for await (const { value, cursor: at } of sessions.liveEntries(id, { ...(cursor ? { cursor } : { startIndex: 0 }), signal: stop.signal })) {
      const last = entries.at(-1);
      const text = value?.type === 'text' ? String(value.delta ?? value.text ?? '') : undefined;
      if (text !== undefined && last?.value.type === 'text') { last.value.delta += text; last.cursor = at; }
      else entries.push({ value: text !== undefined ? { type: 'text', delta: text } : value, cursor: at });
      if (entries.length >= MAX) break;
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), SETTLE_MS);
    }
  } catch (e) {
    if (!stop.signal.aborted) throw e;
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
  return json({ entries, cursor: entries.at(-1)?.cursor ?? cursor ?? null });
});
