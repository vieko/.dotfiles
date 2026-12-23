#!/usr/bin/env node
// Mutation gate for driver.test.mjs. Each mutant puts back a bug the driver
// had, or removes one of its rules. The tests must pass on the real driver
// and fail on every mutant. By hand, after a change to driver.mjs or its
// tests; not part of .githooks/checks.sh (it runs the tests once per mutant).
//
// Run: node scripts/familiar-remote/test/driver-mutants.mjs [--only <id>]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'driver.mjs'), 'utf8');

// find: exact text in driver.mjs, present once. put: its replacement.
const MUTANTS = [
  { id: 'nudge-missing', why: 'an empty turn with no report gets a nudge (#38)',
    find: 'if (!rec.reported && empty && !rec.nudged) {', put: 'if (false) {' },
  { id: 'nudge-repeats', why: 'one nudge only, then the summoner hears it (#38)',
    find: 'store.update(name, { nudged: true });', put: '' },
  { id: 'nudge-not-reset', why: 'a new message allows a nudge again (#38)',
    find: "status: 'running', reported: false, nudged: false } : { messages, delivering: undefined });", put: "status: 'running', reported: false } : { messages, delivering: undefined });" },
  { id: 'drive-end-read-as-turn-end', why: 'the end of a drive is not the end of a turn (#52)',
    find: "if (idle.kind === 'mid-turn') continue;", put: '' },
  { id: 'failed-idle-read-as-done', why: 'an idle of a failed run is a failure (#52)',
    find: "if (idle.kind === 'failed') {", put: 'if (false) {' },
  { id: 'failed-event-ignored', why: "the run's failed event marks the familiar failed (#43)",
    find: "if (e.type === 'failed') {", put: 'if (false) {' },
  { id: 'failure-not-told', why: 'the summoner hears why a session failed (#43)',
    find: 'const body = `Remote familiar ${name} (${rec.repo}): its session failed', put: 'return; const body = `Remote familiar ${name} (${rec.repo}): its session failed' },
  { id: 'dead-session-retried', why: 'a message to an ended session is dropped, not retried (#43)',
    find: "if (e?.name !== 'HookNotFoundError') throw e;", put: 'throw e;' },
  { id: 'dropped-message-silent', why: 'the sender of a dropped message gets a reply (#43)',
    find: 'if (back) piPost(back, `rfam:${name}`, `Remote familiar ${name} ${why}', put: 'if (false) piPost(back, `rfam:${name}`, `Remote familiar ${name} ${why}' },
  { id: 'work-not-saved', why: 'the work of a failed run is kept (#52)',
    find: 'const saved = await saveFailedWork({ vm: () => vmFor(rec.sessionId), repoDir: REPO_DIR, dir: logDir(name) });', put: 'const saved = { empty: true };' },
  { id: 'resend-after-crash', why: 'a message in the session is not sent again after a crash (#36)',
    find: 'const sent = rec.delivering?.id === message.id && wasSubmitted(', put: 'const sent = false && wasSubmitted(' },
  { id: 'intent-trusted-without-check', why: 'a message that was not sent before a crash is sent (#36)',
    find: '&& wasSubmitted((await agentOf(rec).inspect(rec.sessionId)).submissions, text);', put: ';' },
  { id: 'intent-not-written', why: 'the intent is on disk before the send (#36)',
    find: 'store.update(name, { delivering: { id: message.id, at: Date.now() } });', put: '' },
  { id: 'steer-as-prompt', why: 'a message in a running turn is a steer (#22)',
    find: "const kind = route === 'steer' ? 'steer' : 'prompt';", put: "const kind = 'prompt';" },
  { id: 'report-not-reset', why: 'a new turn needs its own report (#22)',
    find: "status: 'running', reported: false, nudged: false } : { messages, delivering: undefined });", put: "status: 'running', nudged: false } : { messages, delivering: undefined });" },
  { id: 'summoner-not-recorded', why: "only the summoner's messages widen the publish scope (#23)",
    find: "summoner: who === 'summoner'", put: 'summoner: true' },
  { id: 'unplaced-message-ignored', why: 'a message that waits in the session means another turn follows (#22)',
    find: 'if (await pendingSubmissions(rec.sessionId)) return false;', put: '' },
  { id: 'watch-held-while-closing', why: 'a message that comes while the last watch closes gets its turn watched',
    find: 'finish(name, last, idleAt, empty).finally(release)', put: 'finish(name, last, idleAt, empty)' },
  { id: 'idle-report-missing', why: 'a turn with no report sends its last text to the summoner (#18)',
    find: 'if (!rec.reported && rec.summoner) {', put: 'if (false) {' },
  { id: 'idle-report-after-report', why: 'no idle message after a report (#18)',
    find: 'if (!rec.reported && rec.summoner) {', put: 'if (rec.summoner) {' },
  { id: 'pending-publish-read-as-done', why: 'a familiar whose publish waits is not done (#34)',
    find: "if (rec.lastPublish?.status === 'pending') {\n    rec = store.update", put: 'if (false) {\n    rec = store.update' },
  { id: 'publish-result-as-steer', why: 'a publish result starts a new turn (#34)',
    find: "route === 'steer' && rec.status !== 'waiting-approval' && !newTurn", put: "route === 'steer' && !newTurn" },
  { id: 'pending-publish-not-resumed', why: 'a publish that waits survives a restart (#34)',
    find: "if (rec.lastPublish?.status === 'pending' && rec.sessionId && !rec.cleaned) {", put: 'if (false) {' },
  { id: 'context-guard-off', why: 'no start while a live familiar has other instructions (#34)',
    find: "if (stale.length && process.env.REMOTE_FAMILIAR_FORCE !== '1') {", put: 'if (false) {' },
  { id: 'outdated-familiar-woken', why: 'a finished familiar with other instructions is not woken (#34)',
    find: "if (route === 'drop' || outdated) {", put: "if (route === 'drop') {" },
  { id: 'first-agent-missing', why: 'the first agent is always made (#27)',
    find: 'agentFor({ name: LEGACY_AGENT, spec: main.spec, vcpus: DEFAULT_VCPUS });\n//', put: '//' },
  { id: 'cleaned-agents-missing', why: 'cleaned familiars keep their agent (#27)',
    find: "if (rec.sessionId && rec.host !== 'hosted') {\n  try", put: "if (rec.sessionId && !rec.cleaned && rec.host !== 'hosted') {\n  try" },
  { id: 'no-login-not-refused', why: 'no familiar without an OIDC token (#20)',
    find: 'try { await getVercelOidcToken(); } catch (e) {', put: 'try { } catch (e) {' },
  { id: 'duplicate-name-accepted', why: 'a name in use is refused (#18)',
    find: 'if (store.get(name)) { log(`refused request', put: 'if (false) { log(`refused request' },
  { id: 'branch-unchecked', why: 'a branch outside the allowed prefixes is refused (#33)',
    find: '|| (req.branch !== undefined && !branchAllowed(req.branch))', put: '' },
  { id: 'second-driver-runs', why: 'one driver per state directory',
    find: 'if (alive) {', put: 'if (false) {' },
  { id: 'silent-driver-blocks', why: 'a live pid with an old heartbeat is not a driver',
    find: '&& Date.now() - (d.lastSeen ?? 0) < 90_000', put: '' },
  { id: 'restart-does-not-watch', why: 'active familiars are watched again after a restart',
    find: 'if (ACTIVE.has(rec.status) && rec.sessionId) watch(rec.name);', put: ';' },
  { id: 'restart-reads-from-the-start', why: 'the watch goes on from the saved cursor',
    find: 'const opts = rec.cursor ? { cursor: rec.cursor } : { startIndex: 0 };', put: 'const opts = { startIndex: 0 };' },
  { id: 'shutdown-leaves-familiars-online', why: 'a stopped driver marks its familiars offline',
    find: 'for (const rec of store.list()) if (ACTIVE.has(rec.status)) heartbeat(rec, false);', put: '' },
  { id: 'mac-may-sleep-while-live', why: 'the Mac stays awake while a familiar is live (#43)',
    find: "awake(store.list().some((r) => ACTIVE.has(r.status) && !r.cleaned && r.host !== 'hosted'));", put: '' },
  { id: 'mac-never-sleeps', why: 'the Mac may sleep when no familiar is live (#43)',
    find: "awake(store.list().some((r) => ACTIVE.has(r.status) && !r.cleaned && r.host !== 'hosted'));", put: 'awake(true);' },
  { id: 'model-calls-ungated', why: 'model calls wait for the network (#52)',
    find: 'const stream = gatedStream(models.streamSimple.bind(models), gate);', put: 'const stream = async (...a) => models.streamSimple(...a);' },
  { id: 'queue-ungated', why: 'queue messages wait for the network (#52)',
    find: 'gatedHandler(queueHandler(world), gate)', put: 'queueHandler(world)' },
  { id: 'default-model-attempts', why: 'a model step gets 8 attempts (#52)',
    find: '    modelAttempts: MODEL_ATTEMPTS,\n', put: '' },
];

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined;

function runTests(driver, waitMs) {
  return new Promise((resolve) => {
    const env = { ...process.env, DRIVER_TEST_WAIT_MS: String(waitMs), ...(driver ? { FAMILIAR_DRIVER: driver } : {}) };
    const c = spawn(process.execPath, ['--test', '--test-reporter=tap', join(here, 'driver.test.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const timer = setTimeout(() => c.kill('SIGKILL'), 120_000);
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, failed: [...out.matchAll(/^ {4}not ok \d+ - (.*)$/gm)].map((m) => m[1]) }); });
  });
}

const real = await runTests(undefined, 15_000);
if (!real.ok) { console.error(`the tests fail on the real driver:\n${real.out.slice(-3000)}`); process.exit(1); }
console.log('ok       the real driver');

const dir = mkdtempSync(join(tmpdir(), 'rf-mutants-'));
const problems = [];
const jobs = MUTANTS.filter((m) => !only || m.id === only);
if (!jobs.length) { console.error(`no mutant ${only}`); process.exit(1); }
const queue = [...jobs];
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let m; (m = queue.shift());) {
    const n = source.split(m.find).length - 1;
    if (n !== 1) { problems.push(`stale mutant ${m.id}: its find text is in driver.mjs ${n} times, expected once`); continue; }
    const path = join(dir, `${m.id}.mjs`);
    writeFileSync(path, source.replace(m.find, () => m.put));
    const r = await runTests(path, 6_000);
    if (r.ok) problems.push(`survived: ${m.id}. Rule not tested: ${m.why}`);
    console.log(`${r.ok ? 'SURVIVED' : 'killed  '} ${m.id}${r.ok ? '' : ` (${r.failed.length} failed: ${r.failed[0]})`}`);
  }
}));
rmSync(dir, { recursive: true, force: true });
if (problems.length) { console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log(`\nall ${jobs.length} mutant(s) killed`);
