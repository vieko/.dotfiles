#!/usr/bin/env node
// Mutation gate for the summon script tests. Each mutant puts back a bug
// these scripts had, or removes a rule from their headers. The tests must
// pass on the real scripts and fail on every mutant: a test that passes on
// a mutant does not check that rule.
//
// Run: node scripts/.scripts/tests/summon-mutants.mjs [--only <id> | --stale]
//
// The tests take the scripts from $SUMMON_SCRIPTS_DIR (default: the parent
// of this directory), so a mutated copy can stand in for the real ones.
// Not part of .githooks/checks.sh: it runs each test file once per mutant
// (about four minutes on PHYREXIA, several at a time; the tests are
// synchronous, so a run cannot stop at its first failure).
// .github/workflows/summon-mutants.yml runs it on a PR that changes a summon
// script or its tests. A mutant whose `find` text is gone is stale and needs
// a new `find`; --stale looks only for those, runs no tests, and is a step
// in checks.sh.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = join(TESTS_DIR, "..");
const REPO = join(SCRIPTS_DIR, "..", "..");
const GOLEM = "summon-golem.sh";
const FAMILIAR = "summon-familiar.sh";
const TEST_OF = { [GOLEM]: "summon-golem.test.mjs", [FAMILIAR]: "summon-familiar.test.mjs" };
const SUITE_LIMIT_MS = 30_000;

// find: exact text in the script, present once. put: its replacement.
const MUTANTS = [
	// --- summon-golem.sh ---
	{ id: "golem-ping-not-in-exit-trap", file: GOLEM,
		why: "the ping fires on every exit path, also when the runner is stopped before anvil returns (header rule 4)",
		find: `ledger "\${ANVIL_STATUS:-interrupted}"; ping "\${ANVIL_STATUS:-interrupted}"' EXIT`,
		put: `ledger "\${ANVIL_STATUS:-interrupted}"' EXIT` },
	{ id: "golem-ping-body-on-argv", file: GOLEM,
		why: "the ping body goes over stdin, never on a command line (header rule 6)",
		find: `if printf '%s' "\\$body" | $pipost_cmd send --to`,
		put: `if $pipost_cmd send --body "\\$body" --to` },
	{ id: "golem-no-address-accepted", file: GOLEM,
		why: "without a summoner address and without -R the script stops with exit 1",
		find: `    if [[ -z "$report_to" ]]; then\n        echo "error: no PI_SESSION_ADDRESS/PI_SESSION_ID in env -- cannot wire the completion ping" >&2`,
		put: `    if false; then\n        echo "error: no PI_SESSION_ADDRESS/PI_SESSION_ID in env -- cannot wire the completion ping" >&2` },
	{ id: "golem-env-values-in-ledger", file: GOLEM,
		why: "summons.log gets the keys of -e pairs, never the values",
		find: `do env_keys+=("\${kv%%=*}"); done`,
		put: `do env_keys+=("$kv"); done` },
	{ id: "golem-scoped-path-unchecked", file: GOLEM,
		why: "-e PATH=... that does not reach anvil, node, pnpm and npm is refused with exit 2",
		find: `    [[ "\${kv%%=*}" == "PATH" ]] || continue\n    scoped_path=`,
		put: `    continue\n    scoped_path=` },
	{ id: "golem-weak-green-silent", file: GOLEM,
		why: "a pass on a gate that was green before the work, with no contract, is reported as a weak green",
		find: `(if .passed == true and .baseline == "green" and .contract != true then`,
		put: `(if false then` },
	{ id: "golem-no-result-ledger-line", file: GOLEM,
		why: "every runner exit appends a kind=golem-result line to summons.log",
		find: `    echo "$(date +%Y-%m-%dT%H:%M:%S%z) kind=golem-result window=$WINDOW lane=$LANE exit=$1 passed=$passed" >> "$SUMMONS"`,
		put: `    :` },
	{ id: "golem-stream-unvalidated", file: GOLEM,
		why: "-S takes lowercase words joined by hyphens; anything else is exit 2",
		find: `[[ -z "$stream" || "$stream" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "error: -S takes`,
		put: `true || { echo "error: -S takes` },
	{ id: "golem-sandbox-required-falls-back", file: GOLEM,
		why: "--sandbox refuses with exit 2 when the run cannot go to the sandbox",
		find: `if [[ $lane == local && $sandbox_mode == require ]]; then`,
		put: `if false; then` },
	{ id: "golem-startup-error-unreported", file: GOLEM,
		why: "a startup error in the pane after dispatch is exit 1",
		find: `grep -qE "No API key found|error:|Error:|command not found"`,
		put: `grep -qE "this-text-never-matches"` },
	{ id: "golem-no-report-still-pings", file: GOLEM,
		why: "-R makes a runner that sends no ping",
		find: `ping() { [[ "$1" != 0 ]] || REPORTED=1; }\\n'`,
		put: `ping() { echo pinged | pi-post send --to nobody; [[ "$1" != 0 ]] || REPORTED=1; }\\n'` },
	{ id: "golem-no-report-red-closes", file: GOLEM,
		why: "with -R only a green run closes its window, since nobody is told of a red one",
		find: `ping() { [[ "$1" != 0 ]] || REPORTED=1; }\\n'`,
		put: `ping() { REPORTED=1; }\\n'` },
	// --- summon-familiar.sh ---
	{ id: "familiar-print-no-provider", file: FAMILIAR,
		why: "pi always gets --provider vercel-ai-gateway (header rule 1), print mode",
		find: `pi -p --name "$session_name" --provider "$PROVIDER" --model`,
		put: `pi -p --name "$session_name" --model` },
	{ id: "familiar-pane-no-provider", file: FAMILIAR,
		why: "pi always gets --provider vercel-ai-gateway (header rule 1), pane and window mode",
		find: `pi --name $session_name --provider \\"$PROVIDER\\" --model`,
		put: `pi --name $session_name --model` },
	{ id: "familiar-no-report-footer", file: FAMILIAR,
		why: "the prompt carries the report-back footer with the summoner's address",
		find: `    prompt+=" MANDATORY REPORT-BACK: when you finish`,
		put: `    : " MANDATORY REPORT-BACK: when you finish` },
	{ id: "familiar-no-address-accepted", file: FAMILIAR,
		why: "without a summoner address and without -R the script stops with exit 1",
		find: `or pass -R to deliberately summon without report-back" >&2\n    exit 1`,
		put: `or pass -R to deliberately summon without report-back" >&2` },
	{ id: "familiar-long-prompt-on-argv", file: FAMILIAR,
		why: "a prompt over 600 bytes goes to a file; pi gets a short instruction to read it",
		find: `PROMPT_ARGV_MAX=600\n`,
		put: `PROMPT_ARGV_MAX=600000\n` },
	{ id: "familiar-worktree-from-checkout-head", file: FAMILIAR,
		why: "-w branches from origin's default branch, not from the checkout's HEAD",
		find: `git -C "$repo_root" rev-parse --verify -q "$default_branch" >/dev/null && wt_base="$default_branch"`,
		put: `:` },
	{ id: "familiar-counsel-left-on", file: FAMILIAR,
		why: "a familiar runs with PI_COUNSEL=off unless -C is given",
		find: `counsel_env="PI_COUNSEL=off"`,
		put: `counsel_env=""` },
	{ id: "familiar-parent-unbound", file: FAMILIAR,
		why: "PI_POST_PARENT is the summoner's s-address",
		find: `&& parent_env="PI_POST_PARENT=$PI_SESSION_ADDRESS"`,
		put: `&& parent_env=""` },
	{ id: "familiar-inbox-flag-ignored", file: FAMILIAR,
		why: "-A sets PI_APPROVAL_INBOX=1 for the familiar",
		find: `[[ $approval_inbox -eq 1 ]] && inbox_env="PI_APPROVAL_INBOX=1"`,
		put: `:` },
	{ id: "familiar-dead-pane-reported-clean", file: FAMILIAR,
		why: "a pane that is back at its shell after startup is exit 1",
		find: `if [[ "$pane_cmd" =~ ^-?(bash|zsh|sh|fish|gone)$ ]] \\`,
		put: `if false \\` },
	{ id: "familiar-print-log-name-with-slash", file: FAMILIAR,
		why: "a raw gateway id as the vessel still gives a log file that exists",
		find: `\${vessel//[\\/:]/-}.log"`,
		put: `\${vessel}.log"` },
	{ id: "familiar-stream-unvalidated", file: FAMILIAR,
		why: "-S takes lowercase words joined by hyphens; anything else is exit 2",
		find: `[[ -z "$stream" || "$stream" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "error: -S takes`,
		put: `true || { echo "error: -S takes` },
	{ id: "familiar-print-and-window-together", file: FAMILIAR,
		why: "-P and -W together are exit 2",
		find: `[[ $print_mode -eq 1 && -n "$window_name" ]] && {`,
		put: `false && {` },
];

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const problems = [];
const note = (line) => console.log(line);

function staleReason(m) {
	const count = readFileSync(join(SCRIPTS_DIR, m.file), "utf8").split(m.find).length - 1;
	return count === 1 ? null : `stale mutant ${m.id}: its find text is in ${m.file} ${count} times, expected once`;
}

if (process.argv.includes("--stale")) {
	const stale = MUTANTS.map(staleReason).filter(Boolean);
	for (const line of stale) console.error(line);
	if (!stale.length) note(`${MUTANTS.length} mutants match their script`);
	process.exit(stale.length ? 1 : 0);
}

function runTest(file, scriptsDir) {
	const env = { ...process.env };
	if (scriptsDir) env.SUMMON_SCRIPTS_DIR = scriptsDir;
	else delete env.SUMMON_SCRIPTS_DIR;
	const started = Date.now();
	return new Promise((done) => {
		const child = spawn(process.execPath, ["--test", join(TESTS_DIR, TEST_OF[file])], { env, stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		// Several suites run at once, so a slow one gets more than the limit
		// before it is stopped. A stopped suite proves nothing about a mutant.
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, SUITE_LIMIT_MS * 4);
		child.on("close", (code) => {
			clearTimeout(timer);
			done({ ok: code === 0, timedOut, ms: Date.now() - started, out });
		});
	});
}

// Run jobs a few at a time, in order of arrival.
async function pool(jobs, size) {
	const queue = [...jobs];
	await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
		while (queue.length) await queue.shift()();
	}));
}
const WORKERS = Math.max(2, Math.min(8, availableParallelism() - 2));

function copyOfScripts() {
	const dir = mkdtempSync(join(tmpdir(), "summon-mutant-"));
	for (const f of [GOLEM, FAMILIAR]) cpSync(join(SCRIPTS_DIR, f), join(dir, f));
	return dir;
}

// 1. The test files exist, pass on the real scripts, pass on a plain copy
//    (so they honor SUMMON_SCRIPTS_DIR), and are fast.
for (const file of [GOLEM, FAMILIAR]) {
	if (!existsSync(join(TESTS_DIR, TEST_OF[file]))) {
		problems.push(`missing test file: scripts/.scripts/tests/${TEST_OF[file]}`);
		continue;
	}
	const real = await runTest(file, null);
	if (!real.ok) problems.push(`${TEST_OF[file]} fails on the real script:\n${real.out.slice(-1500)}`);
	if (real.ms > SUITE_LIMIT_MS) problems.push(`${TEST_OF[file]} took ${real.ms} ms; the limit is ${SUITE_LIMIT_MS} ms (put a fake sleep on PATH)`);
	const copy = copyOfScripts();
	const onCopy = await runTest(file, copy);
	rmSync(copy, { recursive: true, force: true });
	if (real.ok && !onCopy.ok) problems.push(`${TEST_OF[file]} fails with SUMMON_SCRIPTS_DIR set to a plain copy of the scripts:\n${onCopy.out.slice(-1500)}`);
	note(`${real.ok && onCopy.ok ? "ok   " : "FAIL "} ${TEST_OF[file]} on the real script (${real.ms} ms) and on a copy`);
}

// 2. Both test files are steps in the repo checks.
const checks = readFileSync(join(REPO, ".githooks", "checks.sh"), "utf8");
for (const t of Object.values(TEST_OF)) if (!checks.includes(t)) problems.push(`.githooks/checks.sh has no step that runs ${t}`);

// 3. Every mutant fails its test file.
if (!problems.length) {
	await pool(MUTANTS.filter((m) => !only || m.id === only).map((m) => async () => {
		const stale = staleReason(m);
		if (stale) {
			problems.push(stale);
			return;
		}
		const dir = copyOfScripts();
		const src = readFileSync(join(dir, m.file), "utf8");
		writeFileSync(join(dir, m.file), src.replace(m.find, () => m.put));
		const r = await runTest(m.file, dir);
		rmSync(dir, { recursive: true, force: true });
		if (r.timedOut) {
			problems.push(`no result: ${m.id} (${TEST_OF[m.file]} was stopped after ${Math.round(r.ms / 1000)} s)`);
			note(`TIMEOUT  ${m.id}`);
			return;
		}
		if (r.ok) problems.push(`survived: ${m.id} (${TEST_OF[m.file]} still passes). Rule not tested: ${m.why}`);
		note(`${r.ok ? "SURVIVED" : "killed  "} ${m.id} (${Math.round(r.ms / 1000)} s)`);
	}), WORKERS);
}

if (problems.length) {
	console.error(`\n${problems.length} problem(s):`);
	for (const p of problems) console.error(`- ${p}`);
	process.exit(1);
}
note(`\nall ${only ? 1 : MUTANTS.length} mutant(s) killed`);
