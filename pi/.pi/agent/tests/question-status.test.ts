// Unit tests for extensions/question-status.ts (pure helpers only).
// Run: node --experimental-strip-types --test pi/.pi/agent/tests/question-status.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HEADER_LABELS, goalLine, messageOf, parseHeader, parseMenu } from "../extensions/question-status.ts";

const reply = [
	"The PR is approved, but the deploy freeze blocks the merge.",
	"",
	"- **Goal:** hosted remote familiars can clone private `vercel` repos.",
	"- **Where it stands:** the PR is approved; the freeze blocks the merge.",
	"- **This choice:** wait for the freeze to end, or ask for an exception.",
	"",
	"- a) **Wait for the freeze to end (recommended).** Auto-merge takes the PR later.",
	"- b) Ask the on-call for an exception.",
].join("\n");

test("reads the three labelled lines above a menu", () => {
	assert.deepEqual(parseHeader(reply), {
		goal: "hosted remote familiars can clone private `vercel` repos.",
		stands: "the PR is approved; the freeze blocks the merge.",
		choice: "wait for the freeze to end, or ask for an exception.",
	});
});

test("accepts plain and bold-label forms, in any case", () => {
	assert.equal(parseHeader("Goal: ship the rate limit\nThis choice: the threshold")?.goal, "ship the rate limit");
	assert.equal(parseHeader("**goal**: ship the rate limit")?.goal, "ship the rate limit");
	assert.equal(parseHeader("* **Where it stands:** tests pass\n* **Goal:** x y")?.stands, "tests pass");
});

test("no Goal line means no header", () => {
	assert.equal(parseHeader("Where it stands: done\nThis choice: merge or wait"), null);
	assert.equal(parseHeader("The goal: is not a label here"), null);
	assert.equal(parseHeader("a) one\nb) two"), null);
});

test("the last header in the reply wins", () => {
	assert.equal(parseHeader("Goal: first\n\na) x\nb) y\n\nGoal: second")?.goal, "second");
});

test("the Rex row starts with the goal and stays within 160 characters", () => {
	const row = messageOf(parseMenu(reply)!, parseHeader(reply));
	assert.match(row, /^hosted remote familiars can clone private vercel repos\. · Choose a-b; recommends \(a\) Wait for the freeze/);
	assert.ok(row.length <= 160);
	const long = messageOf(parseMenu(reply)!, { goal: "g".repeat(300) });
	assert.ok(long.length <= 160);
	assert.match(long, /… · Choose a-b/);
});

test("a menu without a header reads as before", () => {
	const menu = parseMenu("a) Build it (recommended)\nb) Stop here")!;
	assert.equal(messageOf(menu), "Choose a-b; recommends (a) Build it");
	assert.equal(messageOf(menu, null), "Choose a-b; recommends (a) Build it");
	assert.equal(messageOf(parseMenu("a) one\nb) two")!), "Choose a-b");
});

test("the line above the editor is one plain line", () => {
	assert.equal(goalLine({ goal: "keep **production** secrets\tout of PR workflows" }), "goal: keep production secrets out of PR workflows");
	assert.ok(goalLine({ goal: "g".repeat(300) }).length <= 116);
});

test("AGENTS.md asks for the labels the parser reads", () => {
	const rules = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
	for (const label of HEADER_LABELS) assert.ok(rules.includes(`\`${label}:\``), `AGENTS.md lacks \`${label}:\``);
});
