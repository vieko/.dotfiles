/**
 * What an approval request tells the user, so they can decide at a glance
 * without a terminal: who asks, why, what goes out, where, and how risky it
 * is. The guard builds a summary when it writes the request; the pane dialog,
 * the macOS dialog, the `approvals` CLI and the Sigil card all render it.
 *
 *   { headline, action, risk: "low"|"high", why?, facts: [[label, value]] }
 *
 * `headline` is the first line Rex shows on the tab, so it reads alone:
 * verb first, the object, the PR or branch. `action` labels the approve
 * button (Title Case, specific: "Push 64 Commits", not "Approve").
 */

import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_WHY = 160;

/** Rules whose step is hard to undo or reaches production. */
const HIGH = new Set(["git-force-push", "git-reset-hard", "git-clean", "vercel-deploy", "db-migrate", "writer-script", "publish", "env-overwrite", "secret-write", "rm-root"]);

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const tilde = (p) => (p && p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p);

/**
 * The agent's reason. A leading `# why: …` comment in a shell command wins;
 * otherwise the end of the agent's last message before the call, where the
 * intent usually is ("Main is green. Pushing so the PR is current."): the
 * last sentence, with the one before it when both fit.
 * @param {string} command
 * @param {string | undefined} lastText
 */
export function whyOf(command, lastText) {
	const tagged = /^\s*#\s*why:\s*(.+)$/im.exec(command ?? "");
	if (tagged) return clip(tagged[1].trim(), MAX_WHY);
	const text = (lastText ?? "").replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	const sentences = text.match(/[^.!?]+[.!?]*(?:\s|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
	const last = sentences.at(-1);
	const prev = sentences.at(-2);
	if (prev && prev.length + last.length + 1 <= MAX_WHY && last.length < 60) return `${prev} ${last}`;
	if (last.length < MAX_WHY) return last;
	return clip(last, MAX_WHY);
}

/** The issue id in a session or branch name: gtmeng-5740-followups gives GTMENG-5740. */
export function issueOf(...names) {
	for (const n of names) {
		const m = /\b([a-z]{2,10})-(\d{1,6})\b/i.exec(n ?? "");
		if (m && !/^(fix|feat|chore|docs|refactor|test|rex|s)$/i.test(m[1])) return `${m[1].toUpperCase()}-${m[2]}`;
	}
	return undefined;
}

async function git(dir, args) {
	try {
		return (await run("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 5000 })).stdout.trim();
	} catch {
		return undefined;
	}
}

/**
 * What a plain push publishes from `dir`: the branch, and the commits ahead of
 * its upstream split into the agent's own work and commits merged in from the
 * default branch. A branch with no upstream counts against the default branch.
 */
export async function pushFacts(dir) {
	const branch = await git(dir, ["branch", "--show-current"]);
	if (!branch) return undefined;
	const base = (await git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])) || "origin/main";
	const upstream = await git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
	const from = upstream || base;
	const count = async (...range) => Number(await git(dir, ["rev-list", "--count", ...range])) || 0;
	const ahead = await count(`${from}..HEAD`);
	const own = await count("--no-merges", `${from}..HEAD`, `^${base}`);
	const merges = await count("--merges", `${from}..HEAD`, `^${base}`);
	const subjects = own ? ((await git(dir, ["log", "--no-merges", "--format=%s", "-3", `${from}..HEAD`, `^${base}`])) ?? "").split("\n").filter(Boolean) : [];
	return { branch, base: base.replace(/^origin\//, ""), upstream, ahead, own, merged: Math.max(0, ahead - own - merges), subjects };
}

/** The open PR for a branch, or a PR number: { number, title }. Needs gh and the network; quiet on failure. */
export async function prFacts(dir, ref) {
	try {
		const { stdout } = await run("gh", ["pr", "view", String(ref), "--json", "number,title,state"], { cwd: dir, encoding: "utf8", timeout: 6000 });
		const pr = JSON.parse(stdout);
		return pr?.number ? { number: pr.number, title: String(pr.title ?? ""), state: pr.state } : undefined;
	} catch {
		return undefined;
	}
}

const sentence = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * @param {{ rule: string, reason: string, command: string, cwd?: string, session?: string,
 *   lastText?: string, push?: Awaited<ReturnType<typeof pushFacts>>, pr?: { number: number, title: string } }} o
 */
export function summarize(o) {
	const risk = HIGH.has(o.rule) ? "high" : "low";
	const facts = [];
	const issue = issueOf(o.session, o.push?.branch, o.cwd);
	if (o.session) facts.push(["Session", issue && !o.session.toUpperCase().startsWith(issue) ? `${o.session} · ${issue}` : o.session]);
	else if (issue) facts.push(["Issue", issue]);
	if (o.pr) facts.push(["PR", clip(`#${o.pr.number} ${o.pr.title}`, 80)]);

	let headline = sentence(o.reason);
	let action = "Approve";
	const cmd = o.command ?? "";
	const p = o.push;
	const target = o.pr ? `PR #${o.pr.number}` : p?.branch;

	if (/\bgit\b[^\n;&|]*\bpush\b/.test(cmd) && p) {
		const force = o.rule === "git-force-push";
		headline = force ? `Force-push ${p.branch}` : p.ahead ? `Push ${plural(p.ahead, "commit")} to ${target}` : `Push ${target} (no new commits)`;
		action = force ? "Force-Push" : p.ahead ? `Push ${plural(p.ahead, "Commit")}` : "Push";
		const remote = p.upstream === `origin/${p.branch}` ? "origin" : p.upstream;
		facts.push(["Branch", remote ? `${p.branch} → ${remote}` : `${p.branch} (new on the remote)`]);
		if (p.ahead) {
			const parts = [`${p.own} new`];
			if (p.merged) parts.push(`${p.merged} merged from ${p.base}`);
			facts.push(["Commits", parts.join(", ")]);
		}
		for (const s of p.subjects) facts.push(["", clip(`· ${s}`, 80)]);
		if (force) facts.push(["Warning", "rewrites the remote branch history"]);
	} else if (/\bgh\b[^\n;&|]*\bpr\s+merge\b/.test(cmd)) {
		headline = o.pr ? `Merge PR #${o.pr.number}` : "Merge a PR";
		action = o.pr ? `Merge PR #${o.pr.number}` : "Merge PR";
	} else if (/\bgh\b[^\n;&|]*\bpr\s+create\b/.test(cmd)) {
		const title = /--title[ =](?:"([^"]+)"|'([^']+)')/.exec(cmd);
		headline = p?.branch ? `Open a PR from ${p.branch}` : "Open a PR";
		action = "Open PR";
		if (title) facts.push(["Title", clip(title[1] ?? title[2], 80)]);
		if (p?.ahead) facts.push(["Commits", `${p.own} new`]);
	} else if (o.rule === "vercel-deploy") action = "Deploy";
	else if (o.rule === "db-migrate") action = "Apply Migration";
	else if (o.rule === "publish") action = "Publish";
	else if (o.rule === "slack-write" || o.rule === "kit-slack-write") {
		headline = "Post to Slack as you";
		action = "Post";
	}

	if (o.cwd) facts.push(["Folder", tilde(o.cwd)]);
	const why = whyOf(cmd, o.lastText);
	return { headline: clip(headline, 72), action, risk, why, facts };
}

/** Gathers the facts for a request; never throws, at most a few seconds (git and one gh call). */
export async function buildSummary({ rule, reason, command, cwd, dir, session, lastText }) {
	const where = dir || cwd;
	const wantsGit = /\bgit\b[^\n;&|]*\bpush\b|\bgh\b[^\n;&|]*\bpr\s+(?:create|merge)\b/.test(command ?? "");
	let push;
	let pr;
	if (where && wantsGit) {
		push = await pushFacts(where).catch(() => undefined);
		const num = /\bpr\s+merge\s+#?(\d+)/.exec(command)?.[1];
		if (num || (push?.branch && !/\bpr\s+create\b/.test(command))) pr = await prFacts(where, num ?? push.branch);
	}
	return summarize({ rule, reason, command, cwd: where, session, lastText, push, pr });
}

/**
 * What the macOS alert shows for a request (approvals-alert.js). A request
 * from before summaries existed falls back to its reason and folder.
 * @param {{ id: string, rule: string, reason: string, command: string, cwd?: string, expires: number, summary?: ReturnType<typeof summarize> }} req
 */
export function alertData(req, { reminded = false, now = Date.now() } = {}) {
	const s = req.summary ?? {
		headline: sentence(req.reason),
		action: "Approve",
		risk: HIGH.has(req.rule) ? "high" : "low",
		facts: req.cwd ? [["Folder", tilde(req.cwd)]] : [],
	};
	const mins = Math.max(1, Math.round((req.expires - now) / 60_000));
	const who = s.facts.find(([k]) => k === "Session")?.[1]?.split(" · ")[0];
	const risk = s.risk === "high" ? "High risk: hard to undo or reaches production. " : "";
	const when = reminded ? `Expires in ${mins} min.` : `Expires in ${mins} min if nobody answers.`;
	return {
		headline: s.headline,
		subline: `${risk}${who ? `${who} is asking. ` : ""}${when}`,
		footer: `Request ${req.id}`,
		action: s.action,
		risk: s.risk,
		// The subline names the session; keep its row only when it adds the issue.
		facts: s.facts.filter(([k, v]) => !(k === "Session" && v === who)),
		why: s.why,
		command: clip(String(req.command ?? "").replace(/^\s*#\s*why:.*\n/im, "").trim(), 300),
	};
}

/**
 * The summary as plain text. `align` pads labels into a column for a
 * monospace pane; the macOS dialog uses a proportional font, so it gets
 * "Label: value". Risk leads only when it is high.
 * @param {ReturnType<typeof summarize>} s
 * @param {{ align?: boolean, command?: string }} [o]
 */
export function renderSummary(s, { align = false, command } = {}) {
	const lines = [];
	if (s.risk === "high") lines.push("High risk: hard to undo or reaches production.", "");
	const rows = s.why ? [...s.facts, ["Why", s.why]] : s.facts;
	const width = Math.max(0, ...rows.map(([k]) => k.length));
	for (const [k, v] of rows) lines.push(align ? `${k.padEnd(width)}  ${v}` : k ? `${k}: ${v}` : `   ${v}`);
	if (command) lines.push("", clip(command.replace(/^\s*#\s*why:.*\n/im, "").trim(), 300));
	return lines.join("\n");
}
