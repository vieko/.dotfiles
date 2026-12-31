// Tests for bash/.bash_prompt. Each test sources it in a new bash and prints
// the expanded PS1 without its color codes; showDim prints dim symbols as ~[..].
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const promptFile = fileURLToPath(new URL("../../../bash/.bash_prompt", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "bash-prompt-")));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
const newDir = (name = "repo") => {
  const dir = join(root, String(count++), name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: { ...process.env, ...gitEnv }, encoding: "utf8", stdio: "pipe" }).trim();
const newRepo = () => {
  const dir = newDir();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a"), "1\n");
  writeFileSync(join(dir, "b"), "1\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "one");
  return dir;
};

// settle: prompt, wait for the background git status, prompt again. It must
// not need a git that is faster than the prompt's 50 ms wait.
const helpers = String.raw`
showDim() { local p=${"$"}{PS1@P}; p=${"$"}{p//$'\001'/}; p=${"$"}{p//$'\002'/}; p=${"$"}{p//$'\e[2m'/'~'}
  shopt -s extglob; p=${"$"}{p//$'\e['*([0-9;])m/}; echo "${"$"}{p#$'\n'}"; }
show() { local s; s=$(showDim); echo "${"$"}{s//'~['/[}"; }
settle() { local f; __prompt; [[ $__prompt_fresh ]] && return
  for f in "$__prompt_dir"/*.pid; do while [[ -s $f ]]; do sleep 0.05; done; done; __prompt; }
`;
const run = (cwd, script, env = {}) => {
  const state = newDir("state");
  const { SSH_CONNECTION, PROMPT_COMMAND, ...base } = process.env;
  return execFileSync("bash", ["--norc", "-c", `. "${promptFile}"; OSTYPE=linux-gnu; ${helpers} __prompt_init\n${script}`], {
    cwd, env: { ...base, ...gitEnv, XDG_RUNTIME_DIR: state, HOME: "/nonexistent", ...env }, encoding: "utf8",
  }).replace(/\n$/, "");
};
// A git that waits, and logs each start.
const slowGit = (seconds) => {
  const bin = newDir("bin");
  const real = execFileSync("bash", ["-c", "type -P git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho x >>"${bin}/log"\nsleep ${seconds}\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  return { env: { PATH: `${bin}:${process.env.PATH}` }, starts: () => readFileSync(join(bin, "log"), "utf8").trim().split("\n").length };
};

test("clean repo shows the branch and no symbols", () => {
  assert.equal(run(newRepo(), "settle; show"), "♜ repo on git main \n> ");
});

test("shows each kind of change", () => {
  const dir = newRepo();
  writeFileSync(join(dir, "a"), "stash\n");
  git(dir, "stash", "-q");
  writeFileSync(join(dir, "a"), "2\n");
  writeFileSync(join(dir, "new"), "1\n");
  writeFileSync(join(dir, "staged"), "1\n");
  git(dir, "add", "staged");
  rmSync(join(dir, "b"));
  assert.match(run(dir, "settle; show"), /git main \[\$x!\+\?\]/);
});

test("shows conflict, ahead, behind and diverged", () => {
  const dir = newRepo();
  const commit = (text) => { writeFileSync(join(dir, "a"), text); git(dir, "commit", "-qam", text); };
  git(dir, "branch", "base");
  git(dir, "branch", "-q", "--set-upstream-to=base");
  commit("ahead");
  assert.match(run(dir, "settle; show"), /\[>\]/);
  git(dir, "checkout", "-q", "-b", "other", "base");
  git(dir, "branch", "-q", "--set-upstream-to=main");
  assert.match(run(dir, "settle; show"), /git other \[<\]/);
  commit("other");
  assert.match(run(dir, "settle; show"), /\[<>\]/);
  assert.throws(() => git(dir, "merge", "main"));
  assert.match(run(dir, "settle; show"), /git other \(MERGING\) \[=<>\]/);
});

test("worktree and detached HEAD", () => {
  const dir = newRepo();
  const tree = join(newDir(), "tree");
  git(dir, "worktree", "add", "-q", "--detach", tree);
  const hash = git(dir, "rev-parse", "HEAD").slice(0, 7);
  assert.match(run(tree, "settle; show"), new RegExp(`^♜ tree on git HEAD \\(${hash}\\) `));
});

test("a branch name with a command in it does not run", () => {
  const dir = newRepo();
  const name = "$(touch${IFS}pwned)`touch${IFS}pwned`";
  git(dir, "checkout", "-q", "-b", name);
  assert.ok(run(dir, "settle; show").includes(`git ${name} `));
  assert.ok(!existsSync(join(dir, "pwned")));
});

test("slow git: does not wait, then shows the last known symbols dim", () => {
  const dir = newRepo();
  writeFileSync(join(dir, "new"), "1\n");
  const slow = slowGit(1);
  const out = run(dir, `a=$EPOCHREALTIME; __prompt; b=$EPOCHREALTIME; showDim
    echo "ms $(( (\${b/./} - \${a/./}) / 1000 ))"; __prompt; __prompt; sleep 0.1; settle; showDim`, slow.env);
  assert.match(out, /git main ~\[\.\.\]/);
  assert.match(out, /git main ~\[\?\]/);
  assert.ok(Number(out.match(/ms (\d+)/)[1]) < 700, out);
  assert.ok(slow.starts() <= 3, "one git at a time");
});

test("a git that fails is not shown as clean", () => {
  const bin = newDir("bin");
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "git"), 0o755);
  assert.match(run(newRepo(), "settle; show", { PATH: `${bin}:${process.env.PATH}` }), /\[\.\.\]/);
});

test("keeps $! and the exit code of the user", () => {
  const out = run(newRepo(), "sleep 0 & p=$!; (exit 3); __prompt; [[ $! == $p ]] && echo same; echo code $__prompt_exit; show");
  assert.match(out, /^same\ncode 3\n/);
  assert.match(out, /\nx $/);
});

test("path: ~, and at most three folders", () => {
  const dir = newDir("a/b/c/d");
  assert.equal(run(dir, "__prompt; show"), "♜ b/c/d \n> ");
  assert.equal(run(dir, "__prompt; show", { HOME: dir }), "♜ ~ \n> ");
});

test("node version from fnm, red when .nvmrc asks for another", () => {
  const bin = join(newDir("node-versions"), "v24.21.0/installation/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), "#!/bin/sh\n");
  chmodSync(join(bin, "node"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const dir = newDir();
  assert.doesNotMatch(run(dir, "__prompt; show", env), /nodejs/);
  for (const [want, ok] of [["24", "1"], ["v24.21.0", "1"], ["lts/*", "1"], ["2", ""], ["26", ""]]) {
    writeFileSync(join(dir, ".nvmrc"), `${want}\n`);
    assert.match(run(dir, 'show_ok() { echo "ok=$__prompt_node_ok"; }; __prompt; show; show_ok', env),
      new RegExp(`via nodejs v24\\.21\\.0 \\n> \\nok=${ok}$`), want);
  }
});

test("shows how long a slow command took, once", () => {
  const dir = newDir();
  const out = run(dir, `: "\${PS0@P}"; __prompt_start=$((__prompt_start - 65000000)); __prompt; show; __prompt; show`, { HOME: dir });
  assert.equal(out, "♜ ~ took 1m5s \n> \n♜ ~ \n> ");
});
