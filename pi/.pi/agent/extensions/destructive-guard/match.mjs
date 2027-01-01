/**
 * Destructive-command matcher shared by the Pi extension (index.ts) and the
 * Claude Code PreToolUse hook (claude-hook.mjs). One rule set, two harnesses.
 *
 * This is an accident guard, not a security boundary: it catches an agent
 * running a gated command by mistake. A determined or injected command can
 * still get past it (an alias, a script file, base64). The boundary is the
 * sandbox lane. Rules follow the "Destructive command guard" in
 * ~/.pi/agent/AGENTS.md.
 *
 * Tiers:
 *   never    always blocked; the user runs it by hand
 *   confirm  needs the user's yes in the session; blocked when nobody can answer,
 *            or held for the approval inbox (approvals.mjs) when it is on
 *
 * With `{ inbox: true }` (PI_APPROVAL_INBOX=1, set by `summon-familiar.sh -A`)
 * plain pushes and PR creates and merges also ask: the inbox lets a
 * familiar take those steps itself once the user approves each one.
 *
 * Matching looks at command position only, so a commit message, an echo, or a
 * heredoc body that mentions `git push --force` does not match. A string bash
 * runs is a command position: the script of `bash -c` or `eval`, and a
 * substitution inside double quotes (`x="$(vercel --prod)"`).
 *
 * Not checked: a command handed to another host or program as a string
 * (`ssh host 'vercel --prod'`, `rex -S host run '…'`, `tmux send-keys`,
 * `echo '…' | bash`, `trap '…' EXIT`, `su -c '…'`). On chaos in 2026-12, 39
 * of 26,656 Claude Code shell commands ran ssh or `rex -S`; none carried a
 * gated command, and the rex ones passed the script in a variable, which no
 * rule here can read. An agent session on the other host runs its own guard.
 *
 * `--prod` on a Vercel listing (`vercel ls <project> --prod`) is a read and
 * passes: 22 of the 47 Claude Code asks on chaos in 2026-12 were that.
 *
 * `vercel env pull` and `vercel pull` are allowed (dotfiles 8c27705: keyless
 * dev and Vercel Connect need the linked project's OIDC token).
 *
 * House rules: a few AGENTS.md "never do X" rules that agents kept breaking
 * are `never` hits with a `hint` that names the right way: hand edits to the
 * generated settings files, a global npm install of anvil, `stow .`. The
 * harness shows the hint instead of "ask the user", so the agent can go on.
 */

import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { approvalsDir } from "./approvals.mjs";

/** @typedef {{ tier: "never" | "confirm"; rule: string; reason: string; hint?: string }} Hit */
/** @typedef {{ inbox?: boolean; cwd?: string }} Opts */

const HOME = homedir();

// Wrappers that run the next word as the command.
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "time", "nohup", "nice", "caffeinate"]);
const KEYWORDS = new Set(["if", "elif", "while", "until", "!"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const PKG = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx", "turbo"]);
const RUNNABLE = new Set(["drizzle-kit", "prisma", "changeset", "vercel", "vc"]);
/**
 * Wrapper scripts that write to a database (BattleMox's .claude/scripts/):
 * matched by file name wherever the script is run from and however it is
 * started (`bash <path>`, an absolute path, after `cd`, in a chain). The
 * settings.json ask rule only sees the plain relative form. They ask in every
 * form, also with --dry-run: the matcher does not judge from the words whether
 * a wrapper call only reads (tried and dropped in dotfiles#132).
 */
const WRITER_SCRIPTS = new Set(["db-run.sh", "db-run-dev.sh", "matchups-push-run.sh"]);

/**
 * The same database scripts run without a wrapper (`npx tsx scripts/records-db.ts`)
 * or through their package.json names. `off` commands write unless --dry-run is
 * passed; `on` commands write only with --write; `import` always writes.
 * Checked against BattleMox's records-db.ts and matchups-push.ts on 2026-12-31:
 * `import` reads no --dry-run. It sat in the `off` set until then, so
 * `import --dry-run` passed and wrote.
 */
const DB_SCRIPT_OFF = new Set(["migrate", "backfill-deployment", "push-local", "matchups-push"]);
const DB_SCRIPT_ALWAYS = new Set(["import"]);
const DB_SCRIPT_ON = new Set(["dismiss", "undo", "concession-recount"]);

/** Whether a database script command writes, given the words it runs with. `unknown` answers for a command in no set. */
function dbCommandWrites(command, w, unknown) {
	if (DB_SCRIPT_ALWAYS.has(command)) return true;
	if (DB_SCRIPT_OFF.has(command)) return !w.includes("--dry-run");
	if (DB_SCRIPT_ON.has(command)) return w.includes("--write");
	return unknown;
}

// `vercel` options that take a value, so the value is not read as the subcommand.
const VERCEL_VALUE_OPTS = new Set(["--scope", "-S", "--team", "-T", "--cwd", "--token", "-t", "--local-config", "-A", "--global-config", "-Q", "--project"]);
const VERCEL_FLAG_WRITES = new Set(["create", "set", "update", "split", "rollout", "delete", "rm", "remove", "archive", "unarchive", "disable", "enable"]);
const VERCEL_FLAG_GROUPS = new Set(["targeting", "rules", "targets", "segments", "entities", "labels", "sdk-keys", "connections"]);
const VERCEL_READS = new Set(["list", "ls", "inspect", "get"]);
// On these `--prod` filters or labels a read: vercel ls <project> --prod.
const VERCEL_PROD_READS = new Set(["ls", "list", "inspect", "logs"]);
// Options that may stand before the subcommand and take no value.
const VERCEL_BOOL_OPTS = new Set(["--prod", "--production", "--debug", "-d", "--no-color"]);
const VERCEL_REMOVE = ["rm", "remove", "delete"];
const VERCEL_RESOURCE_WRITES = new Map([
	["project", new Set([...VERCEL_REMOVE, "pause", "unpause"])],
	["projects", new Set([...VERCEL_REMOVE, "pause", "unpause"])],
	["integration", new Set([...VERCEL_REMOVE, "add", "accept-terms", "update"])],
	["integration-resource", new Set(VERCEL_REMOVE)],
	["domains", new Set([...VERCEL_REMOVE, "add", "buy", "move", "transfer-in", "renew", "auto-renew"])],
]);
// Package runner options that take a value: pnpm --filter web exec vercel ...
const PKG_VALUE_OPTS = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--cwd"]);

// Private keys and credential stores. Public keys and ssh config are fine.
const SECRET_PATHS = [
	/(^|\/)\.ssh\/id_[^/]*$(?<!\.pub)/,
	/(^|\/)\.ssh\/[^/]*\.pem$/,
	/(^|\/)\.secrets(\/|$)/,
	/(^|\/)\.pi\/agent\/auth\.json$/,
	/(^|\/)\.aws\/credentials$/,
	/(^|\/)\.config\/gh\/hosts\.yml$/,
	/(^|\/)\.env\.temp$/, // BattleMox keeps the production DATABASE_URL here
];

const ENV_FILE = /(^|\/)\.env(\.[A-Za-z0-9_-]+)*$/;
const ENV_TEMPLATE = /\.(example|sample|template|defaults)$/;

/** Expand ~ and $HOME so path rules see absolute paths. */
function expandHome(p) {
	return p.replace(/^~(?=\/|$)/, HOME).replace(/^\$\{?HOME\}?(?=\/|$)/, HOME);
}

/**
 * Files that setup scripts generate from tracked fragments. A hand edit is
 * lost on the next setup run, or silently drifts from the fragments.
 */
const GENERATED = [
	{
		paths: [".pi/agent/settings.json", ".dotfiles/pi/.pi/agent/settings.json"],
		hint: "Edit ~/.dotfiles/pi/.pi/agent/settings.base.json or a hosts/*.json fragment, then run ~/.dotfiles/pi/.pi/agent/setup-pi.sh.",
	},
	{
		paths: [".claude/settings.json", ".dotfiles/claude/.claude/settings.json"],
		hint: "Edit ~/.dotfiles/claude/.claude/settings.base.json or a hosts/settings.<host>.json fragment, then run ~/.dotfiles/claude/.claude/setup-claude.sh.",
	},
];

/** @returns {Hit | null} */
export function generatedFile(p, cwd) {
	const s = expandHome(String(p).trim());
	if (!s) return null;
	if (!isAbsolute(s) && !cwd) return null;
	const abs = resolve(cwd ?? "/", s);
	for (const g of GENERATED)
		if (g.paths.some((rel) => abs === `${HOME}/${rel}`))
			return { tier: "never", rule: "generated-file", reason: `${p} is generated by a setup script; a hand edit gets lost or drifts`, hint: g.hint };
	return null;
}

/** Files a simple command writes: redirects, tee, sed/perl -i, cp/mv/install destinations. */
function writeTargets(w, raw) {
	const out = [...raw.matchAll(/>{1,2}\|?\s*([^\s;&|<>]+)/g)].map((m) => m[1]);
	const pos = w.slice(1).filter((x) => !x.startsWith("-"));
	if (w[0] === "tee") out.push(...pos);
	if ((w[0] === "sed" || w[0] === "perl") && w.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"))) out.push(...pos);
	if (["cp", "mv", "install", "ln"].includes(w[0]) && pos.length > 1) out.push(pos[pos.length - 1]);
	return out;
}

export function isSecretPath(p) {
	const abs = expandHome(String(p).trim());
	return SECRET_PATHS.some((re) => re.test(abs));
}

export function isEnvFile(p) {
	const s = String(p).trim();
	return ENV_FILE.test(s) && !ENV_TEMPLATE.test(s);
}

/**
 * Drop heredoc bodies: they are data, not commands. An unquoted delimiter is
 * read as one word (`END-NOTES`, `EOF.1`): cut at the hyphen it never matched
 * its closing line, and every line after it was dropped with the body. A
 * here-string (`<<< word`) and a conflict marker (`<<<<<<< HEAD`) open no body.
 */
function stripHeredocs(cmd) {
	const lines = cmd.split("\n");
	const out = [];
	let end = null;
	for (const line of lines) {
		if (end !== null) {
			if (line.replace(/^\t+/, "") === end) end = null;
			continue;
		}
		out.push(line);
		const m = /(?<!<)<<(?!<)-?\s*(?:(['"])([A-Za-z_][A-Za-z0-9_]*)\1|([A-Za-z_][\w.-]*))/.exec(line);
		if (m) end = m[2] ?? m[3];
	}
	return out.join("\n");
}

/**
 * The quoted strings of a command as [start, end) spans, and the scripts bash
 * runs from inside a double-quoted one: "$(…)" and "`…`". Read the way bash
 * reads them: a `\` escapes outside single quotes, `$'…'` takes escapes, a
 * `#` comment runs to the end of its line, a `"` inside "$(…)" belongs to the
 * substitution, and a quote that never closes is plain text.
 *
 * This is not a shell parser, and unquote() does not lean on it as one: what
 * it finds adds checks, and it takes a check away only in a command with
 * nothing in it that this reading could get wrong.
 */
function scanQuotes(cmd) {
	const n = cmd.length;
	const spans = [];
	const subs = [];
	// Strings and substitutions open around the reader. Past the limit the
	// outermost string counts as unclosed, so a deep one cannot overflow the stack.
	let depth = 0;
	const nest = (read) => (i) => {
		if (depth >= 40) return -1;
		depth++;
		const end = read(i);
		depth--;
		return end;
	};
	// Each reader starts on its opener and returns the index after its closer,
	// or -1 when the command ends first.
	const single = (i) => {
		const escapes = cmd[i - 1] === "$";
		for (i++; i < n; i++) {
			if (escapes && cmd[i] === "\\") i++;
			else if (cmd[i] === "'") return i + 1;
		}
		return -1;
	};
	const double = nest((i) => {
		// Only a substitution of a top-level string is kept: checkCommand()
		// reads it as a command and finds the ones inside it there.
		const keep = depth === 1;
		for (i++; i < n; ) {
			const c = cmd[i];
			if (c === '"') return i + 1;
			if (c === "\\") i += 2;
			else if (c === "$" && cmd[i + 1] === "(") {
				const end = paren(i + 1);
				if (end < 0) return -1;
				if (keep) subs.push(cmd.slice(i + 2, end - 1));
				i = end;
			} else if (c === "`") {
				const end = cmd.indexOf("`", i + 1);
				if (end < 0) return -1;
				if (keep) subs.push(cmd.slice(i + 1, end));
				i = end + 1;
			} else i++;
		}
		return -1;
	});
	const paren = nest((i) => {
		let open = 1;
		for (i++; i < n; ) {
			const c = cmd[i];
			if (c === "\\") i += 2;
			else if (c === "'" || c === '"') {
				i = c === "'" ? single(i) : double(i);
				if (i < 0) return -1;
			} else {
				if (c === "(") open++;
				else if (c === ")" && --open === 0) return i + 1;
				i++;
			}
		}
		return -1;
	});
	let escaped = -1;
	for (let i = 0; i < n; ) {
		const c = cmd[i];
		if (c === "\\") {
			escaped = i + 1;
			i += 2;
		} else if (c === "#" && i - 1 !== escaped && (i === 0 || /[\s;&|]/.test(cmd[i - 1]))) {
			const end = cmd.indexOf("\n", i);
			i = end < 0 ? n : end;
		} else if (c === "'" || c === '"') {
			const kept = subs.length;
			const end = c === "'" ? single(i) : double(i);
			if (end < 0) {
				subs.length = kept;
				i++;
			} else {
				spans.push([i, end]);
				i = end;
			}
		} else i++;
	}
	return { spans, subs };
}

/**
 * Pull out the scripts a command runs from inside its quotes, so each is
 * checked as a command: `bash -c '...'` (also after other options: `bash -x -c`,
 * `bash -euo pipefail -c`), `eval "..."`, and a substitution in a double-quoted
 * string (`x="$(...)"`). Then blank every quoted string so its words cannot
 * match. A quoted path (`gh api "repos/o/r/rulesets"`) means the same without
 * its quotes, so it is kept; a credential path is not, because it is usually a
 * search pattern (`grep -rn '.pi/agent/auth.json' docs`).
 *
 * A shell call that is only text inside a string is not a script:
 * `git commit -m "docs: bash -c '...' asks"`. That is the one check this
 * takes away, and only in a plain command: no `\`, `#`, backtick, `$(` or `<<`
 * anywhere, no quote that opens in the middle of a word, and no shell or eval
 * outside the strings that could be handed one to run. In any other command a
 * shell call asks wherever it stands, as it always did.
 */
function unquote(cmd) {
	const { spans, subs } = scanQuotes(cmd);
	const inner = [...subs];
	let outside = "";
	let at = 0;
	for (const [a, b] of spans) {
		outside += `${cmd.slice(at, a)} `;
		at = b;
	}
	outside += cmd.slice(at);
	const plain =
		!/[\\#`]|\$\(|<</.test(cmd) && !spans.some(([a]) => /\w/.test(cmd[a - 1] ?? "")) && !/\b(?:bash|sh|zsh|dash|eval)\b/.test(outside);
	// Options before -c, each with at most one value: -x, --norc, -o pipefail.
	const shellC = /\b(?:bash|sh|zsh|dash)(?:\s+[-+]\S+(?:\s+(?![-+'"])\S+)?)*?\s+-[a-zA-Z]*c\s+(['"])((?:\\.|(?!\1).)*)\1/gs;
	const evalRe = /\beval\s+(['"])((?:\\.|(?!\1).)*)\1/gs;
	for (const re of [shellC, evalRe])
		for (let m = re.exec(cmd); m; m = re.exec(cmd)) {
			const end = m.index + m[0].length;
			const around = spans.find(([a, b]) => m.index > a && m.index < b);
			if (around) {
				// The call starts inside a string: text when the command is plain
				// and all of the call lies inside. The search goes on one character
				// later, so this match cannot swallow a call that follows it.
				if (!plain || end > around[1] - 1) inner.push(m[2]);
				re.lastIndex = m.index + 1;
				continue;
			}
			inner.push(m[2]);
			// The pattern stops at the first `"`, which cuts a script short at a quote
			// inside its "$(…)": bash -c "cd $(dirname "$f") && …". The string bash
			// reads there is checked too.
			const open = end - m[2].length - 2;
			const script = spans.find(([a]) => a === open);
			if (script && script[1] > end) inner.push(cmd.slice(script[0] + 1, script[1] - 1));
		}
	// Blanking pairs quotes with its own pattern, not with the spans above, so
	// a difference between the two can only add a check.
	const blanked = cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => {
		const s = q.slice(1, -1);
		return /^[\w./:@=$~+{}-]*\/[\w./:@=$~+{}-]*$/.test(s) && !isSecretPath(s) ? s : '""';
	});
	return { blanked, inner };
}

/** Split into simple commands at operators, newlines, and subshell openers. */
function segments(cmd) {
	return cmd
		// Braces only where they group commands, not in {owner}/{repo} or a variable.
		// then, do and else only where bash reads them as keywords: after a
		// separator, after the word that closes a compound command (`if [[ … ]]
		// then`, `fi else`), or as `for name do`. Not inside /tmp/to-do.txt or a
		// branch named do-x, where the split cut the command and hid what came after.
		.split(/\|\||&&|[;|&\n`]|\$\(|\(|\)|(?<=^|[\s)])\{(?=\s)|(?<=^|[\s;])\}|(?<=(?:^|[;\n&|()]|(?<=\s)\]\]|(?<=^|[\s;])(?:\}|fi|done|esac))\s*|\b(?:for|select)\s+\w+\s+)(?:then|do|else)(?=\s|$)/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/** Words of a simple command with env assignments and wrappers removed. */
function words(seg) {
	let w = seg.split(/\s+/).filter(Boolean);
	for (;;) {
		if (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
		else if (w.length && (WRAPPERS.has(w[0]) || KEYWORDS.has(w[0]))) w = w.slice(1);
		else if (w[0] === "timeout" || w[0] === "gtimeout") {
			// timeout [-k 5] [-s KILL] [--kill-after 5] [--signal=KILL] [--foreground] 60 command
			let i = 1;
			while (i < w.length && w[i].startsWith("-")) i += ["-k", "-s", "--kill-after", "--signal"].includes(w[i]) ? 2 : 1;
			w = w.slice(i + 1); // the duration, whatever it looks like: 60, .5, $T
		}
		else if (w[0] === "xargs") {
			let i = 1;
			while (i < w.length && w[i].startsWith("-")) i += /^-[nILPsEd]$/.test(w[i]) ? 2 : 1;
			w = w.slice(i);
		}
		else break;
	}
	// A path to a binary counts as the binary: /opt/homebrew/bin/git -> git.
	if (w.length) w[0] = w[0].replace(/^.*\//, "");
	return w;
}

/**
 * `vercel ls … --prod`: a listing subcommand that comes first, after global
 * options only. An option this does not know ends it, so the value of a deploy
 * option cannot pass for the subcommand (`vercel --prod --name logs` deploys).
 */
function vercelProdRead(w) {
	let i = 1;
	while (i < w.length && w[i].startsWith("-")) {
		if (VERCEL_VALUE_OPTS.has(w[i])) i += 2;
		else if (VERCEL_BOOL_OPTS.has(w[i]) || VERCEL_VALUE_OPTS.has(w[i].split("=")[0])) i += 1;
		else return false;
	}
	return VERCEL_PROD_READS.has(w[i]);
}

/** git subcommand and its arguments, skipping global options like -C <path>. */
function gitArgs(w) {
	let i = 1;
	while (i < w.length && w[i].startsWith("-")) {
		if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(w[i])) i += 2;
		else i += 1;
	}
	return { sub: w[i], args: w.slice(i + 1) };
}

/** The first word after `pkg`, skipping flags and their values. */
function pkgScripts(w) {
	return w.slice(1).filter((x, i) => !x.startsWith("-") && !PKG_VALUE_OPTS.has(w[i]));
}

/** A writer script run directly, or handed to a shell or `source`. */
function writerScript(w) {
	const base = (x) => x.replace(/^.*\//, "");
	if (WRITER_SCRIPTS.has(w[0])) return w[0];
	if (SHELLS.has(w[0]) || w[0] === "source" || w[0] === ".") return w.slice(1).map(base).find((x) => WRITER_SCRIPTS.has(x)) ?? null;
	return null;
}

/** A database script run by its file or package.json name, in a form that writes. */
function dbScript(w) {
	let i = w.findIndex((x) => /(^|\/)(records-db|matchups-push)\.ts$/.test(x));
	let name;
	let command;
	if (i >= 0) {
		// tsx or node runs it; eslint, prettier or `node --check <file>` only read it.
		// records-db.ts takes its first word as the command and reads no --help or
		// --check, so `import --help` imports: a flag after the file changes nothing.
		if (!w.slice(0, i).some((x) => /^(tsx|node)(@|$)/.test(x)) || w.slice(0, i).includes("--check")) return null;
		name = w[i].replace(/^.*\//, "");
		command = name === "matchups-push.ts" ? "matchups-push" : w.slice(i + 1).find((x) => !x.startsWith("-"));
	} else if (PKG.has(w[0])) {
		i = w.findIndex((x) => x === "matchups:push" || /^records:(import|backfill-deployment|push-local|concession-recount)$/.test(x));
		if (i < 0) return null;
		name = w[i];
		command = name === "matchups:push" ? "matchups-push" : name.slice("records:".length);
	}
	return dbCommandWrites(command, w, false) ? name : null;
}

/** `gh api` with a method other than GET, given or implied by a field. */
function ghApiWrites(w) {
	const i = w.findIndex((x) => x === "-X" || x === "--method");
	const m = i >= 0 ? w[i + 1] : w.map((x) => /^(?:-X=?|--method=)(\w+)$/.exec(x)?.[1]).find(Boolean);
	if (m) return m.toUpperCase() !== "GET";
	return w.some((x) => /^(-[fF]|--(field|raw-field|input)(=|$))/.test(x));
}

/** gh words without options, or the repo that `-R` names. */
const ghPos = (w) => w.slice(1).filter((x, i) => !x.startsWith("-") && w[i] !== "-R" && w[i] !== "--repo");

/** @returns {Hit | null} */
function checkGh(w) {
	if (w.includes("--help")) return null;
	const pos = ghPos(w);
	const hint = "Merge with `gh pr merge <n> --match-head-commit <sha>` once the checks are green (BattleMox: .claude/scripts/merge-queue.sh). If a check is red, report it.";
	if (pos[0] === "pr" && pos[1] === "merge" && w.some((x) => /^--admin(=true)?$/.test(x)))
		return { tier: "never", rule: "merge-bypass", reason: "an admin merge skips the required checks", hint };
	if (pos[0] === "api" && ghApiWrites(w)) {
		if (w.some((x) => /\/pulls\/[^/]+\/merge$/.test(x)))
			return { tier: "never", rule: "merge-bypass", reason: "a merge through the API skips the required checks when your account may bypass them", hint };
		if (w.some((x) => /\/(rulesets|protection)(\/|$)/.test(x)))
			return { tier: "confirm", rule: "repo-admin", reason: "this changes which checks protect a branch" };
		if (w.some((x) => /^(https:\/\/api\.github\.com)?\/?repos\/[^/]+\/[^/]+$/.test(x)))
			return { tier: "confirm", rule: "repo-admin", reason: "this changes or deletes the repository" };
	}
	if (pos[0] === "repo" && ["delete", "archive", "edit", "rename"].includes(pos[1]))
		return { tier: "confirm", rule: "repo-admin", reason: `gh repo ${pos[1]} changes the repository itself` };
	return null;
}

const APPROVE_URL = /\/approvals\/[a-z0-9]{12}\/(approve|deny)\b/;
const READ_ONLY = new Set(["ls", "cat", "jq", "head", "tail", "stat", "wc", "grep", "rg", "find", "file", "test", "["]);
const SELF = { tier: "never", rule: "approval-self", reason: "only the user answers an approval request" };

/** Paths that count as the approval inbox, as written in a command. */
function inboxPaths() {
	const dir = approvalsDir();
	const out = new Set([".local/state/approvals", dir]);
	if (dir.startsWith(HOME)) out.add(dir.slice(HOME.length + 1));
	return [...out];
}
export const isInboxPath = (p) => {
	const abs = expandHome(String(p).trim());
	return inboxPaths().some((d) => abs === d || abs.includes(`${d}/`) || abs.endsWith(d));
};

/**
 * An agent answering an approval request: the approvals CLI's approve or deny,
 * a POST to an /approvals/<id>/<action> URL (sigil or the console), or any
 * command that touches the inbox directory beyond reading it.
 * @returns {Hit | null}
 */
function approvalSelf(text) {
	if (APPROVE_URL.test(text)) return SELF;
	if (!inboxPaths().some((d) => text.includes(d))) return null;
	const { blanked } = unquote(text);
	const progs = segments(blanked).map((seg) => words(seg)[0]).filter(Boolean);
	if (progs.length && progs.every((p) => READ_ONLY.has(p)) && !/(^|[^>])>/.test(blanked)) return null;
	return SELF;
}

/**
 * @param {string[]} w
 * @param {string} raw
 * @param {Opts} [opts]
 * @returns {Hit | null}
 */
function checkWords(w, raw, opts = {}) {
	if (!w.length) return null;
	const [prog] = w;

	for (const t of writeTargets(w, raw)) {
		const gen = generatedFile(t, opts.cwd);
		if (gen) return gen;
	}

	if (prog === "stow") {
		const pkgs = [];
		for (let i = 1; i < w.length; i++) {
			if (["-t", "-d", "--target", "--dir", "--ignore", "--defer", "--override"].includes(w[i])) i++;
			else if (!w[i].startsWith("-")) pkgs.push(w[i]);
		}
		if (pkgs.some((p) => p === "." || p === "./" || p === "*"))
			return {
				tier: "never",
				rule: "stow-all",
				reason: "stowing every package links configs for the wrong OS",
				hint: "Stow the packages you need one at a time (`stow <folder>`); see the package lists in ~/.dotfiles/AGENTS.md.",
			};
		return null;
	}

	if (prog === "approvals" && w.slice(1).some((x) => x === "approve" || x === "deny")) return SELF;

	const script = writerScript(w);
	if (script) return { tier: "confirm", rule: "writer-script", reason: `${script} writes to a database (production or dev)` };

	if (prog === "git") {
		const { sub, args } = gitArgs(w);
		if (sub === "push") {
			const force = args.some(
				(a) => a === "--force" || a.startsWith("--force-with-lease") || a === "--mirror" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a) || /^\+[^\s]/.test(a),
			);
			if (force) return { tier: "confirm", rule: "git-force-push", reason: "force-push rewrites remote history" };
			if (opts.inbox) return { tier: "confirm", rule: "inbox-write", reason: "git push publishes commits" };
		}
		if (sub === "reset" && args.includes("--hard"))
			return { tier: "confirm", rule: "git-reset-hard", reason: "git reset --hard discards uncommitted work" };
		if (sub === "clean" && args.some((a) => /^-[a-zA-Z]*f/.test(a) || a === "--force"))
			return { tier: "confirm", rule: "git-clean", reason: "git clean -f deletes untracked files" };
		return null;
	}

	const db = dbScript(w);
	if (db) return { tier: "confirm", rule: "writer-script", reason: `${db} writes to whichever database DATABASE_URL points at` };

	const gh = prog === "gh" ? checkGh(w) : null;
	if (gh) return gh;

	if (prog === "gh" && opts.inbox) {
		const pos = ghPos(w);
		if (pos[0] === "pr" && ["create", "merge"].includes(pos[1]))
			return { tier: "confirm", rule: "inbox-write", reason: `gh pr ${pos[1]} writes to GitHub` };
		return null;
	}

	if (prog === "vercel" || prog === "vc") {
		if (["--help", "-h", "--version", "-v"].some((x) => w.includes(x))) return null;
		const pos = w.slice(1).filter((x, i) => !x.startsWith("-") && !/^\d*[<>]/.test(x) && !VERCEL_VALUE_OPTS.has(w[i]));
		const [sub, action, nested] = pos;
		if (sub === "flags" && (VERCEL_FLAG_WRITES.has(action) || (VERCEL_FLAG_GROUPS.has(action) && nested && !VERCEL_READS.has(nested))))
			return { tier: "confirm", rule: "vercel-flags", reason: "this changes a feature flag, which reaches players or users without a deploy" };
		if (sub === "env" && ["add", "rm", "remove", "update"].includes(action))
			return { tier: "confirm", rule: "vercel-env", reason: `vercel env ${action} changes the project's environment variables` };
		if (sub === "env" && action === "run" && w.includes("--")) return checkWords(w.slice(w.indexOf("--") + 1), raw, opts);
		if (
			["rm", "remove", "install", "buy"].includes(sub) ||
			VERCEL_RESOURCE_WRITES.get(sub)?.has(action) ||
			(sub === "integration" && action === "resource" && VERCEL_REMOVE.includes(nested)) ||
			(/^projects?$/.test(sub) && action === "protection" && ["enable", "disable"].some((x) => pos.includes(x)))
		)
			return { tier: "confirm", rule: "vercel-resource", reason: "this removes, buys or reconnects something on Vercel" };
		if (sub === "api" && ghApiWrites(w))
			return { tier: "confirm", rule: "vercel-api", reason: "this changes the Vercel project through its API" };
		const deploys = new Set(["deploy", "promote", "rollback", "redeploy"]);
		const prod = (w.includes("--prod") || w.includes("--production")) && !vercelProdRead(w);
		if (sub === undefined || deploys.has(sub) || prod)
			return { tier: "confirm", rule: "vercel-deploy", reason: "this deploys or changes a live deployment" };
		return null;
	}

	if (PKG.has(prog)) {
		const s = pkgScripts(w);
		const global = w.includes("-g") || w.includes("--global") || s[0] === "global";
		if (global && s.some((x) => /^@vieko\/anvil(@|$)/.test(x)))
			return {
				tier: "never",
				rule: "anvil-global-install",
				reason: "a global anvil lands earlier in PATH and shadows the ~/.scripts/anvil shim over ~/dev/anvil",
				hint: "Use the shim; `git -C ~/dev/anvil pull` updates it.",
			};
		if (s.includes("publish") && prog !== "npx" && prog !== "turbo")
			return { tier: "confirm", rule: "publish", reason: "package publish is public and permanent" };
		if (s.some((x) => /^db:(migrate|push|reset|drop)(\b|:|$)/.test(x)))
			return { tier: "confirm", rule: "db-migrate", reason: "applies a schema change to whichever DB DATABASE_URL points at" };
		if (prog === "pnpm" && s[0] === "deploy") return null; // pnpm deploy copies a workspace package locally
		// The runner executes a tool: npx vercel, pnpm exec prisma, pnpm dlx vercel,
		// pnpm drizzle-kit. Not `pnpm add vercel`: the tool there is a package name.
		const tool = ["exec", "dlx", "x"].includes(s[0]) ? s[1] : prog === "npx" || prog === "bunx" || prog === "pnpm" || prog === "yarn" ? s[0] : undefined;
		const bare = tool?.replace(/(?<=.)@.*$/, ""); // vercel@latest
		if (bare && RUNNABLE.has(bare)) return checkWords([bare, ...w.slice(w.indexOf(tool, 1) + 1)], raw, opts);
		return null;
	}

	if (prog === "drizzle-kit") {
		const sub = w.slice(1).find((x) => !x.startsWith("-"));
		if (sub === "push" || sub === "migrate" || sub === "drop")
			return { tier: "confirm", rule: "db-migrate", reason: `drizzle-kit ${sub} changes a live database schema` };
		return null;
	}

	if (prog === "prisma") {
		const pos = w.slice(1).filter((x) => !x.startsWith("-"));
		if (pos[0] === "db" && pos[1] === "push") return { tier: "confirm", rule: "db-migrate", reason: "prisma db push changes a live schema" };
		if (pos[0] === "migrate" && ["deploy", "reset"].includes(pos[1]))
			return { tier: "confirm", rule: "db-migrate", reason: `prisma migrate ${pos[1]} changes a live schema` };
		if (pos[0] === "migrate" && pos[1] === "dev" && !w.includes("--create-only"))
			return { tier: "confirm", rule: "db-migrate", reason: "prisma migrate dev applies migrations (add --create-only to only write the file)" };
		return null;
	}

	if (prog === "changeset" && w[1] === "publish")
		return { tier: "confirm", rule: "publish", reason: "package publish is public and permanent" };

	if (prog === "rm" && w.some((a) => /^-[a-zA-Z]*r/.test(a) || a === "--recursive")) {
		const targets = w.slice(1).filter((a) => !a.startsWith("-")).map(expandHome);
		if (targets.some((t) => t === "/" || t === HOME || t === `${HOME}/` || t === "~" || /^\/[^/]*\/?$/.test(t) || t === "*"))
			return { tier: "never", rule: "rm-root", reason: "recursive delete of /, a top-level directory, or $HOME" };
		return null;
	}

	// Reading a credential file through the shell. ls/stat/test only look.
	if (!["ls", "stat", "test", "[", "chmod", "file"].includes(prog)) {
		const secret = w.slice(1).find((a) => isSecretPath(a.replace(/^[<>]+/, "")));
		if (secret) return { tier: "confirm", rule: "secret-read", reason: `${secret} is a credential; its contents would land in the transcript` };
	}

	// Overwriting an env file by redirect: > .env.local
	const m = /(?:^|[^>])>\s*([^\s;&|]+)/.exec(raw);
	if (m && isEnvFile(m[1])) return { tier: "confirm", rule: "env-overwrite", reason: `this overwrites ${m[1]}` };

	return null;
}

/**
 * Check a shell command string.
 * @param {string} command
 * @param {Opts} [opts]
 * @returns {Hit | null}
 */
export function checkCommand(command, opts = {}, depth = 0) {
	if (typeof command !== "string" || !command.trim() || depth > 3) return null;
	const stripped = stripHeredocs(command).replace(/\\\n/g, " ");
	const self = approvalSelf(stripped);
	if (self) return self;
	const { blanked: text, inner } = unquote(stripped);
	// $(...) is checked as its own command and leaves one word behind, so the
	// command around it stays whole: gh api repos/$(...)/pulls/1/merge.
	let blanked = text;
	for (let prev = ""; prev !== blanked; ) {
		prev = blanked;
		blanked = blanked.replace(/\$\(([^()]*)\)/g, (_, c) => {
			inner.push(c);
			return "$_";
		});
	}
	/** @type {Hit | null} */
	let best = null;
	for (const seg of segments(blanked)) {
		const w = words(seg);
		if (SHELLS.has(w[0]) && !writerScript(w)) continue; // its -c script is checked via `inner`
		const hit = checkWords(w, seg, opts);
		if (hit && (!best || hit.tier === "never")) best = hit;
		if (best?.tier === "never") return best;
	}
	for (const s of inner) {
		const hit = checkCommand(s, opts, depth + 1);
		if (hit && (!best || hit.tier === "never")) best = hit;
	}
	return best;
}

/**
 * Slack MCP server (`mcp__slack__*`, as the signed-in person). Reads, searches
 * and drafts pass; any other tool posts or changes Slack as the user, so it
 * asks. The one exception: a thread reply (`thread_ts` set, no
 * `reply_broadcast`) in a channel listed here, which is how PR one-liners
 * reach the gtm daily PR thread.
 */
// #team-gtm-engineering: PR one-liners go in Drew's daily PR thread (2026-12-18).
const SLACK_REPLY_CHANNELS = new Set(["C090GKXD6NL"]);
const SLACK_READ = /^slack_(read|search|get|list)_|_draft$/;

function checkSlack(tool, input) {
	const name = tool.slice("mcp__slack__".length).replace(/_[0-9a-f]{6,}$/, "");
	if (SLACK_READ.test(name)) return null;
	const channel = String(input?.channel_id ?? input?.channel ?? "");
	if (name === "slack_send_message" && input?.thread_ts && !input?.reply_broadcast && SLACK_REPLY_CHANNELS.has(channel)) return null;
	return { tier: "confirm", rule: "slack-write", reason: `${name} acts in Slack as you${channel ? ` (channel ${channel})` : ""}` };
}

/**
 * Kit (`mcp__kit__execute`) runs a script that can call Slack as the user
 * through Kit's Slack app, outside the slack-write check above. Slack posts
 * use one route, the Pi Slack app, so a script that calls any Slack tool other
 * than a read or a draft is sent there.
 */
const KIT_SLACK_CALL = /\bslack\s*\.\s*([a-z][a-z0-9_]*)\s*\(/gi;
const KIT_SLACK_READ = /^(search_|conversations_(replies|history|info|list|members)$|users_|assistant_search|slack_search|slack_read|files_read|files_info$|team_info$|emoji_list$|chat_scheduledmessages_list$)|_draft$/;

function checkKit(input) {
	const script = String(input?.script ?? "");
	for (const m of script.matchAll(KIT_SLACK_CALL)) {
		const name = m[1].toLowerCase();
		if (KIT_SLACK_READ.test(name)) continue;
		return {
			tier: "never",
			rule: "kit-slack-write",
			reason: `the Kit script calls slack.${m[1]}, which acts in Slack as you outside the Pi Slack app`,
			hint: "Post through the Pi Slack app (the mcp__slack__ tools, e.g. slack_send_message); the guard asks the user there.",
		};
	}
	return null;
}

/** fx tool names, mapped to the Pi names below. */
const FX_TOOLS = { shell: "bash", edit_file: "edit", write_file: "write", read_file: "read", grep_files: "grep" };

/**
 * Check a tool call by tool name. Names are lowercased so Pi (`bash`, `read`)
 * and Claude Code (`Bash`, `Read`) share one switch; fx names map through FX_TOOLS.
 * @param {string} tool
 * @param {Record<string, unknown>} input
 * @param {Opts} [opts]   cwd resolves relative paths for the generated-file rule
 * @returns {Hit | null}
 */
export function checkToolCall(tool, input, opts = {}) {
	const lower = String(tool).toLowerCase();
	if (lower.startsWith("mcp__slack__")) return checkSlack(lower, input);
	if (lower === "mcp__kit__execute") return checkKit(input);
	const t = FX_TOOLS[lower] ?? lower;
	if (t === "bash") return checkCommand(String(input?.command ?? ""), opts);
	const path = String(input?.path ?? input?.file_path ?? "");
	if (!path) return null;
	if ((t === "write" || t === "edit" || t === "multiedit") && isInboxPath(path)) return SELF;
	if (t === "read" || t === "grep") {
		if (isSecretPath(path)) return { tier: "confirm", rule: "secret-read", reason: `${path} is a credential; its contents would land in the transcript` };
		return null;
	}
	if (t === "write" || t === "edit" || t === "multiedit") {
		const gen = generatedFile(path, opts.cwd);
		if (gen) return gen;
		if (isEnvFile(path)) return { tier: "confirm", rule: "env-overwrite", reason: `this rewrites ${path}, which may hold injected secrets` };
		if (isSecretPath(path)) return { tier: "confirm", rule: "secret-write", reason: `${path} is a credential file` };
	}
	return null;
}
