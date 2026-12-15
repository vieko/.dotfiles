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
		encoding: "utf8", env: { ...process.env, HOME: h, PI_CODING_AGENT_DIR: join(h, ".pi/agent") },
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
