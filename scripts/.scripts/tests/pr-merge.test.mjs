// pr-merge.sh cleanup against a fake gh and a throwaway repo: nothing on
// GitHub is touched. Run: node --test scripts/.scripts/tests/pr-merge.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "pr-merge.sh");

// The PR is already merged, so the script runs cleanup only. `pr list` runs
// git, the way the real gh does, so a deleted cwd fails it.
const FAKE_GH = `#!/usr/bin/env bash
case "$1 $2" in
  "pr view") echo '{"state":"MERGED","mergeStateStatus":"UNKNOWN","headRefName":"feat/x","headRefOid":"abc","baseRefName":"main","isCrossRepository":false,"url":"https://github.com/o/r/pull/1","mergeCommit":{"oid":"0123456789abcdef"}}' ;;
  "pr list") git rev-parse --git-dir >/dev/null || exit 1 ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 64 ;;
esac
`;

function repo() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-merge-")));
	const bin = join(root, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), FAKE_GH);
	chmodSync(join(bin, "gh"), 0o755);
	const main = join(root, "main");
	const git = (...a) => execFileSync("git", a, { cwd: main, stdio: "pipe" });
	mkdirSync(main);
	git("init", "-q", "-b", "main");
	git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
	const wt = join(root, "wt");
	git("worktree", "add", "-q", "-b", "feat/x", wt);
	return { root, bin, main, wt, git };
}

test("run from inside the PR's worktree: removes it and finishes the cleanup", () => {
	const { root, bin, wt, git } = repo();
	const r = spawnSync("bash", [SCRIPT, "1"], {
		cwd: wt,
		env: { PATH: `${bin}:${process.env.PATH}`, HOME: root },
		encoding: "utf8",
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /\[OK\] removed worktree/);
	assert.match(r.stdout, /\[OK\] deleted local branch feat\/x/);
	assert.doesNotMatch(r.stdout, /could not check for PRs stacked/);
	assert.equal(existsSync(wt), false);
	assert.equal(git("branch", "--list", "feat/x").toString().trim(), "");
});

/** A repo whose main branch ignores local.db, data/ and dist/, checked out in the worktree too. */
function ignoring() {
	const r = repo();
	writeFileSync(join(r.main, ".gitignore"), "local.db\ndata/\ndist/\nold/\nnode_modules\n");
	r.git("add", ".gitignore");
	r.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "ignore");
	execFileSync("git", ["merge", "-q", "--ff-only", "main"], { cwd: r.wt, stdio: "pipe" });
	const run = (...args) => spawnSync("bash", [SCRIPT, "1", ...args], {
		cwd: r.main, env: { PATH: `${r.bin}:${process.env.PATH}`, HOME: r.root }, encoding: "utf8",
	});
	return { ...r, run };
}

test("ignored files that are not build output keep the worktree until --discard-ignored", () => {
	const { main, wt, run } = ignoring();
	writeFileSync(join(main, "local.db"), "main");
	writeFileSync(join(wt, "local.db"), "edited here");
	mkdirSync(join(wt, "data"));
	writeFileSync(join(wt, "data", "a b.json"), "{}");
	const kept = run();
	assert.equal(kept.status, 3, kept.stdout + kept.stderr);
	assert.match(kept.stdout, /ignored files that removal would delete; left it:\n {2}data\/\n {2}local\.db\n/);
	assert.equal(existsSync(join(wt, "local.db")), true);
	const gone = run("--discard-ignored");
	assert.equal(gone.status, 0, gone.stdout + gone.stderr);
	assert.equal(existsSync(wt), false);
});

test("build output and files identical to the main checkout's do not keep the worktree", () => {
	const { main, wt, run } = ignoring();
	for (const dir of [main, wt]) {
		writeFileSync(join(dir, "local.db"), "same");
		mkdirSync(join(dir, "data"));
		writeFileSync(join(dir, "data", "x"), "same");
	}
	mkdirSync(join(wt, "dist"));
	writeFileSync(join(wt, "dist", "out.js"), "built");
	// An ignored folder with only build output in it, and a linked one.
	mkdirSync(join(wt, "old", "node_modules"), { recursive: true });
	writeFileSync(join(wt, "old", "node_modules", "x.js"), "dep");
	symlinkSync(join(main, "data"), join(wt, "node_modules"));
	const r = run();
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.equal(existsSync(wt), false);
});
