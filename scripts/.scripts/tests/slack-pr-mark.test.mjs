// slack-pr-mark.mjs against a fake Slack client and fake PR states: nothing
// in Slack or on GitHub is touched.
// Run: node --test scripts/.scripts/tests/slack-pr-mark.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Exit, PI_APP_ID, loadToken, parseArgs, prUrlsIn, readyEdit, run } from "../slack-pr-mark.mjs";

const ME = "U1";
const url = (n) => `https://github.com/vercel/gtm/pull/${n}`;
const section = (...els) => ({ type: "rich_text", elements: [{ type: "rich_text_section", elements: els }] });
const emoji = (name) => ({ type: "emoji", name });
const link = (n) => ({ type: "link", url: url(n), text: `pr ${n}`, from_llm: true });
const footer = { type: "context", block_id: "mcp_attribution_footer", elements: [{ type: "mrkdwn", text: "*Sent using* Pi" }] };

function piMsg(ts, text, blocks, extra = {}) {
	return { ts, user: ME, app_id: PI_APP_ID, text, blocks, ...extra };
}

function fakeSlack(replies, parentText = ":gtm-eng: daily standup & PR thread @gtm-eng :pr:") {
	const calls = [];
	const call = async (method, params) => {
		calls.push({ method, params });
		if (method === "auth.test") return { ok: true, user_id: ME };
		if (method === "conversations.history") return { ok: true, messages: [{ ts: "100.0", text: parentText, reply_count: replies.length }] };
		if (method === "conversations.replies") return { ok: true, messages: [{ ts: "100.0", text: parentText }, ...replies] };
		if (method === "chat.update" || method === "reactions.add") return { ok: true };
		throw new Error(`unexpected ${method}`);
	};
	return { call, calls, writes: () => calls.filter((c) => c.method === "chat.update" || c.method === "reactions.add") };
}

const opts = (pr, action, extra = {}) => ({ ...parseArgs([String(pr), `--${action}`]), ...extra });
const quiet = () => {};

test("parseArgs: number, URL, and usage errors", () => {
	assert.equal(parseArgs(["9856", "--merged"]).url, url(9856));
	const o = parseArgs(["https://github.com/vercel/other/pull/12", "--ready"]);
	assert.deepEqual([o.repo, o.number, o.action], ["vercel/other", 12, "ready"]);
	assert.throws(() => parseArgs(["9856"]), (e) => e instanceof Exit && e.code === 2);
	assert.throws(() => parseArgs(["9856", "--ready", "--merged"]), (e) => e.code === 2);
	assert.throws(() => parseArgs(["abc", "--ready"]), (e) => e.code === 2);
});

test("loadToken: reads the Slack entry and refuses an expired token", () => {
	const dir = mkdtempSync(join(tmpdir(), "spm-"));
	const p = join(dir, "auth.json");
	writeFileSync(p, JSON.stringify({ "mcp__slack|https://mcp.slack.com/mcp": { tokens: { access_token: "xoxe.t" }, tokensExpireAt: 2000 } }));
	assert.equal(loadToken(p, 1000), "xoxe.t");
	assert.throws(() => loadToken(p, 3000), (e) => e.code === 4 && /expired/.test(e.message));
	assert.throws(() => loadToken(join(dir, "none.json")), (e) => e.code === 4);
});

test("prUrlsIn: every PR link once", () => {
	const t = `:pr: <${url(1)}|a> x\n:pr: <${url(22)}|b> <${url(1)}>`;
	assert.deepEqual(prUrlsIn(t), [url(1), url(22)]);
});

test("readyEdit: changes only the line that links the PR, keeps the footer, drops from_llm", () => {
	const msg = piMsg("1.1", `:pr-draft: <${url(5)}|pr 5>\n:pr-draft: <${url(6)}|pr 6>`, [
		section(emoji("pr-draft"), { type: "text", text: " " }, link(5), { type: "text", text: "\n" }, emoji("pr-draft"), { type: "text", text: " " }, link(6)),
		footer,
	]);
	const e = readyEdit(msg, "vercel/gtm", 6);
	assert.equal(e.text, `:pr-draft: <${url(5)}|pr 5>\n:pr: <${url(6)}|pr 6>`);
	const els = e.blocks[0].elements[0].elements;
	assert.equal(els[0].name, "pr-draft");
	assert.equal(els[4].name, "pr");
	assert.equal("from_llm" in els[6], false);
	assert.equal(e.blocks[1].block_id, "mcp_attribution_footer");
	assert.equal(msg.blocks[0].elements[0].elements[4].name, "pr-draft", "input is not mutated");
	assert.equal(readyEdit(piMsg("1.2", `:pr: <${url(7)}>`, [section(emoji("pr"), link(7))]), "vercel/gtm", 7), null);
});

test("readyEdit: PR 98 does not match a link to PR 985", () => {
	const msg = piMsg("1.1", `:pr-draft: <${url(985)}>`, [section(emoji("pr-draft"), link(985))]);
	assert.equal(readyEdit(msg, "vercel/gtm", 98), null);
});

test("--ready edits a Pi post and leaves a typed one alone", async () => {
	const pi = piMsg("2.1", `:pr-draft: <${url(9)}|pr 9>`, [section(emoji("pr-draft"), link(9)), footer]);
	const typed = { ts: "2.2", user: ME, text: `:pr-draft: <${url(9)}>`, blocks: [section(emoji("pr-draft"), link(9))] };
	const other = { ...pi, ts: "2.3", user: "U2" };
	const s = fakeSlack([pi, typed, other]);
	const log = [];
	await run(opts(9, "ready"), { call: s.call, log: (l) => log.push(l) });
	assert.equal(s.writes().length, 1);
	assert.equal(s.writes()[0].params.ts, "2.1");
	assert.equal(s.writes()[0].params.text, `:pr: <${url(9)}|pr 9>`);
	assert.match(log.join("\n"), /2\.2: you typed it/);
});

test("--merged waits for every PR in the message, then reacts once", async () => {
	const msg = piMsg("3.1", `:pr: <${url(10)}>\n:pr: <${url(11)}>`, []);
	const s1 = fakeSlack([msg]);
	const log = [];
	await run(opts(10, "merged"), { call: s1.call, log: (l) => log.push(l), prState: (u) => (u === url(10) ? "MERGED" : "OPEN") });
	assert.equal(s1.writes().length, 0);
	assert.match(log.join("\n"), /not merged yet: .*pull\/11/);

	const s2 = fakeSlack([msg]);
	await run(opts(11, "merged"), { call: s2.call, log: quiet, prState: () => "MERGED" });
	assert.deepEqual(s2.writes().map((c) => [c.method, c.params.name, c.params.timestamp]), [["reactions.add", "merged", "3.1"]]);
});

test("--merged skips a message that already has a :merged: from anyone, and --dry-run writes nothing", async () => {
	const done = piMsg("4.1", `:pr: <${url(12)}>`, [], { reactions: [{ name: "merged", users: [ME] }] });
	const s = fakeSlack([done]);
	await run(opts(12, "merged"), { call: s.call, log: quiet, prState: () => "MERGED" });
	assert.equal(s.writes().length, 0);

	const byIndex = fakeSlack([piMsg("4.3", `:pr: <${url(12)}>`, [], { reactions: [{ name: "merged", users: ["U0INDEX"] }] })]);
	await run(opts(12, "merged"), { call: byIndex.call, log: quiet, prState: () => "MERGED" });
	assert.equal(byIndex.writes().length, 0);

	const s2 = fakeSlack([piMsg("4.2", `:pr: <${url(13)}>`, [])]);
	await run(opts(13, "merged", { dry: true }), { call: s2.call, log: quiet, prState: () => "MERGED" });
	assert.equal(s2.writes().length, 0);
});

test("only PR threads are searched; no match exits 3", async () => {
	const s = fakeSlack([piMsg("5.1", `:pr: <${url(14)}>`, [])], "lunch plans");
	await assert.rejects(run(opts(14, "merged"), { call: s.call, log: quiet, prState: () => "MERGED" }), (e) => e.code === 3);
	const weekend = fakeSlack([piMsg("5.2", `:pr: <${url(14)}>`, [])], ":gtm-eng: Weekend PR thread @gtm-eng :pr:");
	await run(opts(14, "merged"), { call: weekend.call, log: quiet, prState: () => "MERGED" });
	assert.equal(weekend.writes().length, 1);
});
