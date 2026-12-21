import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alertData, issueOf, pushFacts, renderSummary, summarize, whyOf } from "./context.mjs";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (cwd, msg) => sh(cwd, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", msg);

/** A clone of a bare remote with a pushed feature branch, then 2 own commits and a merge of 3 new main commits. */
function makeRepo() {
	const root = mkdtempSync(join(tmpdir(), "guard-ctx-"));
	const remote = join(root, "remote.git");
	const work = join(root, "work");
	const other = join(root, "other");
	sh(root, "init", "-q", "--bare", "-b", "main", remote);
	sh(root, "clone", "-q", remote, work);
	commit(work, "base");
	sh(work, "push", "-q", "origin", "HEAD:main");
	sh(work, "remote", "set-head", "origin", "main");
	sh(work, "switch", "-q", "-c", "feat/x");
	commit(work, "feat: first");
	sh(work, "push", "-q", "-u", "origin", "feat/x");
	commit(work, "feat: second");
	commit(work, "fix: third");
	sh(root, "clone", "-q", remote, other);
	for (const m of ["main one", "main two", "main three"]) commit(other, m);
	sh(other, "push", "-q", "origin", "main");
	sh(work, "fetch", "-q");
	sh(work, "-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "origin/main");
	return work;
}
let built;
const repo = () => (built ??= makeRepo());

test("a push splits its commits into new work and commits merged from main", async () => {
	const p = await pushFacts(repo());
	assert.equal(p.branch, "feat/x");
	assert.equal(p.upstream, "origin/feat/x");
	assert.equal(p.ahead, 6); // 2 own + 3 from main + 1 merge commit
	assert.equal(p.own, 2);
	assert.equal(p.merged, 3);
	assert.deepEqual(p.subjects, ["fix: third", "feat: second"]);
});

test("the summary leads with a headline that reads alone on a Rex tab", async () => {
	const dir = repo();
	const push = await pushFacts(dir);
	const s = summarize({
		rule: "inbox-write",
		reason: "git push publishes commits",
		command: `cd ${dir} && git push`,
		cwd: dir,
		session: "gtmeng-5740-followups",
		push,
		pr: { number: 9752, title: "start PGlite once per file" },
		lastText: "Main is green and the merge is clean. Pushing so the PR is current.",
	});
	assert.equal(s.headline, "Push 6 commits to PR #9752");
	assert.equal(s.action, "Push 6 Commits");
	assert.equal(s.risk, "low");
	assert.equal(s.why, "Main is green and the merge is clean. Pushing so the PR is current.");
	const facts = Object.fromEntries(s.facts.filter(([k]) => k));
	assert.equal(facts.Branch, "feat/x → origin");
	assert.equal(facts.Commits, "2 new, 3 merged from main");
	assert.equal(facts.PR, "#9752 start PGlite once per file");
	const text = renderSummary(s, { align: true });
	assert.match(text, /^Session {2}gtmeng-5740-followups$/m);
	assert.match(text, /^Commits {2}2 new, 3 merged from main$/m);
});

test("risky rules say so first, with a specific button", () => {
	const s = summarize({ rule: "git-force-push", reason: "force-push rewrites remote history", command: "git push -f", push: { branch: "b", base: "main", upstream: "origin/b", ahead: 1, own: 1, merged: 0, subjects: [] } });
	assert.equal(s.risk, "high");
	assert.equal(s.headline, "Force-push b");
	assert.equal(s.action, "Force-Push");
	assert.match(renderSummary(s), /^High risk/);
	const merge = summarize({ rule: "inbox-write", reason: "gh pr merge writes to GitHub", command: "gh pr merge 12 --squash", pr: { number: 12, title: "t" } });
	assert.equal(merge.action, "Merge PR #12");
});

test("a # why: comment beats the agent's last message", () => {
	assert.equal(whyOf("# why: update the PR with main\ngit push", "Something else."), "update the PR with main");
	assert.equal(whyOf("git push", "Done with the tests. Pushing now."), "Done with the tests. Pushing now.");
	assert.equal(whyOf("git push", undefined), undefined);
	assert.ok(whyOf("git push", "x".repeat(400)).endsWith("…"));
});

test("issue ids come from session or branch names, not from prefixes", () => {
	assert.equal(issueOf("gtmeng-5740-followups"), "GTMENG-5740");
	assert.equal(issueOf("fix-12", "vieko/gtms-6818-x"), "GTMS-6818");
	assert.equal(issueOf("s-826b9ae0178d"), undefined);
});

test("the alert falls back to the reason for a request with no summary", () => {
	const now = Date.now();
	const old = alertData({ id: "abc123abc123", rule: "db-migrate", reason: "applies a schema change", command: "pnpm db:migrate", cwd: "/tmp/x", expires: now + 10 * 60_000 }, { now });
	assert.equal(old.headline, "Applies a schema change");
	assert.equal(old.risk, "high");
	assert.match(old.subline, /^High risk.*Expires in 10 min/);
	const s = { headline: "Push 1 commit to b", action: "Push 1 Commit", risk: "low", why: "w", facts: [["Session", "fam-1 · GTMENG-1"]] };
	const d = alertData({ id: "abc123abc123", rule: "inbox-write", reason: "", command: "# why: w\ngit push", expires: now + 60_000, summary: s }, { now, reminded: true });
	assert.equal(d.subline, "fam-1 is asking. Expires in 1 min.");
	assert.equal(d.footer, "Request abc123abc123");
	assert.deepEqual(d.facts, [["Session", "fam-1 · GTMENG-1"]], "the row stays when it adds the issue");
	assert.equal(d.command, "git push");
});

test("a # why: line does not hide the gated command from the guard", async () => {
	const { checkToolCall } = await import("./match.mjs");
	const rule = (command) => checkToolCall("bash", { command }, { inbox: true, cwd: "/tmp" })?.rule ?? null;
	assert.equal(rule("# why: update the PR\ngit push"), "inbox-write");
	assert.equal(rule("# why: x\ncd /tmp && git push --force"), "git-force-push");
	assert.equal(rule("# why: git push is fine\necho hi"), null);
});
