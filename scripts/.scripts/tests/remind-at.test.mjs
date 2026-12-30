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
  case "server": {
    // FAKE_REX_UP_AFTER: the server answers from that status call on.
    const n = fs.readFileSync(process.env.FAKE_REX_LOG, "utf8").split("\\n").filter((l) => l.includes('"server"')).length;
    process.exit(process.env.FAKE_REX_DOWN || n < Number(process.env.FAKE_REX_UP_AFTER ?? 0) ? 1 : 0);
  }
  case "block": {
    // One pane: FAKE_REX_PANE is its foreground program, or unset when gone.
    if (args[1] === "ls") { say({ blocks: args[3] === "session:empty" ? [] : [{ block_id: "block:1" }] }); break; }
    const fg = process.env.FAKE_REX_PANE;
    if (!fg) process.exit(1);
    if (args[1] === "inspect") say({ session_id: "session:old" });
    else if (args.at(-1) === "process") say({ foreground: { name: fg, pid: 42 } });
    else say(process.env.FAKE_REX_NO_PROMPT ? {} : { pwd: "file:///", owner: { pid: 42 } });
    break;
  }
  case "send": break;
  case "send-key": {
    if (process.env.FAKE_REX_PI_FAILS) break;
    const file = path.join(process.env.HOME, ".pi/agent/post/registry", process.env.FAKE_REX_ADDR + ".json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), pid: Number(process.env.FAKE_REX_PID) }));
    break;
  }
  case "session": if (args[2] === "session:gone") process.exit(3); say({ session_id: args[2], label: "l", ...(args[2] === "session:empty" ? {} : { windows: [{ window_id: "window:1" }] }) }); break;
  case "kill": fs.writeFileSync(process.env.FAKE_REX_LOG + ".killed", args[1]); break;
  case "ls": if (process.env.FAKE_REX_FULL) { say({ sessions: process.env.FAKE_REX_FULL.split(",").map((s) => ({ session_id: "session:" + s })) }); break; }
    if (process.env.FAKE_REX_STANDING) { say({ sessions: [{ session_id: "session:standing", label: "work" }] }); break; }
    say({ sessions: process.env.FAKE_REX_PLACE ? [{ session_id: "session:live" }] : [] }); break;
  case "do": if (process.env.FAKE_REX_PLACE) console.log('"block:7 window:3"'); break;
  case "focus": break;
  case "client": say({ clients: [{ client_id: "client:1", info: { kind: "app" } }] }); break;
  case "window":
  case "new": {
    // FAKE_REX_FULL: the sessions of a server at its limit, until one is killed.
    if (args[0] === "new" && process.env.FAKE_REX_FULL && !fs.existsSync(process.env.FAKE_REX_LOG + ".killed")) {
      console.error("Error: server already has its maximum of 64 sessions; destroy one before creating another");
      process.exit(1);
    }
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
    say(args[0] === "window" ? { window_id: "window:9" } : { session_id: "session:new", initial_windows: [{ window_id: "window:9" }] });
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

test("--open with no Rex session to go to makes the standing one, with the tab in it", { skip }, () => {
	const h = home();
	const r = run(h, ["--open", h.addr, "my-label"]);
	assert.equal(r.code, 0, r.err);
	assert.equal(r.out.trim(), "[OK] resumed offline session old-session in tab my-label of Rex session l");
	assert.equal(r.news.length, 1);
	const [call] = r.news;
	assert.deepEqual(call.slice(0, 9), ["--autostart=false", "new", "work", "--window", "my-label", "--cwd", h.cwd, "--json", "--"]);
	assert.match(call.at(-1), /\/\.pi\/agent\/bin\/pi --session \S+0001\.jsonl ; rc=/);
	assert.ok(call.at(-1).includes(h.sessionFile));
	// The app is asked to show the new session.
	assert.ok(r.calls.some((c) => c.includes("session.select") && c.includes("session_id=session:new") && c.includes("window_id=window:9")));
});

test("--resume of a fired reminder resumes its offline session and closes the reminder", { skip }, () => {
	const h = home();
	const state = reminder(h, slug);
	const r = run(h, ["--resume", slug]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, new RegExp(`resumed offline session old-session in tab ${slug} of Rex session l`));
	assert.equal(r.news[0][4], slug);
	assert.equal(existsSync(join(state, `${slug}.meta`)), false);
});

test("a session with no file gets a new session that starts from the brief", { skip }, () => {
	const h = home({ file: false });
	reminder(h, slug);
	const r = run(h, ["--resume", slug], { FAKE_REX_ADDR: "" });
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /had no session file; started a new session with the brief in tab \S+ of Rex session l/);
	assert.match(r.news[0].at(-1), /cannot be resumed\. Its brief follows\.\\n\\nthe brief text/);
	assert.doesNotMatch(r.news[0].at(-1), /--session /);
});

test("a large offline session is not resumed: a new session starts from a seed file", { skip }, () => {
	const h = home();
	reminder(h, slug, { fresh: true });
	const r = run(h, ["--resume", slug]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /started a new session s-[0-9a-f]{12} in tab \S+ of Rex session l; old-session is offline with 250K tokens/);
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
	assert.match(r.err, /pi did not start in Rex tab old-session; run: cd \S+ && pi --session/);
});

const kills = (r) => r.calls.filter((c) => c.includes("kill")).map((c) => c.at(-1));

test("at the Rex session limit one empty session is closed and the resume goes on", { skip }, () => {
	const h = home();
	const r = run(h, ["--open", h.addr], { FAKE_REX_FULL: "busy,empty" });
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(kills(r), ["session:empty"]);
	assert.equal(r.news.length, 2);
	assert.match(readFileSync(join(h.dir, "scratch/logs/reminders.log"), "utf8"), /closed empty session l \(session:empty\)/);
});

test("at the Rex session limit with no empty session, nothing is closed and Rex's error is shown", { skip }, () => {
	const h = home();
	const state = reminder(h, slug);
	const r = run(h, ["--resume", slug], { FAKE_REX_FULL: "busy,other" });
	assert.equal(r.code, 2);
	assert.deepEqual(kills(r), []);
	assert.equal(r.news.length, 1);
	assert.match(r.err, /Rex opened no tab: .*maximum of 64 sessions.*; run: cd \S+ && pi --session/);
	assert.equal(existsSync(join(state, `${slug}.meta`)), true);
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

// Records the pane as the pane-record extension does.
function paneRecord(h, rexSession = "") {
	const dir = join(h.dir, ".local/state/pi-halted/panes");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, h.sid), `block:old\n${rexSession && `${rexSession}\n`}`);
}
const sends = (r) => r.calls.filter((c) => c.includes("send"));

for (const [what, recorded, env, want] of [
	["the Rex session that has its old pane", "session:recorded", { FAKE_REX_PANE: "nvim", FAKE_REX_STANDING: "1" }, "session:old"],
	["the recorded Rex session when the pane is gone", "session:recorded", { FAKE_REX_STANDING: "1" }, "session:recorded"],
	["the standing Rex session when both are gone", "session:gone", { FAKE_REX_STANDING: "1" }, "session:standing"],
	["the standing Rex session when only a block was recorded", "", { FAKE_REX_STANDING: "1" }, "session:standing"],
])
	test(`an offline session opens as a tab in ${what}`, { skip }, () => {
		const h = home();
		paneRecord(h, recorded);
		const r = run(h, ["--open", h.addr, "my-label"], env);
		assert.equal(r.code, 0, r.err);
		assert.equal(r.news.length, 1);
		assert.deepEqual(r.news[0].slice(1, 6), ["window", "new", "my-label", "-s", want]);
		assert.ok(r.calls.some((c) => c.includes(`session_id=${want}`) && c.includes("window_id=window:9")));
		assert.equal(existsSync(join(h.dir, ".local/state/reminders/.rex-open")), false);
	});

test("a worktree uses the standing Rex session of its repo", { skip }, () => {
	const h = home();
	const git = (...a) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: h.dir }).status, 0);
	git("init", "-q", ".myrepo");
	git("-C", ".myrepo", "commit", "-q", "--allow-empty", "-m", "x");
	git("-C", ".myrepo", "worktree", "add", "-q", join(h.dir, "work", "tree"));
	const reg = join(h.dir, ".pi/agent/post/registry", `${h.addr}.json`);
	writeFileSync(reg, JSON.stringify({ ...JSON.parse(readFileSync(reg, "utf8")), cwd: join(h.dir, "work", "tree") }));
	const r = run(h, ["--open", h.addr, "my-label"]);
	assert.equal(r.code, 0, r.err);
	assert.equal(r.news[0][2], "myrepo");
});

test("--same-pane resumes in the recorded pane when its shell is at the prompt", { skip }, () => {
	const h = home();
	paneRecord(h);
	const r = run(h, ["--open", h.addr, "my-label", "--same-pane"], { FAKE_REX_PANE: "bash" });
	assert.equal(r.code, 0, r.err);
	assert.equal(r.out.trim(), "[OK] resumed offline session old-session in its old pane");
	assert.deepEqual(r.news, []);
	assert.equal(sends(r).length, 1);
	assert.deepEqual(sends(r)[0].slice(1, 6), ["send", "-s", "session:old", "-b", "block:old"]);
	assert.ok(sends(r)[0].at(-1).startsWith(`cd ${h.cwd} && `));
	assert.ok(sends(r)[0].at(-1).includes(`--session ${h.sessionFile}`));
});

for (const [what, env] of [
	["is gone", {}],
	["runs a program", { FAKE_REX_PANE: "nvim" }],
	["never reaches its prompt", { FAKE_REX_PANE: "bash", FAKE_REX_NO_PROMPT: "1", REMIND_PANE_TRIES: "2" }],
])
	test(`--same-pane types nothing and opens a new tab when the pane ${what}`, { skip }, () => {
		const h = home();
		paneRecord(h);
		const r = run(h, ["--open", h.addr, "my-label", "--same-pane"], env);
		assert.equal(r.code, 0, r.err);
		assert.equal(r.news.length, 1);
		assert.deepEqual(sends(r), []);
	});

test("a pi that does not start in its old pane is not started a second time", { skip }, () => {
	const h = home();
	paneRecord(h);
	const r = run(h, ["--open", h.addr, "--same-pane"], { FAKE_REX_PANE: "bash", FAKE_REX_PI_FAILS: "1", REMIND_PI_TRIES: "2" });
	assert.equal(r.code, 2);
	assert.deepEqual(r.news, []);
});

// pi-halted.sh --alert with every session picked. The stand-in osascript
// answers the picker with the list it got, and logs each call.
function alertRun(env) {
	const h = home();
	const boot = Math.floor(Date.now() / 1000) - 60;
	const reg = join(h.dir, ".pi/agent/post/registry", `${h.addr}.json`);
	writeFileSync(reg, JSON.stringify({ ...JSON.parse(readFileSync(reg, "utf8")), address: h.addr, lastSeen: (boot - 30) * 1000 }));
	mkdirSync(join(h.dir, ".pi/agent/post/bin"), { recursive: true });
	const noteLog = join(h.dir, "notes.log");
	writeFileSync(join(h.dir, ".pi/agent/post/bin/pi-post"), `require("node:fs").appendFileSync(${JSON.stringify(noteLog)}, "note\\n");`);
	const osaLog = join(h.dir, "osa.log");
	writeFileSync(join(h.dir, "osascript"), `#!/bin/bash\ncat >/dev/null\nprintf '%s\\n' "$*" >> "${osaLog}"\nprintf '%s\\n' "$3"\n`);
	chmodSync(join(h.dir, "osascript"), 0o755);
	const log = join(h.dir, "rex.log");
	const r = spawnSync("/bin/bash", [join(dirname(SCRIPT), "pi-halted.sh"), "--alert"], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH, HOME: h.dir, OSTYPE: "darwin", NODE: process.execPath,
			PI_HALTED_BOOT: String(boot), PI_HALTED_SHUTDOWN: String(boot - 30), PI_HALTED_DELAY: "0",
			PI_HALTED_REMIND: SCRIPT, PI_HALTED_OSASCRIPT: join(h.dir, "osascript"),
			REMIND_REX_BIN: join(h.dir, "rex"), FAKE_REX_LOG: log, FAKE_REX_ADDR: h.addr, FAKE_REX_PID: String(process.pid),
			...env,
		},
	});
	const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
	return { r, osa: read(osaLog), notes: read(noteLog), news: read(log).split("\n").filter((l) => l.includes('"new"')) };
}

test("pi-halted --alert waits for a Rex server that starts late", { skip }, () => {
	const { r, osa, notes, news } = alertRun({ FAKE_REX_UP_AFTER: "3" });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(news.length, 1);
	assert.equal(notes, "note\n");
	assert.equal(osa.trim().split("\n").length, 1, "the picker only, no failure alert");
});

test("pi-halted --alert names the sessions when Rex never starts, and queues no note", { skip }, () => {
	const { osa, notes, news } = alertRun({ FAKE_REX_DOWN: "1", REMIND_REX_TRIES: "1" });
	assert.deepEqual(news, []);
	assert.equal(notes, "");
	assert.match(osa.trim().split("\n").slice(1).join("\n"), /^- 1 old-session/);
});
