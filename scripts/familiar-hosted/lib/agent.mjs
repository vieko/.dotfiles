// The hosted driver's one agent (spike, dotfiles#45): the local driver's instructions and coding tools,
// on the World durable-harness picks: Vercel's in a deployment, world-local on a laptop. No publish and
// no approvals here; `report` only records the text, and the state route reads it from the session's log.

import { readFileSync } from 'node:fs';
import { getVercelOidcToken } from '@vercel/oidc';
import { createModels } from '@earendil-works/pi-ai';
import { vercelAIGatewayProvider } from '@earendil-works/pi-ai/providers/vercel-ai-gateway';
import { sandbox } from 'durable-harness';
import { pi, createCodingTools } from 'durable-harness/pi';
import { instructions } from '../shared/prompt.mjs';
import { policyFor } from '../shared/network.mjs';

export const REPO_DIR = '/workspace/repo';
// The model as sync-shared.mjs resolved it on the machine that deploys.
const MODEL = JSON.parse(readFileSync(new URL('../shared/model.json', import.meta.url), 'utf8'));
// A model step that fails is restored twice by durable-harness 0.0.2, and the session then fails on its
// next replay (dotfiles#44). Hosted, every Function invocation is a replay, so the same rule holds here.
const MODEL_ATTEMPTS = 8;

const models = createModels();
models.setProvider(vercelAIGatewayProvider());

// The deployment's own identity pays for the model; a laptop run may use a gateway key instead.
const gatewayKey = async () => process.env.AI_GATEWAY_API_KEY || getVercelOidcToken();

const box = sandbox({
  vcpus: 2,
  region: 'iad1',
  ...(process.env.HOSTED_FAMILIAR_IMAGE ? { image: { snapshot: process.env.HOSTED_FAMILIAR_IMAGE } } : {}),
  idleMs: 10 * 60_000,
  commandTimeoutMs: 20 * 60_000,
  // Public repositories only in the spike: no token goes into a network rule.
  network: () => policyFor({ private: false }),
  budget: { sessionUsd: Number(process.env.HOSTED_FAMILIAR_SESSION_USD || 2), vmSeconds: Number(process.env.HOSTED_FAMILIAR_VM_SECONDS || 1800) },
});

const reportTool = {
  name: 'report',
  label: 'Report',
  description: 'Send your final report to the session that summoned you. Call it at the end of the brief: what you did, test results, and anything left open. Plain text.',
  inputSchema: { type: 'object', properties: { body: { type: 'string', description: 'The report, plain text, at most 6000 characters.' } }, required: ['body'], additionalProperties: false },
  replay: 'never',
  async execute(input) {
    const body = String(input?.body ?? '').slice(0, 6000);
    if (!body.trim()) return 'error: the report is empty';
    console.log(`[hosted-familiar] report: ${body.slice(0, 300).replaceAll('\n', ' ')}`);
    return 'report recorded';
  },
};

const invocationMs = Number(process.env.HOSTED_FAMILIAR_INVOCATION_MS) || undefined;

export const agent = pi({
  name: 'hosted-familiar-spike',
  model: MODEL.model,
  streamFn: models.streamSimple.bind(models),
  modelAttempts: MODEL_ATTEMPTS,
  ...(invocationMs ? { maxInvocationMs: invocationMs } : {}),
  log: (message, fields) => console.log(`[durable-harness] ${message}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  thinkingLevel: MODEL.thinkingLevel,
  getApiKey: gatewayKey,
  instructions: instructions(),
  tools: [...createCodingTools(box), reportTool],
});
