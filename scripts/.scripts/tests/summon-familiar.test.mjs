// summon-familiar.sh with a temp HOME, fake terminal, pi, pi-post, anvil
// and sleep, and a throwaway Git origin for worktrees (file transport only).
// Run: node --test scripts/.scripts/tests/summon-familiar.test.mjs
// The argv boundary uses ASCII: the script counts characters under a UTF-8
// locale, so a separate multibyte byte-limit test would need a script change.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { ADDRESS, PANE, expectCode, fixture, only } from "./summon-fixture.mjs";

const BRIEF = "triage-task-brief.md";
const CONTENT = "# Triage task\nReview the local notes.\n";
const MODEL = "anthropic/claude-sonnet-5.5:medium";
const PROVIDER = "vercel-ai-gateway";
const RAW = "openai/gpt-6.2-astra:xhigh";
const MODES = [
	{ mode: "print", flags: ["-P"] },
	{ mode: "pane", flags: [] },
	{ mode: "window", flags: ["-W", "fam-task", "-S", "review-stream"] },
];

function dispatch(f, flags, { brief = BRIEF, prompt = [], ...options } = {}) {
	const path = f.file(brief, CONTENT);
	return f.summon("familiar", [...flags, path, ...prompt], options);
}

function invocations(f) {
	return f.calls("pi").filter(({ args }) => args[0] !== "--list-models");
}

function worker(f, mode, cwd = f.home) {
	if (mode !== "print") {
		const actions = f.terminal();
		assert.deepEqual(actions.map(({ args }) => args[0]),
			["backend", mode === "window" ? "open-window" : "open-split", "send", "command", "capture"]);
		assert.deepEqual(actions[1].args, mode === "window"
			? ["open-window", "fam-task", cwd, "review-stream"] : ["open-split", cwd]);
		assert.deepEqual(actions.slice(2).map(({ args }) => args), [["send", PANE], ["command", PANE], ["capture", PANE]]);
		assert.deepEqual(invocations(f), [], "the fake terminal never runs what was typed");
		// Run the typed command in a separate clean shell, with no summoner
		// address to inherit. Unlike the print child it is not backgrounded.
		expectCode(f.run("bash", ["-c", actions[2].stdin], {
			cwd, env: { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: undefined },
		}), 0);
	} else {
		assert.deepEqual(f.terminal(), []);
	}
	return only(invocations(f));
}

for (const { mode, flags } of MODES) {
	test(`${mode}: pi receives the gateway binding, report footer and worker env; dispatch is logged once`, (t) => {
		const f = fixture(t);
		expectCode(dispatch(f, [...flags, "-m", "sonnet"], { prompt: ["Triage the task."] }), 0);
		const pi = worker(f, mode);
		const head = [...(mode === "print" ? ["-p"] : []), "--name", "triage-task", "--provider", PROVIDER, "--model", MODEL];
		assert.deepEqual(pi.args.slice(0, -1), head);
		assert.match(pi.args.at(-1), /^Triage the task\. MANDATORY REPORT-BACK:/);
		assert.ok(pi.args.at(-1).includes(`send_message tool to ${ADDRESS} (your summoner)`));
		assert.deepEqual(pi.env, { PI_COUNSEL: "off", SIGIL_ROLE: "familiar", PI_POST_PARENT: ADDRESS, PI_POST_EXPECT_REPORT: "1" });
		const line = only(f.ledger("familiar"));
		for (const field of ["vessel=sonnet", `model=${MODEL}`, `mode=${mode}`]) assert.ok(line.split(" ").includes(field), line);
	});

	test(`${mode}: -C lifts the counsel restriction, -A enables the inbox, and a legacy ID is not a parent`, (t) => {
		const f = fixture(t);
		const legacy = "legacy-session";
		expectCode(dispatch(f, [...flags, "-C", "-A", "-R"], {
			prompt: ["Triage the task."], env: { PI_SESSION_ADDRESS: legacy },
		}), 0);
		const pi = worker(f, mode);
		assert.deepEqual(pi.env, { PI_APPROVAL_INBOX: "1", SIGIL_ROLE: "familiar" });
		assert.match(pi.args.at(-1), /^Triage the task\. APPROVAL INBOX:/);
		assert.doesNotMatch(pi.args.at(-1), /MANDATORY REPORT-BACK|legacy-session/);
	});
}

test("-R binds the parent but expects no report", (t) => {
	const f = fixture(t);
	expectCode(dispatch(f, ["-P", "-R"], { prompt: ["Triage the task."] }), 0);
	const { env } = worker(f, "print");
	assert.equal(env.PI_POST_PARENT, ADDRESS);
	assert.equal(env.PI_POST_EXPECT_REPORT, undefined);
});

test("an unknown alias is rejected without creating a worker", (t) => {
	const f = fixture(t);
	const r = dispatch(f, ["-m", "unknown-vessel"]);
	expectCode(r, 2);
	assert.match(r.err, /unknown vessel alias: unknown-vessel/);
	assert.deepEqual(invocations(f), []);
	assert.deepEqual(f.terminal(), []);
});

test("a raw gateway ID passes through and its print log is a real, sanitized file", (t) => {
	const f = fixture(t);
	const r = dispatch(f, ["-P", "-m", RAW], {
		env: { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: "older-session-id" },
	});
	const log = /^log: (.+)$/m.exec(r.out)?.[1];
	assert.ok(log && existsSync(log), `missing print log: ${r.out}${r.err}`);
	assert.equal(dirname(log), f.logs);
	assert.match(basename(log), /-openai-gpt-6\.2-astra-xhigh\.log$/);
	expectCode(r, 0);
	const pi = worker(f, "print");
	assert.deepEqual(pi.args.slice(0, -1), ["-p", "--name", "triage-task", "--provider", PROVIDER, "--model", RAW]);
	// The default prompt can spill with the footer; use the contents in that case.
	const spill = readdirSync(f.logs).find((file) => file.startsWith("familiar-prompt-"));
	const prompt = spill ? readFileSync(join(f.logs, spill), "utf8") : pi.args.at(-1);
	assert.match(prompt, /send_message tool to older-session-id \(your summoner\)/);
	assert.equal(pi.env.PI_POST_PARENT, undefined);
});

test("no summoner address is an error unless report-back is explicitly disabled", (t) => {
	const f = fixture(t);
	const env = { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: undefined };
	const r = dispatch(f, [], { env });
	expectCode(r, 1);
	assert.match(r.err, /no PI_SESSION_ADDRESS\/PI_SESSION_ID/);
	assert.deepEqual(f.terminal(), []);
	assert.deepEqual(invocations(f), []);
	assert.deepEqual(f.ledger("familiar"), []);
	expectCode(dispatch(f, ["-R"], { env, prompt: ["Triage the task."] }), 0);
	assert.equal(worker(f, "pane").args.at(-1), "Triage the task.");
});

for (const size of [600, 601]) {
	test(`a ${size}-byte prompt ${size > 600 ? "spills to a file" : "stays on argv"}, without editing the brief`, (t) => {
		const f = fixture(t);
		const prompt = "x".repeat(size - 4) + " end";
		expectCode(dispatch(f, ["-P", "-R"], { prompt: [prompt] }), 0);
		const pi = worker(f, "print");
		assert.ok(pi.args.every((arg) => Buffer.byteLength(arg) <= 600), "pi received an oversized argument");
		const spills = readdirSync(f.logs).filter((file) => file.startsWith("familiar-prompt-"));
		if (size > 600) {
			const path = join(f.logs, only(spills));
			assert.ok(pi.args.at(-1).startsWith(`Read ${path} and follow it exactly.`), pi.args.at(-1));
			assert.equal(readFileSync(path, "utf8"), `${prompt}\n`);
		} else {
			assert.deepEqual(spills, []);
			assert.equal(pi.args.at(-1), prompt);
		}
		assert.equal(readFileSync(join(f.home, BRIEF), "utf8"), CONTENT);
	});
}

test("-w isolates changes on a new branch from origin's default, even with a parked checkout", (t) => {
	const f = fixture(t);
	const origin = join(f.home, "origin");
	const repo = join(f.home, "project");
	function git(cwd, ...args) {
		const r = f.run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd });
		expectCode(r, 0);
		return r.out.trim();
	}
	mkdirSync(origin);
	git(origin, "init", "-q", "-b", "trunk");
	git(origin, "commit", "-q", "--allow-empty", "-m", "origin base");
	const base = git(origin, "rev-parse", "HEAD");
	git(f.home, "clone", "-q", origin, repo);
	assert.equal(git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"), "origin/trunk");

	for (const name of ["first-task", "second-task"]) {
		if (name === "second-task") {
			git(repo, "switch", "-q", "-c", "parked");
			git(repo, "commit", "-q", "--allow-empty", "-m", "unrelated parked work");
			assert.notEqual(git(repo, "rev-parse", "HEAD"), base);
		}
		const head = git(repo, "rev-parse", "HEAD");
		const wt = join(f.home, "project-worktrees", name);
		expectCode(dispatch(f, ["-w", name], { cwd: repo }), 0);
		assert.equal(git(wt, "rev-parse", "HEAD"), base);
		assert.equal(git(wt, "branch", "--show-current"), name);
		assert.equal(git(repo, "rev-parse", "HEAD"), head);
		assert.deepEqual(f.terminal().filter(({ args }) => args[0] === "open-split").at(-1).args, ["open-split", wt]);
	}

	const before = f.terminal();
	const stale = dispatch(f, ["-w", "second-task"], { cwd: repo });
	expectCode(stale, 1);
	assert.match(stale.err, /worktree dir exists: .*\/project-worktrees\/second-task/);
	assert.deepEqual(f.terminal(), before);
});

for (const [flags, error] of [
	[["-P", "-W", "fam-task"], /-P and -W are mutually exclusive/],
	[["-S", "review-stream"], /-S needs -W/],
	[["-W", "fam-task", "-S", "Bad Stream"], /-S takes lowercase words/],
]) {
	test(`rejects incompatible or invalid options: ${flags.join(" ")}`, (t) => {
		const f = fixture(t);
		const r = dispatch(f, flags);
		expectCode(r, 2);
		assert.match(r.err, error);
		assert.deepEqual(f.calls("pi"), []);
		assert.deepEqual(f.terminal(), []);
	});
}

for (const { mode, flags } of MODES.filter(({ mode }) => mode !== "print")) {
	for (const [command, text] of [["bash", "ready"], ["zsh", "ready"], ["gone", "ready"], ["node", "Killed: 9"], ["node", "No API key found"]]) {
		test(`${mode}: rejects startup with command ${command} and text '${text}'`, (t) => {
			const f = fixture(t);
			const r = dispatch(f, flags, { env: { FAKE_PANE_COMMAND: command, FAKE_PANE_TEXT: text } });
			expectCode(r, 1);
			assert.match(r.err, /familiar is not running/);
			assert.ok(r.err.includes(`pane command: ${command}`), r.err);
			assert.ok(r.err.includes(text), r.err);
			assert.deepEqual(only(f.terminal().filter(({ args }) => args[0] === "send")).args, ["send", PANE]);
		});
	}
}

for (const kind of ["brief", "spec", "handoff", "notes"]) {
	test(`--name strips the -${kind}.md suffix from the brief filename`, (t) => {
		const f = fixture(t);
		expectCode(dispatch(f, [], { brief: `nested/ship-42-${kind}.md` }), 0);
		assert.deepEqual(worker(f, "pane").args.slice(0, 2), ["--name", "ship-42"]);
	});
}

test("-B @ binds the worker to the summoner's pinned board", (t) => {
	const f = fixture(t);
	f.file(`dev/sigil/.rooms/pins/${ADDRESS}`, "project--branch\n");
	expectCode(dispatch(f, ["-B", "@"]), 0);
	assert.equal(worker(f, "pane").env.SIGIL_ROOM, "project--branch");
	assert.equal(readFileSync(join(f.home, "dev/sigil/.rooms/roles", ADDRESS), "utf8"), "summoner\n");
});
