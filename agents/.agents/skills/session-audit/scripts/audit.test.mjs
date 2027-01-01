#!/usr/bin/env node
// Deterministic integration checks with an isolated session directory.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const home = mkdtempSync(join(tmpdir(), "session-audit-test-"));
const sessionsDir = join(home, ".pi/agent/sessions/--fixture--");
mkdirSync(sessionsDir, { recursive: true });
const freeze = join(home, "freeze.cjs");
writeFileSync(freeze, "Date.now = () => Date.parse('2026-10-11T16:00:00Z');\n");
const script = fileURLToPath(new URL("./audit.mjs", import.meta.url));
const entry = (id, type, fields, timestamp = "2026-10-10T16:00:00Z") => ({ id, type, timestamp, ...fields });
const user = (id, text, timestamp) => entry(id, "message", {
	message: { role: "user", content: [{ type: "text", text }] },
}, timestamp);
const assistant = (id) => entry(id, "message", { message: {
	role: "assistant", model: "fixture", content: [], stopReason: "stop",
	usage: { input: 10, cacheRead: 0, cacheWrite: 0, output: 1,
		cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } },
} });
const report = "Message from pi session worker:\n\nCompleted the task.\nVerification: node --test passes.\nDeviations: none.\n" + "x".repeat(2200);
const first = user("u1", "  one\n\tlookup  " + "a".repeat(400), "2026-10-01T16:00:00Z");
const received = entry("r1", "custom_message", { customType: "pi-post", content: report });
const rows = [first, user("u2", "second prompt"), user("u3", "third prompt"), received,
	entry("r2", "custom_message", { customType: "pi-post", content: [
		{ type: "text", text: "Message from pi session reviewer:\nCompleted review. Verified check: PASS." },
	] }),
	entry("r3", "custom_message", { customType: "other", content: report }),
	entry("r4", "custom_message", { customType: "pi-post", content: "Message from process: not a session" }),
	entry("t1", "message", { message: { role: "toolResult", content: [{ type: "text", text: report }] } }),
	entry("r5", "custom_message", { customType: "pi-post", content: "Message from pi session fam-test:\nAck: verification passes; report back when done." }),
	entry("r6", "custom_message", { customType: "pi-post", content: "Message from pi session another:\nBlocked: command fails with ENOENT." }),
	entry("r7", "custom_message", { customType: "pi-post", content: "Message from pi session fam-test:\nVerification: node --test PASS. Deviations: none." }),
	entry("r8", "custom_message", { customType: "pi-post", content: "Message from pi session fam-test:\nPlease implement the task.\nCompleted should head your report." }),
	entry("r9", "custom_message", { customType: "pi-post", content: "Message from pi session fam-test:\nStep 2 implemented; checks in progress. Commit pushed." }),
	entry("r10", "custom_message", { customType: "pi-post", content: "Message from pi session worker:\nanvil review, relayed from user.\nReport back with the completed changes." }),
	entry("r11", "custom_message", { customType: "pi-post", content: "Message from pi session worker:\nThe previous task is complete.\nNext task: implement a change." }),
	entry("r12", "custom_message", { customType: "pi-post", content: "Message from pi session worker:\nGTMENG-12 follow-up complete; committed locally." }),
	entry("r13", "custom_message", { customType: "pi-post", content: "Message from pi session worker:\nREPORT: test audit lane -- DONE.\nVerification: ledger parsed." }),
	entry("s1", "custom", { customType: "sigil-map-run", data: { at: Date.parse("2026-10-10T16:00:00Z"), map: "fixture", model: "gateway/google/flash", cost: 0.004, input: 12000, output: 300, ms: 2000, ops: 3, applied: 2, rejected: ["bad id"] } }),
	entry("s2", "custom", { customType: "sigil-map-run", data: { at: Date.parse("2026-10-10T16:05:00Z"), map: "fixture", error: "server unreachable" } }),
	entry("g1", "custom", { customType: "guard", data: { rule: "generated-file", tier: "never", tool: "edit", outcome: "hint" } }),
	entry("g2", "custom", { customType: "guard", data: { rule: "generated-file", tier: "never", tool: "bash", outcome: "hint" } }),
	entry("g3", "custom", { customType: "guard", data: { rule: "git-force-push", tier: "confirm", tool: "bash", outcome: "declined" } }),
	assistant("a1")];
writeFileSync(join(sessionsDir, "2026-10-10T16-00-parent.jsonl"), rows.map(x => JSON.stringify(x)).join("\n"));
// A fork inherits entries, but its sample must retain the original opener.
writeFileSync(join(sessionsDir, "2026-10-11T16-00-child.jsonl"), [first, received, user("u4", "fork follow-up"), assistant("a2")].map(x => JSON.stringify(x)).join("\n"));
let runNumber = 0;
const run = (extra = [], h = home) => {
	const outputPath = join(h, `output-${runNumber++}.json`);
	const result = spawnSync(process.execPath, ["--require", freeze, script, "--since", "7d", "--json", outputPath, ...extra], {
		encoding: "utf8", env: { ...process.env, HOME: h, PI_CODING_AGENT_DIR: join(h, ".pi/agent"), CLAUDE_CONFIG_DIR: join(h, ".claude") },
	});
	return { ...result, jsonText: result.status === 0 ? readFileSync(outputPath, "utf8") : null };
};

test("prompt extraction changes only opted-in JSON session fields", () => {
	const plain = run();
	const sampled = run(["--prompts", "2"]);
	assert.equal(plain.status, 0, plain.stderr);
	assert.equal(sampled.status, 0, sampled.stderr);
	assert.equal(plain.stdout, sampled.stdout);
	const data = JSON.parse(sampled.jsonText);
	assert.equal(data.sessions.length, 2);
	const [parent, child] = data.sessions;
	assert.equal(parent.prompts.length, 2);
	assert.equal(parent.prompts[0].length, 300);
	assert.ok(parent.prompts[0].startsWith(" one lookup "));
	assert.equal(parent.prompts[1], "second prompt");
	assert.deepEqual(child.prompts, [parent.prompts[0], "fork follow-up"]);
	assert.deepEqual(parent.reports, [report.slice(0, 2000), "Message from pi session reviewer:\nCompleted review. Verified check: PASS.",
		"Message from pi session another:\nBlocked: command fails with ENOENT.",
		"Message from pi session fam-test:\nVerification: node --test PASS. Deviations: none.",
		"Message from pi session worker:\nGTMENG-12 follow-up complete; committed locally.",
		"Message from pi session worker:\nREPORT: test audit lane -- DONE.\nVerification: ledger parsed."]);
	assert.deepEqual(child.reports, [report.slice(0, 2000)]);
	for (const s of data.sessions) { delete s.prompts; delete s.reports; }
	assert.equal(JSON.stringify(data, null, 1), plain.jsonText);
});

test("invalid prompt counts fail before auditing", () => {
	for (const value of ["0", "-1", "1.5", "no", "Infinity"]) {
		const result = run(["--prompts", value]);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /expected a positive integer/);
	}
	assert.notEqual(run(["--prompts"]).status, 0);
});

test("sigil observer runs are summed outside session spend", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	const json = JSON.parse(r.jsonText);
	assert.equal(json.sigilRuns.length, 2);
	assert.equal(json.sigilRuns[0].cost, 0.004);
	assert.equal(json.sigilRuns[1].error, "server unreachable");
	assert.match(r.stdout, /## Sigil observer \(`sigil-map-run` entries: 2\)/);
	assert.match(r.stdout, /Spend \$0\.004 .*applied 2, rejected 1, unparsed replies 0, errors 1\./);
	assert.match(r.stdout, /By map: fixture \(flash\)=1 \(\$0\.004\), fixture \(\?\)=1 \(\$0\.000\)\./);
});

test("learning signals: corrections and skill trigger misses", () => {
	const h = mkdtempSync(join(tmpdir(), "session-audit-learn-"));
	const dir = join(h, ".pi/agent/sessions/--learn--");
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(h, ".agents/skills/demo"), { recursive: true });
	writeFileSync(join(h, ".agents/skills/demo/SKILL.md"), '---\nname: demo\ndescription: >-\n  Use when the user says "run the demo" or "demo"\n---\n');
	const errored = entry("e1", "message", { message: { role: "assistant", model: "fixture", content: [], stopReason: "error" } });
	const read = entry("rd", "message", { message: { role: "assistant", model: "fixture", stopReason: "stop",
		content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "/x/demo/SKILL.md" } }] } });
	const missed = [user("m1", "please run the demo now"), assistant("ma"), user("m2", "don't we have a script for that?"),
		user("m3", "you should push it"), errored, user("m4", "no, keep going"), user("m5", "try again"),
		user("m6", "could you show me the UI?"), user("m7", "a".repeat(600) + " run the demo")];
	const hit = [user("h1", "run the demo"), read, user("h2", "sent it already")];
	writeFileSync(join(dir, "2026-10-10T16-00-miss.jsonl"), missed.map((x) => JSON.stringify(x)).join("\n"));
	writeFileSync(join(dir, "2026-10-10T17-00-hit.jsonl"), hit.map((x) => JSON.stringify({ ...x, id: `h-${x.id}` })).join("\n"));
	const r = run([], h);
	assert.equal(r.status, 0, r.stderr);
	const json = JSON.parse(r.jsonText);
	assert.deepEqual(json.corrections.map((c) => [c.text, c.retry]), [
		["don't we have a script for that?", false], ["you should push it", false], ["no, keep going", true], ["try again", true], ["sent it already", false]]);
	assert.deepEqual(json.skillTriggers.map((t) => [t.skill, t.phrase, t.loaded]), [["demo", "run the demo", false], ["demo", "run the demo", true]]);
	assert.match(r.stdout, /Corrections: 3 typed follow-up prompts .* Retries .*: 2\./);
	assert.match(r.stdout, /Missed, by skill: demo=1 \("run the demo"\)/);
});

test("guard hits are counted by rule and outcome", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	const json = JSON.parse(r.jsonText);
	assert.equal(json.guards.length, 3);
	assert.deepEqual(json.guards.map((g) => g.repeat), [true, false, false]);
	assert.match(r.stdout, /## Guard hits \(destructive-guard `guard` entries: 3\)/);
	assert.match(r.stdout, /- generated-file: 2 hits in 1 dirs; hint=2; hit again later in the same file: 1/);
	assert.match(r.stdout, /- git-force-push: 1 hits in 1 dirs; declined=1; hit again later in the same file: 0/);
});

test("time: durations, lookup runs and sleep chains", () => {
	const h = mkdtempSync(join(tmpdir(), "session-audit-time-"));
	const dir = join(h, ".pi/agent/sessions/--time--");
	mkdirSync(dir, { recursive: true });
	const at = (min) => new Date(Date.parse("2026-10-10T16:00:00Z") + min * 60_000).toISOString();
	let n = 0;
	const turn = (min, calls, stopReason = "toolUse") => entry(`ta${n++}`, "message", { message: {
		role: "assistant", model: "fixture", stopReason, durationMs: 2000,
		content: calls.map(([name, command], i) => ({ type: "toolCall", id: `c${n}-${i}`, name, arguments: { command } })),
		usage: { input: 10, cacheRead: 0, cacheWrite: 0, output: 1, cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } },
	} }, at(min));
	const result = (min, of, durationMs) => entry(`tr${n++}`, "message", { message: {
		role: "toolResult", toolCallId: of.message.content[0].id, content: [{ type: "text", text: "ok" }], durationMs,
	} }, at(min));
	const rows = [user("tu1", "start", at(0))];
	const step = (min, call, ms) => {
		const a = turn(min, [call]);
		rows.push(a, result(min, a, ms));
	};
	step(1, ["read"], 100);
	step(2, ["bash", "cd repo && rg -n foo src"], 300);
	step(3, ["bash", "git -C repo log --oneline | head"], 200);
	step(4, ["bash", "git add -A && git commit -m x"], 400);
	step(5, ["bash", "sleep 30; gh pr checks 1"], 30_000);
	step(6, ["bash", "sleep 30; tail -3 run.log"], 30_000);
	step(7, ["bash", "pnpm --filter app test"], 60_000);
	rows.push(turn(8, [], "stop"), user("tu2", "thanks, next", at(10)), turn(11, [["read"], ["bash", "ls"]]));
	writeFileSync(join(dir, "2026-10-10T16-00-time.jsonl"), rows.map((x) => JSON.stringify(x)).join("\n"));
	const r = run([], h);
	assert.equal(r.status, 0, r.stderr);
	const t = JSON.parse(r.jsonText).time;
	assert.equal(t.modelMs, 18_000);
	assert.equal(t.toolMs, 121_000);
	assert.deepEqual([t.replies, t.replyMs], [1, 120_000]);
	assert.deepEqual([t.one, t.many, t.none], [7, 1, 1]);
	assert.deepEqual([t.lookTurns, t.lookRuns, t.lookRunTurns], [3, 1, 3]);
	assert.deepEqual(t.byModel, { fixture: { turns: 9, many: 1, look: 3, runs: 1, runTurns: 3 } });
	assert.deepEqual([t.sleepCalls, t.sleepMs, t.sleepGh, t.sleepChains, t.sleepChainTurns], [2, 60_000, 1, 1, 2]);
	assert.deepEqual(Object.fromEntries(Object.entries(t.bashCats).map(([k, v]) => [k, v.n])), { lookup: 1, git: 2, sleep: 2, tests: 1 });
	assert.match(r.stdout, /One batch per run removes at most 2 turns \(22% of turns\)\./);
	assert.match(r.stdout, /Sleep: 2 bash calls with `sleep`, 0\.0h .* 1 of them call `gh`/);
});

test("time: sessions without durations print a note", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /## Time\nNo durations recorded/);
});

test("Claude Code guard hits come from hook answers and what the harness did with them", () => {
	const h = mkdtempSync(join(tmpdir(), "session-audit-claude-"));
	mkdirSync(join(h, ".pi/agent/sessions/--fixture--"), { recursive: true });
	const proj = join(h, ".claude/projects/-home-u-dev-app");
	mkdirSync(join(proj, "s1/subagents"), { recursive: true });
	const answer = (id, decision, reason, timestamp = "2026-10-10T16:00:00Z") => ({
		type: "attachment", timestamp,
		attachment: { type: "hook_success", hookName: "PreToolUse:Bash", toolUseID: id, hookEvent: "PreToolUse",
			stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }) },
	});
	const result = (id, permissionDecision, text = "x") => ({
		type: "user", timestamp: "2026-10-10T16:00:01Z", permissionDecision,
		message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: text }] },
	});
	const denied = { decision: "reject", source: "config", reasonType: "asyncAgent", reasonCode: "hook:PreToolUse" };
	const migrate = "destructive-guard (db-migrate): applies a schema change to whichever DB DATABASE_URL points at.";
	const main = [
		answer("old", "ask", migrate, "2026-09-01T16:00:00Z"), // before the window
		answer("t1", "ask", migrate), result("t1", denied),
		answer("t2", "ask", "destructive-guard (vercel-flags): this changes a feature flag."),
		result("t2", { decision: "accept", source: "user_temporary", grantScope: "once", reasonCode: "hook:PreToolUse" }),
		answer("t3", "ask", migrate), result("t3", { decision: "reject", source: "config", reasonType: "other" }),
		// A deny has no attachment row, only the result.
		result("t4", { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse", hookFraming: { lead: "PreToolUse:Edit hook error: " } },
			"PreToolUse:Edit hook error: destructive-guard (generated-file): x is generated by a setup script. Edit the base file."),
		result("t7", { decision: "reject", source: "hook", reasonType: "hook" }, "PreToolUse:Bash hook error: destructive-guard (rm-root): recursive delete of /. Never run by an agent here; the user runs it by hand."),
		result("t8", { decision: "reject", source: "hook", reasonType: "hook" }, "PreToolUse:Bash hook error: another hook said no"),
		answer("t5", "ask", "destructive-guard (git-clean): git clean -f deletes untracked files."),
		result("t5", { decision: "reject", source: "user" }),
		// A row that quotes a hook answer in its text is not a hit.
		result("t9", { decision: "accept", source: "config" }, JSON.stringify(answer("t9", "ask", migrate))),
		answer("other", "ask", "some other hook: not the guard"),
	];
	writeFileSync(join(proj, "s1.jsonl"), main.map((x) => JSON.stringify(x)).join("\n"));
	// A subagent file: one copied row (counted once) and one hit of its own.
	writeFileSync(join(proj, "s1/subagents/agent-a.jsonl"), [answer("t1", "ask", migrate), result("t1", denied), answer("t6", "ask", migrate), result("t6", denied)].map((x) => JSON.stringify(x)).join("\n"));
	const r = run([], h);
	assert.equal(r.status, 0, r.stderr);
	const hits = JSON.parse(r.jsonText).claudeGuards;
	assert.deepEqual(hits.map((g) => [g.rule, g.tier, g.outcome, g.repeat, g.subagent]), [
		["db-migrate", "confirm", "no-ui", true, false],
		["vercel-flags", "confirm", "approved", false, false],
		["db-migrate", "confirm", "no-ui", false, false],
		["generated-file", "never", "hint", false, false],
		["rm-root", "never", "blocked", false, false],
		["git-clean", "confirm", "declined", false, false],
		["db-migrate", "confirm", "no-ui", false, true],
	]);
	assert.deepEqual(hits.map((g) => g.tool), ["Bash", "Bash", "Bash", "Edit", "Bash", "Bash", "Bash"]);
	assert.ok(hits.every((g) => g.dir === "dev-app"));
	assert.match(r.stdout, /### Claude Code \(PreToolUse hook answers: 7\)/);
	assert.match(r.stdout, /Asked and answered: 2 \(approved 1\)\. Nobody could answer \(`no-ui`\): 3\. In subagents: 1\./);
	assert.match(r.stdout, /- db-migrate: 3 hits in 1 dirs; no-ui=3; hit again later in the same file: 1/);
	// No transcripts at all: the section says so and the run still passes.
	assert.match(run().stdout, /### Claude Code \(PreToolUse hook answers: 0\)\nNone in this window/);
});

test("Claude Code guard hook errors and timeouts are counted as unchecked calls", () => {
	const h = mkdtempSync(join(tmpdir(), "session-audit-claude-fail-"));
	mkdirSync(join(h, ".pi/agent/sessions/--fixture--"), { recursive: true });
	const proj = join(h, ".claude/projects/-home-u-dev-app");
	mkdirSync(proj, { recursive: true });
	const guard = 'f=$HOME/.pi/agent/extensions/destructive-guard/claude-hook.mjs; node "$f" || { exit 1; }';
	// The row shapes Claude Code 2.1.358 wrote for an exit 1 and for a hook past its limit.
	const row = (id, fields, timestamp = "2026-10-10T16:00:00Z") => ({
		type: "attachment", timestamp,
		attachment: { hookName: "PreToolUse:Bash", toolUseID: id, hookEvent: "PreToolUse", command: guard, ...fields },
	});
	const error = (id, fields = {}, timestamp) => row(id, { type: "hook_non_blocking_error", exitCode: 1, durationMs: 40, stdout: "", stderr: "Failed with non-blocking status code: file:///home/u/.pi/agent/extensions/destructive-guard/match.mjs:1\nexport const checkToolCall = (;\n                               ^\n\nSyntaxError: Unexpected token ';'\n    at compileSourceTextModule (node:internal/modules/esm/utils:346:16)\n\nNode.js v24.1.0\ndestructive-guard is OFF: the hook exited 1 (/home/u/.pi/agent/extensions/destructive-guard/claude-hook.mjs)", ...fields }, timestamp);
	const cancelled = (id, fields = {}) => row(id, { type: "hook_cancelled", durationMs: 5012, timeoutMs: 5000, timedOut: true, ...fields });
	writeFileSync(join(proj, "s1.jsonl"), [
		error("old", {}, "2026-09-01T16:00:00Z"), // before the window
		error("e1"), error("e2"),
		// An uncaught throw: the code frame has "Error" in it too, and is not the error.
		error("e7", { stderr: 'Failed with non-blocking status code: file:///x/claude-hook.mjs:1\nthrow new Error("boom");\n      ^\n\nError: boom\n    at file:///x/claude-hook.mjs:1:7' }),
		error("e3", { exitCode: 127, stderr: "Failed with non-blocking status code: /bin/sh: line 1: node: command not found" }),
		cancelled("c1"),
		cancelled("c2", { timedOut: false }), // the user's interrupt
		error("e4", { command: "some-other-hook.sh" }),
		error("e5", { hookEvent: "PostToolUse", hookName: "PostToolUse:Bash" }),
		// A row that quotes a failure in its text is not one.
		{ type: "user", timestamp: "2026-10-10T16:00:01Z", message: { role: "user", content: [{ tool_use_id: "q", type: "tool_result", content: JSON.stringify(error("e6")) }] } },
	].map((x) => JSON.stringify(x)).join("\n"));
	// A resumed session copies rows into a new file.
	writeFileSync(join(proj, "s2.jsonl"), [error("e1"), cancelled("c1")].map((x) => JSON.stringify(x)).join("\n"));
	const r = run([], h);
	assert.equal(r.status, 0, r.stderr);
	const fails = JSON.parse(r.jsonText).claudeHookFailures;
	assert.deepEqual(fails.map((f) => [f.kind, f.exitCode, f.tool, f.dir]), [
		["error", 1, "Bash", "dev-app"], ["error", 1, "Bash", "dev-app"], ["error", 1, "Bash", "dev-app"], ["error", 127, "Bash", "dev-app"], ["timeout", null, "Bash", "dev-app"],
	]);
	assert.equal(fails[2].detail, "Error: boom");
	// node's own stderr shape for a syntax error: the code frame comes first.
	assert.equal(fails[0].detail, "SyntaxError: Unexpected token ';'");
	assert.match(r.stdout, /### Claude Code \(PreToolUse hook answers: 0\)\nNone in this window[^\n]*\nHook failures, each a call that went ahead unchecked: 5 \(errors 4, timeouts 1\) in 1 dirs, /);
	assert.match(r.stdout, /- error x2: exit 1: SyntaxError: Unexpected token ';'\n- error x1: exit 1: Error: boom\n- error x1: exit 127: \/bin\/sh: line 1: node: command not found\n- timeout x1: cancelled after 5012 ms at most/);
	// No failures: the section says zero.
	assert.match(run().stdout, /None in this window[^\n]*\nHook failures \(errors and timeouts\): 0\./);
});
