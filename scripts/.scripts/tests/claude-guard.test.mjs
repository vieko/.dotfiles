// Tests for claude/.claude/guard-selftest.sh and the guard part of
// claude/.claude/statusline.sh. Each test gets its own HOME with a
// settings.json, so nothing here reads the real ~/.claude.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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

test("a hook past its time limit fails at the limit", () => {
	const home = newHome({ groups: [group("sleep 20 # destructive-guard/claude-hook.mjs", 1)] });
	const started = Date.now();
	const r = check(home);
	assert.equal(r.status, 1);
	assert.ok(Date.now() - started < 10_000, "the self-test waited past the limit");
	assert.match(state(home), /^fail \d+ the hook did not answer in 1s\n$/);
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
// A self-test stand-in that logs each start and writes no result.
const stub = (home, body = "") => {
	writeFileSync(join(home, ".claude/guard-selftest.sh"), `#!/bin/sh\necho x >>"$HOME/starts"\n${body}\n`);
	chmodSync(join(home, ".claude/guard-selftest.sh"), 0o755);
};
const starts = (home) => (existsSync(join(home, "starts")) ? readFileSync(join(home, "starts"), "utf8").trim().split("\n").length : 0);
const writeState = (home, status, ageSeconds, detail = "x") => {
	mkdirSync(join(home, ".local/state/destructive-guard"), { recursive: true });
	writeFileSync(stateFile(home), `${status} ${nowSeconds() - ageSeconds} ${detail}\n`);
	// Older than any marker the status line writes after it.
	const then = new Date(Date.now() - 5000);
	utimesSync(stateFile(home), then, then);
};
const line = (home, extra = {}) => {
	const r = spawnSync(statusline, [], { input: JSON.stringify({ workspace: { current_dir: join(home, "dev/app") } }), encoding: "utf8", env: env(home, extra) });
	assert.equal(r.status, 0, r.stderr);
	return plain(r.stdout);
};
const settle = async (home, n) => {
	for (let i = 0; i < 100 && starts(home) < n; i++) await new Promise((r) => setTimeout(r, 20));
	return starts(home);
};

test("statusline: a recent ok result shows nothing, and no self-test starts", () => {
	const home = newHome();
	stub(home);
	writeState(home, "ok", 10);
	assert.equal(line(home), "SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(starts(home), 0);
});

test("statusline: a failed result shows guard:OFF! in front", () => {
	const home = newHome();
	stub(home);
	writeState(home, "fail", 5, "the hook command exited 1");
	assert.equal(line(home), "guard:OFF! SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(starts(home), 0);
});

test("statusline: no result runs the self-test and waits for it", () => {
	const works = newHome();
	symlinkSync(selftest, join(works, ".claude/guard-selftest.sh"));
	assert.equal(line(works), "SUMMONING DEMONS ▲ ~/dev/app");
	assert.match(state(works), /^ok /);

	const fails = newHome({ groups: [] });
	symlinkSync(selftest, join(fails, ".claude/guard-selftest.sh"));
	assert.equal(line(fails), "guard:OFF! SUMMONING DEMONS ▲ ~/dev/app");

	// No self-test either: nothing can vouch for the hook.
	assert.equal(line(newHome()), "guard:OFF! SUMMONING DEMONS ▲ ~/dev/app");
});

test("statusline: an old result is not trusted when the self-test writes no new one", () => {
	const home = newHome();
	stub(home);
	writeState(home, "ok", 1000);
	assert.equal(line(home), "guard:OFF! SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(starts(home), 1);
});

test("statusline: a result that is due is tested again in the background, once", async () => {
	const home = newHome();
	stub(home);
	writeState(home, "ok", 200);
	assert.equal(line(home), "SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(await settle(home, 1), 1);
	// The first run has not written a result yet: no second run.
	assert.equal(line(home), "SUMMONING DEMONS ▲ ~/dev/app");
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(starts(home), 1);

	// A fail is tested again sooner, so a fix shows soon.
	const failed = newHome();
	stub(failed);
	writeState(failed, "fail", 40);
	assert.equal(line(failed), "guard:OFF! SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(await settle(failed, 1), 1);
	const recent = newHome();
	stub(recent);
	writeState(recent, "ok", 40);
	line(recent);
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(starts(recent), 0);
});

test("statusline: the off switch shows guard:off for that session", () => {
	const home = newHome();
	stub(home);
	assert.equal(line(home, { PI_DESTRUCTIVE_GUARD: "off" }), "guard:off SUMMONING DEMONS ▲ ~/dev/app");
	assert.equal(starts(home), 0);
});
