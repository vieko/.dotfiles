// Run: node --experimental-strip-types --test pi/.pi/agent/tests/lookup-batch.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTracker, isLookup, reminder } from "../extensions/lookup-batch.ts";

const bash = (command: string) => ({ name: "bash", arguments: { command } });
const read = { name: "read", arguments: { path: "a.ts" } };

test("isLookup: reads and read-only shell and git commands", () => {
	for (const call of [read, bash("cd repo && rg -n foo src"), bash("ls -la"), bash("sed -n 1,40p a.ts"), bash("git -C repo log --oneline | head"), bash("git status -sb")]) {
		assert.equal(isLookup(call), true, JSON.stringify(call));
	}
});

test("isLookup: writes, runs, waits and other tools are not lookups", () => {
	for (const call of [
		bash("git add -A && git commit -m x"), bash("git fetch -q origin main"), bash("pnpm --filter app test"), bash("sleep 30; tail -3 run.log"),
		bash("gh pr view 1"), bash("node script.mjs | head"), bash("cat > f <<'EOF'\nx\nEOF"), bash("sed -i '' s/a/b/ f"), bash("echo hi"),
		{ name: "edit", arguments: {} }, { name: "codemode", arguments: {} },
	]) {
		assert.equal(isLookup(call), false, JSON.stringify(call));
	}
});

test("a reminder is due at the second consecutive single lookup, once per run", () => {
	const t = createTracker();
	assert.equal(t.turn([read]), null);
	assert.equal(t.turn([bash("rg foo")]), 2);
	assert.equal(t.turn([read]), null);
	assert.equal(t.turn([read]), null);
});

test("a turn with two calls, a non-lookup call, or a user prompt ends the run", () => {
	type Tracker = ReturnType<typeof createTracker>;
	for (const breakRun of [(t: Tracker) => t.turn([read, read]), (t: Tracker) => t.turn([bash("pnpm test")]), (t: Tracker) => t.turn([]), (t: Tracker) => t.prompt()]) {
		const t = createTracker();
		assert.equal(t.turn([read]), null);
		assert.equal(breakRun(t) ?? null, null);
		assert.equal(t.turn([read]), null);
		assert.equal(t.turn([read]), 2);
	}
});

test("the next reminder waits for the cooldown, and a session gets at most max", () => {
	const t = createTracker({ after: 2, cooldown: 5, max: 2 });
	const pair = () => [t.turn([read]), t.turn([read])][1];
	const gap = (n: number) => { for (let i = 0; i < n; i++) t.turn([]); };
	assert.equal(pair(), 2);
	gap(1);
	assert.equal(pair(), null, "inside the cooldown");
	gap(5);
	assert.equal(pair(), 2);
	gap(10);
	assert.equal(pair(), null, "max reached");
});

test("the reminder names the run length and both ways to batch", () => {
	assert.match(reminder(2), /last 2 turns .* several tool calls in one reply, or one codemode script/);
});
