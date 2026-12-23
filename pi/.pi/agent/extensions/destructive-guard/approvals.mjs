/**
 * Approval inbox for the destructive guard. A session with no UI (a print-mode
 * familiar summoned with `summon-familiar.sh -A`) cannot show the guard's
 * dialog, so the guard writes a request here and holds the tool call until the
 * user answers it: in the Sigil overview, in the macOS alert, or with the
 * `approvals` CLI. Only the user answers; the `approval-self` rule in
 * match.mjs stops an agent from answering its own request. That rule is an
 * accident guard like the rest of match.mjs, not a security boundary.
 *
 * One JSON file per request, `<dir>/<id>.json`, rewritten in place:
 *   { id, status: pending|approved|denied, rule, reason, tool, command, hash,
 *     address, cwd, head?, summary?, created, expires, decided?, by? }
 * `summary` is what the user reads first (context.mjs): headline, action, risk, why, facts.
 * `head` is the commit a push would publish; the guard refuses the push when HEAD moved before it runs.
 * `hash` covers the full tool input, so an answer applies to that exact call.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/**
 * Two hours covers a meeting or an errand. Not overnight: only a push is
 * pinned to a commit, so an old yes to a merge, deploy or post can be stale,
 * and the agent sits idle until the answer or the expiry.
 */
export const DEFAULT_WAIT_MS = 2 * 3_600_000;

/**
 * When the macOS alert opens again after `now`: every `repeatMs` from the
 * request's creation, and once `lastMs` before it expires. A repeat that would
 * land in that last stretch is dropped, and so is the last alert of a request
 * that lives no longer than twice `lastMs`. Times missed (the Mac slept) are
 * skipped, not replayed. Infinity when no alert is left.
 * @param {{ created: number, expires: number }} req
 * @param {{ repeatMs: number, lastMs: number, now?: number }} o
 */
export function nextAlertAt(req, { repeatMs, lastMs, now = Date.now() }) {
	const last = req.expires - req.created > 2 * lastMs ? req.expires - lastMs : req.expires;
	const repeat = req.created + (Math.floor(Math.max(0, now - req.created) / repeatMs) + 1) * repeatMs;
	if (repeat < last) return repeat;
	return now < last && last < req.expires ? last : Infinity;
}

/**
 * Where a `confirm` call asks: the inbox whenever PI_APPROVAL_INBOX=1 is set,
 * also in a session with a UI. A window familiar summoned with `-A` is not
 * watched, so its 60 s dialog expired unseen (Warden pushes, pi-redact#30).
 * @param {{ hasUI: boolean, inbox: boolean }} o
 * @returns {"inbox" | "dialog" | "block"}
 */
export function askVia({ hasUI, inbox }) {
	if (inbox) return "inbox";
	return hasUI ? "dialog" : "block";
}
const KEEP_MS = 7 * 24 * 3_600_000;
const ID = /^[a-z0-9]{12}$/;

/** A literal path word: `~` expands, quotes go; a `$`, backtick or glob makes it unknown. */
function pathWord(word, cwd) {
	const quoted = /^'(.*)'$/.exec(word) ?? /^"(.*)"$/.exec(word);
	const w = quoted ? quoted[1] : word;
	if (!w || w === "-" || (!quoted && /[$`*?\\]/.test(w)) || (word.startsWith('"') && /[$`\\]/.test(w))) return undefined;
	const home = w === "~" || w.startsWith("~/") ? join(homedir(), w.slice(1)) : w;
	return isAbsolute(home) ? home : resolve(cwd, home);
}

/**
 * The folder a `git push` in a shell command runs in, so the approval pins the
 * commit of that folder and not of the session's start folder:
 * `cd /tmp/wt && git push` and `git -C /tmp/wt push`. undefined when a `cd`
 * or `-C` before the push has a path that cannot be read (a variable).
 * @param {string} command
 * @param {string} cwd
 * @returns {string | undefined}
 */
export function pushDir(command, cwd) {
	let dir = cwd;
	for (const raw of command.split(/&&|\|\||[;\n|]/)) {
		const seg = raw.trim().replace(/^\(+/, "").trim();
		if (/^(?:cd|pushd)\b/.test(seg)) {
			// One path word, bare or quoted; anything else (no path, `cd -`) is unknown.
			const cd = /^(?:cd|pushd)(?:[ \t]+--)?[ \t]+("[^"$`]*"|'[^']*'|[^\s"'()]+)[ \t]*\)*$/.exec(seg);
			dir = cd && dir ? pathWord(cd[1], dir) : undefined;
			continue;
		}
		const git = /^git\b(.*?)\bpush\b/.exec(seg);
		if (!git) continue;
		const at = /(?:^|[ \t])-C[ \t]+(\S+)/.exec(git[1]);
		return at ? dir && pathWord(at[1], dir) : dir;
	}
	return dir;
}

export function approvalsDir() {
	return process.env.PI_APPROVALS_DIR || join(homedir(), ".local", "state", "approvals");
}

export const validId = (id) => ID.test(String(id));

export function hashCall(tool, input) {
	return createHash("sha256").update(JSON.stringify([String(tool).toLowerCase(), input ?? {}])).digest("hex");
}

/**
 * What the user reads: the command, the path a write would touch, or for a
 * Slack post the destination and the full text, so the yes covers the words.
 */
export function describeCall(input) {
	const i = input ?? {};
	if (typeof i.message === "string" && (i.channel_id || i.channel)) {
		const where = [`channel ${i.channel_id ?? i.channel}`];
		if (i.thread_ts) where.push(`thread ${i.thread_ts}`);
		if (i.reply_broadcast) where.push("also posted to the channel");
		return `${where.join(", ")}\n\n${i.message}`;
	}
	return String(i.command ?? i.path ?? i.file_path ?? JSON.stringify(i));
}

const file = (dir, id) => join(dir, `${id}.json`);

function writeAtomic(path, value) {
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, path);
}

export function read(id, dir = approvalsDir()) {
	if (!validId(id)) return null;
	try {
		return JSON.parse(readFileSync(file(dir, id), "utf8"));
	} catch {
		return null;
	}
}

/** Pending requests past their expiry read as expired. */
export function effectiveStatus(req, now = Date.now()) {
	return req.status === "pending" && now > req.expires ? "expired" : req.status;
}

function prune(dir, now) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		try {
			if (now - statSync(p).mtimeMs > KEEP_MS) rmSync(p);
		} catch {}
	}
}

/**
 * @param {{ tool: string, input: Record<string, unknown>, rule: string, reason: string,
 *   address?: string, cwd?: string, head?: string, summary?: object, waitMs?: number, now?: number, dir?: string }} o
 */
export function request(o) {
	const dir = o.dir ?? approvalsDir();
	const now = o.now ?? Date.now();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	prune(dir, now);
	const id = randomBytes(6).toString("hex");
	const req = {
		id,
		status: "pending",
		rule: o.rule,
		reason: o.reason,
		tool: String(o.tool).toLowerCase(),
		command: describeCall(o.input),
		hash: hashCall(o.tool, o.input),
		address: o.address || undefined,
		cwd: o.cwd || undefined,
		head: o.head || undefined,
		summary: o.summary || undefined,
		created: now,
		expires: now + (o.waitMs ?? DEFAULT_WAIT_MS),
	};
	writeAtomic(file(dir, id), req);
	return req;
}

/**
 * Record the user's answer. Refuses anything but a pending, unexpired request.
 * @returns {{ ok: true, req: object } | { ok: false, code: number, error: string }}
 */
export function decide(id, decision, by = "cli", { dir = approvalsDir(), now = Date.now() } = {}) {
	if (decision !== "approved" && decision !== "denied") return { ok: false, code: 400, error: "decision is approved or denied" };
	const req = read(id, dir);
	if (!req) return { ok: false, code: 404, error: `no approval request ${id}` };
	const status = effectiveStatus(req, now);
	if (status !== "pending") return { ok: false, code: 409, error: `request ${id} is ${status}` };
	const next = { ...req, status: decision, decided: now, by };
	writeAtomic(file(dir, id), next);
	return { ok: true, req: next };
}

/** Requests newest first; `all` adds decided and expired ones from the last day. */
export function list({ dir = approvalsDir(), all = false, now = Date.now() } = {}) {
	let names;
	try {
		names = readdirSync(dir).filter((n) => n.endsWith(".json"));
	} catch {
		return [];
	}
	return names
		.map((n) => read(n.slice(0, -5), dir))
		.filter(Boolean)
		.map((r) => ({ ...r, status: effectiveStatus(r, now) }))
		.filter((r) => r.status === "pending" || (all && now - (r.decided ?? r.created) < 86_400_000))
		.sort((a, b) => b.created - a.created);
}

/**
 * Wait for the answer in the inbox and in the session's own dialog at once.
 * Pi reports the open dialog to Rex as a blocked permission status, so the
 * tab shows it on the desktop and on mobile, and only keys typed in that pane
 * answer it. The dialog writes its answer to the inbox; the first answer wins,
 * and an answer elsewhere (Sigil, CLI) closes the dialog. The inbox stays the
 * one source of truth, so the hash check in waitFor covers both.
 * @param {{ id: string, hash: string, expires: number }} req
 * @param {(o: { timeout: number, signal: AbortSignal }) => Promise<boolean>} confirm
 * @param {{ dir?: string, signal?: AbortSignal, pollMs?: number }} [opts]
 * @returns {Promise<"approved" | "denied" | "expired" | "aborted">}
 */
export async function waitWithDialog(req, confirm, { dir = approvalsDir(), signal, pollMs = 1000 } = {}) {
	const ac = new AbortController();
	const stop = () => ac.abort();
	if (signal?.aborted) return "aborted";
	signal?.addEventListener?.("abort", stop);
	const answer = waitFor(req.id, req.hash, { dir, signal: ac.signal, pollMs });
	const dialog = Promise.resolve()
		.then(() => confirm({ timeout: Math.max(1000, req.expires - Date.now()), signal: ac.signal }))
		.then(
			(ok) => {
				// A closed dialog (answered elsewhere, aborted) or a timeout records nothing.
				if (ac.signal.aborted || Date.now() >= req.expires) return;
				decide(req.id, ok ? "approved" : "denied", "dialog", { dir });
			},
			() => {},
		);
	try {
		return await answer;
	} finally {
		signal?.removeEventListener?.("abort", stop);
		ac.abort();
		await dialog;
	}
}

/**
 * Wait for the answer to a request the caller made. Resolves "approved" only
 * when the stored hash is the hash of the call the caller holds.
 * @param {string} id
 * @param {string} hash
 * @param {{ dir?: string, signal?: AbortSignal, pollMs?: number }} [opts]
 * @returns {Promise<"approved" | "denied" | "expired" | "aborted">}
 */
export function waitFor(id, hash, { dir = approvalsDir(), signal, pollMs = 1000 } = {}) {
	return new Promise((resolve) => {
		let timer;
		const done = (v) => {
			clearInterval(timer);
			signal?.removeEventListener?.("abort", onAbort);
			resolve(v);
		};
		const onAbort = () => done("aborted");
		const tick = () => {
			const req = read(id, dir);
			if (!req) return done("denied");
			const status = effectiveStatus(req);
			if (status === "approved") return done(req.hash === hash ? "approved" : "denied");
			if (status !== "pending") done(status);
		};
		if (signal?.aborted) return resolve("aborted");
		signal?.addEventListener?.("abort", onAbort);
		timer = setInterval(tick, pollMs);
		tick();
	});
}
