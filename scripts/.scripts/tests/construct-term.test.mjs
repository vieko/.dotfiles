// construct-term.sh against a fake rex CLI: no Rex server and no window is
// touched. Run: node --test scripts/.scripts/tests/construct-term.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "construct-term.sh");

// Two sessions. golem-dup is in both; "notes" is not a construct window.
const FAKE_REX = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_REX_LOG"
[[ "$1" == --autostart=false ]] && shift
case "$1 $2" in
  "ls --json")
    echo '{"sessions":[{"session_id":"session:a","label":"one"},{"session_id":"session:b","label":"two"}]}' ;;
  "window ls")
    if [[ "$4" == session:a ]]; then
      echo '{"windows":[{"window_id":"window:1","label":"fam-77"},{"window_id":"window:2","label":"notes"},{"window_id":"window:3","label":"golem-dup"}]}'
    else
      echo '{"windows":[{"window_id":"window:4","label":"golem-dup"},{"window_id":"window:5"}]}'
    fi ;;
  "window close"|"block close") ;;
  *) echo "fake rex: unexpected: $*" >&2; exit 64 ;;
esac
`;

function run(args, env = {}) {
	const dir = mkdtempSync(join(tmpdir(), "construct-term-"));
	const log = join(dir, "rex.log");
	writeFileSync(join(dir, "rex"), FAKE_REX);
	chmodSync(join(dir, "rex"), 0o755);
	const base = { PATH: process.env.PATH, HOME: dir, REX_BIN_DIR: dir, FAKE_REX_LOG: log };
	const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...base, ...env }, encoding: "utf8", input: "" });
	const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
	return { code: r.status, out: r.stdout, err: r.stderr, calls };
}
const closes = (r) => r.calls.filter((c) => / close /.test(c));

test("list prints construct windows of every session, from any shell", () => {
	const r = run(["list"]);
	assert.equal(r.code, 0);
	assert.deepEqual(r.out.trim().split("\n"), ["rex fam-77 window:1", "rex golem-dup window:3", "rex golem-dup window:4"]);
});

test("close NAME closes that window in its session", () => {
	const r = run(["close", "fam-77"]);
	assert.equal(r.code, 0, r.err);
	assert.equal(r.out.trim(), "closed fam-77 window:1");
	assert.deepEqual(closes(r), ["--autostart=false window close -s session:a window:1"]);
});

test("close refuses a window that is not a construct, by name or by id", () => {
	for (const target of ["notes", "window:2", "window:5"]) {
		const r = run(["close", target]);
		assert.equal(r.code, 1, target);
		assert.match(r.err, /not a construct window/);
		assert.deepEqual(closes(r), []);
	}
});

test("close refuses a name that two windows have, and takes a window id", () => {
	const dup = run(["close", "golem-dup"]);
	assert.equal(dup.code, 1);
	assert.match(dup.err, /window:3/);
	assert.match(dup.err, /window:4/);
	assert.deepEqual(closes(dup), []);
	const byId = run(["close", "window:4"]);
	assert.equal(byId.code, 0, byId.err);
	assert.deepEqual(closes(byId), ["--autostart=false window close -s session:b window:4"]);
});

test("close of an unknown name fails and closes nothing", () => {
	const r = run(["close", "fam-none"]);
	assert.equal(r.code, 1);
	assert.match(r.err, /no window named fam-none/);
	assert.deepEqual(closes(r), []);
});

test("backend is rex in a Rex terminal and fails elsewhere, tmux included", () => {
	const rex = run(["backend"], { REX_BLOCK: "block:x" });
	assert.equal(rex.code, 0);
	assert.equal(rex.out.trim(), "rex");
	for (const env of [{}, { TMUX: "/tmp/tmux-501/default,1,0", TMUX_PANE: "%1" }]) {
		const r = run(["backend"], env);
		assert.equal(r.code, 1);
		assert.match(r.err, /not in a Rex terminal/);
	}
});

test("tmux pane ids are rejected", () => {
	for (const sub of ["send", "capture", "command"]) {
		const r = run([sub, "%12"], { TMUX: "/tmp/tmux-501/default,1,0", TMUX_PANE: "%12" });
		assert.equal(r.code, 1, sub);
		assert.match(r.err, /not a rex construct id/);
		assert.deepEqual(r.calls, []);
	}
});

test("close-self closes the caller's block, and needs a Rex terminal", () => {
	const r = run(["close-self"], { REX_BLOCK: "block:x" });
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(r.calls, ["block close block:x"]);
	const tmux = run(["close-self"], { TMUX_PANE: "%1" });
	assert.equal(tmux.code, 1);
	assert.deepEqual(tmux.calls, []);
});

test("usage text names close and has no tmux", () => {
	const r = run([]);
	assert.equal(r.code, 2);
	assert.match(r.err, /construct-term\.sh close WINDOW/);
	assert.doesNotMatch(r.err, /tmux/i);
});
