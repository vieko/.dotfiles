// The hosted driver's agents: the local driver's instructions, coding tools and tool text, on the World
// durable-harness picks (Vercel's in a deployment, world-local on a laptop). One agent per model and VM
// size, made here at import: a Function cannot make one on demand, and a session's queue messages go to
// the agent its run names.
//
// `report` and `request_publish` only record the call. The driver on the user's Mac reads the session,
// sends the report over pi-post and takes a publish through review and the approval inbox, with the Mac's
// GitHub login; no credential for either is in this deployment.

import { readFileSync } from 'node:fs';
import { getVercelOidcToken } from '@vercel/oidc';
import { createModels } from '@earendil-works/pi-ai';
import { vercelAIGatewayProvider } from '@earendil-works/pi-ai/providers/vercel-ai-gateway';
import { sandbox } from 'durable-harness';
import { pi, createCodingTools } from 'durable-harness/pi';
import { instructions } from '../shared/prompt.mjs';
import { stsMinter } from '../shared/ghsts.mjs';
import { cloneConfig, cloneRules } from '../shared/clone.mjs';
import { agentName, VCPUS } from '../shared/model.mjs';
import { contextHash, cutNotice, cutReport, PUBLISH_SPEC, REPORT_SPEC } from '../shared/toolspec.mjs';

const BUILD = JSON.parse(readFileSync(new URL('../shared/build.json', import.meta.url), 'utf8'));
// A model step that fails is restored twice by durable-harness 0.0.2, and the session then fails on its
// next replay (dotfiles#44). Hosted, every Function invocation is a replay, so the same rule holds here.
const MODEL_ATTEMPTS = 8;
/** The message the Mac's driver sends with a publish's result; one comes back for every request_publish call. */
export const PUBLISH_RESULT = 'Result of your request_publish:';

const models = createModels();
models.setProvider(vercelAIGatewayProvider());
// The deployment's own identity pays for the model; a laptop run may use a gateway key instead.
const gatewayKey = async () => process.env.AI_GATEWAY_API_KEY || getVercelOidcToken();

const boxFor = (vcpus) => sandbox({
  vcpus,
  region: 'iad1',
  ...(process.env.HOSTED_FAMILIAR_IMAGE ? { image: { snapshot: process.env.HOSTED_FAMILIAR_IMAGE } } : {}),
  driveSize: 32 * 1024 ** 3,
  idleMs: 10 * 60_000,
  commandTimeoutMs: 20 * 60_000,
  // Called on every attach: a private repository this deployment may clone gets git read access to it (shared/clone.mjs).
  network: (session) => clone.network(session),
  budget: { sessionUsd: Number(process.env.HOSTED_FAMILIAR_SESSION_USD || 25), vmSeconds: Number(process.env.HOSTED_FAMILIAR_VM_SECONDS || 3 * 3600) },
});

let first;
const cloneSet = cloneConfig();
/** The clone credential for private repositories; without HOSTED_FAMILIAR_GH_STS_POLICY and _REPOS nothing is minted. */
export const clone = cloneRules({
  config: cloneSet,
  // No answer in 15 s is no token for this attach; the next attach asks again.
  minter: cloneSet && stsMinter({ getOidc: () => getVercelOidcToken(), policy: cloneSet.policy, fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }) }),
  inspect: (id) => first.sessions.inspect(id),
  send: (id, text, kind) => first.sessions.send(id, text, kind),
  log: (m) => console.log(`[clone] ${m}`),
});
/** Whether the session has a request_publish call whose result message has not come yet. */
async function publishOpen(runId) {
  const state = await first.sessions.inspect(runId);
  const calls = (state.effectOrder ?? []).filter((e) => e.name === `tool.${PUBLISH_SPEC.name}`).length;
  const results = (state.submissions ?? []).filter((s) => String(s.text ?? '').startsWith(PUBLISH_RESULT)).length;
  return calls > results;
}

const reportTool = {
  ...REPORT_SPEC,
  async execute(input, io) {
    const { body, cut } = cutReport(input?.body);
    if (!body.trim()) return 'error: the report is empty';
    if (await publishOpen(io?.ctx?.runId).catch(() => false)) return 'error: not sent. Your request_publish has no result yet, so this report cannot know it. End your turn now; the driver sends you the result as a message, and you report then.';
    return `report recorded; the driver relays it to the session that summoned you.${cut ? cutNotice(cut) : ''}`;
  },
};

const requestPublishTool = {
  ...PUBLISH_SPEC,
  async execute(input) {
    if (!String(input?.title ?? '').trim()) return 'error: give a title';
    return 'received. The driver now takes your changes, checks them and asks the user to approve them; this happens on the user\'s machine and can take a while. Change no file from now on. End your turn now and do not call report yet: the driver sends you the result as a message, then you report it.';
  },
};

// Drills only: a short invocation, so a drill crosses several (default: durable-harness's ten minutes).
const invocationMs = Number(process.env.HOSTED_FAMILIAR_DRILL_INVOCATION_MS) || undefined;
const make = (name, { model, thinkingLevel }, vcpus) => pi({
  name,
  model,
  streamFn: models.streamSimple.bind(models),
  modelAttempts: MODEL_ATTEMPTS,
  ...(invocationMs ? { maxInvocationMs: invocationMs } : {}),
  log: (message, fields) => console.log(`[durable-harness] ${message}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  thinkingLevel,
  getApiKey: gatewayKey,
  instructions: instructions(),
  tools: [...createCodingTools(boxFor(vcpus)), reportTool, requestPublishTool],
});

/** name -> agent, named as the local driver names them (`agentName`). */
export const agents = new Map();
for (const m of BUILD.models) for (const vcpus of VCPUS) agents.set(agentName(m.spec, vcpus), make(agentName(m.spec, vcpus), m, vcpus));
// The spike's sessions (dotfiles#45) name this agent; their queue messages still need it.
agents.set('hosted-familiar-spike', make('hosted-familiar-spike', BUILD.models[0], 2));
first = agents.values().next().value;

/** Any agent reads any session: they share the World. */
export const sessions = first.sessions;
/** The sessions API of the agent that owns a new session. */
export const sessionsOf = (agent) => agents.get(agent)?.sessions;

export const CONTEXT_HASH = contextHash({ dh: BUILD.dh, instructions: instructions(), tools: [...createCodingTools(boxFor(4)), REPORT_SPEC, PUBLISH_SPEC] });
