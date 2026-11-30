// The routes' shared parts: the secret check, JSON answers, and a session's state as the Mac's driver reads it.
import { timingSafeEqual } from 'node:crypto';

export const json = (body, status = 200) => new Response(`${JSON.stringify(body)}\n`, { status, headers: { 'content-type': 'application/json' } });

/** A Response when the caller may not use the route; nothing when it may. No secret set means nobody may. */
export function refuse(request) {
  const secret = process.env.HOSTED_FAMILIAR_SECRET ?? '';
  if (secret.length < 24) return json({ error: 'HOSTED_FAMILIAR_SECRET is not set' }, 503);
  const given = Buffer.from((request.headers.get('x-familiar-secret') ?? '').trim());
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return json({ error: 'not allowed' }, 401);
}

/** A route: the secret check, then `fn`; an error is a JSON answer with its name, never a stack. */
export const route = (fn) => async (request) => {
  const no = refuse(request);
  if (no) return no;
  try { return await fn(request, new URL(request.url).searchParams); }
  catch (e) { return json({ error: String(e?.message ?? e).slice(0, 500), name: e?.name }, e?.name === 'HookNotFoundError' ? 409 : 500); }
};

/**
 * `sessions.inspect()` as JSON, with what the driver's checks read and no more: every submission (the
 * driver looks for a text it sent), the placed and withdrawn ids, and each effect's name and status. A
 * model step also carries the kinds of its answer's parts (a tool call means the turn goes on).
 */
export function wireState(state) {
  return {
    status: state.status,
    failure: state.failure ? { message: state.failure.message } : undefined,
    eventCount: state.eventCount,
    submissions: (state.submissions ?? []).map((s) => ({ id: s.id, kind: s.kind, text: s.text })),
    placed: [...(state.placed ?? [])],
    withdrawn: [...(state.withdrawn ?? [])],
    effectOrder: (state.effectOrder ?? []).map((e) => ({
      name: e.name,
      status: e.status,
      ...(e.name === 'model' ? { output: { content: (e.output?.content ?? []).map((part) => ({ type: part?.type })) } } : {}),
      ...(e.status === 'failed' ? { error: { message: String(e.error?.message ?? 'failed').slice(0, 300) } } : {}),
    })),
  };
}
