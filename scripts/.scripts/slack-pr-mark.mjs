#!/usr/bin/env node
// slack-pr-mark.mjs -- move a PR's Slack one-liner along as the PR does:
// edit `:pr-draft:` to `:pr:` when it is ready for review, react `:merged:`
// when it merged. Slack's hosted MCP server has no edit or reaction tool, so
// this calls the Slack API with the token Pi's MCP sign-in stored.
//
// Usage:
//   slack-pr-mark.mjs <pr number|url> --ready|--merged [options]
//
//   --repo <owner/name>   repo for a bare PR number (default vercel/gtm)
//   --channel <id>        channel with the PR threads (default
//                         #team-gtm-engineering, C090GKXD6NL)
//   --days <n>            how far back to look for PR threads (default 7)
//   --dry-run             print what it would do; change nothing
//
// It finds the one-liner by its PR link in the replies to the channel's PR
// threads (top-level messages with "PR thread" in them), and acts only on
// messages you sent. --ready edits only messages sent through the Pi app,
// never ones you typed. --merged reacts only when every PR linked in the
// message is merged (a multi-PR one-liner waits for its last merge), and
// not when anyone has reacted `:merged:` already: Index marks factory PRs.
//
// Token: the Slack entry in ~/.pi/agent/mcp-auth.json (SLACK_PR_MARK_AUTH
// overrides the path). The token rotates every 12 hours and Pi refreshes it
// when it calls a Slack MCP tool; this script does not refresh it (a second
// writer would race Pi), so an expired token exits 4: make any Slack MCP
// call in Pi, then rerun. --merged needs the `reactions:write` scope on the
// Pi Slack app (docs/pi-slack.md).
//
// Exit: 0 done or nothing to do, 1 a Slack or gh call failed, 2 usage,
// 3 no one-liner found, 4 token missing, expired or short of a scope.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PI_APP_ID = "A0CSZMC1EBC";
const API = () => process.env.SLACK_API_BASE ?? "https://slack.com/api";

export class Exit extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

export function parseArgs(argv) {
	const o = { repo: "vercel/gtm", channel: "C090GKXD6NL", days: 7, dry: false, action: null, pr: null };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const val = () => {
			if (i + 1 >= argv.length) throw new Exit(2, `${a} needs a value`);
			return argv[++i];
		};
		if (a === "--ready" || a === "--merged") {
			if (o.action) throw new Exit(2, "one of --ready or --merged");
			o.action = a.slice(2);
		} else if (a === "--repo") o.repo = val();
		else if (a === "--channel") o.channel = val();
		else if (a === "--days") o.days = Number(val());
		else if (a === "--dry-run") o.dry = true;
		else if (a.startsWith("-")) throw new Exit(2, `unknown flag ${a}`);
		else if (o.pr) throw new Exit(2, "one PR at a time");
		else o.pr = a;
	}
	if (!o.pr || !o.action) throw new Exit(2, "usage: slack-pr-mark.mjs <pr> --ready|--merged [--repo o/r] [--channel id] [--days n] [--dry-run]");
	const m = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/.exec(o.pr) ?? (/^#?(\d+)$/.exec(o.pr) && [null, o.repo, o.pr.replace("#", "")]);
	if (!m) throw new Exit(2, `not a PR number or URL: ${o.pr}`);
	o.repo = m[1];
	o.number = Number(m[2]);
	o.url = `https://github.com/${o.repo}/pull/${o.number}`;
	if (!(o.days > 0)) throw new Exit(2, "--days must be a positive number");
	return o;
}

export function loadToken(path = process.env.SLACK_PR_MARK_AUTH ?? join(homedir(), ".pi/agent/mcp-auth.json"), now = Date.now()) {
	let auth;
	try {
		auth = JSON.parse(readFileSync(path, "utf8"));
	} catch (e) {
		throw new Exit(4, `cannot read ${path}: ${e.message}`);
	}
	const entry = Object.entries(auth).find(([k]) => k.includes("mcp.slack.com"))?.[1];
	const token = entry?.tokens?.access_token;
	if (!token) throw new Exit(4, `no Slack token in ${path}; run \`pi mcp login slack\``);
	if (entry.tokensExpireAt && Number(entry.tokensExpireAt) <= now)
		throw new Exit(4, "the Slack token expired; make any Slack MCP call in Pi (it refreshes the token), then rerun");
	return token;
}

export function slackClient(token) {
	return async function call(method, params = {}, { json = false } = {}) {
		const res = await fetch(`${API()}/${method}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded",
			},
			body: json ? JSON.stringify(params) : new URLSearchParams(params).toString(),
		});
		const body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
		if (body.ok) return body;
		if (["missing_scope", "token_expired", "invalid_auth", "not_authed", "token_revoked"].includes(body.error))
			throw new Exit(4, `${method}: ${body.error}${body.needed ? ` (needs ${body.needed}; add it to the Pi Slack app and \`pi mcp login slack\`, see docs/pi-slack.md)` : ""}`);
		const err = new Exit(1, `${method}: ${body.error}`);
		err.slackError = body.error;
		throw err;
	};
}

const linkRe = (repo, n) => new RegExp(`github\\.com/${repo.replace(/[.]/g, "\\.")}/pull/${n}(?![0-9])`);

/** Every PR URL linked in a message's text, deduplicated. */
export function prUrlsIn(text) {
	const out = new Set();
	for (const m of String(text).matchAll(/https:\/\/github\.com\/([^/\s|>]+\/[^/\s|>]+)\/pull\/(\d+)/g)) out.add(`https://github.com/${m[1]}/pull/${m[2]}`);
	return [...out];
}

export const sentByPi = (msg) => msg.app_id === PI_APP_ID || msg.app_attribution?.id === PI_APP_ID;

/** Your replies, in the channel's recent PR threads, that link the PR. */
export async function findOneLiners(call, { channel, repo, number, days }, now = Date.now()) {
	const me = (await call("auth.test")).user_id;
	const re = linkRe(repo, number);
	const oldest = String(Math.floor(now / 1000 - days * 86400));
	const found = [];
	let cursor;
	do {
		const h = await call("conversations.history", { channel, oldest, limit: "200", ...(cursor && { cursor }) });
		for (const parent of h.messages ?? []) {
			if (!/PR thread/i.test(parent.text ?? "") || !parent.reply_count) continue;
			let rc;
			do {
				const r = await call("conversations.replies", { channel, ts: parent.ts, limit: "200", ...(rc && { cursor: rc }) });
				for (const m of r.messages ?? []) if (m.ts !== parent.ts && m.user === me && re.test(m.text ?? "")) found.push(m);
				rc = r.response_metadata?.next_cursor;
			} while (rc);
		}
		cursor = h.response_metadata?.next_cursor;
	} while (cursor);
	return found;
}

const isBreak = (el) => el.type === "text" && el.text.includes("\n");
const strip = (v) =>
	Array.isArray(v) ? v.map(strip) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "from_llm" && k !== "from_mcp").map(([k, x]) => [k, strip(x)])) : v;

/**
 * The message with `:pr-draft:` turned to `:pr:` on the line that links the
 * PR, or null when that line has no `:pr-draft:`. Other lines stay as they are.
 */
export function readyEdit(msg, repo, number) {
	const re = linkRe(repo, number);
	let changed = false;
	const blocks = strip(msg.blocks ?? []);
	for (const b of blocks) {
		if (b.type !== "rich_text") continue;
		for (const s of b.elements ?? []) {
			const els = s.elements ?? [];
			els.forEach((el, i) => {
				if (el.type !== "link" || !re.test(el.url ?? "")) return;
				for (let j = i - 1; j >= 0 && !isBreak(els[j]); j--)
					if (els[j].type === "emoji" && els[j].name === "pr-draft") {
						els[j].name = "pr";
						changed = true;
					}
			});
		}
	}
	const text = String(msg.text ?? "")
		.split("\n")
		.map((line) => (re.test(line) ? line.replace(":pr-draft:", ":pr:") : line))
		.join("\n");
	if (!changed && text === msg.text) return null;
	// The blocks keep the "Sent using Pi" footer: the MCP server added it at
	// send time, and chat.update replaces every block.
	return { text, blocks };
}

function ghState(url) {
	try {
		return execFileSync("gh", ["pr", "view", url, "--json", "state", "-q", ".state"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	} catch (e) {
		throw new Exit(1, `gh pr view ${url}: ${String(e.stderr ?? e.message).trim()}`);
	}
}

export async function run(o, { call, log = console.log, prState = ghState }) {
	const msgs = await findOneLiners(call, o);
	if (!msgs.length) throw new Exit(3, `no one-liner of yours links ${o.url} in the last ${o.days} days of PR threads in ${o.channel}`);
	for (const m of msgs) {
		const where = `message ${m.ts}`;
		if (o.action === "ready") {
			if (!sentByPi(m)) {
				log(`[SKIP] ${where}: you typed it, not Pi; not edited`);
				continue;
			}
			const edit = readyEdit(m, o.repo, o.number);
			if (!edit) {
				log(`[OK] ${where}: already :pr:`);
				continue;
			}
			if (o.dry) {
				log(`[DRY] would edit ${where} to: ${edit.text}`);
				continue;
			}
			await call("chat.update", { channel: o.channel, ts: m.ts, text: edit.text, blocks: edit.blocks }, { json: true });
			log(`[OK] ${where}: :pr-draft: -> :pr:`);
		} else {
			if ((m.reactions ?? []).some((r) => r.name === "merged")) {
				log(`[OK] ${where}: already has :merged:`);
				continue;
			}
			const open = prUrlsIn(m.text).filter((u) => prState(u) !== "MERGED");
			if (open.length) {
				log(`[WAIT] ${where}: not merged yet: ${open.join(", ")}; react after the last one merges`);
				continue;
			}
			if (o.dry) {
				log(`[DRY] would react :merged: on ${where}`);
				continue;
			}
			try {
				await call("reactions.add", { channel: o.channel, timestamp: m.ts, name: "merged" });
			} catch (e) {
				if (e.slackError !== "already_reacted") throw e;
			}
			log(`[OK] ${where}: :merged:`);
		}
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === (await import("node:fs")).realpathSync(process.argv[1])) {
	try {
		const o = parseArgs(process.argv.slice(2));
		await run(o, { call: slackClient(loadToken()) });
	} catch (e) {
		if (!(e instanceof Exit)) throw e;
		console.error(`[ERROR] ${e.message}`);
		process.exit(e.code);
	}
}
