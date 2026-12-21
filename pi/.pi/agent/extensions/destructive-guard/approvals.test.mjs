// Run: node --test ~/.dotfiles/pi/.pi/agent/extensions/destructive-guard/*.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askVia, decide, describeCall, pushDir, DEFAULT_WAIT_MS, hashCall, list, nextAlertAt, read, request, waitFor, waitWithDialog } from "./approvals.mjs";

const fresh = () => mkdtempSync(join(tmpdir(), "approvals-"));
const call = { tool: "bash", input: { command: "git push origin main" }, rule: "inbox-write", reason: "git push publishes commits" };

test("a request is pending until the user answers it once", () => {
	const dir = fresh();
	const req = request({ ...call, dir, address: "s-0123456789ab", cwd: "/r" });
	assert.match(req.id, /^[a-z0-9]{12}$/);
	assert.equal(read(req.id, dir).status, "pending");
	assert.equal(list({ dir }).length, 1);
	assert.equal(decide(req.id, "approved", "cli", { dir }).ok, true);
	const again = decide(req.id, "denied", "cli", { dir });
	assert.equal(again.ok, false);
	assert.equal(again.code, 409);
	assert.equal(list({ dir }).length, 0);
	assert.equal(list({ dir, all: true })[0].status, "approved");
});

test("expired requests cannot be approved", () => {
	const dir = fresh();
	const req = request({ ...call, dir, waitMs: 1000, now: Date.now() - 5000 });
	const r = decide(req.id, "approved", "cli", { dir });
	assert.equal(r.ok, false);
	assert.match(r.error, /expired/);
});

test("bad ids and decisions are refused", () => {
	const dir = fresh();
	assert.equal(decide("../etc/passwd", "approved", "cli", { dir }).code, 404);
	assert.equal(decide("abcdefabcdef", "yes", "cli", { dir }).code, 400);
});

test("waitFor resolves with the answer, and only for the held call", async () => {
	const dir = fresh();
	const req = request({ ...call, dir });
	setTimeout(() => decide(req.id, "approved", "cli", { dir }), 30);
	assert.equal(await waitFor(req.id, req.hash, { dir, pollMs: 10 }), "approved");

	const other = request({ ...call, dir });
	decide(other.id, "approved", "cli", { dir });
	const wrong = hashCall("bash", { command: "git push --force" });
	assert.equal(await waitFor(other.id, wrong, { dir, pollMs: 10 }), "denied");

	const denied = request({ ...call, dir });
	setTimeout(() => decide(denied.id, "denied", "cli", { dir }), 30);
	assert.equal(await waitFor(denied.id, denied.hash, { dir, pollMs: 10 }), "denied");
});

test("waitFor stops on abort and on expiry", async () => {
	const dir = fresh();
	const ac = new AbortController();
	const req = request({ ...call, dir });
	setTimeout(() => ac.abort(), 30);
	assert.equal(await waitFor(req.id, req.hash, { dir, pollMs: 10, signal: ac.signal }), "aborted");
	const short = request({ ...call, dir, waitMs: 20 });
	assert.equal(await waitFor(short.id, short.hash, { dir, pollMs: 10 }), "expired");
});

test("the alert repeats every 30 minutes and 5 minutes before expiry", () => {
	const min = 60_000;
	const times = (life, from = 0) => {
		const out = [];
		for (let now = from; ; ) {
			now = nextAlertAt({ created: 0, expires: life * min }, { repeatMs: 30 * min, lastMs: 5 * min, now: now * min }) / min;
			if (now === Infinity) return out;
			out.push(now);
		}
	};
	assert.deepEqual(times(DEFAULT_WAIT_MS / min), [30, 60, 90, 115]);
	assert.deepEqual(times(30), [25]);
	assert.deepEqual(times(8), []);
	// After a sleep the missed ones are skipped.
	assert.deepEqual(times(120, 75), [90, 115]);
	assert.deepEqual(times(120, 117), []);
});

/** A fake dialog: answers after `ms`, or resolves false when it is closed first. */
const dialog = (answer, ms, seen = {}) => ({ timeout, signal }) =>
	new Promise((resolve) => {
		seen.timeout = timeout;
		const t = setTimeout(() => resolve(answer), ms);
		signal.addEventListener("abort", () => {
			seen.closed = true;
			clearTimeout(t);
			resolve(false);
		});
	});

test("the dialog's answer goes to the inbox and wins", async () => {
	const dir = fresh();
	const yes = request({ ...call, dir });
	const seen = {};
	assert.equal(await waitWithDialog(yes, dialog(true, 20, seen), { dir, pollMs: 10 }), "approved");
	assert.equal(read(yes.id, dir).by, "dialog");
	assert.ok(seen.timeout > DEFAULT_WAIT_MS - 60_000, "the dialog waits as long as the request");
	const no = request({ ...call, dir });
	assert.equal(await waitWithDialog(no, dialog(false, 20), { dir, pollMs: 10 }), "denied");
	assert.equal(read(no.id, dir).status, "denied");
});

test("an answer elsewhere closes the dialog and is not overwritten", async () => {
	const dir = fresh();
	const req = request({ ...call, dir });
	const seen = {};
	setTimeout(() => decide(req.id, "approved", "cli", { dir }), 20);
	assert.equal(await waitWithDialog(req, dialog(true, 10_000, seen), { dir, pollMs: 10 }), "approved");
	assert.ok(seen.closed);
	assert.equal(read(req.id, dir).by, "cli");
});

test("a dialog that times out or is aborted records nothing", async () => {
	const dir = fresh();
	const short = request({ ...call, dir, waitMs: 30 });
	// The dialog times out after the request expires and returns false, like Pi's confirm.
	assert.equal(await waitWithDialog(short, dialog(false, 60), { dir, pollMs: 10 }), "expired");
	assert.equal(read(short.id, dir).status, "pending");
	const ac = new AbortController();
	const req = request({ ...call, dir });
	setTimeout(() => ac.abort(), 20);
	assert.equal(await waitWithDialog(req, dialog(true, 10_000), { dir, pollMs: 10, signal: ac.signal }), "aborted");
	assert.equal(read(req.id, dir).status, "pending");
});

test("the inbox flag asks in the inbox, also in a session with a UI", () => {
	assert.equal(askVia({ hasUI: true, inbox: true }), "inbox");
	assert.equal(askVia({ hasUI: false, inbox: true }), "inbox");
	assert.equal(askVia({ hasUI: true, inbox: false }), "dialog");
	assert.equal(askVia({ hasUI: false, inbox: false }), "block");
});

test("a push is pinned to the folder it runs in", () => {
	assert.equal(pushDir("git push", "/s"), "/s");
	assert.equal(pushDir("cd /tmp/wt && npm run check; git push 2>&1 | tail -3", "/s"), "/tmp/wt");
	assert.equal(pushDir("cd wt && git push", "/s"), "/s/wt");
	assert.equal(pushDir("cd ~/dev/x && git push", "/s"), join(homedir(), "dev/x"));
	assert.equal(pushDir("(cd '/tmp/a b' && git push)", "/s"), "/tmp/a b");
	assert.equal(pushDir("cd && git push", "/s"), undefined);
	assert.equal(pushDir("cd - && git push", "/s"), undefined);
	assert.equal(pushDir("cd /tmp/a b && git push", "/s"), undefined);
	assert.equal(pushDir("cd \"/tmp/q\" && git push", "/s"), "/tmp/q");
	assert.equal(pushDir("git -C /tmp/wt push origin x", "/s"), "/tmp/wt");
	assert.equal(pushDir("cd /a && git -C b push", "/s"), "/a/b");
	assert.equal(pushDir("cd $WT && git push", "/s"), undefined);
	assert.equal(pushDir("git push; cd /tmp/later", "/s"), "/s");
});

test("describeCall shows a slack post's destination and full text", () => {
	assert.equal(describeCall({ command: "git push" }), "git push");
	assert.equal(describeCall({ channel_id: "C1", message: "hi\nthere" }), "channel C1\n\nhi\nthere");
	assert.equal(
		describeCall({ channel_id: "C1", thread_ts: "1.2", reply_broadcast: true, message: "x" }),
		"channel C1, thread 1.2, also posted to the channel\n\nx",
	);
});
