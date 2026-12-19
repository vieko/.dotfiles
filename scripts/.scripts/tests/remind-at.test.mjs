// remind-at.sh resume paths against a stand-in rex CLI, in a temporary HOME:
// no Rex server, no pi and no alert is touched. The script needs macOS
// (launchd, plutil), so the tests skip elsewhere.
// Run: node --test scripts/.scripts/tests/remind-at.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "remind-at.sh");
const skip = process.platform === "darwin" ? false : "remind-at.sh needs macOS";
const addressOf = (sid) => `s-${createHash("sha256").update(`session\0${sid}`).digest("hex").slice(0, 12)}`;

// Logs each call. `new` answers with a session id and marks pi as running:
// it writes this test's pid (a node process) to the pi-post record the
// script waits for, as a started pi does.
const FAKE_REX = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_REX_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "--autostart=false") args.shift();
const say = (o) => console.log(JSON.stringify(o));
if (args[0] === "-C") { process.exit(0); }
switch (args[0]) {
  case "server": process.exit(process.env.FAKE_REX_DOWN ? 1 : 0);
  case "ls": say({ sessions: process.env.FAKE_REX_PLACE ? [{ session_id: "session:live" }] : [] }); break;
  case "do": if (process.env.FAKE_REX_PLACE) console.log('"block:7 window:3"'); break;
  case "focus": break;
  case "client": say({ clients: [{ client_id: "client:1", info: { kind: "app" } }] }); break;
  case "new": {
    const cmd = args[args.length - 1];
    const sid = cmd.match(/--session-id ([0-9a-f-]+)/)?.[1];
    const addr = sid
      ? "s-" + crypto.createHash("sha256").update("session\\0" + sid).digest("hex").slice(0, 12)
      : process.env.FAKE_REX_ADDR;
    if (addr && !process.env.FAKE_REX_PI_FAILS) {
      const file = path.join(process.env.HOME, ".pi/agent/post/registry", addr + ".json");
      const rec = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      fs.writeFileSync(file, JSON.stringify({ ...rec, pid: Number(process.env.FAKE_REX_PID) }));
    }
    say({ session_id: "session:new" });
    break;
  }
  default: console.error("fake rex: unexpected: " + args.join(" ")); process.exit(64);
}
`;

// A HOME with one pi-post record (offline unless `pid`), and its session
// file unless `file: false`.
function home({ file = true, pid } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "remind-at-"));
	const sid = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001";
	const addr = addressOf(sid);
	const cwd = join(dir, "work");
	for (const d of ["work", "scratch/logs", ".pi/agent/post/registry", ".pi/agent/sessions/--work--", ".local/state/reminders"])
		mkdirSync(join(dir, d), { recursive: true });
	writeFileSync(join(dir, ".pi/agent/post/registry", `${addr}.json`), JSON.stringify({ sessionId: sid, cwd, name: "old-session", ...(pid ? { pid } : {}) }));
	const sessionFile = join(dir, ".pi/agent/sessions/--work--", `2026-12-19T00-00-00-000Z_${sid}.jsonl`);
	if (file) {
		const turn = { type: "message", message: { role: "assistant", provider: "prov", model: "mod", usage: { totalTokens: 250000 } } };
		writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id: sid, cwd })}\n${JSON.stringify(turn)}\n`);
	}
	writeFileSync(join(dir, "rex"), FAKE_REX);
	chmodSync(join(dir, "rex"), 0o755);
	return { dir, sid, addr, cwd, sessionFile };
}

// A fired reminder for the record: the state files that --resume reads.
function reminder(h, slug, { fresh = false } = {}) {
	const state = join(h.dir, ".local/state/reminders");
	writeFileSync(join(state, `${slug}.meta`), `TITLE=title\nASK=ask\nTARGET=${h.addr}\nDUE=1\nNODE=${process.execPath}\n`);
	writeFileSync(join(state, `${slug}.txt`), "the brief text");
	if (fresh) writeFileSync(join(state, `${slug}.fresh`), "250000|prov|mod|high\n");
	return state;
}

function run(h, args, env = {}) {
	const log = join(h.dir, "rex.log");
	const base = {
		PATH: process.env.PATH,
		HOME: h.dir,
		OSTYPE: "darwin",
		REMIND_REX_BIN: join(h.dir, "rex"),
		FAKE_REX_LOG: log,
		FAKE_REX_ADDR: h.addr,
		FAKE_REX_PID: String(process.pid),
	};
	const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...base, ...env }, encoding: "utf8", input: "" });
	const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
	return { code: r.status, out: r.stdout, err: r.stderr, calls, news: calls.filter((c) => c.includes("new")) };
}
const slug = `remind-at-test-${process.pid}`;

test("--open resumes an offline session in a new Rex session", { skip }, () => {
	const h = home();
	const r = run(h, ["--open", h.addr, "my-label"]);
	assert.equal(r.code, 0, r.err);
	assert.equal(r.out.trim(), "[OK] resumed offline session old-session in Rex session my-label");
	assert.equal(r.news.length, 1);
	const [call] = r.news;
	assert.deepEqual(call.slice(0, 7), ["--autostart=false", "new", "my-label", "--cwd", h.cwd, "--json", "--"]);
	assert.match(call.at(-1), /\/\.pi\/agent\/bin\/pi --session \S+0001\.jsonl ; rc=/);
	assert.ok(call.at(-1).includes(h.sessionFile));
	// The app is asked to show the new session.
	assert.ok(r.calls.some((c) => c.includes("session.select") && c.includes("session_id=session:new")));
});

test("--resume of a fired reminder resumes its offline session and closes the reminder", { skip }, () => {
	const h = home();
	const state = reminder(h, slug);
	const r = run(h, ["--resume", slug]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, new RegExp(`resumed offline session old-session in Rex session ${slug}`));
	assert.equal(r.news[0][2], slug);
	assert.equal(existsSync(join(state, `${slug}.meta`)), false);
});

test("a session with no file gets a new session that starts from the brief", { skip }, () => {
	const h = home({ file: false });
	reminder(h, slug);
	const r = run(h, ["--resume", slug], { FAKE_REX_ADDR: "" });
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /had no session file; started a new session with the brief in Rex session/);
	assert.match(r.news[0].at(-1), /cannot be resumed\. Its brief follows\.\\n\\nthe brief text/);
	assert.doesNotMatch(r.news[0].at(-1), /--session /);
});

test("a large offline session is not resumed: a new session starts from a seed file", { skip }, () => {
	const h = home();
	reminder(h, slug, { fresh: true });
	const r = run(h, ["--resume", slug]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /started a new session s-[0-9a-f]{12} in Rex session .*old-session is offline with 250K tokens/);
	const cmd = r.news[0].at(-1);
	assert.match(cmd, /--provider prov --model mod:high --session-id [0-9a-f-]{36} @\S+reminder-\S+\.md/);
	assert.doesNotMatch(cmd, /--session \S+0001\.jsonl/);
	const seed = cmd.match(/@(\S+\.md)/)[1];
	assert.match(readFileSync(seed, "utf8"), /--- Brief ---\n\nthe brief text/);
});

test("without a Rex server the resume fails, opens nothing and prints the command", { skip }, () => {
	const h = home();
	const state = reminder(h, slug);
	const r = run(h, ["--resume", slug], { FAKE_REX_DOWN: "1" });
	assert.equal(r.code, 2);
	assert.match(r.err, new RegExp(`no Rex server; run: cd ${h.cwd} && pi --session ${h.sid}`));
	assert.deepEqual(r.news, []);
	// The reminder stays open with its brief.
	assert.equal(existsSync(join(state, `${slug}.meta`)), true);
});

test("a pi that does not start is a failed resume", { skip }, () => {
	const h = home();
	const r = run(h, ["--open", h.addr], { FAKE_REX_PI_FAILS: "1", REMIND_PI_TRIES: "2" });
	assert.equal(r.code, 2);
	assert.match(r.err, /pi did not start in Rex session old-session; run: cd \S+ && pi --session/);
});

test("a live session gets focus in Rex; outside Rex the script says so", { skip }, () => {
	const h = home({ pid: process.pid });
	const inRex = run(h, ["--open", h.addr], { FAKE_REX_PLACE: "1" });
	assert.equal(inRex.code, 0, inRex.err);
	assert.equal(inRex.out.trim(), "[OK] focused live session old-session in Rex");
	assert.ok(inRex.calls.some((c) => c.join(" ").includes("focus -s session:live block:7")));
	assert.ok(inRex.calls.some((c) => c.includes("window_id=window:3")));
	assert.deepEqual(inRex.news, []);
	const outside = run(home({ pid: process.pid }), ["--open", h.addr]);
	assert.equal(outside.code, 2);
	assert.match(outside.err, /old-session is live but not in a Rex terminal; switch to it by hand/);
	assert.deepEqual(outside.news, []);
});
