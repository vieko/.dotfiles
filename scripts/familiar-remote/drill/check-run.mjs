#!/usr/bin/env node
// Read a session's event files (world-local) and say whether it is healthy:
//   drill/check-run.mjs <runId> [world dir]     exit 0 healthy, 1 not
// It counts failed model steps, driver "continue" nudges and a run_failed, and rebuilds the Pi transcript
// the way durable-harness/pi does on a replay (dist/pi.js, run()). durable-harness 0.0.2 restores the
// messages of a failed model step twice, so after one the rebuilt length no longer matches what the last
// model step recorded, and the next replay fails the run ("model:N replayed with a different context").

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unflatten } from 'devalue';
import { paths } from '../lib/state.mjs';

const [runId, world = paths().world] = process.argv.slice(2);
if (!runId) { console.error('usage: check-run.mjs <runId> [world dir]'); process.exit(2); }
const decode = (x) => {
  if (x?.__type !== 'Uint8Array') return x;
  const s = Buffer.from(x.data, 'base64').toString('utf8');
  return s.startsWith('devl') ? unflatten(JSON.parse(s.slice(4))) : s;
};

const dir = join(world, 'events', runId);
const models = new Map();   // memo key -> { appended, contextLength, status }
const keyOf = new Map();    // step id -> memo key
let runFailed, nudges = 0, recoveries = 0;
for (const f of readdirSync(dir).sort()) {
  const e = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const d = e.eventData ?? {};
  if (e.eventType === 'run_failed') runFailed = decode(d.error)?.message ?? 'failed';
  if (e.eventType === 'hook_received' && /^Your last turn ended with no text/.test(decode(d.payload)?.text ?? '')) nudges++;
  if (e.eventType === 'step_created' && /\/(recover|handoff)$/.test(d.stepName ?? '')) recoveries++;
  if (e.eventType === 'step_created' && /\/model$/.test(d.stepName ?? '')) {
    const v = decode(d.input);
    keyOf.set(e.correlationId, v.key);
    models.set(v.key, { appended: v.input.appended.length, contextLength: v.input.contextLength, status: 'running' });
  } else if (keyOf.has(e.correlationId)) {
    const m = models.get(keyOf.get(e.correlationId));
    if (e.eventType === 'step_completed') m.status = 'completed';
    if (e.eventType === 'step_failed') m.status = 'failed';
  }
}
const list = [...models];
const failed = list.filter(([, m]) => m.status === 'failed').map(([k]) => k);
let rebuilt = 0;
list.forEach(([, m], i) => { rebuilt += m.appended + (i < list.length - 1 && m.status === 'completed' ? 1 : 0); });
const [lastKey, last] = list.at(-1) ?? [];
// A last step that failed is rerun, not checked; the check is on a completed one.
const replayOk = !last || last.status !== 'completed' || rebuilt === last.contextLength;
console.log(`${runId}: ${list.length} model steps, ${failed.length} failed${failed.length ? ` (${failed.join(', ')})` : ''}, ${recoveries} recoveries, ${nudges} nudges`);
if (last) console.log(`replay: the transcript rebuilds to ${rebuilt} messages, ${lastKey} recorded ${last.contextLength}: ${replayOk ? 'ok' : 'the next replay fails the run'}`);
if (runFailed) console.log(`run failed: ${runFailed}`);
process.exit(!runFailed && replayOk && failed.length === 0 ? 0 : 1);
