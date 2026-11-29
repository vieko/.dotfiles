// The routes' shared parts: the bearer check and JSON answers.
import { timingSafeEqual } from 'node:crypto';

export const json = (body, status = 200) => new Response(`${JSON.stringify(body, null, 2)}\n`, { status, headers: { 'content-type': 'application/json' } });

/** A Response when the caller may not use the route; nothing when it may. No secret set means nobody may. */
export function refuse(request) {
  const secret = process.env.HOSTED_FAMILIAR_SECRET ?? '';
  if (secret.length < 24) return json({ error: 'HOSTED_FAMILIAR_SECRET is not set' }, 503);
  const given = Buffer.from((request.headers.get('x-familiar-secret') ?? '').trim());
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return json({ error: 'not allowed' }, 401);
}

/** What the state route says about a session, from `sessions.inspect()`. */
export function summary(state) {
  const effects = state.effectOrder ?? [];
  const modelSteps = effects.filter((e) => e.name === 'model');
  const failedTools = effects.filter((e) => e.name.startsWith('tool') && e.status === 'failed');
  const reports = effects.filter((e) => e.status === 'completed' && e.input?.name === 'report' || (e.name === 'tool.report' && e.status === 'completed'));
  const last = modelSteps.at(-1);
  const calls = (last?.output?.content ?? []).some((part) => part?.type === 'toolCall');
  return {
    status: state.status,
    failure: state.failure?.message,
    events: state.eventCount,
    turnEnded: last?.status === 'completed' && !calls && !effects.some((e) => e.status === 'running'),
    modelSteps: modelSteps.length,
    failedModelSteps: modelSteps.filter((e) => e.status === 'failed').length,
    modelErrors: modelSteps.filter((e) => e.status === 'failed').map((e) => String(e.error?.message ?? 'failed').slice(0, 300)),
    toolErrors: failedTools.map((e) => String(e.error?.message ?? 'failed').slice(0, 200)),
    report: reports.at(-1) ? (reports.at(-1).input?.body ?? reports.at(-1).input?.input?.body ?? reports.at(-1).input) : undefined,
  };
}
