// The text of the two host tools: what the model reads. It is one file because both drivers must give a
// session the same text (a session replays its model calls against it), and the hosted driver gets this
// file by copy (../familiar-hosted/sync-shared.mjs). Change it only with no familiar live, on either driver.

import { createHash } from 'node:crypto';
import { BRANCH_PREFIX } from './publish.mjs';

export const REPO_DIR = '/workspace/repo';

export const REPORT_SPEC = {
  name: 'report',
  label: 'Report',
  description: 'Send your final report to the session that summoned you. Call it at the end of the brief, and again at the end of each later message you are given: what you did, the PR URL if you published one, test results, and anything left open.',
  inputSchema: { type: 'object', properties: { body: { type: 'string', description: 'The report, plain text, at most 6000 characters.' } }, required: ['body'], additionalProperties: false },
  replay: 'never',
};

export const REPORT_LIMIT = 6000;

/**
 * A report over REPORT_LIMIT goes out cut, with a marker the summoner sees, and the familiar is told to send
 * the rest: a hosted familiar's tool result does not reach the model, so a refusal would lose the report.
 * @returns {{ body: string, cut?: number }} cut is the full length when the body was cut
 */
export function cutReport(raw) {
  const text = String(raw ?? '');
  if (text.length <= REPORT_LIMIT) return { body: text };
  return { body: `${text.slice(0, REPORT_LIMIT)}\n\n[report cut at ${REPORT_LIMIT} of ${text.length} characters]`, cut: text.length };
}

export const cutNotice = (length) => ` It was cut at ${REPORT_LIMIT} of ${length} characters: call report again with the part after the cut, at most ${REPORT_LIMIT} characters.`;

export const PUBLISH_SPEC = {
  name: 'request_publish',
  label: 'Request publish',
  description: `Publish your changes in ${REPO_DIR} as a pull request. The driver takes every changed file in the working tree against the commit you cloned, checks it, and asks the user to approve it; it then commits on your branch (${BRANCH_PREFIX}<your name> unless the brief names one; a signed commit) and opens the PR. This call returns once the user is asked; end your turn then. The result (PR URL, or why not) comes later as a message from the driver, and you report after it. You cannot push yourself. Call it when the work is done and the tests pass. Once your PR is open, calling it again pushes one more commit to the same PR with everything that changed since; the PR title and description stay as they are unless you set retitle.`,
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'PR title and commit headline: lowercase conventional commit, e.g. "fix(redact): keep trailing newline".' },
      body: { type: 'string', description: 'PR description: what changes for a user, and why.' },
      retitle: { type: 'boolean', description: 'Only on a call that updates your open PR: also set the PR title and description to title and body. Use it when a rework changed what the PR does.' },
    },
    required: ['title', 'body'],
    additionalProperties: false,
  },
  replay: 'never',
};

/**
 * The fingerprint of what a session's model calls replay against. A familiar records it at its start; a
 * driver whose fingerprint differs must not drive it.
 * @param {{ dh: string, instructions: string, tools: { name: string, description: string, inputSchema?: object, parameters?: object }[] }} parts
 */
export function contextHash({ dh, instructions, tools }) {
  const defs = tools.map((t) => ({ name: t.name, description: t.description, schema: t.inputSchema ?? t.parameters ?? null }));
  return createHash('sha256').update(JSON.stringify({ dh, instructions, tools: defs })).digest('hex').slice(0, 16);
}
