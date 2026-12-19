// pr-merge.sh cleanup against a fake gh and a throwaway repo: nothing on
// GitHub is touched. Run: node --test scripts/.scripts/tests/pr-merge.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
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
