// Run: node --test ~/.dotfiles/pi/.pi/agent/extensions/destructive-guard/*.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("./claude-hook.mjs", import.meta.url));
const run = (call, env = {}) => {
	const r = spawnSync(process.execPath, [hook], { input: typeof call === "string" ? call : JSON.stringify({ cwd: "/tmp", ...call }), encoding: "utf8", env: { ...process.env, PI_DESTRUCTIVE_GUARD: "", ...env } });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};

test("a confirm hit asks, and a Claude Code shell command names the ! prefix", () => {
	const out = run({ tool_name: "Bash", tool_input: { command: "pnpm db:migrate" } });
	assert.equal(out.permissionDecision, "ask");
	assert.match(out.permissionDecisionReason, /^destructive-guard \(db-migrate\): .+\. If this session cannot ask, give the user the exact command, ready to run with the `!` prefix/);
});

test("the ! prefix is not offered where it does not apply", () => {
	// fx has no ! prefix; a file edit is not a command.
	const fx = run({ tool_name: "shell", tool_input: { command: "pnpm db:migrate" } });
	assert.equal(fx.permissionDecision, "ask");
	assert.doesNotMatch(fx.permissionDecisionReason, /prefix/);
	// ! runs in the session: a credential read there puts the contents in the transcript.
	const secret = run({ tool_name: "Bash", tool_input: { command: "cat ~/.aws/credentials" } });
	assert.equal(secret.permissionDecision, "ask");
	assert.match(secret.permissionDecisionReason, /^destructive-guard \(secret-read\)/);
	assert.doesNotMatch(secret.permissionDecisionReason, /prefix/);
	const edit = run({ tool_name: "Write", tool_input: { file_path: "/tmp/app/.env.local", content: "A=1" } });
	assert.equal(edit.permissionDecision, "ask");
	assert.doesNotMatch(edit.permissionDecisionReason, /prefix/);
});

test("a never hit denies with its own reason", () => {
	const hint = run({ tool_name: "Bash", tool_input: { command: "stow ." } });
	assert.equal(hint.permissionDecision, "deny");
	assert.match(hint.permissionDecisionReason, /^destructive-guard \(stow-all\): .+Stow the packages you need/);
	const blocked = run({ tool_name: "Bash", tool_input: { command: "rm -rf /" } });
	assert.equal(blocked.permissionDecision, "deny");
	assert.match(blocked.permissionDecisionReason, /Never run by an agent here; the user runs it by hand\.$/);
	assert.doesNotMatch(blocked.permissionDecisionReason, /prefix/);
});

test("no hit and the off switch allow by saying nothing", () => {
	assert.equal(run({ tool_name: "Bash", tool_input: { command: "git status" } }), null);
	assert.equal(run({ tool_name: "Bash", tool_input: { command: "pnpm db:migrate" } }, { PI_DESTRUCTIVE_GUARD: "off" }), null);
});

test("a payload the hook cannot read allows the call, and says so", () => {
	// Exit 1 is Claude Code's non-blocking error: the call goes ahead and the
	// stderr line is shown. Exit 2 would block, so it must never be 2.
	for (const input of ["not json", "", "null"]) {
		const r = spawnSync(process.execPath, [hook], { input, encoding: "utf8", env: { ...process.env, PI_DESTRUCTIVE_GUARD: "" } });
		assert.equal(r.status, 1, input);
		assert.equal(r.stdout, "", input);
		assert.match(r.stderr, /^destructive-guard: the hook failed and did not check this call: .+\n$/, input);
	}
});

test("fx's hook command asks when the guard works, and says so when it does not", () => {
	const config = JSON.parse(readFileSync(new URL("../../../../../fx/.fx/hooks.json", import.meta.url), "utf8"));
	const { command } = config.hooks.PreToolUse[0].hooks[0];
	const home = mkdtempSync(join(tmpdir(), "fx-guard-"));
	const dir = join(home, ".pi/agent/extensions/destructive-guard");
	const input = JSON.stringify({ cwd: "/tmp", tool_name: "shell", tool_input: { command: "pnpm db:migrate" } });
	const fx = () => spawnSync("sh", ["-c", command], { input, encoding: "utf8", env: { ...process.env, HOME: home, PI_DESTRUCTIVE_GUARD: "" } });
	try {
		// fx runs the call after exit 1 and shows the first line of stderr only.
		const missing = fx();
		assert.equal(missing.status, 1);
		assert.match(missing.stderr, /^destructive-guard is OFF/);

		mkdirSync(dirname(dir), { recursive: true });
		cpSync(dirname(hook), dir, { recursive: true });
		const works = fx();
		assert.equal(works.status, 0, works.stderr);
		assert.equal(JSON.parse(works.stdout).hookSpecificOutput.permissionDecision, "ask");

		writeFileSync(join(dir, "match.mjs"), "throw new Error('bad edit');\n");
		const broken = fx();
		assert.equal(broken.status, 1);
		assert.match(broken.stderr, /^destructive-guard is OFF/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
