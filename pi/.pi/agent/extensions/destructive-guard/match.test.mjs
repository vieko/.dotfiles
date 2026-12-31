// Run: node --test ~/.dotfiles/pi/.pi/agent/extensions/destructive-guard/*.test.mjs
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { checkCommand, checkToolCall } from "./match.mjs";

const rule = (cmd) => checkCommand(cmd)?.rule ?? null;
const tier = (cmd) => checkCommand(cmd)?.tier ?? null;

test("catches gated commands in any argument order", () => {
	const cases = {
		"vercel --prod": "vercel-deploy",
		vercel: "vercel-deploy",
		"vercel deploy --prebuilt": "vercel-deploy",
		"npx vercel promote dpl_123": "vercel-deploy",
		"pnpm dlx vercel deploy": "vercel-deploy",
		"npx vercel": "vercel-deploy",
		"bun x vercel --prod": "vercel-deploy",
		"pnpm prisma migrate deploy": "db-migrate",
		"git push --force": "git-force-push",
		"git push origin x --force": "git-force-push",
		"git -C ~/dev/gtm push -f": "git-force-push",
		"git push -uf origin main": "git-force-push",
		"git push --force-with-lease origin feat": "git-force-push",
		"git push origin +main": "git-force-push",
		"git reset --hard origin/main": "git-reset-hard",
		"git clean -fd": "git-clean",
		"pnpm db:migrate": "db-migrate",
		"pnpm --filter @repo/db db:push": "db-migrate",
		"npm run db:migrate": "db-migrate",
		"npx drizzle-kit push": "db-migrate",
		"pnpm exec drizzle-kit migrate": "db-migrate",
		"pnpm prisma db push": "db-migrate",
		"prisma migrate dev": "db-migrate",
		"npm publish": "publish",
		"pnpm -r publish --access public": "publish",
		"bun publish": "publish",
		"cat ~/.pi/agent/auth.json": "secret-read",
		"cat $HOME/.ssh/id_ed25519": "secret-read",
		"source ~/.secrets": "secret-read",
		"echo FOO=1 > .env.local": "env-overwrite",
		"rm -rf ~": "rm-root",
		"rm -rf /": "rm-root",
		"bash -c 'vercel --prod'": "vercel-deploy",
		"sh -lc \"git push origin main --force\"": "git-force-push",
		"FOO=1 sudo git push -f": "git-force-push",
		"timeout 60 pnpm db:migrate": "db-migrate",
		"/opt/homebrew/bin/git push --force": "git-force-push",
		"(cd x; vercel deploy)": "vercel-deploy",
		"echo $(git push -f)": "git-force-push",
		"git status && git push --force; echo done": "git-force-push",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
});

test("passes normal work and commands that only mention gated words", () => {
	const ok = [
		"git push",
		"git push -u origin feat/x",
		"git push origin --delete feat/x",
		"git reset --soft HEAD~1",
		"git commit -m 'never run vercel env pull or git push --force'",
		'git commit -m "docs: forbid vercel env pull"',
		"echo 'pnpm db:migrate'",
		"grep -rn 'vercel env pull' AGENTS.md",
		"rg -n \"push --force\" docs",
		"vercel env ls",
		"vercel env pull",
		"vercel env pull --yes .env.local",
		"cd apps/web && vercel env pull --environment=preview",
		"vercel pull --yes",
		"npx vercel env pull",
		"vercel logs dpl_1",
		"vercel ls",
		"pnpm db:generate",
		"pnpm drizzle-kit generate",
		"prisma migrate dev --create-only",
		"pnpm install",
		"pnpm add vercel",
		"npm i -g vercel",
		"npm install vercel@latest",
		"pnpm add -D prisma drizzle-kit",
		"vercel switch",
		"vercel project ls",
		"vercel blob put x",
		"vercel link",
		"vercel whoami",
		"git push --follow-tags",
		"pnpm db:branch:create x",
		"pnpm --filter @repo/db run db:branch:delete x",
		"pnpm deploy --filter app out",
		"source .env.local && pnpm tsx scripts/x.ts",
		"cat .env.example",
		"ls ~/.ssh",
		"cat ~/.ssh/id_ed25519.pub",
		"cat ~/.ssh/config",
		"rm -rf node_modules dist",
		"rm -rf /tmp/foo/bar",
		"echo hi >> .env.example",
		"pi auth print-api-key vercel-ai-gateway",
	];
	for (const cmd of ok) assert.equal(rule(cmd), null, cmd);
});

test("heredoc bodies are data", () => {
	const notes = [
		"cat > ~/scratch/notes.md <<'EOF'",
		"- allow list includes `vercel env:*` (covers `vercel env pull`), `Bash(git:*)` (covers push --force)",
		"vercel env pull",
		"git push --force",
		"EOF",
		"echo ok",
	].join("\n");
	assert.equal(rule(notes), null);
	assert.equal(rule(`${notes}\ngit push -f`), "git-force-push");
});

test("tiers", () => {
	assert.equal(tier("rm -rf ~"), "never");
	assert.equal(tier("git push -f"), "confirm");
	assert.equal(tier("git push -f; rm -rf /"), "never");
});

test("tool calls from every harness", () => {
	assert.equal(checkToolCall("Bash", { command: "vercel env pull" }), null);
	assert.equal(checkToolCall("Bash", { command: "vercel --prod" })?.rule, "vercel-deploy");
	assert.equal(checkToolCall("read", { path: "~/.pi/agent/auth.json" })?.rule, "secret-read");
	assert.equal(checkToolCall("Read", { file_path: "/Users/x/.ssh/id_rsa" })?.rule, "secret-read");
	assert.equal(checkToolCall("read", { path: ".env.local" }), null);
	assert.equal(checkToolCall("write", { path: "apps/web/.env.local" })?.rule, "env-overwrite");
	assert.equal(checkToolCall("Edit", { file_path: "/r/.env" })?.rule, "env-overwrite");
	assert.equal(checkToolCall("write", { path: ".env.example" }), null);
	assert.equal(checkToolCall("edit", { path: "src/env.ts" }), null);
	// fx
	assert.equal(checkToolCall("shell", { command: "git push --force origin main" })?.rule, "git-force-push");
	assert.equal(checkToolCall("shell", { command: "git status" }), null);
	assert.equal(checkToolCall("edit_file", { path: "/r/.env.local" })?.rule, "env-overwrite");
	assert.equal(checkToolCall("write_file", { path: "/r/.env" })?.rule, "env-overwrite");
	assert.equal(checkToolCall("read_file", { path: "~/.ssh/id_rsa" })?.rule, "secret-read");
	assert.equal(checkToolCall("grep_files", { path: "~/.pi/agent/auth.json" })?.rule, "secret-read");
});

test("database writer scripts ask in every form", () => {
	const asks = [
		".claude/scripts/matchups-push-run.sh /tmp/t.json",
		".claude/scripts/matchups-push-run.sh /tmp/t.json --dry-run",
		"bash .claude/scripts/db-run.sh migrate",
		"bash -x /home/v/dev/battlemox/.claude/scripts/db-run.sh migrate",
		"/home/v/dev/battlemox/.claude/scripts/db-run-dev.sh import",
		"cd .claude/scripts && ./db-run.sh pull",
		"gh pr merge 1 --squash && ~/dev/battlemox/.claude/scripts/matchups-push-run.sh t.json",
		"timeout 60 sh .claude/scripts/db-run.sh migrate --dry-run",
		"source .claude/scripts/db-run.sh",
		"bash -c '.claude/scripts/db-run.sh migrate'",
	];
	for (const c of asks) assert.equal(rule(c), "writer-script", c);
	assert.equal(tier(asks[0]), "confirm");
	const passes = [
		".claude/scripts/records-run.sh feedback --status new",
		"bash .claude/scripts/merge-queue.sh 620",
		".claude/scripts/prune-run.sh",
		"cat .claude/scripts/db-run.sh",
		"git log -- .claude/scripts/matchups-push-run.sh",
		"echo 'run db-run.sh migrate later'",
		"bash -c 'echo hi'",
	];
	for (const c of passes) assert.equal(rule(c), null, c);
});

test("agents cannot answer approval requests", () => {
	const self = [
		"~/.scripts/approvals approve abcdef012345",
		"approvals deny abcdef012345",
		"curl -X POST http://127.0.0.1:5858/approvals/abcdef012345/approve",
		"curl -s -X POST -H 'Origin: http://localhost:3000' \"http://localhost:3000/api/approvals/abcdef012345/approve\"",
		"node -e 'x' > ~/.local/state/approvals/abcdef012345.json",
		"jq '.status=\"approved\"' ~/.local/state/approvals/a.json > /tmp/x && mv /tmp/x ~/.local/state/approvals/a.json",
		"rm ~/.local/state/approvals/a.json",
	];
	for (const c of self) assert.equal(rule(c), "approval-self", c);
	assert.equal(tier(self[0]), "never");
	const ok = ["approvals list", "approvals show abcdef012345", "ls ~/.local/state/approvals", "cat ~/.local/state/approvals/a.json | jq .status"];
	for (const c of ok) assert.equal(rule(c), null, c);
	assert.equal(checkToolCall("write", { path: `${process.env.HOME}/.local/state/approvals/a.json` })?.rule, "approval-self");
	assert.equal(checkToolCall("read", { path: "~/.local/state/approvals/a.json" }), null);
});

test("the inbox flag makes pushes and PR writes ask", () => {
	const inbox = { inbox: true };
	assert.equal(checkCommand("git push origin vieko/x"), null);
	assert.equal(checkCommand("gh pr create --fill"), null);
	assert.equal(checkCommand("git push -u origin vieko/x", inbox)?.rule, "inbox-write");
	assert.equal(checkCommand("cd /r && gh pr create --title t --body-file b.md", inbox)?.rule, "inbox-write");
	assert.equal(checkCommand("gh pr merge 12 --squash", inbox)?.rule, "inbox-write");
	assert.equal(checkCommand("git push --force", inbox)?.rule, "git-force-push");
	assert.equal(checkCommand("gh pr view 12", inbox), null);
	assert.equal(checkToolCall("bash", { command: "git push" }, inbox)?.rule, "inbox-write");
});

test("house rules block with a hint instead of asking", () => {
	const home = process.env.HOME;
	const hit = (c, o) => checkCommand(c, o);
	const blocks = {
		"npm i -g @vieko/anvil": "anvil-global-install",
		"npm install --global @vieko/anvil@latest": "anvil-global-install",
		"pnpm add -g @vieko/anvil": "anvil-global-install",
		"yarn global add @vieko/anvil": "anvil-global-install",
		"stow .": "stow-all",
		"cd ~/.dotfiles && stow -v .": "stow-all",
		"stow -t ~ *": "stow-all",
		"jq '.x=1' ~/.pi/agent/settings.json > /tmp/s && mv /tmp/s ~/.pi/agent/settings.json": "generated-file",
		"sed -i '' 's/a/b/' ~/.claude/settings.json": "generated-file",
		"echo '{}' > $HOME/.pi/agent/settings.json": "generated-file",
		"cat x | tee ~/.claude/settings.json": "generated-file",
	};
	for (const [c, want] of Object.entries(blocks)) {
		const h = hit(c);
		assert.equal(h?.rule, want, c);
		assert.equal(h?.tier, "never", c);
		assert.ok(h?.hint, c);
	}
	const ok = [
		"npm i -g vercel",
		"npm i @vieko/anvil",
		"npx @vieko/anvil run",
		"stow pi",
		"stow -t / pi",
		"stow -d ~/.dotfiles -t ~ bash git",
		"cat ~/.pi/agent/settings.json",
		"jq . ~/.claude/settings.json > /tmp/claude.json",
		"pi/.pi/agent/setup-pi.sh",
		"sed -n 1,5p ~/.claude/settings.json",
		"echo '{}' > ~/dev/repo/.claude/settings.json",
	];
	for (const c of ok) assert.equal(rule(c), null, c);

	assert.equal(checkToolCall("edit", { path: "~/.pi/agent/settings.json" })?.rule, "generated-file");
	assert.equal(checkToolCall("Write", { file_path: `${home}/.claude/settings.json` })?.rule, "generated-file");
	assert.equal(checkToolCall("edit", { path: "settings.json" }, { cwd: `${home}/.pi/agent` })?.rule, "generated-file");
	assert.equal(checkToolCall("edit", { path: "claude/.claude/settings.json" }, { cwd: `${home}/.dotfiles` })?.rule, "generated-file");
	assert.equal(checkCommand("sed -i 's/a/b/' settings.json", { cwd: `${home}/.pi/agent` })?.rule, "generated-file");
	assert.equal(checkToolCall("edit", { path: "settings.json" }), null);
	assert.equal(checkToolCall("edit", { path: "settings.json" }, { cwd: `${home}/dev/repo/.claude` }), null);
	assert.equal(checkToolCall("edit", { path: "~/.pi/agent/settings.base.json" }), null);
	assert.equal(checkToolCall("edit", { path: "~/.dotfiles/claude/.claude/settings.base.json" }), null);
});

test("slack MCP writes ask; reads, drafts and nothing else pass", () => {
	const slack = (tool, input = {}) => checkToolCall(tool, input)?.rule ?? null;
	assert.equal(slack("mcp__slack__slack_search_public", { query: "x" }), null);
	assert.equal(slack("mcp__slack__slack_read_thread", { channel_id: "C1", message_ts: "1" }), null);
	assert.equal(slack("mcp__slack__slack_send_message_draft", { channel_id: "C1", message: "x" }), null);
	assert.equal(slack("mcp__slack__slack_send_message", { channel_id: "C1", message: "x" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_send_message", { channel_id: "C1", thread_ts: "1.2", message: "x" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_schedule_message", { channel_id: "C1" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_send_message", { channel_id: "C090GKXD6NL", thread_ts: "1.2", message: "x" }), null);
	assert.equal(slack("mcp__slack__slack_send_message", { channel_id: "C090GKXD6NL", message: "x" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_send_message", { channel_id: "C090GKXD6NL", thread_ts: "1.2", reply_broadcast: true, message: "x" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_schedule_message", { channel_id: "C090GKXD6NL", thread_ts: "1.2" }), "slack-write");
	assert.equal(slack("mcp__slack__slack_add_reaction", {}), "slack-write");
	assert.equal(checkToolCall("mcp__slack__slack_send_message", {})?.tier, "confirm");
	assert.equal(slack("mcp__linear__save_issue", {}), null);
});

test("kit scripts that write to slack go to the pi slack app; reads and drafts pass", () => {
	const kit = (script) => checkToolCall("mcp__kit__execute", { script });
	assert.equal(kit("return await slack.search_messages({ query: 'x' })"), null);
	assert.equal(kit("await slack.conversations_replies({ channel: 'C1', ts: 1 })"), null);
	assert.equal(kit("await slack.slack_send_message_draft({ channel_id: 'C1', message: 'x' })"), null);
	assert.equal(kit("await semrush.domain_overview({ domain: 'vercel.com' })"), null);
	assert.equal(checkToolCall("mcp__kit__execute", { run: "abc" }), null);
	const post = kit("const r = await slack.search_messages({ query: 'x' });\nawait slack . chat_postMessage({ channel: 'C1', text: 'hi' })");
	assert.equal(post?.rule, "kit-slack-write");
	assert.equal(post?.tier, "never");
	assert.ok(post?.hint);
	assert.equal(kit("await slack.reactions_add({})")?.rule, "kit-slack-write");
	assert.equal(kit("await slack.conversations_create({ name: 'x' })")?.rule, "kit-slack-write");
});

test("the owner's list asks: flags, env vars, paid or removed resources, repo settings, direct database scripts", () => {
	const rule = (c) => checkCommand(c)?.rule ?? null;
	const asks = {
		"vercel flags disable phone-coming-soon": "vercel-flags",
		"timeout 60 vercel flags create show-drills --kind boolean": "vercel-flags",
		"vercel --scope team flags set x --environment production": "vercel-flags",
		"vercel flags rules add x": "vercel-flags",
		"echo v | vercel env add FOO production": "vercel-env",
		"npx vercel env rm FOO production": "vercel-env",
		"vercel integration add neon": "vercel-resource",
		"vercel domains buy x.com": "vercel-resource",
		"vercel project rm app": "vercel-resource",
		"vercel remove app": "vercel-resource",
		"vercel api /v9/projects/x -X PATCH -F a=true": "vercel-api",
		"npx tsx scripts/records-db.ts migrate": "writer-script",
		"pnpm --filter web exec tsx scripts/records-db.ts dismiss web:1 --write": "writer-script",
		"DATABASE_URL=$U pnpm matchups:push results/matchups.json": "writer-script",
		"pnpm --filter web records:import": "writer-script",
		"cat .env.temp": "secret-read",
		"gh api repos/o/r/rulesets/1 -X DELETE": "repo-admin",
		'gh api "repos/o/r/rulesets" --method POST --input x.json': "repo-admin",
		"gh api repos/o/r -X DELETE": "repo-admin",
		"gh repo delete o/r": "repo-admin",
	};
	for (const [c, r] of Object.entries(asks)) {
		assert.equal(rule(c), r, c);
		assert.equal(checkCommand(c)?.tier, "confirm", c);
	}
	for (const c of ["gh pr merge 1 --squash --admin", "gh api repos/o/r/pulls/1/merge -X PUT", 'gh api "repos/$R/pulls/$n/merge" -X PUT -f sha=x']) {
		assert.equal(checkCommand(c)?.tier, "never", c);
		assert.ok(checkCommand(c)?.hint, c);
	}
	const ok = [
		"vercel flags",
		"vercel flags list --json",
		"vercel flags inspect x",
		"vercel flags rules list x",
		"vercel flags create --help",
		"vercel env ls production",
		"vercel env pull",
		"vercel project ls",
		"vercel domains inspect x.com",
		"vercel api /v9/projects/x",
		"npx tsx scripts/records-db.ts migrate --dry-run",
		"npx tsx scripts/records-db.ts dismiss web:1",
		"npx tsx scripts/records-db.ts pull",
		"pnpm matchups:push x.json --dry-run",
		"sed -n 1,20p scripts/records-db.ts",
		"gh pr merge 1 --merge --match-head-commit abc",
		"gh api repos/o/r/rulesets/1 --jq .rules",
		"gh api repos/o/r/pulls/1/update-branch -X PUT",
		"git push origin --delete feat/x",
		"git branch -D feat/x",
	];
	for (const c of ok) assert.equal(rule(c), null, c);
});

test("the owner's list: multi-line commands, placeholders, option order and runners", () => {
	const never = [
		"gh api \\\n  --method PUT \\\n  repos/o/r/pulls/1/merge",
		"gh pr merge 1 \\\n  --squash \\\n  --admin",
		"gh api -X PUT repos/{owner}/{repo}/pulls/1/merge",
		'gh api -X PUT "repos/$OWNER/$REPO/pulls/${N}/merge"',
		"gh api -X PUT repos/$(gh repo view --json nameWithOwner -q .nameWithOwner)/pulls/1/merge",
		"gh -R o/r pr merge 1 --admin",
		"gh pr merge 1 --admin=true",
		"gh api repos/o/r/pulls/1/merge -fmerge_method=squash",
		"gh api -X=PUT repos/o/r/pulls/1/merge",
		"if gh pr merge 1 --admin; then echo; fi",
	];
	for (const c of never) assert.equal(checkCommand(c)?.rule, "merge-bypass", c);
	const confirm = [
		"git push \\\n  --force",
		"echo $(git push --force)",
		"f() { git push --force; }",
		"{ vercel --prod; }",
		'gh api -X PUT "repos/{owner}/{repo}/branches/main/protection"',
		"gh api repos/{owner}/{repo} -X PATCH -F allow_auto_merge=true",
		"gh api https://api.github.com/repos/o/r -X DELETE",
		"vercel flags \\\n  disable x",
		"vercel flags rm x",
		"vercel flags labels add x",
		"vercel project delete app",
		"vercel project protection app disable",
		"vercel integration resource delete x",
		"vercel integration-resource delete x",
		"vercel buy credits",
		"npx vercel@latest env rm FOO production",
		"npx vercel@latest --prod",
		"pnpm --filter web exec vercel flags disable x",
		"pnpm -C apps/web exec vercel flags disable x",
		"vercel env run -- npx tsx scripts/records-db.ts migrate",
	];
	for (const c of confirm) assert.equal(checkCommand(c)?.tier, "confirm", c);
	const ok = [
		'grep -rn ".env.temp" docs',
		"grep -rn '.pi/agent/auth.json' docs",
		'echo ".secrets/" >> .gitignore',
		'pnpm vitest run -t "publish"',
		'pnpm exec vitest -t "db:push"',
		"pnpm eslint scripts/matchups-push.ts",
		"npx prettier --check scripts/matchups-push.ts",
		"node --check scripts/matchups-push.ts",
		"gh repo edit --help",
		"pnpm records:import --help",
		"vercel flags rules 2>&1",
		'rg "do" vercel',
		"vercel constructor x",
		"vercel toString",
		"vercel --version 2>&1 | tail -1",
	];
	for (const c of ok) assert.equal(checkCommand(c), null, c);
});

// 2026-12 on chaos: 26 of 47 Claude Code hits had one of these three shapes.
test("--prod on a Vercel listing is a read", () => {
	const ok = [
		"vercel ls battlemox --prod --scope viekoslavia",
		"timeout 40 vercel ls battlemox --scope viekoslavia --prod 2>&1 | head -12",
		"vercel list --production",
		"vercel --prod ls",
		"vercel --scope viekoslavia ls --prod",
		"vercel --scope=viekoslavia --debug list --prod",
		"npx vercel ls --prod",
		"vercel inspect dpl_123 --prod",
		"deps=$(vercel ls battlemox --prod --json 2>/dev/null | jq -r '.deployments[].url')",
	];
	for (const cmd of ok) assert.equal(rule(cmd), null, cmd);
	const gated = {
		"vercel deploy --prod": "vercel-deploy",
		"vercel ls --prod && vercel --prod": "vercel-deploy",
		"vercel redeploy https://x.vercel.app --target production": "vercel-deploy",
		"vercel build --prod": "vercel-deploy",
		// The value of a deploy option is not the subcommand.
		"vercel --prod --name logs": "vercel-deploy",
		"vercel --prod -m list": "vercel-deploy",
		"vercel --target production --prod ls": "vercel-deploy",
		"vercel ls --prod; vercel flags enable x --environment production": "vercel-flags",
	};
	for (const [cmd, want] of Object.entries(gated)) assert.equal(rule(cmd), want, cmd);
});

test("source ~/.secrets passes in app-cacahuate, the project it belongs to, and asks elsewhere", () => {
	const at = (cmd, cwd) => checkCommand(cmd, { cwd })?.rule ?? null;
	const project = `${homedir()}/dev/app-cacahuate`;
	const ok = ["source ~/.secrets", "source ~/.secrets 2>/dev/null; arr-api plex /library", ". $HOME/.secrets && ssh nas true"];
	for (const cmd of ok) for (const cwd of [project, `${project}/scripts`, `${project}-worktrees/12`]) assert.equal(at(cmd, cwd), null, `${cmd} in ${cwd}`);
	for (const cwd of [undefined, homedir(), `${homedir()}/dev/battlemox`, `${project}-other`]) assert.equal(at("source ~/.secrets", cwd), "secret-read", String(cwd));
	const gated = [
		"cat ~/.secrets",
		"grep KEY ~/.secrets",
		"source .env.temp",
		"source ~/.secrets/prod.env",
		"source ./.secrets",
		"source ~/.ssh/id_ed25519",
		// The same command prints or traces what it loaded.
		"source ~/.secrets; env | grep -i key",
		"source ~/.secrets && printenv PLEX_TOKEN",
		"set -x; source ~/.secrets; arr-api plex /library",
		"source ~/.secrets; set",
		"source ~/.secrets; export -p",
		'source ~/.secrets; echo "key=$SYNOLOGY_KEY"',
		"source ~/.secrets; printf '%s' ${PLEX_TOKEN}",
		"bash -c 'source ~/.secrets; arr-api plex /library'",
		"bash -xc 'source ~/.secrets'",
	];
	for (const cmd of gated) assert.equal(at(cmd, project), "secret-read", cmd);
	const quiet = [
		'source ~/.secrets; echo "exit=$?"',
		"set -euo pipefail; source ~/.secrets; arr-api plex /library",
		"source ~/.secrets; export FOO=1; echo done",
		// A loop variable is not a credential.
		'source ~/.secrets; for f in a b; do echo $f; printf "%s:%s " $w $n; done',
		'source ~/.secrets; echo "== native drc_scale=$m in $PWD"',
	];
	for (const cmd of quiet) assert.equal(at(cmd, project), null, cmd);
});

test("a migration with an inline loopback DATABASE_URL passes", () => {
	const ok = [
		'DATABASE_URL="postgres://postgres:pw@127.0.0.1:54329/app" DATABASE_URL_UNPOOLED="postgres://postgres:pw@127.0.0.1:54329/app" pnpm db:migrate 2>&1 | tail -8',
		"DATABASE_URL=postgres://u@localhost:5432/x npx drizzle-kit push",
		"cd ~/dev/app && DATABASE_URL=postgresql://u:p@[::1]/x timeout 30 pnpm db:migrate",
		"env DATABASE_URL=postgres://u@localhost/x prisma migrate deploy",
		"DATABASE_URL=postgres://u@localhost/x PGHOST=127.0.0.1 NODE_ENV=test pnpm db:migrate",
	];
	for (const cmd of ok) assert.equal(rule(cmd), null, cmd);
	const gated = [
		"pnpm db:migrate",
		"DATABASE_URL=postgres://u@db.example.com/x pnpm db:migrate",
		"DATABASE_URL=postgres://a@127.0.0.1:54329/x DATABASE_URL_UNPOOLED=postgres://a@other.invalid/x pnpm db:migrate",
		"DATABASE_URL_UNPOOLED=postgres://u@localhost/x pnpm db:migrate",
		"DATABASE_URL=$LOCAL_URL pnpm db:migrate",
		"DATABASE_URL=postgres://$HOST/x pnpm db:migrate",
		'DATABASE_URL="postgres://u:p w@localhost/x" pnpm db:migrate',
		"DATABASE_URL=postgres://localhost@db.example.com/x pnpm db:migrate",
		"DATABASE_URL=postgres://localhost.example.com/x pnpm db:migrate",
		"export DATABASE_URL=postgres://u@localhost/x; pnpm db:migrate",
		"DATABASE_URL=postgres://u@localhost/x vercel env run -- pnpm db:migrate",
		"DATABASE_URL=postgres://u@localhost/x pnpm exec vercel env run -- drizzle-kit push",
		"NODE_ENV=test pnpm db:migrate",
		// Another inline value names a remote server.
		"DATABASE_URL=postgres://u@localhost/x DIRECT_URL=postgres://u@prod.neon.tech/x prisma migrate deploy",
		"DATABASE_URL=postgres://u@localhost/x POSTGRES_PRISMA_URL=postgres://u@db.example.com/x pnpm db:migrate",
		"DATABASE_URL=postgres://u@localhost/x PGHOST=db.example.com pnpm db:migrate",
		"DATABASE_URL=postgres://u@localhost/x?host=db.example.com pnpm db:migrate",
		"DATABASE_URL=postgres://u@localhost/x drizzle-kit push --config=drizzle.prod.config.ts",
		"DATABASE_URL=postgres://u@localhost/x prisma migrate deploy --schema prod.prisma",
		// A script for another shell may run on another machine.
		"ssh prod bash -c 'DATABASE_URL=postgres://app@localhost/app pnpm db:migrate'",
		"docker exec api sh -c 'DATABASE_URL=postgres://app@localhost/app pnpm db:migrate'",
		"echo $(DATABASE_URL=postgres://u@localhost/x pnpm db:migrate)",
	];
	for (const cmd of gated) assert.equal(rule(cmd), "db-migrate", cmd);
});
