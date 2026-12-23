#!/usr/bin/env node
// The remote-familiar driver: one long-lived process on this Mac (a launchd
// agent, `remote-familiar driver install`) that drives every remote familiar.
// Each familiar is a durable-harness Pi session on world-local with its own
// Vercel Sandbox VM and Drive; the agent loop and the model calls run here,
// the commands in the VM. One driver only: a session with no process driving
// it stays "model running" until something drives it again.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { familiarStore, paths, registerSession, addressOf, requestQueue, readJson, writeJson, NAME } from './lib/state.mjs';
import { resolveModel, parseVcpus, agentName, LEGACY_AGENT, DEFAULT_VCPUS } from './lib/model.mjs';
import { reportTool, requestPublishTool, rerequestPublish, resumePublish, REPO_DIR } from './lib/tools.mjs';
import { githubClient, REPO, branchAllowed } from './lib/publish.mjs';
import { basicAuth, policyFor } from './lib/network.mjs';
import { stsMinter, usesSts } from './lib/ghsts.mjs';
import { imageStatus, REGION } from './lib/image.mjs';
import { instructions, firstPrompt } from './lib/prompt.mjs';
import { claim, consume, formatDelivery, routeFor, senderOf, wasSubmitted, watchInbox } from './lib/inbox.mjs';
import { abortableSleep, gatedHandler, gatedStream, probeOnline, wakeGate } from './lib/gate.mjs';
import { settleIdle } from './lib/idle.mjs';
import { saveFailedWork, salvageNote } from './lib/salvage.mjs';
import { hostedClient, hostedConfig, loginBlocksPublish, privateBlocksHosted, relayHostTools } from './lib/hosted.mjs';
import { vercelLogin } from './lib/auth.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// OIDC for the Sandbox SDK resolves the project from the cwd's .vercel link (vieko-constructs).
process.chdir(here);

const approvalsLib = join(here, '..', '..', 'pi', '.pi', 'agent', 'extensions', 'destructive-guard', 'approvals.mjs');
const approvals = await import(approvalsLib);
const { createWorld } = await import('@workflow/world-local');
const { QUEUE_PREFIX, sandbox, queueHandler } = await import('durable-harness');
const { pi, createCodingTools } = await import('durable-harness/pi');
const { sandboxName } = await import('durable-harness/sandbox');
const { Sandbox } = await import('@vercel/sandbox');
const { getVercelOidcToken } = await import('@vercel/oidc');
const { createModels } = await import('@earendil-works/pi-ai');
const { vercelAIGatewayProvider } = await import('@earendil-works/pi-ai/providers/vercel-ai-gateway');

const P = paths();
mkdirSync(P.world, { recursive: true, mode: 0o700 });
// One driver only: two on one world both drive every session (each logs, each delivers steers).
{
  const d = readJson(P.driver);
  const other = d?.pid;
  let alive = false;
  // A live pid that stopped heartbeating (a crash, then a reused pid) is not a driver: launchd must be able to start.
  if (other && other !== process.pid && Date.now() - (d.lastSeen ?? 0) < 90_000) try { process.kill(other, 0); alive = true; } catch {}
  if (alive) { console.error(`another driver runs (pid ${other}); not starting a second one`); process.exit(4); }
}
const LOGS = join(homedir(), 'scratch', 'logs');
mkdirSync(LOGS, { recursive: true });
const store = familiarStore(P.root);
const queue = requestQueue(P.root);
const log = (...a) => console.error(new Date().toISOString(), ...a);
const familiarLog = (name, line) => { try { appendFileSync(join(LOGS, `rfam-${name}.log`), `${line}\n`); } catch {} };
const logDir = (name) => join(LOGS, `rfam-${name}`);

// ---- credentials, resolved here and never sent to the VM ----
let gatewayKey = process.env.AI_GATEWAY_API_KEY;
function getGatewayKey() {
  if (!gatewayKey) gatewayKey = execFileSync('pi', ['auth', 'print-api-key', '--provider', 'vercel-ai-gateway'], { encoding: 'utf8', timeout: 30_000 }).trim();
  return gatewayKey;
}
let ghToken;
function getGhToken() {
  ghToken ??= execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 30_000 }).trim();
  return ghToken;
}
// The Basic header and its base64 too: a private repo's network rule carries the token in that form.
// Private vercel/* repos clone with a gh-sts read token for that repo; other private repos with the gh login.
const sts = stsMinter({ getOidc: () => getVercelOidcToken(), policy: process.env.REMOTE_FAMILIAR_GH_STS_POLICY || undefined });
const cloneToken = (repo) => { log(`clone rule for ${repo}: ${usesSts(repo) ? 'gh-sts read token' : 'gh login'}`); return usesSts(repo) ? sts.token(repo) : getGhToken(); };
// The Basic header and its base64 too: a private repo's network rule carries the token in that form.
const secrets = () => [gatewayKey, ghToken, ...sts.secrets()].filter(Boolean).flatMap((t) => [t, basicAuth(t), basicAuth(t).slice(6)]);

// ---- models ----
const models = createModels();
models.setProvider(vercelAIGatewayProvider());
const pinned = (id) => models.getModel('vercel-ai-gateway', id);
// The default for a familiar started without -m; each familiar records its own model.
const MODEL_SPEC = process.env.REMOTE_FAMILIAR_MODEL || 'fable';
const REVIEW_SPEC = process.env.REMOTE_FAMILIAR_REVIEW_MODEL || 'haiku';
const main = resolveModel(MODEL_SPEC, { pinned });
const reviewer = resolveModel(REVIEW_SPEC, { pinned });

async function ask(prompt) {
  const msg = await models.completeSimple(reviewer.model, { messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] }, { apiKey: getGatewayKey(), reasoning: reviewer.thinkingLevel === 'off' ? undefined : reviewer.thinkingLevel });
  if (msg.stopReason === 'error') throw new Error(msg.errorMessage ?? 'review model error');
  return msg.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
}

// ---- the VM, as the host tools see it ----
async function vmFor(runId) {
  const sb = await Sandbox.get({ name: sandboxName(runId) });
  // The harness runs the model's commands as `agent`; staging as that user keeps .git writable for it.
  const run = async (script) => {
    const r = await sb.runCommand({ cmd: 'sudo', args: ['-u', 'agent', '-H', '--', 'bash', '-c', script] });
    const out = String(await r.output('stdout'));
    if (r.exitCode !== 0) return { code: r.exitCode, out: `${out}\n${String(await r.output('stderr'))}` };
    return { code: 0, out };
  };
  return {
    run,
    readFile: async (path) => {
      const r = await run(`base64 -w0 '${path.replaceAll("'", "'\\''")}'`);
      if (r.code !== 0) throw new Error(`read ${path}: ${r.out.slice(-300)}`);
      return Buffer.from(r.out.trim(), 'base64');
    },
  };
}

function piPost(to, from, body) {
  return new Promise((resolve, reject) => {
    const bin = join(homedir(), '.pi', 'agent', 'post', 'bin', 'pi-post');
    const child = spawn(bin, ['send', '--to', to, '--from', from], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pi-post exit ${code}: ${err.trim()}`))));
    child.stdin.end(body);
  });
}
function alert(id) {
  // Drills only: no dialog, so a request can run to its expiry with nobody asked.
  if (process.env.REMOTE_FAMILIAR_DRILL_NO_ALERT === '1') return;
  try { spawn(join(homedir(), '.scripts', 'approvals'), ['prompt', id], { detached: true, stdio: 'ignore' }).unref(); } catch {}
}

// ---- the agent ----
const ACTIVE_STATUSES = new Set(['starting', 'running', 'waiting-approval']);
const bySession = new Map(store.list().filter((f) => f.sessionId).map((f) => [f.sessionId, f.name]));
const familiarOf = (runId) => { const name = bySession.get(runId); return name ? store.get(name) : undefined; };
const deps = {
  familiarOf, vmFor, approvals, ask, github: githubClient({ token: getGhToken() }),
  send: piPost, update: (name, patch) => store.update(name, patch), alert, logDir, secrets,
  // Drills only: a short life for an approval request, so its expiry can be seen (default: the inbox's DEFAULT_WAIT_MS).
  waitMs: Number(process.env.REMOTE_FAMILIAR_DRILL_APPROVAL_MS) || undefined,
  notify: (name, text) => notify(name, text),
};

// The familiar image (lib/image.mjs) when it fits this durable-harness; else durable-harness's plain base.
const DH_VERSION = JSON.parse(readFileSync(join(here, 'node_modules', 'durable-harness', 'package.json'), 'utf8')).version;
const image = imageStatus(readJson(P.image), { dhVersion: DH_VERSION });
log(image.ok ? `image ${image.snapshot} (C toolchain)` : `image: the plain base (${image.reason}); run \`remote-familiar image build\``);
const boxFor = (vcpus) => sandbox({
  vcpus,
  region: REGION,
  ...(image.ok ? { image: { snapshot: image.snapshot } } : {}),
  // Billed by the bytes used; vercel/gtm's node_modules alone is 6 GB. An existing Drive keeps its size.
  driveSize: 32 * 1024 ** 3,
  idleMs: 10 * 60_000,
  commandTimeoutMs: 20 * 60_000,
  // Called on every attach: a private repo's familiar gets git read access to that repo only (lib/network.mjs).
  network: ({ sessionId }) => policyFor(familiarOf(sessionId), cloneToken),
  budget: { sessionUsd: Number(process.env.REMOTE_FAMILIAR_SESSION_USD || 25), vmSeconds: Number(process.env.REMOTE_FAMILIAR_VM_SECONDS || 3 * 3600) },
});
const world = createWorld({ dataDir: P.world, recoverActiveRuns: true });

// No drive and no model call while this Mac has just woken or is offline (lib/gate.mjs).
const gate = wakeGate({ probe: probeOnline(), log }).start();
const stream = gatedStream(models.streamSimple.bind(models), gate);
// A model step that fails stays in the log, and durable-harness 0.0.2 then rebuilds the transcript one
// message too long on every later replay: the session fails at its next drive ("model:N replayed with a
// different context"). So a model call gets more attempts than the default 3, each behind the gate.
const MODEL_ATTEMPTS = 8;
// Drills only: a short drive, so a drill crosses several drive ends (default ten minutes), and durable-harness's own log.
const drillInvocationMs = Number(process.env.REMOTE_FAMILIAR_DRILL_INVOCATION_MS) || undefined;
const harnessLog = process.env.REMOTE_FAMILIAR_HARNESS_LOG === '1' ? (message, fields) => log(`[durable-harness] ${message}${fields ? ` ${JSON.stringify(fields)}` : ''}`) : undefined;

// One durable-harness agent per model and VM size, made on first use. durable-harness routes each queue
// message to the agent whose name its run records, so every name a live session carries needs its agent
// in this process: the ones for existing familiars are made below, before the World starts.
const agents = new Map();
function agentFor({ name, spec, vcpus }) {
  let a = agents.get(name);
  if (a) return a;
  const m = resolveModel(spec, { pinned });
  a = pi({
    world,
    name,
    model: m.model,
    streamFn: stream,
    modelAttempts: MODEL_ATTEMPTS,
    ...(drillInvocationMs ? { maxInvocationMs: drillInvocationMs } : {}),
    ...(harnessLog ? { log: harnessLog } : {}),
    thinkingLevel: m.thinkingLevel,
    getApiKey: () => getGatewayKey(),
    instructions: instructions(),
    tools: [...createCodingTools(boxFor(vcpus)), reportTool(deps), requestPublishTool(deps)],
  });
  agents.set(name, a);
  log(`agent ${name}: ${m.spec}, ${vcpus} vCPU`);
  return a;
}
/** A familiar's agent: its recorded one, or the first agent for familiars started before per-familiar models. */
const agentOf = (rec) => (rec.host === 'hosted' ? hostedSessions(rec) : agentFor({ name: rec.agent ?? LEGACY_AGENT, spec: rec.model ?? main.spec, vcpus: rec.vcpus ?? DEFAULT_VCPUS }).sessions);

// ---- hosted familiars (lib/hosted.mjs): the agent loop runs on Vercel, this driver is its bridge ----
let hosted;
try {
  const conf = hostedConfig(P.root);
  if (conf) hosted = hostedClient(conf, { ready: () => gate.ready(), log });
  if (conf) log(`hosted driver: ${conf.base}`);
} catch (e) { log(`hosted driver: ${e.message}`); }
// A gh-sts refusal of the deployment's clone credential, kept until the user removes the file.
const HOSTED_REFUSAL = join(P.root, 'hosted-sts-refused.json');
const hostedRefusal = () => { try { return JSON.parse(readFileSync(HOSTED_REFUSAL, 'utf8')); } catch { return undefined; } };
// The deployment's fingerprint, read again every few minutes: a hosted familiar made by an older deployment
// must not be woken (the same rule as CONTEXT_HASH for a local one).
let hostedContext;
async function hostedHash() {
  if (!hosted) throw new Error('this driver has no hosted.json');
  if (!hostedContext || Date.now() - hostedContext.at > 5 * 60_000) hostedContext = { hash: (await hosted.info()).contextHash, at: Date.now() };
  return hostedContext.hash;
}
// A hosted familiar's report and request_publish calls are done here, by these tools (relayHostTools).
const hostTools = { report: reportTool(deps), request_publish: requestPublishTool(deps) };
function hostedSessions(rec) {
  if (!hosted) throw new Error(`${rec.name} runs on the hosted driver, and this driver has no hosted.json`);
  const name = rec.name;
  const run = async (tool, input, { resumed } = {}) => {
    const now = store.get(name);
    // A request made before a driver restart is taken up by resumePublish; asking again would ask the user twice.
    if (tool === 'request_publish' && resumed && now?.lastPublish?.status === 'pending') return;
    let result;
    if (tool === 'request_publish' && now?.lastPublish?.status === 'pending') result = 'error: an earlier request_publish still waits for the user\'s approval; this call was not sent.';
    else if (tool === 'request_publish' && (result = loginBlocksPublish(await vercelLogin()))) log(`${name}: no publish, the Vercel login has expired`);
    else try { result = String(await hostTools[tool].execute(input, { ctx: { runId: rec.sessionId } })); } catch (e) { result = `error: the driver failed (${e.message})`; }
    familiarLog(name, `[driver] hosted ${tool}: ${result.slice(0, 300)}`);
    // Locally the model reads these as the tool's result; hosted, the call returned at once, so they go as a message.
    if (tool === 'report' && result.startsWith('error:')) await notify(name, `Your report was not sent. ${result}`);
    // A publish runs when its turn has ended, so its result starts the next turn (relayHostTools drops the old idle).
    if (tool === 'request_publish' && !result.startsWith('sent for the user')) return await notify(name, `Result of your request_publish: ${result}`, { newTurn: true });
  };
  return {
    send: (sessionId, text, kind) => hosted.sessions.send(sessionId, text, kind),
    inspect: (sessionId) => hosted.sessions.inspect(sessionId),
    liveEntries: (sessionId, opts) => relayHostTools(hosted.sessions.liveEntries(sessionId, opts), {
      get: () => store.get(name), update: (patch) => store.update(name, patch), run, cursor: opts?.cursor, log,
      inspect: () => hosted.sessions.inspect(sessionId),
    }),
  };
}
// The first agent always: the World still holds its runs' queue messages, and with no agent to take them
// durable-harness redelivers them every 5 s for good.
agentFor({ name: LEGACY_AGENT, spec: main.spec, vcpus: DEFAULT_VCPUS });
// A session replays its model calls against the instructions and tools of this process. A change to either
// (a tool description, the prompt, durable-harness) fails each live session on its next replay ("model:N
// replayed with a different context"), as gtmeng-5140 and gtmeng-3811 did. So a familiar records the
// fingerprint it was made with, and the driver refuses to start while a live one has another.
const toolDefs = [...createCodingTools(boxFor(DEFAULT_VCPUS)), reportTool(deps), requestPublishTool(deps)]
  .map((t) => ({ name: t.name, description: t.description, schema: t.inputSchema ?? t.parameters ?? null }));
const CONTEXT_HASH = createHash('sha256').update(JSON.stringify({ dh: DH_VERSION, instructions: instructions(), tools: toolDefs })).digest('hex').slice(0, 16);
// Local familiars only: a hosted one replays on its deployment, whatever this driver's text is.
const stale = store.list().filter((r) => ACTIVE_STATUSES.has(r.status) && r.sessionId && !r.cleaned && r.host !== 'hosted' && r.contextHash !== CONTEXT_HASH);
if (stale.length && process.env.REMOTE_FAMILIAR_FORCE !== '1') {
  log(`refusing to start: ${stale.map((r) => r.name).join(', ')} run with other instructions or tools (context ${stale.map((r) => r.contextHash ?? 'unrecorded').join(', ')}, this driver ${CONTEXT_HASH}). Let them finish and restart, or run the driver they were made with; REMOTE_FAMILIAR_FORCE=1 fails them.`);
  process.exit(5);
}
// Cleaned ones too: a deleted VM does not end the run, and its queue messages still need their agent.
for (const rec of store.list()) if (rec.sessionId && rec.host !== 'hosted') {
  try { agentOf(rec); } catch (e) { log(`agent for ${rec.name}: ${e.message}`); }
}
world.registerHandler(QUEUE_PREFIX, gatedHandler(queueHandler(world), gate));
await world.start?.();
log(`driver ${process.pid} up: default model ${main.spec}, ${DEFAULT_VCPUS} vCPU, review ${reviewer.spec}, world ${P.world}`);

// ---- per-familiar watch: log, status, fallback report ----
const ACTIVE = ACTIVE_STATUSES;
const watching = new Set();
// Watches whose turn is settled but whose entries stream is still closing: a message delivered then starts
// a turn this watch will not read, so watch() marks it (true) and the watch starts the next one when closed.
const closing = new Map();

function heartbeat(rec, live = true) {
  if (!rec?.address || !rec.sessionId) return;
  registerSession({ address: rec.address, sessionId: rec.sessionId, name: `rfam-${rec.name}`, cwd: `github.com/${rec.repo}`, parent: rec.summoner, startedAt: rec.startedAt, live });
}

// Per-familiar serial work: message delivery and the done mark never interleave.
const chains = new Map();
function serial(name, fn) {
  const p = (chains.get(name) ?? Promise.resolve()).then(fn).catch((e) => log(`${name}: ${e?.transport ? e.message : e?.stack ?? e}`));
  chains.set(name, p);
  return p;
}

/** Unplaced messages in the session log: a steer or prompt that came in as the turn ended, so another turn follows. */
async function pendingSubmissions(sessionId) {
  const st = await agentOf(familiarOf(sessionId) ?? {}).inspect(sessionId);
  return st.submissions.filter((x) => ['prompt', 'steer', 'followUp'].includes(x.kind) && !st.placed.has(x.id) && !st.withdrawn.has(x.id)).length;
}

const NUDGE = 'Your last turn ended with no text and no report. Continue the task from where you are. When it is done, or if you are stuck, call report.';

/** Returns false when a message still waits in the session: it starts a new turn, so the familiar is not done. */
async function finish(name, lastText, idleAt, empty = false) {
  let rec = store.get(name);
  if (!rec) return true;
  try {
    if (await pendingSubmissions(rec.sessionId)) return false;
  } catch (e) {
    // Without the log, fall back to time: a message delivered after the idle is likely unanswered.
    log(`inspect ${name}: ${e.message}`);
    if ((rec.messages ?? []).some((m) => m.at > idleAt)) return false;
  }
  // A publish waiting for approval: the familiar ended its turn as told; the result wakes it (notify).
  if (rec.lastPublish?.status === 'pending') {
    rec = store.update(name, { status: 'waiting-approval' });
    familiarLog(name, `[driver] waiting for approval ${rec.lastPublish.approval}`);
    return true;
  }
  // A turn that ends with no text and no report is a model stall, not an answer (seen on fable): wake it once.
  if (!rec.reported && empty && !rec.nudged) {
    await agentOf(rec).send(rec.sessionId, NUDGE, 'prompt');
    store.update(name, { nudged: true });
    familiarLog(name, `[driver] empty idle without report; nudged once`);
    return false;
  }
  if (!rec.reported && rec.summoner) {
    const body = `Remote familiar ${name} (${rec.repo}) went idle without calling report. Its last message:\n\n${(lastText || '(no text)').slice(-4000)}`;
    try { await piPost(rec.summoner, `rfam:${name}`, body); } catch (e) { log(`fallback report for ${name} failed: ${e.message}`); }
  }
  rec = store.update(name, { status: 'done', endedAt: Date.now() });
  heartbeat(rec, false);
  familiarLog(name, `[driver] done`);
  return true;
}

/** The session's run failed in durable-harness: no turn follows and messages to it fail. Save its work and say why, once. */
async function runFailed(name, message) {
  const rec = store.get(name);
  if (!rec || rec.runFailed) return;
  store.update(name, { status: 'failed', runFailed: message, error: message, endedAt: Date.now() });
  heartbeat(store.get(name), false);
  familiarLog(name, `[driver] run failed: ${message}`);
  log(`${name}: run failed: ${message}`);
  // The VM outlives the session: keep its diff here. Bounded, so the message below is never held for long.
  await Promise.race([gate.ready(), abortableSleep(60_000)]);
  const saved = await saveFailedWork({ vm: () => vmFor(rec.sessionId), repoDir: REPO_DIR, dir: logDir(name) });
  store.update(name, { failedWork: saved });
  familiarLog(name, `[driver] ${saved.path ? `work saved: ${saved.path}` : saved.empty ? 'no changed file to save' : `work not saved: ${saved.error}`}`);
  if (rec.summoner) {
    const body = `Remote familiar ${name} (${rec.repo}): its session failed, so it stopped and cannot take more messages.\n\nReason: ${message}\n\n${salvageNote(saved, { name, repo: rec.repo })}\n\nNothing more is published. Its VM is kept until \`cli.mjs clean ${name}\`; start a new familiar to continue the work.`;
    try { await piPost(rec.summoner, `rfam:${name}`, body); } catch (e) { log(`failure report for ${name} failed: ${e.message}`); }
  }
}

async function watch(name) {
  if (watching.has(name)) { if (closing.has(name)) closing.set(name, true); return; }
  watching.add(name);
  let again = false;
  try {
    const rec = store.get(name);
    let text = '';
    let worked = false;
    const opts = rec.cursor ? { cursor: rec.cursor } : { startIndex: 0 };
    let n = 0;
    for await (const { value, cursor } of agentOf(rec).liveEntries(rec.sessionId, opts)) {
      const e = /** @type {any} */ (value);
      if (e.type === 'text') text += e.delta ?? e.text ?? '';
      if (e.type === 'tool_start') {
        worked = true;
        const tool = e.name ?? e.toolName;
        familiarLog(name, `[tool] ${tool} ${JSON.stringify(e.args ?? e.input ?? {}).slice(0, 300)}`);
        if (tool === 'request_publish') store.update(name, { status: 'waiting-approval' });
        if (text.trim()) { familiarLog(name, text.trim()); text = ''; }
      }
      if (e.type === 'tool_end' && (e.name ?? e.toolName) === 'request_publish') store.update(name, { status: 'running' });
      if (e.type === 'error') familiarLog(name, `[error] ${JSON.stringify(e).slice(0, 500)}`);
      if (e.type === 'failed') {
        if (text.trim()) familiarLog(name, text.trim());
        await serial(name, () => runFailed(name, String(e.message ?? 'the run failed')));
        break;
      }
      if (e.type === 'turn') worked = true;
      if (++n % 20 === 0) store.update(name, { cursor });
      if (e.type === 'idle' && worked && !store.get(name)?.runFailed) {
        // An idle also comes each time a drive ends mid-turn; only the session's state tells (lib/idle.mjs).
        const idle = await settleIdle(() => agentOf(rec).inspect(rec.sessionId)).catch((err) => { log(`inspect ${name}: ${err.message}`); return { kind: 'turn-end' }; });
        if (idle.kind === 'mid-turn') continue;
        if (idle.kind === 'failed') {
          if (text.trim()) familiarLog(name, text.trim());
          await serial(name, () => runFailed(name, idle.message));
          break;
        }
        if (text.trim()) familiarLog(name, text.trim());
        store.update(name, { cursor });
        const idleAt = Date.now();
        const last = text || rec.lastText;
        // Drill: treat the first idle as empty, the stall the nudge answers (PHYREXIA.md).
        const empty = !text.trim() || (process.env.REMOTE_FAMILIAR_DRILL_EMPTY_IDLE === '1' && !store.get(name)?.nudged);
        again = !(await serial(name, () => finish(name, last, idleAt, empty).finally(() => closing.set(name, false))));
        break;
      }
      if (e.type === 'text' && text.length > 8000) { store.update(name, { lastText: text.slice(-4000) }); }
    }
  } catch (e) {
    log(`watch ${name}: ${e?.stack ?? e}`);
    store.update(name, { status: 'failed', error: String(e?.message ?? e) });
    heartbeat(store.get(name), false);
  } finally {
    watching.delete(name);
    again ||= closing.get(name) === true;
    closing.delete(name);
  }
  if (again) watch(name);
}

// ---- steering: the familiar's pi-post inbox ----
async function deliverNow(name) {
  for (const { message, path } of claim(store.get(name)?.address ?? '')) {
    const rec = store.get(name);
    const sender = message.from?.name ?? 'unknown';
    const route = routeFor(rec);
    const outdated = route !== 'drop' && rec.contextHash !== (rec.host === 'hosted' ? await hostedHash() : CONTEXT_HASH);
    if (route === 'drop' || outdated) {
      consume(path);
      const back = message.replyTo ?? (message.from?.kind === 'session' ? message.from.address : undefined);
      const why = outdated ? 'was made by an older driver (other instructions or tools), and waking it would fail its session' : rec.runFailed ? `has no session any more (its run failed: ${rec.runFailed.slice(0, 200)})` : 'has no session any more (its sandbox was cleaned)';
      if (back) piPost(back, `rfam:${name}`, `Remote familiar ${name} ${why}, so your message was not delivered. Start a new familiar for more work.`).catch(() => {});
      familiarLog(name, `[driver] dropped a message from ${sender}: no session`);
      continue;
    }
    const kind = route === 'steer' ? 'steer' : 'prompt';
    if ((rec.messages ?? []).some((m) => m.id === message.id)) { consume(path); continue; }
    // Exactly once across a driver crash: the intent is written before the send, so a message still marked
    // as in delivery is looked up in the session's inbox before it is sent again. (A caller identity would
    // dedupe it in durable-harness, but Pi sessions run ahead, which identities do not allow.)
    const text = formatDelivery(message, { parent: rec.summoner });
    const sent = rec.delivering?.id === message.id && wasSubmitted((await agentOf(rec).inspect(rec.sessionId)).submissions, text);
    if (sent) familiarLog(name, `[driver] ${message.id} was already in the session; not sent again`);
    else {
      store.update(name, { delivering: { id: message.id, at: Date.now() } });
      try {
        await agentOf(rec).send(rec.sessionId, text, kind);
      } catch (e) {
        // The session's run ended (a failed run has no hook): retrying would loop forever. Drop it and say so.
        if (e?.name !== 'HookNotFoundError') throw e;
        await runFailed(name, 'its session no longer takes messages (the run ended)');
        store.update(name, { delivering: undefined });
        consume(path);
        const back = message.replyTo ?? (message.from?.kind === 'session' ? message.from.address : undefined);
        if (back) piPost(back, `rfam:${name}`, `Remote familiar ${name}'s session failed, so your message was not delivered. Start a new familiar for more work.`).catch(() => {});
        continue;
      }
      // Drill: die between the send and its record, the crash this guards (PHYREXIA.md).
      if (process.env.REMOTE_FAMILIAR_DRILL_CRASH_AFTER_SEND === '1') { log(`drill: crash after sending ${message.id}`); process.exit(9); }
    }
    // Only the summoner's and the user's messages widen the scope the publish review reads (lib/tools.mjs).
    const who = senderOf(message, { parent: rec.summoner });
    const messages = [...(rec.messages ?? []).filter((m) => m.id !== message.id), { id: message.id, from: sender, summoner: who === 'summoner', ...(who === 'user' ? { user: true } : {}), kind, at: Date.now(), body: message.body.slice(0, 4000) }];
    store.update(name, route === 'wake' ? { messages, delivering: undefined, status: 'running', reported: false, nudged: false } : { messages, delivering: undefined });
    consume(path);
    familiarLog(name, `[driver] ${kind === 'steer' ? 'steer' : 'new turn'} from ${sender}: ${message.body.slice(0, 300)}`);
    heartbeat(store.get(name));
    watch(name);
  }
}
// One at a time per familiar, and no second one queued behind it: a delivery that waits (a hosted familiar
// while this Mac is offline) would else collect one more behind it on every tick.
const delivering = new Set();
const deliver = (name) => {
  if (delivering.has(name)) return chains.get(name);
  delivering.add(name);
  return serial(name, () => deliverNow(name)).finally(() => delivering.delete(name));
};

/** The driver's own word to a familiar (a publish result): into the running turn, or a new turn. */
function notify(name, text, { newTurn = false } = {}) {
  return serial(name, async () => {
    const rec = store.get(name);
    const route = routeFor(rec);
    if (route === 'drop') { familiarLog(name, `[driver] no session for: ${text.slice(0, 200)}`); return false; }
    const kind = route === 'steer' && rec.status !== 'waiting-approval' && !newTurn ? 'steer' : 'prompt';
    await agentOf(rec).send(rec.sessionId, text, kind);
    if (kind === 'prompt') store.update(name, { status: 'running', reported: false, nudged: false });
    familiarLog(name, `[driver] ${kind}: ${text.slice(0, 300)}`);
    heartbeat(store.get(name));
    watch(name);
    return true;
  });
}
const inboxes = new Map();
function watchInboxes() {
  for (const rec of store.list()) {
    if (!rec.address || inboxes.has(rec.name)) continue;
    try { inboxes.set(rec.name, watchInbox(rec.address, () => deliver(rec.name))); } catch (e) { log(`inbox ${rec.name}: ${e.message}`); }
  }
}

async function fetchAgentsMd(repo) {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/contents/AGENTS.md`, { headers: { Authorization: `Bearer ${getGhToken()}`, Accept: 'application/vnd.github.raw' } });
    return res.ok ? (await res.text()).slice(0, 40_000) : undefined;
  } catch { return undefined; }
}

async function startFamiliar(req) {
  const name = req.name;
  if (!NAME.test(name) || !REPO.test(req.repo ?? '') || !String(req.brief ?? '').trim() || (req.branch !== undefined && !branchAllowed(req.branch))) { log(`refused request ${name}: bad name, repo, brief or branch`); return; }
  if (store.get(name)) { log(`refused request ${name}: a familiar with that name exists`); return; }
  let model, vcpus;
  try {
    model = resolveModel(req.model ?? MODEL_SPEC, { pinned });
    vcpus = parseVcpus(req.vcpus) ?? DEFAULT_VCPUS;
  } catch (e) {
    store.put({ name, repo: req.repo, status: 'failed', error: String(e?.message ?? e), startedAt: Date.now() });
    return;
  }
  const agentId = agentName(model.spec, vcpus);
  // Without an OIDC token every VM call fails as "not run"; refuse the familiar instead of starting it blind.
  try { await getVercelOidcToken(); } catch (e) {
    store.put({ name, repo: req.repo, status: 'failed', error: `no Vercel OIDC token on the driver: ${String(e?.message ?? e).slice(0, 300)}`, startedAt: Date.now() });
    log(`refused ${name}: no Vercel OIDC token`);
    return;
  }
  // The repo as GitHub names it, and whether it is private: the network rule for a private clone matches the exact path.
  let repo, isPrivate;
  try {
    const r = await deps.github.repo(req.repo);
    repo = REPO.test(r.full_name ?? '') ? r.full_name : req.repo;
    isPrivate = Boolean(r.private);
  } catch (e) {
    store.put({ name, repo: req.repo, status: 'failed', error: `cannot read ${req.repo} with the driver's GitHub login: ${String(e?.message ?? e).slice(0, 300)}`, startedAt: Date.now() });
    log(`refused ${name}: no access to ${req.repo}`);
    return;
  }
  const isHosted = req.host === 'hosted';
  // Mint the clone token now: a gh-sts refusal fails the start here, not the first command in the VM.
  // (A hosted familiar's token is the deployment's; it mints one when it starts the session.)
  if (isPrivate && usesSts(repo) && !isHosted) {
    try { await sts.token(repo); } catch (e) {
      store.put({ name, repo, status: 'failed', error: String(e?.message ?? e).slice(0, 400), startedAt: Date.now() });
      log(`refused ${name}: ${e.message}`);
      return;
    }
  }
  const cloneWith = isPrivate ? (isHosted ? 'gh-sts-hosted' : usesSts(repo) ? 'gh-sts' : 'gh-login') : undefined;
  // A hosted familiar: its agent must exist in the deployment (they are made at deploy time), and a
  // private repository must be one the deployment can clone, with no gh-sts refusal on record.
  let deployment;
  if (isHosted) {
    try {
      if (!hosted) throw new Error('this driver has no hosted.json (see scripts/familiar-hosted/README.md)');
      deployment = await hosted.info();
      hostedContext = { hash: deployment.contextHash, at: Date.now() };
      const blocked = isPrivate && privateBlocksHosted(repo, deployment, hostedRefusal(), HOSTED_REFUSAL);
      if (blocked) throw new Error(blocked);
      if (!deployment.agents?.includes(agentId)) throw new Error(`the deployment has no agent for ${model.spec} with ${vcpus} vCPU; it has: ${(deployment.agents ?? []).join(', ')}`);
    } catch (e) {
      store.put({ name, repo, status: 'failed', error: `hosted: ${String(e?.message ?? e).slice(0, 400)}`, startedAt: Date.now() });
      log(`refused ${name}: ${e.message}`);
      return;
    }
  }
  store.put({ name, repo, private: isPrivate, ...(cloneWith ? { cloneWith } : {}), ...(req.branch ? { branch: req.branch } : {}), ...(typeof req.project === 'string' && /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/.test(req.project) ? { project: req.project } : {}), brief: req.brief, summoner: req.summoner, model: model.spec, vcpus, agent: agentId, contextHash: isHosted ? deployment.contextHash : CONTEXT_HASH, ...(isHosted ? { host: 'hosted' } : {}), status: 'starting', startedAt: Date.now() });
  try {
    const agentsMd = await fetchAgentsMd(repo);
    const prompt = firstPrompt({ name, repo, isPrivate, branch: req.branch, brief: req.brief, agentsMd, repoDir: REPO_DIR });
    // Hosted: the deployment starts the session and takes the first message in one call.
    const sessions = isHosted ? undefined : agentFor({ name: agentId, spec: model.spec, vcpus }).sessions;
    const { sessionId } = isHosted
      ? await hosted.start({ agent: agentId, name, repo, prompt, isPrivate }).catch((e) => {
        // One refusal is the last question: the record stops every later private hosted start (lib/hosted.mjs).
        if (e?.refused) { writeFileSync(HOSTED_REFUSAL, `${JSON.stringify({ at: new Date().toISOString(), repo, error: String(e.message).slice(0, 400) })}\n`); log(`gh-sts refused the deployment for ${repo}; recorded in ${HOSTED_REFUSAL}`); }
        throw e;
      })
      : await sessions.start({ config: { familiar: name, repo } });
    const address = addressOf(sessionId);
    bySession.set(sessionId, name);
    const rec = store.update(name, { sessionId, address, sandbox: sandboxName(sessionId), status: 'running' });
    heartbeat(rec);
    familiarLog(name, `[driver] session ${sessionId} address ${address} model ${model.spec} ${vcpus} vCPU${isHosted ? ' (hosted)' : ''}`);
    if (!isHosted) await sessions.send(sessionId, prompt);
    watch(name);
    log(`started ${name} (${repo}${isPrivate ? ', private' : ''}${isHosted ? ', hosted' : ''}) as ${sessionId}`);
  } catch (e) {
    log(`start ${name}: ${e?.stack ?? e}`);
    store.update(name, { status: 'failed', error: String(e?.message ?? e) });
  }
}

// `remote-familiar republish`: ask the user again for an expired publish; the result goes to the summoner.
async function republish(name) {
  const rec = store.get(name);
  if (!rec) { log(`refused republish ${name}: no such familiar`); return; }
  try {
    const out = await rerequestPublish(deps, rec);
    familiarLog(name, `[driver] republish: ${out.slice(0, 300)}`);
    log(`republish ${name}: ${out.slice(0, 200)}`);
  } catch (e) { log(`republish ${name}: ${e?.stack ?? e}`); }
}

// Recover: re-watch familiars that were active when the driver stopped.
for (const rec of store.list()) if (ACTIVE.has(rec.status) && rec.sessionId) watch(rec.name);
// Publishes that waited for approval when the driver stopped.
for (const rec of store.list()) if (rec.lastPublish?.status === 'pending' && rec.sessionId && !rec.cleaned) {
  resumePublish(deps, rec).then(() => log(`resumed the publish of ${rec.name}`), (e) => log(`resume publish ${rec.name}: ${e?.stack ?? e}`));
}

let stopping = false;
let ticks = 0;
const tick = async () => {
  if (stopping) return;
  for (const req of queue.take()) {
    if (req.kind === 'republish') await republish(req.name);
    else await startFamiliar(req);
  }
  // fs.watch is the fast path; this poll catches what it misses.
  watchInboxes();
  // Not awaited for a hosted familiar: its delivery waits for the network, and the others must not wait with it.
  for (const rec of store.list()) if (rec.address) { if (rec.host === 'hosted') deliver(rec.name); else await deliver(rec.name); }
  // pi-post heartbeats every 30 s; the overview calls a record stale after 3 minutes.
  if (ticks++ % 15 === 0) {
    writeJson(P.driver, { pid: process.pid, model: main.spec, review: reviewer.spec, image: image.ok ? image.snapshot : null, lastSeen: Date.now() });
    for (const rec of store.list()) if (ACTIVE.has(rec.status)) heartbeat(rec);
    // A hosted familiar runs without this Mac, so it does not hold it awake.
    awake(store.list().some((r) => ACTIVE.has(r.status) && !r.cleaned && r.host !== 'hosted'));
  }
};

// The driver runs each familiar's session from this Mac: idle sleep stops every run mid-turn, and a
// long command cut off that way can fail its session on replay. Hold the Mac awake while one is live.
// (`caffeinate -i` stops idle sleep only; closing the lid on battery still sleeps.)
let caffeinate;
function awake(on) {
  if (process.platform !== 'darwin' || on === !!caffeinate) return;
  if (on) {
    try {
      caffeinate = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      caffeinate.on('exit', () => { caffeinate = undefined; });
      log('holding the Mac awake: a familiar is live');
    } catch (e) { log(`caffeinate: ${e.message}`); }
  } else {
    caffeinate.kill();
    caffeinate = undefined;
    log('letting the Mac sleep: no familiar is live');
  }
}
await tick();
const pollTimer = setInterval(() => tick().catch((e) => log(`tick: ${e?.stack ?? e}`)), 2_000);

const shutdown = () => {
  stopping = true;
  clearInterval(pollTimer);
  gate.stop();
  caffeinate?.kill();
  for (const rec of store.list()) if (ACTIVE.has(rec.status)) heartbeat(rec, false);
  // Only this driver's own record: a second driver refused at start must not blank the running one's.
  if (readJson(P.driver)?.pid === process.pid) try { writeFileSync(P.driver, `${JSON.stringify({ pid: null, lastSeen: Date.now() })}\n`); } catch {}
  log('driver stopping');
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
