// Tests for claude/.claude/guard-selftest.sh and the guard part of
// claude/.claude/statusline.sh. Each test gets its own HOME with a
// settings.json, so nothing here reads the real ~/.claude.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = (p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const selftest = repo("claude/.claude/guard-selftest.sh");
const statusline = repo("claude/.claude/statusline.sh");
const guardDir = repo("pi/.pi/agent/extensions/destructive-guard");
const base = JSON.parse(readFileSync(repo("claude/.claude/settings.base.json"), "utf8"));
// The hook exactly as the tracked settings give it to Claude Code.
const tracked = base.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes("destructive-guard/claude-hook.mjs")));

const root = realpathSync(mkdtempSync(join(tmpdir(), "claude-guard-")));
after(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
// A HOME with the guard stowed (unless guard is false) and the given PreToolUse groups.
const newHome = ({ groups = [tracked], guard = guardDir, settings = true } = {}) => {
	const home = join(root, String(count++));
	mkdirSync(join(home, ".claude"), { recursive: true });
	mkdirSync(join(home, ".pi/agent/extensions"), { recursive: true });
	if (guard) symlinkSync(guard, join(home, ".pi/agent/extensions/destructive-guard"));
	if (settings) writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ hooks: { PreToolUse: groups } }));
	return home;
};
const group = (command, timeout = 5, matcher = "Bash|Read") => ({ matcher, hooks: [{ type: "command", command, ...(timeout ? { timeout } : {}) }] });
const env = (home, extra = {}) => {
	const { PI_DESTRUCTIVE_GUARD, XDG_STATE_HOME, CLAUDE_CONFIG_DIR, ...rest } = process.env;
	return { ...rest, HOME: home, ...extra };
};
const stateFile = (home) => join(home, ".local/state/destructive-guard/claude-hook");
const state = (home) => (existsSync(stateFile(home)) ? readFileSync(stateFile(home), "utf8") : null);
const check = (home, args = [], extra = {}) => spawnSync(selftest, args, { encoding: "utf8", env: env(home, extra) });
const nowSeconds = () => Math.floor(Date.now() / 1000);

test("the tracked hook command passes, and the result is written with its time", () => {
	const home = newHome();
	const before = nowSeconds();
	const r = check(home);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /^destructive-guard: ok \(\d+ms\)\n$/);
	const [, stamp] = /^ok (\d+) \d+ms\n$/.exec(state(home));
	assert.ok(stamp >= before && stamp <= nowSeconds() + 1);
	// The off switch is one session's choice: the hook is still tested.
	assert.equal(check(home, [], { PI_DESTRUCTIVE_GUARD: "off" }).status, 0);
});

test("the tracked hook command cannot block a call and does not hide a failure", () => {
	// Claude Code blocks on exit 2 and allows on any other code; a non-zero
	// code is shown and recorded. So a broken hook must exit non-zero, never 2.
	const command = tracked.hooks.find((h) => h.command.includes("claude-hook.mjs")).command;
	const call = JSON.stringify({ tool_name: "Bash", tool_input: { command: "vercel --prod" }, cwd: "/tmp" });
	const run = (home, extra = {}) => spawnSync("/bin/sh", ["-c", command], { input: call, encoding: "utf8", env: env(home, extra) });
	const missing = run(newHome({ guard: false }));
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /destructive-guard is OFF: the hook exited 1 \(.+claude-hook\.mjs\)\n$/);
	const noNode = run(newHome(), { PATH: "/nonexistent" });
	assert.equal(noNode.status, 1);
	assert.match(noNode.stderr, /destructive-guard is OFF: the hook exited 127 /);
	const ok = run(newHome());
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(JSON.parse(ok.stdout).hookSpecificOutput.permissionDecision, "ask");
});

test("a hook missing from settings.json fails", () => {
	for (const home of [newHome({ groups: [] }), newHome({ groups: [group("echo other-hook")] }), newHome({ groups: [{ ...tracked, matcher: "Read|Write" }] })]) {
		const r = check(home);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /^destructive-guard: hook is OFF: no destructive-guard PreToolUse hook for Bash in /);
		assert.match(state(home), /^fail \d+ no destructive-guard PreToolUse hook for Bash in .+ \(run setup-claude\.sh\)\n$/);
	}
	const none = newHome({ settings: false });
	assert.equal(check(none).status, 1);
	assert.match(state(none), /^fail \d+ no settings file at /);
});

test("a hook that cannot start fails with the error that stopped it", () => {
	const gone = newHome({ guard: false });
	assert.equal(check(gone).status, 1);
	assert.match(state(gone), /^fail \d+ the hook command exited 1: .*Cannot find module/);

	// The case this exists for: one bad edit to match.mjs in the main checkout.
	const broken = join(root, `guard-${count++}`);
	cpSync(guardDir, broken, { recursive: true });
	writeFileSync(join(broken, "match.mjs"), "export const checkToolCall = (;\n");
	const home = newHome({ guard: broken });
	assert.equal(check(home).status, 1);
	assert.match(state(home), /^fail \d+ the hook command exited 1: SyntaxError: /);

	// An uncaught throw: node's code frame has "Error" in it too, and is not the error.
	const thrower = join(root, `guard-${count++}`);
	cpSync(guardDir, thrower, { recursive: true });
	writeFileSync(join(thrower, "match.mjs"), 'export const checkToolCall = () => null;\nthrow new Error("boom");\n');
	const threw = newHome({ guard: thrower });
	assert.equal(check(threw).status, 1);
	assert.match(state(threw), /^fail \d+ the hook command exited 1: Error: boom\n$/);
});

test("a hook that allows the gated call fails, as the old `|| true` command did for any error", () => {
	const swallow = 'f=$HOME/.pi/agent/extensions/destructive-guard/claude-hook.mjs; [ -f "$f" ] && node "$f" || true';
	const home = newHome({ groups: [group(swallow)], guard: false });
	assert.equal(check(home).status, 1);
	assert.match(state(home), /^fail \d+ the hook answered 'nothing' to `vercel --prod`, not 'ask'\n$/);
	const deny = newHome({ groups: [group(`echo '{"hookSpecificOutput":{"permissionDecision":"allow"}}' # destructive-guard/claude-hook.mjs`)] });
	assert.equal(check(deny).status, 1);
	assert.match(state(deny), /the hook answered 'allow' to/);
});

test("disableAllHooks in the settings file fails: no hook runs at all", () => {
	const home = newHome();
	writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ disableAllHooks: true, hooks: { PreToolUse: [tracked] } }));
	assert.equal(check(home).status, 1);
	assert.match(state(home), /^fail \d+ disableAllHooks is set in .+, so no hook runs\n$/);
});

test("a hook past its time limit fails at the limit", () => {
	const home = newHome({ groups: [group("sleep 20 # destructive-guard/claude-hook.mjs", 1)] });
	const started = Date.now();
	const r = check(home);
	assert.equal(r.status, 1);
	assert.ok(Date.now() - started < 10_000, "the self-test waited past the limit");
	assert.match(state(home), /^fail \d+ the hook did not answer in 1s\n$/);
});

test("a hook with a long limit is not waited for past the self-test's own patience", () => {
	// 15 s by default, under the 20 s the status line gives a run; 1 s here.
	for (const timeout of [600, 0]) {
		const home = newHome({ groups: [group("sleep 20 # destructive-guard/claude-hook.mjs", timeout)] });
		const started = Date.now();
		assert.equal(check(home, [], { GUARD_SELFTEST_PATIENCE: "1" }).status, 1);
		assert.ok(Date.now() - started < 10_000, "the self-test waited past its patience");
		assert.match(state(home), /^fail \d+ the hook did not answer in 1s \(its limit is 600s\)\n$/);
	}
	const src = readFileSync(selftest, "utf8");
	const patience = Number(/GUARD_SELFTEST_PATIENCE:-(\d+)/.exec(src)[1]);
	const grace = Number(/^grace=(\d+)/m.exec(readFileSync(statusline, "utf8"))[1]);
	assert.ok(patience < grace, "the status line calls a run lost before the self-test gives up");
});

test("--hook prints a warning for the user and the agent on a fail, nothing when ok, and exits 0", () => {
	const ok = check(newHome(), ["--hook"]);
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(ok.stdout, "");
	const bad = check(newHome({ groups: [] }), ["--hook"]);
	assert.equal(bad.status, 0);
	assert.equal(bad.stderr, "");
	const out = JSON.parse(bad.stdout);
	assert.match(out.systemMessage, /^destructive-guard is OFF: no destructive-guard PreToolUse hook .+ Calls are not being checked\. Fix it, then run ~\/\.claude\/guard-selftest\.sh\.$/);
	assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
	assert.match(out.hookSpecificOutput.additionalContext, /does not gate destructive commands\. Tell the user now\./);
});

// ---- statusline.sh ----

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const label = "SUMMONING DEMONS ▲ ~/dev/app";
// A self-test stand-in that logs each start and writes no result.
const stub = (home, body = "") => {
	writeFileSync(join(home, ".claude/guard-selftest.sh"), `#!/bin/sh\necho x >>"$HOME/starts"\n${body}\n`);
	chmodSync(join(home, ".claude/guard-selftest.sh"), 0o755);
};
const starts = (home) => (existsSync(join(home, "starts")) ? readFileSync(join(home, "starts"), "utf8").trim().split("\n").length : 0);
const writeState = (home, status, ageSeconds, detail = "x") => {
	mkdirSync(join(home, ".local/state/destructive-guard"), { recursive: true });
	writeFileSync(stateFile(home), `${status} ${nowSeconds() - ageSeconds} ${detail}\n`);
};
// The marker the status line writes when it starts a self-test.
const marker = (home) => readFileSync(`${stateFile(home)}.run`, "utf8");
const writeMarker = (home, ageSeconds, lost = 0) => writeFileSync(`${stateFile(home)}.run`, `${nowSeconds() - ageSeconds} ${lost}\n`);
const line = (home, extra = {}) => {
	const r = spawnSync(statusline, [], { input: JSON.stringify({ workspace: { current_dir: join(home, "dev/app") } }), encoding: "utf8", env: env(home, extra) });
	assert.equal(r.status, 0, r.stderr);
	return plain(r.stdout);
};
const settle = async (home, n) => {
	for (let i = 0; i < 100 && starts(home) < n; i++) await new Promise((r) => setTimeout(r, 20));
	return starts(home);
};
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("statusline: a recent ok result shows nothing, and no self-test starts", () => {
	const home = newHome();
	stub(home);
	writeState(home, "ok", 10);
	assert.equal(line(home), label);
	assert.equal(starts(home), 0);
});

test("statusline: a failed result shows guard:OFF! in front", () => {
	const home = newHome();
	stub(home);
	writeState(home, "fail", 5, "the hook command exited 1");
	assert.equal(line(home), `guard:OFF! ${label}`);
	assert.equal(starts(home), 0);
});

test("statusline: with no result, a working hook shows no warning and a broken one shows guard:OFF!", async () => {
	const works = newHome();
	symlinkSync(selftest, join(works, ".claude/guard-selftest.sh"));
	// No warning when the self-test lands inside the wait; on a slow host "?" first.
	assert.match(line(works), /^(guard:\? )?SUMMONING DEMONS ▲ ~\/dev\/app$/);
	for (let i = 0; i < 300 && !state(works); i++) await pause(50);
	assert.match(state(works), /^ok /);
	assert.equal(line(works), label);

	const fails = newHome({ groups: [] });
	symlinkSync(selftest, join(fails, ".claude/guard-selftest.sh"));
	assert.equal(line(fails), `guard:OFF! ${label}`);

	// No self-test either: nothing can vouch for the hook.
	assert.equal(line(newHome()), `guard:OFF! ${label}`);
});

test("statusline: a hanging self-test does not hold the status line, and ends as guard:OFF!", async () => {
	const home = newHome();
	stub(home, "sleep 30");
	writeState(home, "ok", 1000);
	// The run that starts the test waits a few seconds for it, no longer.
	const began = Date.now();
	assert.equal(line(home), `guard:? ${label}`);
	assert.ok(Date.now() - began < 8000, "the status line waited for the self-test");
	assert.equal(await settle(home, 1), 1);
	assert.match(marker(home), /^\d+ 0\n$/);
	// While that run has time left, another status line leaves it alone and does not wait.
	const again = Date.now();
	assert.equal(line(home), `guard:? ${label}`);
	assert.ok(Date.now() - again < 1500);
	await pause();
	assert.equal(starts(home), 1);
	// Its time is up and it wrote nothing: it was lost. Try again, and say OFF.
	writeMarker(home, 30);
	assert.equal(line(home), `guard:OFF! ${label}`);
	assert.equal(await settle(home, 2), 2);
	assert.match(marker(home), /^\d+ 1\n$/);
	// Still OFF while the second run has time left: no going back to "?".
	assert.equal(line(home), `guard:OFF! ${label}`);
	await pause();
	assert.equal(starts(home), 2);
});

test("statusline: once a run is lost it stays guard:OFF!, whichever path started the next one", async () => {
	// A fail that is due, and a run started after it that wrote nothing.
	const home = newHome();
	stub(home, "sleep 30");
	writeState(home, "fail", 895);
	writeMarker(home, 30);
	assert.equal(line(home), `guard:OFF! ${label}`);
	assert.equal(await settle(home, 1), 1);
	assert.match(marker(home), /^\d+ 1\n$/);
	// The result goes old while that second run still has time left.
	writeState(home, "fail", 901);
	writeMarker(home, 6, 1);
	assert.equal(line(home), `guard:OFF! ${label}`);
});

test("statusline: a time from the future is not a result", async () => {
	// The clock went back: the result and the marker both say nothing.
	const home = newHome();
	stub(home, "sleep 30");
	writeState(home, "ok", -3600);
	writeMarker(home, -3600);
	assert.equal(line(home), `guard:? ${label}`);
	assert.equal(await settle(home, 1), 1);
});

test("statusline: a state folder that cannot be written shows guard:OFF! without waiting", { skip: process.getuid?.() === 0 && "root can write anywhere" }, async () => {
	const home = newHome();
	stub(home);
	const dir = join(home, ".local/state/destructive-guard");
	mkdirSync(dir, { recursive: true });
	chmodSync(dir, 0o555);
	const began = Date.now();
	assert.equal(line(home), `guard:OFF! ${label}`);
	assert.ok(Date.now() - began < 1500, "the status line waited for a result that cannot be written");
	await pause();
	assert.equal(starts(home), 0);
	chmodSync(dir, 0o755);
});

test("statusline: a result that is due is tested again in the background, once", async () => {
	const home = newHome();
	stub(home);
	writeState(home, "ok", 200);
	assert.equal(line(home), label);
	assert.equal(await settle(home, 1), 1);
	// The first run has not written a result yet: no second run.
	assert.equal(line(home), label);
	await pause();
	assert.equal(starts(home), 1);
	// A run that never wrote one does not stop the next.
	writeMarker(home, 30);
	assert.equal(line(home), label);
	assert.equal(await settle(home, 2), 2);

	// A fail is tested again sooner, so a fix shows soon.
	const failed = newHome();
	stub(failed);
	writeState(failed, "fail", 40);
	assert.equal(line(failed), `guard:OFF! ${label}`);
	assert.equal(await settle(failed, 1), 1);
	const recent = newHome();
	stub(recent);
	writeState(recent, "ok", 40);
	line(recent);
	await pause();
	assert.equal(starts(recent), 0);
});

test("statusline: the off switch shows guard:off for that session", () => {
	const home = newHome();
	stub(home);
	assert.equal(line(home, { PI_DESTRUCTIVE_GUARD: "off" }), `guard:off ${label}`);
	assert.equal(starts(home), 0);
});
