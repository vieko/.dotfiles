// What an `idle` live event means. durable-harness's Pi adapter writes one whenever Pi's agent loop stops,
// and the loop stops at the end of a turn and also each time a drive ends: a drive runs for at most ten
// minutes, then the next one replays the log and goes on. Read as a turn end, that second kind got every
// familiar a "continue" message ten minutes in, and hid a run that failed right after it. The session's
// state tells them apart.

// durable-harness's bookkeeping steps (its isFactStep): never the model's work.
const FACT = new Set(['handoff', 'recover', 'park', 'settle', 'detach', 'close', 'chaos', 'host', 'unavailable']);

/**
 * @param {{ status?: string, failure?: { message?: string }, effectOrder?: { name: string, status: string, output?: any }[] }} state  `sessions.inspect()`
 * @returns {{ kind: 'failed', message: string } | { kind: 'turn-end' } | { kind: 'mid-turn', why: string }}
 */
export function idleKind(state) {
  if (state?.status === 'failed') return { kind: 'failed', message: state.failure?.message ?? 'the run failed' };
  const effects = state?.effectOrder ?? [];
  const open = effects.find((e) => e.status === 'running' && !FACT.has(e.name));
  if (open) return { kind: 'mid-turn', why: `${open.name} is running` };
  const last = effects.filter((e) => e.name === 'model').at(-1);
  if (!last) return { kind: 'mid-turn', why: 'no model call yet' };
  if (last.status === 'failed') return { kind: 'turn-end' };
  if (last.status !== 'completed') return { kind: 'mid-turn', why: `the last model call is ${last.status}` };
  // Pi calls the model again after every tool result: a last answer with a tool call is not the end of a turn.
  const calls = (last.output?.content ?? []).some((part) => part?.type === 'toolCall');
  return calls ? { kind: 'mid-turn', why: 'the last model call asked for a tool' } : { kind: 'turn-end' };
}

/**
 * Read the state until the idle is known. The log trails the live event by a moment at a real turn end, so
 * "mid-turn" is believed only once the log has moved on (the next drive writes) or after `tries` looks.
 * (Looks, not seconds: a Mac that sleeps between two looks must not use the wait up.)
 * @param {() => Promise<object>} inspect
 */
export async function settleIdle(inspect, { tries = 10, stepMs = 2_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let first;
  for (let i = 1; ; i++) {
    const state = await inspect();
    const kind = idleKind(state);
    if (kind.kind !== 'mid-turn') return kind;
    first ??= state.eventCount;
    if (state.eventCount !== first || i >= tries) return kind;
    await sleep(stepMs);
  }
}
