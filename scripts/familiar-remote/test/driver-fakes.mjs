// The npm packages driver.mjs imports, as one fake module. The fixture writes
// a node_modules whose entries re-export it. State is in files under
// $DRIVER_TEST_DIR, so a session outlives a driver crash as a durable one does:
//   sessions/<id>.sent.jsonl    what the driver submitted (this module writes)
//   sessions/<id>.state.json    the log state `inspect` reports (the test writes)
//   sessions/<id>.events.jsonl  the live events (the test writes)
//   commands/<n>.json           a call the harness makes into the driver
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ctl = process.env.DRIVER_TEST_DIR;
const at = (...p) => join(ctl, ...p);
const record = (what, data = {}) => appendFileSync(at('calls.jsonl'), `${JSON.stringify({ what, ...data })}\n`);
const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : []);
const json = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- durable-harness ----
export const QUEUE_PREFIX = 'fake-queue';
export const sandbox = (options) => options;
export const queueHandler = () => async (req) => { record('queue', { req }); };
export const sandboxName = (runId) => `sb-${runId}`;
export const createCodingTools = () => [{ name: 'bash', description: 'run a command', inputSchema: { type: 'object' } }];

const agents = new Map();
export function pi(options) {
  agents.set(options.name, options);
  record('agent', { name: options.name, modelAttempts: options.modelAttempts });
  const sessions = {
    async start() {
      const sessionId = `run-${randomUUID().slice(0, 8)}`;
      writeFileSync(at('sessions', `${sessionId}.sent.jsonl`), '');
      record('start', { sessionId, agent: options.name });
      return { sessionId };
    },
    async send(sessionId, text, kind = 'prompt') {
      if (json(at('sessions', `${sessionId}.state.json`)).gone) throw Object.assign(new Error(`no hook for ${sessionId}`), { name: 'HookNotFoundError' });
      appendFileSync(at('sessions', `${sessionId}.sent.jsonl`), `${JSON.stringify({ id: randomUUID(), kind, text })}\n`);
    },
    async inspect(sessionId) {
      const { unplaced = 0, gone, ...state } = json(at('sessions', `${sessionId}.state.json`));
      const submissions = lines(at('sessions', `${sessionId}.sent.jsonl`));
      const placed = new Set(submissions.slice(0, submissions.length - unplaced).map((x) => x.id));
      record('inspect', { sessionId, eventCount: state.eventCount });
      return { status: 'running', effectOrder: [], ...state, submissions, placed, withdrawn: new Set() };
    },
    async *liveEntries(sessionId, { cursor, startIndex = 0 } = {}) {
      let i = cursor === undefined ? startIndex : Number(cursor) + 1;
      record('watch', { sessionId, from: i });
      try {
        for (;;) {
          const events = lines(at('sessions', `${sessionId}.events.jsonl`));
          for (; i < events.length; i++) yield { value: events[i], cursor: String(i) };
          await pause(10);
        }
      } finally {
        if (existsSync(at('slow-close'))) await pause(400);
      }
    },
  };
  return { sessions };
}

// ---- @workflow/world-local: calls into the driver come from here once the World has started ----
export function createWorld() {
  let handler;
  const run = {
    queue: (c) => handler(c),
    model: async () => { const a = [...agents.values()][0]; return (await (await a.streamFn(a.model, {}, {})).result()).stopReason; },
    tool: (c) => [...agents.values()][0].tools.find((t) => t.name === c.name).execute(c.input, { ctx: { runId: c.sessionId } }),
  };
  return {
    registerHandler: (_prefix, h) => { handler = h; },
    async start() {
      record('world-start');
      setInterval(() => {
        for (const f of readdirSync(at('commands')).filter((n) => n.endsWith('.json'))) {
          const c = json(at('commands', f));
          rmSync(at('commands', f));
          Promise.resolve().then(() => run[c.op](c)).catch((e) => `threw: ${e.message}`).then((result) => {
            writeFileSync(at('commands', `${f}.tmp`), JSON.stringify({ result: result ?? null }));
            renameSync(at('commands', `${f}.tmp`), at('commands', `${f}.done`));
          });
        }
      }, 10);
    },
  };
}

// ---- @vercel/sandbox and @vercel/oidc ----
const BASE = 'a'.repeat(40);
export const PATCH = 'diff --git a/x.txt b/x.txt\n+changed\n';
export const Sandbox = {
  async get({ name }) {
    if (existsSync(at('vm-down'))) throw new Error(`no VM ${name}`);
    return {
      async runCommand({ args }) {
        const script = args.at(-1);
        const b64 = (s) => Buffer.from(s).toString('base64');
        const out = script.includes('/tmp/rf-index') ? `BASE ${BASE}\n${b64(`:100644 100644 ${'b'.repeat(40)} ${'c'.repeat(40)} M\0x.txt\0`)}`
          : script.includes('cat-file blob') ? b64('changed\n')
          : script.includes('/tmp/rf.patch') ? b64(PATCH) : '';
        return { exitCode: 0, output: async (which) => (which === 'stdout' ? out : '') };
      },
    };
  },
};
export async function getVercelOidcToken() {
  if (existsSync(at('no-oidc'))) throw new Error('not logged in');
  return 'fake-oidc';
}

// ---- @earendil-works/pi-ai ----
const REVIEW = { answers: ['credentials', 'test-credential', 'exfiltration', 'dependency', 'ci', 'scope'].map((id) => ({ id, answer: false, note: '' })) };
export const vercelAIGatewayProvider = () => ({});
export const createModels = () => ({
  setProvider() {},
  getModel: (_provider, id) => ({ id }),
  completeSimple: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(REVIEW) }] }),
  streamSimple() {
    const stopReason = existsSync(at('model-fails')) ? 'error' : 'stop';
    record('model', { stopReason });
    return { result: async () => ({ stopReason, errorMessage: 'Request timed out' }) };
  },
});
