// summon-golem.sh with a temp HOME, fake terminal, anvil, pi-post, sleep,
// sandbox lane and sigil HTTP client. The tests run the typed runner themselves.
// Run: node --test scripts/.scripts/tests/summon-golem.test.mjs
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ADDRESS, PANE, expectCode, fixture, only } from "./summon-fixture.mjs";

const NAME = "test-task";
const WINDOW = `golem-${NAME}`;
const SPEC = "sample task-spec.md";
const GREEN = {
	passed: true, attempts: 2, branch: "work/test-task", commit: "0123456789abcdef",
	baseline: "green", contract: false, scope: true,
	gate: { source: "fixture", commands: ["npm test", "grep -E 'a b' check.txt"] },
};

function dispatch(f, flags = [], options, extra = []) {
	f.file(SPEC, "# Spec\n");
	return f.summon("golem", [...flags, NAME, SPEC, ...extra], options);
}

function runRunner(f, env = {}) {
	const filename = only(readdirSync(f.logs).filter((file) => file.endsWith(".runner.sh")));
	const runner = join(f.logs, filename);
	const send = only(f.terminal().filter(({ args }) => args[0] === "send"));
	assert.deepEqual(send.args, ["send", PANE]);
	assert.equal(send.stdin, `bash ${runner}`);
	assert.deepEqual(f.calls("anvil"), [], "dispatch must leave the runner to the pane");
	return f.run("bash", [runner], {
		env: { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: undefined, ...env },
	});
}

function ping(f, status, address = ADDRESS) {
	const post = only(f.calls("pi-post"));
	assert.deepEqual(post.args, ["send", "--to", address, "--from", `golem:${NAME}`]);
	assert.ok(post.stdin.startsWith(`golem ${NAME} (anvil) finished: exit ${status}. `), post.stdin);
	assert.ok(post.stdin.includes(`\nresult: ${f.logs}/`), post.stdin);
	assert.ok(post.stdin.includes(`\nlog: ${f.logs}/`), post.stdin);
	return post.stdin;
}

function outcome(f, status, passed, lane = "local") {
	const line = only(f.ledger("golem-result"));
	assert.deepEqual(line.split(" ").slice(1), ["kind=golem-result", `window=${WINDOW}`, `lane=${lane}`, `exit=${status}`, `passed=${passed}`]);
}

for (const { label, result, status, verdict, passed, weak = false, stop = false } of [
	{ label: "weak green", result: GREEN, status: 0, verdict: /passed=true attempts=2 branch=work\/test-task commit=0123456789ab baseline=green contract=false scope=true gate\[fixture\]=npm test; grep -E 'a b' check\.txt/, passed: "true", weak: true },
	{ label: "green with a contract", result: { ...GREEN, contract: true }, status: 0, verdict: /passed=true .*contract=true/, passed: "true" },
	{ label: "green on a red baseline", result: { ...GREEN, baseline: "red" }, status: 0, verdict: /passed=true .*baseline=red/, passed: "true" },
	{ label: "red", result: { ...GREEN, passed: false, commit: null, errors: "gate failed" }, status: 7, verdict: /passed=false .*commit=none.*\nerrors: gate failed/, passed: "false" },
	{ label: "no JSON", status: 3, verdict: /no JSON result/, passed: "?" },
	{ label: "interrupted", status: "interrupted", stop: true, verdict: /no JSON result/, passed: "?" },
]) {
	test(`runner posts one stdin ping and records one result: ${label}`, (t) => {
		const f = fixture(t);
		expectCode(dispatch(f, ["--local=test"]), 0);
		const r = runRunner(f, {
			FAKE_RESULT: result && JSON.stringify(result),
			FAKE_ANVIL_EXIT: stop ? "0" : String(status),
			FAKE_STOP_RUNNER: stop ? "1" : "0",
		});
		if (stop) assert.equal(r.signal, "SIGTERM", r.out + r.err);
		const body = ping(f, status);
		assert.match(body, verdict);
		assert.equal(body.includes("\nweak green:"), weak, body);
		outcome(f, status, passed);
		assert.deepEqual(f.terminal().filter(({ args }) => args[0] === "close-self").map(({ args }) => args),
			result ? [["close-self"]] : []);
	});
}

test("requires an address unless -R; an opted-out runner still logs its result", (t) => {
	const f = fixture(t);
	const noAddress = { env: { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: undefined } };
	const missing = dispatch(f, ["--local=test"], noAddress);
	expectCode(missing, 1);
	assert.match(missing.err, /no PI_SESSION_ADDRESS\/PI_SESSION_ID/);
	assert.deepEqual(f.terminal(), []);

	expectCode(dispatch(f, ["--local=test", "-R", "-k"], noAddress), 0);
	const r = runRunner(f, { FAKE_RESULT: JSON.stringify(GREEN) });
	expectCode(r, 0);
	assert.deepEqual(f.calls("pi-post"), []);
	assert.ok(!f.terminal().some(({ args }) => args[0] === "close-self"));
	outcome(f, 0, "true");
});

for (const { label, flags = [], env = {}, passed, closes } of [
	{ label: "-k keeps a red window", flags: ["-k"], passed: false, closes: false },
	{ label: "-R keeps a red window", flags: ["-R"], passed: false, closes: false },
	{ label: "-R closes a green window", flags: ["-R"], passed: true, closes: true },
	{ label: "an undelivered ping keeps a green window", env: { FAKE_POST_FAILS: "2" }, passed: true, closes: false },
	{ label: "a delivered fallback ping closes a red window", env: { FAKE_POST_FAILS: "1" }, passed: false, closes: true },
]) {
	test(`window: ${label}`, (t) => {
		const f = fixture(t);
		expectCode(dispatch(f, ["--local=test", ...flags]), 0);
		const r = runRunner(f, { FAKE_RESULT: JSON.stringify({ ...GREEN, passed }), FAKE_ANVIL_EXIT: passed ? "0" : "1", ...env });
		assert.equal(f.terminal().some(({ args }) => args[0] === "close-self"), closes, r.out + r.err);
		assert.equal(r.out.includes("Pane stays open"), !closes, r.out);
	});
}

test("falls back to the session ID and bakes it into the runner", (t) => {
	const f = fixture(t);
	expectCode(dispatch(f, ["--local=test"], { env: { PI_SESSION_ADDRESS: undefined, PI_SESSION_ID: "legacy-session" } }), 0);
	runRunner(f, { PI_SESSION_ADDRESS: "s-aaaaaaaaaaaa", FAKE_RESULT: JSON.stringify(GREEN) });
	ping(f, 0, "legacy-session");
});

test("scoped exports reach anvil, only their keys reach the ledger, and argv retains its boundaries", (t) => {
	const f = fixture(t);
	const extras = ["--verify", "npm run check && echo '$done'", "--scope", "src/a b.js", ""];
	const token = "private fixture value !$";
	expectCode(dispatch(f, ["--local=test", "-m", "luna", "-e", `TEST_TOKEN=${token}`, "-e", "TEST_LABEL=example"], {}, extras), 0);
	const row = only(f.ledger("golem"));
	assert.match(row, / env=TEST_TOKEN TEST_LABEL$/);
	expectCode(runRunner(f), 0);
	const anvil = only(f.calls("anvil"));
	assert.deepEqual(anvil.args, ["run", join(f.home, SPEC), "--model", "luna", "--json", "-v", "--reasoning", ...extras]);
	assert.equal(anvil.env.TEST_TOKEN, token);
	assert.equal(anvil.env.TEST_LABEL, "example");
	const ledger = readFileSync(join(f.logs, "summons.log"), "utf8");
	assert.ok(!ledger.includes(token), ledger);
	assert.ok(!ledger.includes("example"), ledger);
});

for (const [index, tool] of ["anvil", "node", "pnpm", "npm"].entries()) {
	test(`rejects a scoped PATH missing ${tool}`, (t) => {
		const f = fixture(t);
		for (const present of ["anvil", "node", "pnpm", "npm"].slice(0, index)) {
			f.file(`scoped-bin/${present}`, "#!/bin/sh\nexit 0\n", 0o755);
		}
		const r = dispatch(f, ["--local=test", "-e", `PATH=${join(f.home, "scoped-bin")}`]);
		expectCode(r, 2);
		assert.ok(r.err.includes(`does not resolve '${tool}'`), r.err);
		assert.deepEqual(f.terminal(), []);
	});
}

test("-S forwards a lowercase stream to open-window and rejects an invalid one", (t) => {
	const f = fixture(t);
	const invalid = dispatch(f, ["--local=test", "-S", "Bad Stream"]);
	expectCode(invalid, 2);
	assert.match(invalid.err, /-S takes lowercase words/);
	assert.deepEqual(f.terminal(), []);
	expectCode(dispatch(f, ["--local=test", "-S", "task-stream"]), 0);
	assert.deepEqual(only(f.terminal().filter(({ args }) => args[0] === "open-window")).args,
		["open-window", WINDOW, f.home, "task-stream"]);
});

test("sandbox refusal is fatal only with --sandbox and explains Mac fallback", (t) => {
	const f = fixture(t);
	f.fake(".dotfiles/scripts/sandbox/golem-request.mjs");
	const env = { FAKE_PLAN: JSON.stringify({ lane: "local", reason: "no --verify gate" }) };
	const required = dispatch(f, ["--sandbox"], { env });
	expectCode(required, 2);
	assert.match(required.err, /cannot go to the sandbox: no --verify gate/);
	assert.deepEqual(f.terminal(), []);
	const auto = dispatch(f, [], { env });
	expectCode(auto, 0);
	assert.match(auto.out, /lane: local -- no --verify gate/);
	assert.match(only(f.ledger("golem")), /lane=local why="no --verify gate"/);
	assert.equal(f.calls("golem-request.mjs").length, 2);
	assert.deepEqual(f.calls("anvil-sandbox.mjs"), []);
});

test("a bare --local is refused before any window opens", (t) => {
	const f = fixture(t);
	for (const flag of ["--local", "--local=", "--local=  "]) {
		const r = dispatch(f, [flag]);
		expectCode(r, 2);
		assert.match(r.err, /--local.*reason/);
	}
	assert.deepEqual(f.terminal(), []);
	assert.deepEqual(f.ledger("golem"), []);
});

test("--local=<why> logs the reason on the dispatch line", (t) => {
	const f = fixture(t);
	expectCode(dispatch(f, ['--local=rerun after "sandbox" void']), 0);
	assert.match(only(f.ledger("golem")), / lane=local why="--local: rerun after sandbox void" /);
});

test("--local skips the sandbox planner even when it could select a request", (t) => {
	const f = fixture(t);
	f.fake(".dotfiles/scripts/sandbox/golem-request.mjs");
	const env = { FAKE_PLAN: '{"lane":"sandbox","request":"unused.json"}' };
	const r = dispatch(f, ["--local=test"], { env });
	expectCode(r, 0);
	assert.match(r.out, /lane: local -- --local: test/);
	assert.deepEqual(f.calls("golem-request.mjs"), []);
});

test("an eligible dispatch uses the sandbox runner and records the sandbox lane", (t) => {
	const f = fixture(t);
	f.fake(".dotfiles/scripts/sandbox/golem-request.mjs");
	f.fake(".dotfiles/scripts/sandbox/anvil-sandbox.mjs");
	f.file("private/lanes/sandbox-golem.env", "export TEST_LANE=fixture-lane\n");
	const request = f.file("request.json", JSON.stringify({ localRepo: f.home, dispatchId: "fixture" }));
	const env = { FAKE_PLAN: JSON.stringify({ lane: "sandbox", request }) };
	const r = dispatch(f, [], { env });
	expectCode(r, 0);
	assert.match(r.out, /lane: sandbox/);
	expectCode(runRunner(f, { FAKE_RESULT: JSON.stringify(GREEN) }), 0);
	const controller = only(f.calls("anvil-sandbox.mjs"));
	assert.deepEqual(controller.args, [request]);
	assert.equal(controller.env.ANVIL_SUMMONER_ADDRESS, ADDRESS);
	assert.equal(controller.env.TEST_LANE, "fixture-lane");
	assert.equal(only(f.calls("golem-request.mjs")).env.TEST_LANE, "fixture-lane");
	assert.deepEqual(f.calls("anvil"), []);
	ping(f, 0);
	outcome(f, 0, "true", "sandbox");
});

for (const text of ["anvil: command not found", "No API key found"]) {
	test(`reports a golem startup error: ${text}`, (t) => {
		const f = fixture(t);
		const r = dispatch(f, ["--local=test"], { env: { FAKE_PANE_TEXT: text } });
		expectCode(r, 1);
		assert.match(r.err, /golem reported a startup error/);
		assert.ok(r.err.includes(text), r.err);
		assert.deepEqual(f.terminal().slice(1, 4).map(({ args }) => args),
			[["open-window", WINDOW, f.home], ["send", PANE], ["capture", PANE]]);
	});
}

test("-n prints a runner without opening a window or retaining the file", (t) => {
	const f = fixture(t);
	const r = dispatch(f, ["--local=test", "-n"]);
	expectCode(r, 0);
	assert.match(r.out, /dry-run: would open Rex window golem-test-task/);
	assert.match(r.out, /--- runner ---\n#!\/usr\/bin\/env bash/);
	assert.match(r.out, /^anvil run .*--model sol --json -v --reasoning/m);
	assert.deepEqual(f.terminal().map(({ args }) => args), [["backend"]]);
	assert.ok(!existsSync(f.logs) || readdirSync(f.logs).length === 0);
	assert.deepEqual(f.calls("anvil"), []);
	assert.deepEqual(f.calls("pi-post"), []);
});

test("-B @ opens the pinned map task and updates it without making sigil a gate", (t) => {
	const f = fixture(t);
	f.file(`dev/sigil/.rooms/pins/${ADDRESS}`, "project--branch\n");
	const r = dispatch(f, ["--local=test", "-B", "@"], { env: { FAKE_CURL_EXIT: "7" } });
	expectCode(r, 0);
	assert.match(r.err, /could not open map task/);
	const run = runRunner(f, { FAKE_RESULT: JSON.stringify(GREEN) });
	expectCode(run, 0);
	const requests = f.calls("curl");
	assert.equal(requests.length, 2);
	for (const request of requests) assert.match(request.args.at(-1), /\/maps\/map-project\/patch$/);
	const [opened, closed] = requests.map(({ stdin }) => only(JSON.parse(stdin).ops));
	assert.deepEqual(opened, { op: "upsert", id: WINDOW, kind: "task", title: `golem ${NAME}: sample task-spec`, status: "doing", detail: "dispatched" });
	assert.deepEqual(closed, { op: "upsert", id: WINDOW, status: "done", detail: "gate green; review pending" });
	assert.equal(readFileSync(join(f.home, "dev/sigil/.rooms/roles", ADDRESS), "utf8"), "summoner\n");
	ping(f, 0);
});
