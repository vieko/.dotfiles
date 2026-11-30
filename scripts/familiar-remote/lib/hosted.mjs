// The hosted driver, as this Mac's driver sees it (dotfiles#47). A hosted familiar's agent loop runs on
// Vercel (../familiar-hosted); this file gives the local driver the same three calls it makes on a local
// session (send, inspect, liveEntries), over HTTP, so its watcher, its inbox delivery, the publish
// pipeline and the report run unchanged for both. The Mac is the bridge: when it sleeps, the familiar
// goes on and its events wait; when it wakes, the watcher reads on from its cursor.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { idleKind, settleIdle } from './idle.mjs';

/**
 * Why a private hosted familiar cannot start, or nothing. gh-sts blocks a source address after repeated
 * refusals with no decay, so after one refusal nothing is asked again until the user removes the record.
 * @param {string} repo
 * @param {{ clone?: { repos?: string[] } }} deployment `/api/info`
 * @param {{ at?: string, repo?: string, error?: string } | undefined} refusal the record of an earlier refusal
 * @param {string} [path] where that record is
 */
export function privateBlocksHosted(repo, deployment, refusal, path = 'the record') {
  const repos = deployment?.clone?.repos ?? [];
  if (!repos.some((r) => r.toLowerCase() === String(repo).toLowerCase())) return `${repo} is private, and the deployment clones private repositories of: ${repos.join(', ') || 'none'}; use the local driver`;
  if (refusal) return `gh-sts refused the deployment's clone credential for ${refusal.repo ?? 'a repository'} at ${refusal.at ?? 'an unknown time'} (${String(refusal.error ?? '').slice(0, 200)}). Nothing is asked again until the cause is fixed and ${path} is removed; use the local driver`;
}

/** `hosted.json` in the state directory: `{ base, secret, bypass? }`, written by familiar-hosted/deploy.sh. */
export function hostedConfig(root) {
  const path = join(root, 'hosted.json');
  if (!existsSync(path)) return undefined;
  const c = JSON.parse(readFileSync(path, 'utf8'));
  if (!/^https?:\/\//.test(c.base ?? '') || !c.secret) throw new Error(`${path}: needs base and secret`);
  return c;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ base: string, secret: string, bypass?: string }} config
 * @param {{ fetch?: typeof fetch, ready?: () => Promise<void>, sleep?: (ms: number) => Promise<void>, log?: (m: string) => void, checkMs?: number, now?: () => number }} [io]
 *   `ready` waits until this Mac is awake and online (the wake gate).
 */
export function hostedClient(config, { fetch: fetchFn = globalThis.fetch, ready = async () => {}, sleep = pause, log = () => {}, checkMs = 60_000, now = Date.now } = {}) {
  const headers = { 'x-familiar-secret': config.secret, ...(config.bypass ? { 'x-vercel-protection-bypass': config.bypass } : {}) };

  // After a request that got no answer, every caller waits before the next one (2 s, doubling to 30 s): the
  // driver asks every two seconds, and a deployment that is away must not get a request, or a log line, each time.
  let misses = 0;
  let notBefore = 0;

  /** One request. An answer that is not this app's JSON, or no answer, is a transport error: `e.transport`. */
  async function call(method, path, body, timeoutMs = 60_000) {
    await ready();
    if (now() < notBefore) await sleep(notBefore - now());
    let res, data;
    try {
      res = await fetchFn(`${config.base}${path}`, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      data = await res.json();
    } catch (e) {
      const why = res ? `HTTP ${res.status} without JSON (deployment protection, or not this app)` : String(e?.cause?.code ?? e?.message ?? e);
      notBefore = now() + Math.min(30_000, 2_000 * 2 ** Math.min(misses++, 4));
      throw Object.assign(new Error(`hosted driver ${method} ${path.split('?')[0]}: ${why}`), { transport: true });
    }
    misses = 0;
    notBefore = 0;
    if (res.ok) return data;
    throw Object.assign(new Error(`hosted driver ${method} ${path.split('?')[0]}: ${data?.error ?? res.status}`), { status: res.status, name: data?.name ?? 'Error', transport: res.status >= 502, ...(data?.refused ? { refused: true } : {}) });
  }

  const q = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();
  const sessions = {
    /** @returns {Promise<string>} the submission id */
    async send(sessionId, text, kind = 'prompt') {
      return (await call('POST', '/api/send', { id: sessionId, text, kind })).submissionId;
    },
    /** `SessionState`, as far as the driver reads it. */
    async inspect(sessionId) {
      const s = await call('GET', `/api/state?${q({ id: sessionId })}`);
      return { ...s, placed: new Set(s.placed ?? []), withdrawn: new Set(s.withdrawn ?? []) };
    },
    /**
     * The session's live events with a cursor on each, read in a loop of long polls. It never throws: a
     * request that fails is tried again (a sleeping or offline Mac is the normal case, not a failed familiar).
     * A run that failed with no event to say so is found by a look at its state every `checkMs`.
     */
    async *liveEntries(sessionId, { cursor, signal } = {}) {
      let failures = 0;
      let checked = Date.now();
      while (!signal?.aborted) {
        let page;
        try {
          page = await call('GET', `/api/events?${q({ id: sessionId, cursor })}`, undefined, 45_000);
          failures = 0;
        } catch (e) {
          if (failures++ % 20 === 0) log(`${e.message}; trying again`);
          if (!e.transport) await sleep(5_000);
          continue;
        }
        for (const entry of page.entries ?? []) yield entry;
        cursor = page.cursor ?? cursor;
        if (page.entries?.length) continue;
        if (Date.now() - checked >= checkMs) {
          checked = Date.now();
          const state = await sessions.inspect(sessionId).catch(() => undefined);
          const kind = state && idleKind(state);
          if (kind?.kind === 'failed') { yield { value: { type: 'failed', message: kind.message }, cursor }; return; }
        }
        await sleep(1_000);
      }
    },
  };

  return {
    sessions,
    /** `{ contextHash, agents, deployment, clone? }`; `clone.repos` are the private repositories it can clone. */
    info: () => call('GET', '/api/info'),
    /**
     * For a private repository the deployment mints its clone credential once first; a gh-sts refusal
     * throws with `refused` set.
     * @returns {Promise<{ sessionId: string, contextHash: string }>}
     */
    start: ({ agent, name, repo, prompt, isPrivate }) => call('POST', '/api/start', { agent, name, repo, prompt, ...(isPrivate ? { private: true } : {}) }),
    /** Close the session and delete its VM and Drive. */
    clean: (sessionId) => call('DELETE', `/api/state?${q({ id: sessionId })}`, undefined, 120_000),
  };
}

const HANDLED_KEPT = 50;
const toolOf = (e) => e?.name ?? e?.toolName;
const callIdOf = (e) => e?.toolCallId ?? e?.id ?? e?.callId;

/**
 * A hosted familiar's `report` and `request_publish` only record the call; the work is done here, by the
 * local driver's own tools, when the call shows up in the session's events:
 *
 * - `report` runs at once.
 * - `request_publish` runs when the turn has ended (the model is told to change no file and to end its
 *   turn), so the tree the snapshot takes is the one the model meant. The call is written to the record
 *   first, so a driver restart between the call and the turn's end loses nothing.
 *
 * Each call runs once per call id (the ids are kept in the record). A report can go out twice only if the
 * driver dies between the send and the record; a publish cannot ask the user twice, since a request that
 * was made is taken up by `resumePublish`.
 *
 * A publish result that is not "wait for the user" (refused, an error) goes to the familiar as a message, which
 * starts its next turn. `run` then returns true, and no idle is passed on until that turn shows work: the
 * ended turn's idle comes twice (the agent loop stops, then its drive ends), and the watcher would take either
 * for the end of the work while the next turn starts.
 *
 * @param {AsyncIterable<{ value: any, cursor: string }>} entries the hosted session's live events
 * @param {{
 *   get: () => any, update: (patch: object) => void,
 *   run: (tool: 'report' | 'request_publish', input: object, how?: { resumed: boolean }) => Promise<boolean | void>,
 *   inspect: () => Promise<object>, cursor?: string, log?: (m: string) => void,
 * }} io
 */
export async function* relayHostTools(entries, { get, update, run, inspect, cursor, log = () => {}, idleWait }) {
  const handled = (id) => (get()?.hostedHandled ?? []).includes(id);
  const mark = (id, patch = {}) => update({ hostedHandled: [...(get()?.hostedHandled ?? []).filter((x) => x !== id).slice(-(HANDLED_KEPT - 1)), id], ...patch });
  const publishHeld = async () => {
    const held = get()?.hostedPublish;
    if (!held) return undefined;
    // `started` goes into the record before the run: a run cut by a driver restart may have asked the user already.
    update({ hostedPublish: { ...held, started: true } });
    const woke = await run('request_publish', held.input, { resumed: Boolean(held.started) }).catch((e) => log(`request_publish ${held.id}: ${e?.stack ?? e}`));
    mark(held.id, { hostedPublish: undefined });
    return { woke: woke === true };
  };

  // A publish call the last driver saw but did not run: if its turn's end was read already, no idle follows.
  let waking = false;
  if (get()?.hostedPublish && idleKind(await inspect().catch(() => ({}))).kind === 'turn-end') {
    const ran = await publishHeld();
    waking = Boolean(ran?.woke);
    if (ran && !ran.woke) {
      yield { value: { type: 'turn' }, cursor };
      yield { value: { type: 'idle' }, cursor };
    }
  }

  for await (const entry of entries) {
    const e = entry.value;
    if (waking && e?.type === 'idle') continue;
    if (e?.type === 'tool_start' || e?.type === 'text' || e?.type === 'turn') waking = false;
    if (e?.type === 'tool_start' && (toolOf(e) === 'report' || toolOf(e) === 'request_publish')) {
      const id = callIdOf(e) ?? `${toolOf(e)}:${entry.cursor}`;
      const input = e.args ?? e.input ?? {};
      if (!handled(id)) {
        if (toolOf(e) === 'report') {
          await run('report', input).catch((err) => log(`report ${id}: ${err?.stack ?? err}`));
          mark(id);
        } else update({ hostedPublish: { id, input } });
      }
    }
    // An idle also comes at each drive end mid-turn; the publish waits for the turn's real end.
    if (e?.type === 'idle' && get()?.hostedPublish && (await settleIdle(inspect, idleWait).catch(() => ({ kind: 'turn-end' }))).kind !== 'mid-turn') {
      if ((await publishHeld())?.woke) { waking = true; continue; }
    }
    yield entry;
  }
}

/**
 * A hosted familiar can work through the night, and this Mac's Vercel login lives about eight hours. With the
 * login gone the driver cannot read the VM, so the publish is not tried: the familiar gets this text and reports
 * it. Its changes stay in the VM.
 * @param {{ left: number }} login  from vercelLogin()
 * @returns {string | undefined}  the result for the familiar, or nothing when the login covers a snapshot
 */
export function loginBlocksPublish(login, needMinutes = 5) {
  if (login.left >= needMinutes) return undefined;
  return 'error: this Mac\'s Vercel login has expired, so the driver cannot read your VM. Nothing was pushed, and your changes are still in the VM. Do not call request_publish again now. Call report and say this: the user runs `vercel logout && vercel login` on the Mac, then sends you a message to publish again.';
}
