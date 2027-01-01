// Run: node --test ~/.dotfiles/pi/.pi/agent/extensions/destructive-guard/*.test.mjs
import assert from "node:assert/strict";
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
	// An unquoted delimiter with a hyphen or a dot is one word; a here-string opens no body.
	for (const d of ["END-NOTES", "EOF.1", "-\tEND-NOTES"]) {
		const end = d.replace(/^-\t/, "");
		assert.equal(rule(`cat <<${d}\ngit push --force\ndon't run vercel --prod\n${end}\necho ok`), null, d);
		assert.equal(rule(`cat <<${d}\nnotes\n${end}\ngit push --force`), "git-force-push", d);
	}
	// A quoted one is read only as a plain name, as before: its body still asks.
	assert.equal(rule("cat <<'END-NOTES'\ngit push --force\nEND-NOTES"), "git-force-push");
	assert.equal(rule("grep x <<< foo\ngit push --force"), "git-force-push");
	assert.equal(rule("grep x <<<foo\nfoo\nvercel --prod"), "vercel-deploy");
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
		"vercel flags rules 2>&1",
		'rg "do" vercel',
		"vercel constructor x",
		"vercel toString",
		"vercel --version 2>&1 | tail -1",
	];
	for (const c of ok) assert.equal(checkCommand(c), null, c);
});

// 2026-12 on chaos: 22 of 47 Claude Code asks were a listing with --prod.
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

test("a shell finds its -c script after other options", () => {
	const cases = {
		"bash -c 'vercel --prod'": "vercel-deploy",
		"bash -xc 'vercel --prod'": "vercel-deploy",
		"bash -lc 'vercel --prod'": "vercel-deploy",
		"bash -x -c 'vercel --prod'": "vercel-deploy",
		"bash -o pipefail -c 'vercel --prod'": "vercel-deploy",
		"bash --norc -c 'vercel --prod'": "vercel-deploy",
		"bash -euo pipefail -c 'git push --force'": "git-force-push",
		"bash -x -c '.claude/scripts/db-run.sh migrate'": "writer-script",
		"bash --noprofile --norc -e -o pipefail -lc \"pnpm db:migrate\"": "db-migrate",
		"zsh -i -c 'git push -f'": "git-force-push",
		"sh +x -c 'vercel --prod'": "vercel-deploy",
		"timeout 60 bash -x -c 'vercel --prod'": "vercel-deploy",
		"cd /r && bash -e -c 'cd web && vercel --prod'": "vercel-deploy",
		"bash -x .claude/scripts/db-run.sh migrate": "writer-script",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
	for (const cmd of ["bash -x -c 'echo hi'", "bash -euo pipefail -c 'pnpm test'", "bash -x script.sh", "sh -e deploy.sh && git commit -c 'x'"]) assert.equal(rule(cmd), null, cmd);
});

test("a shell call that is only text in a string is not a command", () => {
	const ok = [
		"echo \"run bash -c 'vercel --prod' to deploy\"",
		"git commit -m \"docs: bash -c 'vercel --prod' asks\"",
		"grep -n \"bash -c 'git push --force'\" notes.md",
		"echo 'bash -c \"vercel --prod\"'",
		"echo \"eval 'vercel --prod'\"",
		"echo 'bash -x -c \"git push --force\"'",
		"gh pr create --title t --body \"covers bash -x -c 'vercel --prod' and eval 'git push -f'\"",
	];
	for (const cmd of ok) assert.equal(rule(cmd), null, cmd);
	// The call itself still asks, however the strings around it are written.
	const cases = {
		"bash -c \"bash -c 'vercel --prod'\"": "vercel-deploy",
		"eval \"bash -c 'vercel --prod'\"": "vercel-deploy",
		"bash -c \"eval 'git push --force'\"": "git-force-push",
		"echo \"bash -c \" && bash -c 'vercel --prod' && echo \"done\"": "vercel-deploy",
		"echo it\\'s done; bash -c 'vercel --prod'": "vercel-deploy",
		"echo $'it\\'s done' && bash -c 'vercel --prod'": "vercel-deploy",
		"# don't skip this\nbash -c 'vercel --prod'": "vercel-deploy",
		"echo ok # can't fail\nbash -c 'git push --force' # won't ask twice": "git-force-push",
		"echo \"it's\" && eval 'vercel --prod'": "vercel-deploy",
		"echo 'a' \"b\" && bash -c 'vercel --prod'": "vercel-deploy",
		// The script is the whole string, past a quote inside its "$(…)".
		'bash -lc "cd $(dirname "$f") && pnpm db:migrate"': "db-migrate",
		'bash -c "x=$(echo "a"); bash -c \'vercel --prod\'"': "vercel-deploy",
		'eval "cd $(dirname "$f") && vercel --prod"': "vercel-deploy",
		'bash -c "echo \\"hi\\" && vercel --prod"': "vercel-deploy",
		// Quotes paired wrongly before the call: it still asks.
		"echo a;# don't\nbash -c 'vercel --prod'": "vercel-deploy",
		"(# don't\n bash -c 'git push --force')": "git-force-push",
		"cat > n.md <<'END-NOTES'\ndon't forget\nEND-NOTES\nbash -c 'vercel --prod'": "vercel-deploy",
		"echo \"run bash -c 'it\" && bash -c 'vercel --prod'": "vercel-deploy",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
});

test("a substitution inside double quotes runs, so it is checked", () => {
	const cases = {
		'echo "$(vercel --prod)"': "vercel-deploy",
		'OUT="$(vercel --prod)"': "vercel-deploy",
		'echo "url: $(git push --force)"': "git-force-push",
		"echo \"$(bash -c 'vercel --prod')\"": "vercel-deploy",
		'url="$(vercel --prod --cwd "$dir")"': "vercel-deploy",
		'echo "$(echo "a" && bash -c \'vercel --prod\')"': "vercel-deploy",
		'echo "sha: $(git -C "$d" rev-parse HEAD) $(git push -f)"': "git-force-push",
		'echo "$(echo "$(vercel --prod)")"': "vercel-deploy",
		'git commit -m "docs: `git push --force` asks"': "git-force-push",
		'echo "$(cat ~/.pi/agent/auth.json)"': "secret-read",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
	// Not read: the `)` of a case pattern ends the substitution early, as it did before.
	assert.equal(rule('echo "$(case $x in a) echo 1;; esac; vercel --prod)"'), null);
	const ok = [
		'echo "$(git rev-parse HEAD)"',
		'sha="$(git -C "$dir" rev-parse HEAD)"; echo "$sha"',
		"echo '$(vercel --prod)'",
		'echo "\\$(vercel --prod)"',
		'git commit -m "docs: \\`git push --force\\` asks"',
		"git commit -m 'docs: `git push --force` asks'",
		'echo "$((1 + 2)) files"',
		'git commit -m "$(cat <<\'EOF\'\nfix: vercel --prod and git push --force ask\nEOF\n)"',
		'echo "unclosed $(vercel ls',
	];
	for (const cmd of ok) assert.equal(rule(cmd), null, cmd);
});

// A shell call inside a string is passed over as text only in a plain command
// (see unquote()). Each of these asked before dotfiles#134 and has something
// in it that the reading of quotes could get wrong, so it must keep asking.
test("a shell call in a string asks unless the command is plain", () => {
	const cases = {
		// An apostrophe in a heredoc body that is not stripped, or in a comment.
		"cat <<$TAG\ndon't\nX\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"cat <<$TAG\nsay 'hi\nX\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"cat <<---\n- 'a\n---\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"cat <<\\EOF\ndon't\nEOF\nbash -c \"vercel --prod\"\necho 'done'": "vercel-deploy",
		"cat > n.md <<'1'\ndon't\n1\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"(echo a)# don't\nbash -c \"vercel --prod\"; echo 'x'": "vercel-deploy",
		"(echo a)# the 'quoted thing\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"(# say 'hi\n bash -c \"vercel --prod\"; echo 'x')": "vercel-deploy",
		"echo hi # the 'quoted thing\nbash -c \"vercel --prod\"\necho 'ok'": "vercel-deploy",
		"echo ok # don't\necho ' x '\nbash -c \"git push --force\"\necho 'y'": "git-force-push",
		"# don't\ngit commit -m \"docs: bash -c 'vercel --prod' asks\"": "vercel-deploy",
		// A script built from quoted pieces, or run by a shell the pattern does not read.
		"bash -c 'echo '\\''hi'\\''; bash -c \"vercel --prod\"'": "vercel-deploy",
		"bash -c 'cd '\"$dir\"' && eval \"git push --force\"'": "git-force-push",
		"sh -c -- \"bash -c 'vercel --prod'\"": "vercel-deploy",
		"bash -Ec \"eval 'git push --force'\"": "git-force-push",
		"eval \"$A\" \"bash -c 'vercel --prod'\"": "vercel-deploy",
		"eval -- \"bash -c 'vercel --prod'\"": "vercel-deploy",
		"CMD=\"bash -c 'vercel --prod'\"; eval \"$CMD\"": "vercel-deploy",
		"echo \"bash -c 'vercel --prod'\" | bash": "vercel-deploy",
		"echo \"bash -c 'vercel --prod'\" | /bin/sh": "vercel-deploy",
		// A substitution or an escape the scanner reads short or long.
		"echo \"$(case $x in a) bash -c 'vercel --prod';; esac)\"": "vercel-deploy",
		"x=\"$(case $m in p) eval 'git push --force';; esac)\"": "git-force-push",
		"echo \"`echo \\`date\\``\"; bash -c 'vercel --prod'; echo \"ok\"": "vercel-deploy",
		"x=\"$(foo # (see x\n)\"; bash -c 'vercel --prod'; echo \".\"": "vercel-deploy",
		"echo \\$'a\\' ; bash -c \"vercel --prod\" ; echo 'x'": "vercel-deploy",
		"echo $$'a\\' ; bash -c \"vercel --prod\" ; echo 'x'": "vercel-deploy",
		"echo a'b' \"bash -c 'vercel --prod'\"": "vercel-deploy",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
});

// Blanking pairs quotes with the pattern it always had, whatever scanQuotes()
// reads, and a `<<` that opens no heredoc drops no line.
test("the reading of quotes never hides a plain command", () => {
	const cases = {
		'[[ $1 =~ ^(#|$) ]] || note="first\nsecond"; vercel --prod; echo "done"': "vercel-deploy",
		'ls my\\ #1 "a\nb"; vercel --prod; echo "c"': "vercel-deploy",
		'x="$(echo a # it\'s\n)"; vercel --prod; echo "y"': "vercel-deploy",
		"echo $((1<<4))\ngit push --force": "git-force-push",
		'grep -rn "<<" "$dir"\ngit push --force': "git-force-push",
		'[[ "$op" == "<<" ]] && x="y"\nvercel --prod': "vercel-deploy",
		"grep -c '<<' 'notes.md'\nvercel --prod": "vercel-deploy",
		"node -e 'x << \"a b\"'\ngit push --force": "git-force-push",
		"node -e 'x << \"a-b\"'\ngit push --force": "git-force-push",
		"perl -pe 's/<<<<<<< HEAD//' f.ts\ngit push --force": "git-force-push",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
});

test("deep nesting neither crashes the matcher nor slows it", () => {
	const parens = `echo "$(${"(".repeat(12000)}${")".repeat(12000)})"; vercel --prod`;
	assert.equal(rule(parens), "vercel-deploy");
	const strings = `echo ${'"$(echo '.repeat(300)}x${')"'.repeat(300)}; vercel --prod`;
	const start = performance.now();
	assert.equal(rule(strings), "vercel-deploy");
	assert.ok(performance.now() - start < 1000, `took ${performance.now() - start} ms`);
	assert.equal(rule('echo "$(echo "$(echo "$(vercel --prod)")")"'), "vercel-deploy");
});

// Known limit, named in the header of match.mjs: the matcher does not read a
// command handed to another host or program as a string. Pinned so a change
// here is a decision. The forms that say `bash -c` inside the string asked
// before dotfiles#134, through the false ask that PR removed; the same forms
// without it never asked.
test("a command handed to another host or program as a string is not checked", () => {
	const passes = [
		'ssh phyrexia "vercel --prod"',
		"ssh phyrexia 'git push --force origin main'",
		"ssh phyrexia git push --force",
		"ssh -p 22 host 'vercel --prod'",
		"ssh phyrexia \"bash -c 'vercel --prod'\"",
		"rex -S phyrexia run 'vercel --prod'",
		"S='vercel --prod'; rex -S phyrexia run \"$S\"",
		'echo "vercel --prod" | bash',
		"trap \"bash -c 'git push --force'\" EXIT",
		'trap "git push --force" EXIT',
		"su deploy -c \"bash -c 'vercel --prod'\"",
	];
	for (const cmd of passes) assert.equal(rule(cmd), null, cmd);
	assert.equal(rule("ssh phyrexia hostname && vercel --prod"), "vercel-deploy");
	assert.equal(rule('ssh phyrexia "$(vercel --prod)"'), "vercel-deploy");
});

test("import writes with or without --dry-run, by file or package name", () => {
	const asks = ["npx tsx scripts/records-db.ts import --dry-run", "pnpm --filter web records:import --dry-run", "npx tsx scripts/records-db.ts import"];
	for (const c of asks) assert.equal(rule(c), "writer-script", c);
	for (const c of ["pnpm matchups:push x.json --dry-run", "npx tsx scripts/matchups-push.ts x.json --dry-run"]) assert.equal(rule(c), null, c);
	assert.equal(rule("npx tsx scripts/matchups-push.ts x.json"), "writer-script");
	// records-db.ts reads no --help or --check: the command still runs.
	for (const c of ["npx tsx scripts/records-db.ts import --help", "pnpm records:import --help", "npx tsx scripts/records-db.ts migrate --check"]) assert.equal(rule(c), "writer-script", c);
	for (const c of ["node --check scripts/records-db.ts", "npx tsx scripts/records-db.ts --help"]) assert.equal(rule(c), null, c);
});

test("a shell keyword inside a word, or an option on timeout, does not hide the rest", () => {
	const cases = {
		"git push origin to-do --force": "git-force-push",
		"git push origin do-thing --force": "git-force-push",
		"vercel deploy --name else-where --prod": "vercel-deploy",
		"for b in a b; do git push origin $b --force; done": "git-force-push",
		"if true; then vercel --prod; else echo no; fi": "vercel-deploy",
		"while read b\ndo\n  git push -f origin $b\ndone": "git-force-push",
		"timeout -k 5 60 git push --force": "git-force-push",
		"timeout --foreground -s KILL 60 pnpm db:migrate": "db-migrate",
		"timeout 60 pnpm db:migrate": "db-migrate",
		"timeout -k 5 120 .claude/scripts/db-run.sh migrate --dry-run": "writer-script",
		// A keyword after the ]] , } or )) that closes a test needs no separator.
		"if [[ -n $x ]] then git push --force; fi": "git-force-push",
		"if { true; } then .claude/scripts/db-run.sh migrate; fi": "writer-script",
		"if (( 1 )) then vercel --prod; fi": "vercel-deploy",
		"while [[ -n $x ]] do git push -f; done": "git-force-push",
		"for b do git push --force origin $b; done": "git-force-push",
		"select b do git push --force origin $b; done": "git-force-push",
		"if if true; then true; fi then git push --force; fi": "git-force-push",
		"if a; then if b; then c; fi else vercel --prod; fi": "vercel-deploy",
		"while case x in x) true;; esac do git push -f; done": "git-force-push",
		"if a; then { b; } else git push -f; fi": "git-force-push",
		"timeout --signal KILL 60 git push --force": "git-force-push",
		"timeout --kill-after 5 60 pnpm db:migrate": "db-migrate",
		"timeout --signal=KILL 60 pnpm db:migrate": "db-migrate",
		"timeout .5 pnpm db:migrate": "db-migrate",
		'timeout "$T" git push --force': "git-force-push",
		"timeout $T git push --force": "git-force-push",
		// A variable that ends in } is not that }.
		"git push origin ${b} do --force": "git-force-push",
	};
	for (const [cmd, want] of Object.entries(cases)) assert.equal(rule(cmd), want, cmd);
	for (const cmd of ["timeout 5 git status", "for f in a b; do echo $f; done", "echo do it && git push", "for f do echo $f; done", "git commit -m fix && git push origin done-else"]) assert.equal(rule(cmd), null, cmd);
});
