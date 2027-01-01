#!/usr/bin/env node
// Weekly pi session audit: deterministic numbers from ~/.pi/agent/sessions/**.
// One section also reads Claude Code transcripts (~/.claude/projects/**): guard hits.
// Usage: node audit.mjs [--since 7d|2026-08-31] [--until ISO] [--json out.json] [--top 15] [--prompts N]
// Prints a markdown report to stdout. The interpretation (patterns, footguns,
// opportunities) is the agent's job; see ../SKILL.md.

import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : dflt;
};
const parseSince = (v) => {
	const m = /^(\d+)([dhm])$/.exec(v);
	if (m) return Date.now() - Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2]];
	// A bare YYYY-MM-DD is local midnight, not UTC midnight.
	const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00` : v).getTime();
	if (Number.isNaN(t)) throw new Error(`--since: expected 7d/24h/90m or an ISO date, got ${v}`);
	return t;
};
const since = parseSince(opt("since", "7d"));
const until = opt("until") ? parseSince(opt("until")) : Date.now();
const topN = Number(opt("top", "15"));
const jsonOut = opt("json");
const promptsOpt = opt("prompts");
const promptsN = promptsOpt === undefined ? 0 : Number(promptsOpt);
if (args.includes("--prompts") && (promptsOpt === undefined || !Number.isSafeInteger(promptsN) || promptsN < 1)) throw new Error("--prompts: expected a positive integer");
const textOf = (content) => typeof content === "string" ? content : (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
const isReportOf = (entry) => {
	const text = textOf(entry.content);
	if (entry.type !== "custom_message" || entry.customType !== "pi-post" || !text.startsWith("Message from pi session")) return false;
	const message = entry.details?.message;
	const sender = message?.from?.name ?? /^Message from pi session ([^\n([]+?)(?: \[| \(|:)/.exec(text)?.[1]?.trim() ?? "";
	const body = message?.body ?? text.slice(text.indexOf("\n") + 1).split("\n\nThis came from another pi session")[0];
	// Exclude dispatches and coordination even when a construct sends them.
	if (/^\s*(?:summoner review|scope change|ack(?:nowledged)?\b|approved\b|relaying\b|please\b|go\b|proceed\b|can you\b|could you\b|report back when\b)/i.test(body)) return false;
	if (/(?:^|\n)\s*(?:new task\b|next task\b|report back (?:when|with)\b)/i.test(body)) return false;
	const opening = body.trim().split("\n")[0];
	if (/\b(?:in progress|checks in progress|still working|checkpoint|progress update|review,? relayed)\b/i.test(opening)) return false;
	const status = /\b(?:complete(?:d)?|done|finished|blocked|giving up|final report|hand[- ]back|review fixes (?:pushed|landed)|follow[- ]up committed)\b|^report\s*:|\blane report\b/i.test(opening);
	const constructResult = /^(?:fam|golem)-/.test(sender) && /\b(?:verification|deviations|committed|pushed)\b/i.test(body) && /\b(?:pass(?:ed)?|fail(?:ed)?|blocked|complete(?:d)?|committed|pushed)\b/i.test(body);
	return status || constructResult;
};
const TZ = process.env.AUDIT_TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

// Pricing: before pi 0.99.0, pi billed 1h cache writes at the 5m rate via the
// gateway (pi#9210, fixed 2026-09-29). Anthropic charges 2x input for 1h
// writes; with PI_CACHE_RETENTION=long every write is a 1h write. `trueCost`
// corrects that using the model catalog, but only for turns whose billed
// cacheWrite rate still matches the 5m rate, so windows spanning the upgrade
// are not double-counted.
// Managed install (pi.dev installer, pi 1.0.1+): releases live under
// ~/.pi/agent/install/releases/<version>/ with pi-ai hoisted to that
// release's node_modules; current-version names the active one.
const managedRoot = (() => {
	const installDir = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "install");
	try {
		const version = readFileSync(join(installDir, "current-version"), "utf8").trim();
		return version ? join(installDir, "releases", version) : null;
	} catch {
		return null;
	}
})();
const catalogPath = (() => {
	const roots = [
		process.env.PI_PACKAGE_ROOT,
		managedRoot,
		join(homedir(), ".npm-global/lib/node_modules/@earendil-works/pi-coding-agent"),
		"/usr/local/lib/node_modules/@earendil-works/pi-coding-agent",
		"/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent",
	].filter(Boolean);
	for (const r of roots) {
		const p = join(r, "node_modules/@earendil-works/pi-ai/dist/providers/data/vercel-ai-gateway.json");
		if (existsSync(p)) return p;
	}
	return null;
})();
// Catalog file is { [api]: { ["chat:<id>"]: model } } since pi 0.99 (bare <id>
// before); key by each entry's own id so both shapes resolve.
const catalog = catalogPath
	? Object.fromEntries(
			Object.values(JSON.parse(readFileSync(catalogPath, "utf8")))
				.flatMap((byKey) => Object.values(byKey))
				.filter((m) => m && m.id && (m.type ?? "chat") === "chat")
				.map((m) => [m.id, m]),
		)
	: {};
if (!catalogPath || !Object.keys(catalog).length) console.error("warning: gateway model catalog not found; true $ equals pi-reported $");
const longRetention = (process.env.PI_CACHE_RETENTION ?? "long") === "long";
// Anthropic-served models only: the gateway exposes OpenAI models (gpt-6-astra) over
// anthropic-messages too, but their cache is OpenAI's (no 1h TTL, no write premium).
const isAnthropicServed = (m) => m.api === "anthropic-messages" && /^anthropic\//.test(m.model ?? "");
// True when pi billed this turn's cache writes at the 5m rate (pre-0.99): the
// billed $/Mtok sits closer to catalog cacheWrite than to 2x input.
const billedAtShortRate = (c, u) => {
	if (!u.cacheWrite) return false;
	const rate = (u.cost.cacheWrite / u.cacheWrite) * 1e6;
	return Math.abs(rate - c.cacheWrite) < Math.abs(rate - c.input * 2);
};
const trueCostOf = (m, u) => {
	const c = catalog[m.model]?.cost;
	if (!c || !isAnthropicServed(m) || !longRetention || !billedAtShortRate(c, u)) return u.cost.total;
	// replace pi's 5m-rate write charge with the 1h rate (2x input)
	return u.cost.total - u.cost.cacheWrite + (u.cacheWrite * c.input * 2) / 1e6;
};

const root = join(homedir(), ".pi/agent/sessions");
const mt = (t) => new Date(t).toLocaleString("en-CA", { timeZone: TZ, hour12: false }).replace(", ", " ").slice(0, 16);
const day = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const r2 = (x) => +x.toFixed(2);
const usd = (x) => `$${x.toFixed(0)}`;
const shortDir = (d) => d.replace(/^--Users-[^-]+-/, "").replace(/--$/, "").replace(/^private-tmp-/, "tmp/");

const sessions = [];
const totals = { turns: 0, user: 0, toolCalls: 0, toolErrors: 0, pi: 0, tru: 0, byType: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const byDay = {};
const byModel = {};
const tools = {};
const toolErrCats = {};
const hardStops = [];
const ctxBuckets = {};
const misses = { first: [], idle: [], unexplained: [], compaction: [], modelswitch: [] };
const ttl = { premium: 0, saved: 0 };
const editByModel = {};
const openers = [];
const userMsgs = [];
const gapHist = {};
// pi-counsel consultations: `custom` entries with customType "counsel"
// (model, cost, tokens, durationMs, transcriptTokens, verdict). Their spend
// sits on the counsel tool result, not on an assistant turn, so it is
// outside totals.tru and reported on its own.
const counsel = [];
// habit-nudges appends a `nudge` custom entry per nudge shown ({key, turns, days}).
// "acted" for renew = at most 3 user prompts followed in that file (the user
// left for /new or /fork); anything more means the session kept going.
const nudges = [];
// destructive-guard appends a `guard` custom entry per hit ({rule, tier, tool,
// outcome}). A rule that fires often is earning its keep; a hint followed by
// another hit of the same rule in that file means the agent did not take it.
const guards = [];
// Familiar sessions: the first prompt is a summon-familiar dispatch.
const FAMILIAR_RE = /familiar-prompt|brief\.md and (follow|execute)|spec\.md and execute|MANDATORY REPORT-BACK/i;
const familiars = [];
// pi-redact appends a `pi-redact` custom entry per channel event that hid new
// values ({source, values, vendor, families}); `families` since pi-redact#7.
const redactions = [];
// sigil's map observer appends a `sigil-map-run` custom entry per run (map,
// model, cost, input/output tokens, ms, ops, applied, rejected, error). Like
// counsel, its spend is outside totals.tru. Since sigil#215 the cost of a
// run is only in a `sigil-map` usage record with the map id as `note`
// (sigilUsage); run entries have `cost` only from before that or on pi
// < 1.8.0. Records without a note (sigil#214, both had the cost) are
// skipped, so no run is counted twice.
const sigilRuns = [];
const sigilUsage = new Map();
// `usage` entries (pi >= 1.8.0 `pi.appendUsage()`): extension model calls
// outside the transcript, e.g. kind "tab-title". pi counts them in the
// footer; here they stay outside totals.tru and are reported by kind. Keyed
// by entry id so a forked file does not count them twice. Pi writes kind
// "cache_warm" itself (cache warming); it is reported on its own line.
const extUsage = new Map();
// Time (since 2026-12-22): pi records durationMs on assistant turns and tool
// results. The section splits wall time into model, tools and typed reply
// gaps, and counts the two turn shapes that add turns without adding work:
// one lookup per turn, and sleep-polling. One-token menu replies are not
// counted (closed 2026-11-09, see ../SKILL.md).
const time = { modelMs: 0, timedTurns: 0, toolMs: 0, replyMs: 0, replies: 0, byTool: {}, bashCats: {}, one: 0, many: 0, none: 0, lookTurns: 0, lookRuns: 0, lookRunTurns: 0, sleepCalls: 0, sleepMs: 0, sleepGh: 0, sleepChains: 0, sleepChainTurns: 0, byModel: {} };
// First match wins, so a chained command counts once and its whole duration
// goes to that category.
const BASH_CATS = [
	["sleep", /\bsleep\b/],
	["waiter", /-wait\.sh\b|\bremind-at\b/],
	["typecheck", /check-types|\btsc\b|pi-typecheck/],
	["tests", /\bvitest\b|\b(?:pnpm|npm|bun)\b[^|;&]*\btest\b|\bnode\b[^|;&]*--test\b/],
	["lint", /\beslint\b|\bprettier\b|\b(?:pnpm|npm)\b[^|;&]*\b(?:lint|check-format|format)\b/],
	["build/install", /\b(?:pnpm|npm)\b[^|;&]*\b(?:build|install|ci)\b|\bnext build\b|\bturbo\b/],
	["gh", /\bgh\s/],
	["git", /\bgit\s/],
	["run", /\b(?:node|python3?|curl|vercel|anvil|rex|psql|agent-browser)\b/],
	["lookup", /\b(?:rg|grep|find|ls|cat|sed\s+-n|wc|head|tail|jq|awk)\b/],
];
const bashCat = (cmd) => BASH_CATS.find(([, re]) => re.test(cmd))?.[0] ?? "other";
const GIT_WRITE = /\bgit\s+(?:-C\s+\S+\s+)?(?:fetch|add|commit|push|pull|merge|rebase|checkout|switch|worktree|stash|reset|restore|clone|apply|cherry-pick|tag)\b/;
// A lookup call only reads: `read`, a bash command in the lookup category
// with no heredoc, or git with no write subcommand.
// The lookup-batch extension (pi/.pi/agent/extensions/lookup-batch.ts) has a
// copy of this rule; keep the two in step when one changes.
const isLookup = (call) => call.name === "read" || (call.name === "bash" && !call.cmd.includes("<<") && (call.cat === "lookup" || (call.cat === "git" && !GIT_WRITE.test(call.cmd))));
// Learning signals: typed prompts that correct the agent, and typed prompts
// that name a skill's quoted trigger phrase in a session that never loaded
// that skill. Both feed the "Proposed changes" step in ../SKILL.md.
// Tuned on two weeks of typed follow-ups (2026-11): pushback here is mostly
// question-shaped ("don't we have a script for that?", "so you did check?").
const CORRECTION_START = /^(?:no|nope|nah|wrong|stop|wait|hold on|not that|try again|one more time|still (?:too|not|wrong|missing|broken|failing)|that'?s (?:not|wrong)|i (?:said|asked|meant|told you)|(?:don'?t|doesn'?t|didn'?t|shouldn'?t|isn'?t|aren'?t|can'?t|wouldn'?t) (?:you|we|this|that|it|there)|should(?:n'?t)? you|you (?:should|didn'?t|did not|forgot|missed|were supposed|need to|have to)|why (?:did|didn'?t|are|is|would|can'?t|not) |so you (?:did|didn'?t)|did you (?:not|check|test|run|read|verify)|(?:please )?(?:revert|undo)|actually|instead|already (?:sent|posted|did|done|told you)|(?:sent|posted|did) (?:it |that |this |both |them )?already)\b/i;
const CORRECTION_ANY = /\b(?:i (?:already )?(?:said|told you)|as i said|like i said|you keep|stop doing|you ignored|that'?s not what i|instead of (?:relying|relaying|asking|waiting) (?:on|for) me|i already (?:sent|posted|did|told|said))\b/i;
const isCorrection = (t) => t.length <= 500 && (CORRECTION_START.test(t.trim()) || CORRECTION_ANY.test(t));
const corrections = [];
let typedFollowUps = 0;
const skillTriggers = [];
// Skill index: name -> quoted multi-word trigger phrases from the SKILL.md
// description. Roots: global skill dirs, pi package `skills/` dirs, and
// `<cwd>/.agents/skills` per session (repo-local skills match only there).
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const descriptionOf = (file) => {
	const lines = readFileSync(file, "utf8").split("\n");
	const i = lines.findIndex((l) => /^description:/.test(l));
	if (i < 0) return "";
	const first = lines[i].replace(/^description:\s*/, "");
	if (!/^[>|]-?$/.test(first)) return first;
	const rest = [];
	for (const l of lines.slice(i + 1)) {
		if (!/^\s+\S/.test(l)) break;
		rest.push(l.trim());
	}
	return rest.join(" ");
};
const triggersOf = (desc) => [...new Set([...desc.matchAll(/["“]([^"”]{4,80})["”]/g)].map((m) => m[1].toLowerCase().trim()).filter((p) => /\s/.test(p)))];
const indexRoot = (dir, into) => {
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return into;
	}
	for (const name of names) {
		const file = join(dir, name, "SKILL.md");
		if (!existsSync(file)) continue;
		try {
			const phrases = triggersOf(descriptionOf(file));
			if (phrases.length && !into.has(name)) into.set(name, phrases);
		} catch {}
	}
	return into;
};
const packageDirs = (() => {
	try {
		const pk = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).packages ?? [];
		return pk.map((p) => (typeof p === "string" ? p : p?.source)).filter(Boolean).map((p) => {
			const git = /^git:(.+?)(?:@[^/]*)?$/.exec(p);
			return git ? join(agentDir, "git", git[1]) : p.startsWith("/") ? p : join(agentDir, p);
		});
	} catch {
		return [];
	}
})();
const globalSkills = new Map();
for (const r of [join(homedir(), ".agents/skills"), join(agentDir, "skills"), ...packageDirs.map((p) => join(p, "skills"))]) indexRoot(r, globalSkills);
const localSkills = new Map();
const skillsFor = (cwd) => {
	if (!cwd) return globalSkills;
	if (!localSkills.has(cwd)) localSkills.set(cwd, indexRoot(join(cwd, ".agents/skills"), new Map(globalSkills)));
	return localSkills.get(cwd);
};
// Skills a session file loaded: a read of .../<name>/SKILL.md or a /skill:
// expansion (a user message that starts with <skill name="<name>").
const skillLoadsOf = (L) => {
	const loaded = new Set();
	for (const e of L) {
		if (e.type !== "message") continue;
		const m = e.message;
		if (m?.role === "assistant") for (const c of m.content ?? []) if (c.type === "toolCall" && c.name === "read") {
			const hit = /([^/]+)\/SKILL\.md$/.exec(String(c.arguments?.path ?? ""));
			if (hit) loaded.add(hit[1]);
		}
		if (m?.role === "user") {
			const hit = /^\s*<skill name="([^"]+)"/.exec(textOf(m.content));
			if (hit) loaded.add(hit[1]);
		}
	}
	return loaded;
};
// `/fork` copies the parent's entries (same ids) into the new file. Count each
// entry once; a duplicate still advances `prev` so gap/miss attribution holds.
const seenIds = new Set();
let forkDupes = 0;

for (const dir of readdirSync(root)) {
	let files;
	try {
		files = readdirSync(join(root, dir)).filter((f) => f.endsWith(".jsonl"));
	} catch {
		continue;
	}
	for (const f of files) {
		const p = join(root, dir, f);
		if (statSync(p).mtimeMs < since) continue;
		const L = readFileSync(p, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => {
				try {
					return JSON.parse(l);
				} catch {
					return null;
				}
			})
			.filter(Boolean);
		const s = { dir: shortDir(dir), file: f.slice(0, 16), start: null, user: 0, turns: 0, toolCalls: 0, toolErrors: 0, pi: 0, tru: 0, ctxSum: 0, maxCtx: 0, models: new Set(), firstPrompt: "", inWindow: false, hardStops: 0, counsel: 0, counselCost: 0, modelMs: 0, toolMs: 0 };
		if (promptsN) {
			// Sample inherited fork context too. Detect reports from the full
			// body before truncation so dispatch instructions stay excluded.
			s.prompts = L.filter((e) => e.type === "message" && e.message?.role === "user").slice(0, promptsN).map((e) => textOf(e.message.content).replace(/\s+/g, " ").slice(0, 300));
			s.reports = L.filter(isReportOf).map((e) => textOf(e.content).slice(0, 2000));
		}
		const cwd = L.find((e) => e.type === "session")?.cwd;
		const firstUserIdx = L.findIndex((e) => e.type === "message" && e.message?.role === "user");
		let loads = null;
		const calls = new Map();
		let prev = null;
		let prevIdx = -1;
		let lastAsst = null;
		let lookRun = 0;
		let lookModel = null;
		let sleepRun = 0;
		// A run goes to the model of its last turn.
		const endLook = () => {
			if (lookRun >= 2) {
				time.lookRuns++;
				time.lookRunTurns += lookRun;
				if (lookModel) {
					time.byModel[lookModel].runs++;
					time.byModel[lookModel].runTurns += lookRun;
				}
			}
			lookRun = 0;
		};
		const endSleep = () => {
			if (sleepRun >= 2) {
				time.sleepChains++;
				time.sleepChainTurns += sleepRun;
			}
			sleepRun = 0;
		};
		for (let i = 0; i < L.length; i++) {
			const e = L[i];
			if (e.id) {
				if (seenIds.has(e.id)) {
					if (e.type === "message" && e.message?.role === "assistant") lastAsst = e;
					if (e.type === "message" && e.message?.role === "assistant" && e.message.usage?.cost) {
						forkDupes++;
						prev = e;
						prevIdx = i;
					}
					continue;
				}
				seenIds.add(e.id);
			}
			if (e.type === "custom" && e.customType === "nudge" && e.data) {
				const nts = new Date(e.timestamp).getTime();
				if (nts >= since && nts <= until) nudges.push({ ts: nts, when: mt(nts), dir: s.dir, key: e.data.key ?? "?", turns: e.data.turns ?? null, days: e.data.days ?? null, after: L.slice(i + 1).filter((x) => x.type === "message" && x.message?.role === "user").length });
				continue;
			}
			if (e.type === "custom" && e.customType === "guard" && e.data) {
				const gts = new Date(e.timestamp).getTime();
				if (gts >= since && gts <= until) guards.push({ when: mt(gts), dir: s.dir, rule: e.data.rule ?? "?", tier: e.data.tier ?? "?", tool: e.data.tool ?? "?", outcome: e.data.outcome ?? "?", repeat: L.slice(i + 1).some((x) => x.type === "custom" && x.customType === "guard" && x.data?.rule === e.data.rule) });
				continue;
			}
			if (e.type === "custom" && e.customType === "pi-redact" && e.data) {
				const rts = new Date(e.timestamp).getTime();
				if (rts >= since && rts <= until) redactions.push({ dir: s.dir, source: e.data.source ?? "?", values: e.data.values ?? 0, vendor: e.data.vendor ?? 0, families: e.data.families ?? null });
				continue;
			}
			if (e.type === "custom" && e.customType === "sigil-map-run" && e.data) {
				const d = e.data;
				const sts = d.at ?? new Date(e.timestamp).getTime();
				if (sts >= since && sts <= until) sigilRuns.push({ ts: sts, when: mt(sts), dir: s.dir, map: d.map ?? "?", model: (d.model ?? "?").split("/").pop(), cost: d.cost ?? 0, input: d.input ?? 0, output: d.output ?? 0, ms: d.ms ?? 0, ops: d.ops ?? 0, applied: d.applied ?? 0, rejected: d.rejected?.length ?? 0, unparsed: !!d.unparsed, error: d.error ?? "" });
				continue;
			}
			if (e.type === "usage" && e.kind === "sigil-map") {
				const uts = new Date(e.timestamp).getTime();
				if (e.note && uts >= since && uts <= until) sigilUsage.set(`${e.id}:${e.timestamp}`, { map: e.note, model: (e.model ?? "?").split("/").pop(), cost: e.usage?.cost?.total ?? 0 });
				continue;
			}
			if (e.type === "usage" && e.usage?.cost) {
				const uts = new Date(e.timestamp).getTime();
				if (uts >= since && uts <= until) extUsage.set(`${e.id}:${e.timestamp}`, { kind: e.kind ?? "?", model: (e.model ?? "?").split("/").pop(), cost: e.usage.cost.total ?? 0 });
				continue;
			}
			if (e.type === "custom" && e.customType === "counsel" && e.data) {
				const cts = new Date(e.timestamp).getTime();
				if (cts >= since && cts <= until) {
					const d = e.data;
					const tk = d.tokens ?? {};
					const inTok = (tk.input ?? 0) + (tk.cacheRead ?? 0) + (tk.cacheWrite ?? 0);
					counsel.push({ ts: cts, when: mt(cts), dir: s.dir, model: (d.model ?? "?").split("/").pop(), effort: d.effort, cost: d.cost ?? 0, durationMs: d.durationMs ?? 0, transcriptTokens: d.transcriptTokens ?? 0, inTok, cacheRead: tk.cacheRead ?? 0, outTok: tk.output ?? 0, elided: d.elidedEntries ?? 0, truncated: !!d.truncated, question: (d.question ?? "").slice(0, 80), verdict: (d.verdict ?? "").slice(0, 100) });
					s.counsel++;
					s.counselCost += d.cost ?? 0;
				}
				continue;
			}
			if (e.type !== "message") continue;
			const m = e.message;
			const ts = new Date(e.timestamp).getTime();
			if (m.role === "user") {
				const txt = (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join(" ").replace(/\s+/g, " ");
				if (!s.firstPrompt) s.firstPrompt = txt.slice(0, 120);
				endLook();
				endSleep();
				if (ts >= since && ts <= until) {
					// Reply gap: from the end of a finished turn to a typed prompt.
					if (lastAsst && lastAsst.message.stopReason !== "toolUse" && !/^\s*(?:Message from |<skill )/.test(txt)) {
						const gap = ts - new Date(lastAsst.timestamp).getTime();
						if (gap >= 0 && gap < 3_600_000) {
							time.replyMs += gap;
							time.replies++;
						}
					}
					s.user++;
					totals.user++;
					if (!txt.startsWith("Message from process")) userMsgs.push(txt.slice(0, 60));
					if (s.user === 1) openers.push(txt.slice(0, 60));
					if (!/^\s*(?:Message from |<skill )/.test(txt)) {
						if (i > firstUserIdx) typedFollowUps++;
						if (i > firstUserIdx && isCorrection(txt)) {
							let a = i - 1;
							while (a >= 0 && !(L[a].type === "message" && L[a].message?.role === "assistant")) a--;
							const lastTool = a >= 0 ? (L[a].message.content ?? []).filter((c) => c.type === "toolCall").at(-1)?.name ?? null : null;
							const stop = a >= 0 ? L[a].message.stopReason : null;
							// A retry after a transport error or an abort is not a behavior correction.
							const retry = stop === "error" || stop === "aborted" || /^\s*(?:try again|retry|one more time)\b/i.test(txt);
							// The agent's last words before the pushback, for the classifier pass.
							const before = a >= 0 ? textOf(L[a].message.content).replace(/\s+/g, " ").slice(-300) : "";
							corrections.push({ ts, when: mt(ts), dir: s.dir, file: s.file, retry, after: stop === "error" || stop === "aborted" ? stop : null, lastTool, before, text: txt.slice(0, 200) });
						}
						const low = txt.length <= 500 ? txt.toLowerCase() : "";
						if (low) for (const [name, phrases] of skillsFor(cwd)) {
							const phrase = phrases.find((p) => new RegExp(`(?:^|\\W)${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\W|$)`).test(low));
							if (!phrase) continue;
							loads ??= skillLoadsOf(L);
							skillTriggers.push({ ts, when: mt(ts), dir: s.dir, file: s.file, skill: name, phrase, loaded: loads.has(name), text: txt.slice(0, 160) });
						}
					}
				}
				continue;
			}
			if (m.role === "toolResult") {
				if (ts < since || ts > until) continue;
				const call = calls.get(m.toolCallId) ?? {};
				const ms = m.durationMs ?? 0;
				const toolName = call.name ?? m.toolName ?? "?";
				s.toolMs += ms;
				time.toolMs += ms;
				time.byTool[toolName] ??= { n: 0, ms: 0 };
				time.byTool[toolName].n++;
				time.byTool[toolName].ms += ms;
				if (toolName === "bash") {
					const cat = call.cat ?? "other";
					time.bashCats[cat] ??= { n: 0, ms: 0 };
					time.bashCats[cat].n++;
					time.bashCats[cat].ms += ms;
					if (cat === "sleep") {
						time.sleepCalls++;
						time.sleepMs += ms;
						if (/\bgh\s|pr-status/.test(call.cmd)) time.sleepGh++;
					}
				}
				if (m.isError) {
					s.toolErrors++;
					totals.toolErrors++;
					const full = (m.content ?? []).map((c) => c.text ?? "").join(" ");
					const txt = full.slice(0, 300);
					// bash appends its exit/timeout status after the output, so test the tail too.
					const tail = full.slice(-200);
					let cat = "other";
					if (/Validation failed/i.test(txt)) cat = "schema validation";
					else if (/oldText|No match|did not match|not found in/i.test(txt)) cat = "edit: oldText mismatch";
					else if (/timed out after/i.test(tail)) cat = "timeout";
					else if (/exit code|exited with|Command exited/i.test(txt + tail)) cat = "bash: nonzero exit";
					else if (/timed? ?out/i.test(txt)) cat = "timeout";
					else if (/ENOENT|No such file/i.test(txt)) cat = "missing file";
					const k = `${call.name ?? "?"} / ${cat}`;
					toolErrCats[k] = (toolErrCats[k] ?? 0) + 1;
				}
				continue;
			}
			if (m.role !== "assistant") continue;
			lastAsst = e;
			for (const c of m.content ?? []) if (c.type === "toolCall") {
				const cmd = c.name === "bash" ? String(c.arguments?.command ?? "") : "";
				calls.set(c.id, { name: c.name, cmd, cat: c.name === "bash" ? bashCat(cmd) : null });
			}
			const u = m.usage;
			if (!u?.cost) continue;
			if (ts < since || ts > until) {
				prev = e;
				prevIdx = i;
				continue;
			}
			s.inWindow = true;
			if (!s.start) s.start = ts;
			const model = (m.model ?? "?").split("/").pop();
			s.models.add(model);
			const tru = trueCostOf(m, u);
			s.turns++;
			if (m.durationMs) {
				time.timedTurns++;
				time.modelMs += m.durationMs;
				s.modelMs += m.durationMs;
			}
			const turnCalls = (m.content ?? []).filter((c) => c.type === "toolCall");
			if (turnCalls.length === 1) time.one++;
			else if (turnCalls.length > 1) time.many++;
			else time.none++;
			const shape = (time.byModel[model] ??= { turns: 0, many: 0, look: 0, runs: 0, runTurns: 0 });
			shape.turns++;
			if (turnCalls.length > 1) shape.many++;
			const only = turnCalls.length === 1 ? calls.get(turnCalls[0].id) : null;
			if (only && isLookup(only)) {
				time.lookTurns++;
				shape.look++;
				lookRun++;
				lookModel = model;
			} else endLook();
			if (only?.cat === "sleep") sleepRun++;
			else endSleep();
			s.pi += u.cost.total;
			s.tru += tru;
			totals.turns++;
			totals.pi += u.cost.total;
			totals.tru += tru;
			for (const k of Object.keys(totals.byType)) totals.byType[k] += u.cost[k] ?? 0;
			const d = day(ts);
			byDay[d] ??= { turns: 0, pi: 0, tru: 0, sessions: new Set() };
			byDay[d].turns++;
			byDay[d].pi += u.cost.total;
			byDay[d].tru += tru;
			byDay[d].sessions.add(p);
			byModel[model] ??= { turns: 0, pi: 0, tru: 0, sessions: new Set(), eligible: 0, unexplained: 0 };
			byModel[model].turns++;
			byModel[model].pi += u.cost.total;
			byModel[model].tru += tru;
			byModel[model].sessions.add(p);
			for (const c of m.content ?? []) {
				if (c.type !== "toolCall") continue;
				s.toolCalls++;
				totals.toolCalls++;
				tools[c.name] = (tools[c.name] ?? 0) + 1;
				if (c.name === "edit") {
					editByModel[model] ??= { edits: 0, malformed: 0 };
					editByModel[model].edits++;
					const ed = c.arguments?.edits;
					if (Array.isArray(ed) && ed.some((x) => !x || Object.keys(x).length === 0 || x.newText === undefined)) editByModel[model].malformed++;
				}
			}
			if (m.stopReason === "error" || m.stopReason === "aborted") s.hardStops++;
			if (m.stopReason === "error" || m.stopReason === "aborted") hardStops.push({ when: mt(ts), dir: s.dir, model, stop: m.stopReason, err: (m.errorMessage ?? "").slice(0, 80) });
			const ctx = u.input + u.cacheRead + u.cacheWrite;
			s.ctxSum += ctx;
			if (ctx > s.maxCtx) s.maxCtx = ctx;
			const b = ctx < 50e3 ? "<50K" : ctx < 100e3 ? "50-100K" : ctx < 200e3 ? "100-200K" : ctx < 400e3 ? "200-400K" : ">=400K";
			ctxBuckets[b] ??= { turns: 0, pi: 0, tru: 0 };
			ctxBuckets[b].turns++;
			ctxBuckets[b].pi += u.cost.total;
			ctxBuckets[b].tru += tru;
			// cache economics
			const c = catalog[m.model]?.cost;
			if (c && isAnthropicServed(m) && longRetention) {
				ttl.premium += (u.cacheWrite * (c.input * 2 - c.cacheWrite)) / 1e6;
				const gap = prev ? (ts - new Date(prev.timestamp).getTime()) / 60000 : null;
				if (gap !== null && gap >= 5 && gap < 60 && u.cacheWrite <= 0.5 * ctx) ttl.saved += (u.cacheRead * (c.cacheWrite - c.cacheRead)) / 1e6;
			}
			if (prev) {
				const gap = (ts - new Date(prev.timestamp).getTime()) / 60000;
				const gb = gap < 5 ? "<5m" : gap < 60 ? "5-60m" : gap < 24 * 60 ? "1-24h" : ">24h";
				gapHist[gb] = (gapHist[gb] ?? 0) + 1;
			}
			if (ctx > 20e3 && u.cacheWrite > 0.5 * ctx) {
				const between = L.slice(prevIdx + 1, i);
				let k = "unexplained";
				if (!prev) k = "first";
				else if (prev.message.model !== m.model || between.some((x) => x.type === "model_change")) k = "modelswitch";
				else if (between.some((x) => x.type === "compaction")) k = "compaction";
				else if ((ts - new Date(prev.timestamp).getTime()) / 60000 >= 60) k = "idle";
				misses[k].push({ ts, when: mt(ts), dir: s.dir, model, ctxK: Math.round(ctx / 1000), pi: u.cost.total, tru, gapMin: prev ? Math.round((ts - new Date(prev.timestamp).getTime()) / 60000) : null });
			} else if (prev && prev.message.model === m.model && ctx > 20e3) {
				// eligible for an unexplained miss but hit the cache
			}
			if (prev && prev.message.model === m.model && ctx > 20e3 && (ts - new Date(prev.timestamp).getTime()) / 60000 < 60) {
				byModel[model].eligible++;
				if (u.cacheWrite > 0.5 * ctx && !L.slice(prevIdx + 1, i).some((x) => x.type === "compaction" || x.type === "model_change")) byModel[model].unexplained++;
			}
			prev = e;
			prevIdx = i;
		}
		// Familiar routing: did the Summoner (or the user, typing in the pane)
		// steer this familiar before its final report? Summoner messages arrive
		// as pi-post custom messages from a "pi session"; golem pings come from a
		// "process" and do not count.
		endLook();
		endSleep();
		const firstUser = L.find((e) => e.type === "message" && e.message?.role === "user");
		if (s.inWindow && firstUser && FAMILIAR_RE.test(textOf(firstUser.message.content))) {
			const outs = [];
			L.forEach((e, i) => {
				if (e.type === "message" && e.message?.role === "assistant") for (const c of e.message.content ?? []) if (c.type === "toolCall" && c.name === "send_message") outs.push({ i, b: String(c.arguments?.body ?? "") });
			});
			const fin = outs.find((o) => /\b(complete|completed|done|ready for review|finished|landed)\b/i.test(o.b.slice(0, 250))) ?? outs.at(-1);
			const fi = fin ? fin.i : Infinity;
			let mid = 0, post = 0;
			L.forEach((e, i) => {
				const steer = (e.type === "custom_message" && e.customType === "pi-post" && /^Message from pi session/.test(String(e.content))) || (e.type === "message" && e.message?.role === "user" && e !== firstUser);
				if (steer) i < fi ? mid++ : post++;
			});
			const brief = /\bRead (\S+?\.md)\b/.exec(textOf(firstUser.message.content))?.[1] ?? null;
			familiars.push({ dir: s.dir, model: [...s.models][0] ?? "?", bucket: mid ? "steered" : post ? "review-only" : "none", mid, post, tru: s.tru, brief });
		}
		if (s.inWindow) sessions.push({ ...s, models: [...s.models], avgCtxK: s.turns ? Math.round(s.ctxSum / s.turns / 1000) : 0, maxCtxK: Math.round(s.maxCtx / 1000) });
	}
}

// clustering of unexplained misses across sessions (shared momentary cause)
const un = misses.unexplained.sort((a, b) => a.ts - b.ts);
let clustered = 0;
for (let i = 0; i < un.length; i++) if (un.some((o, j) => j !== i && o.dir + o.when !== un[i].dir + un[i].when && Math.abs(o.ts - un[i].ts) < 180_000 && o.dir !== un[i].dir)) clustered++;

// ---- Claude Code guard hits ----
// Claude Code writes no `guard` entry. A hook "ask" is an `attachment` row
// (hook_success; stdout is the hook's JSON) and the tool result row after it
// says what the harness did with it. A hook "deny" has no attachment row:
// only the tool result, with `permissionDecision.source` "hook" and the
// guard's reason as its text. Outcomes use the Pi names. `no-ui` is an ask
// nobody could answer: a `cu` session (denyInsteadOfPrompting) or a
// background agent, where Claude Code denies.
//
// The hook fails open, so a failure is a call that went ahead unchecked. A
// non-zero exit is a hook_non_blocking_error row and a hook past its time
// limit is a hook_cancelled row with timedOut (seen on Claude Code 2.1.358;
// the transcript format is not documented). An error can only be recorded
// since the settings command stopped ending in `|| true` (2027-01).
const claudeGuards = [];
const claudeHookFailures = [];
{
	const claudeRoot = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
	const transcripts = [];
	const walk = (d) => {
		let names;
		try {
			names = readdirSync(d, { withFileTypes: true });
		} catch {
			return;
		}
		for (const n of names) {
			if (n.isDirectory()) walk(join(d, n.name));
			else if (n.name.endsWith(".jsonl")) transcripts.push(join(d, n.name));
		}
	};
	walk(claudeRoot);
	const seenCalls = new Set(); // a resumed session copies rows into a new file
	const seenFailures = new Set();
	const guardHook = "destructive-guard/claude-hook.mjs";
	for (const p of transcripts.sort()) {
		let buf;
		try {
			if (statSync(p).mtimeMs < since) continue;
			buf = readFileSync(p);
		} catch {
			continue;
		}
		const failed = buf.indexOf(guardHook) >= 0 && (buf.indexOf('"type":"hook_non_blocking_error"') >= 0 || buf.indexOf('"type":"hook_cancelled"') >= 0);
		if (buf.indexOf("destructive-guard (") < 0 && !failed) continue;
		const lines = buf.toString("utf8").split("\n");
		const dir = p.slice(claudeRoot.length + 1).split("/")[0].replace(/^-(?:home|Users)-[^-]+-/, "");
		if (failed) {
			for (const line of lines) {
				if (!line.includes('"hookEvent":"PreToolUse"') || !line.includes(guardHook)) continue;
				let e;
				try {
					e = JSON.parse(line);
				} catch {
					continue;
				}
				const a = e.attachment;
				if (e.type !== "attachment" || !String(a?.command ?? "").includes(guardHook)) continue;
				// A hook_cancelled row without timedOut is the user's interrupt.
				const kind = a.type === "hook_non_blocking_error" ? "error" : a.type === "hook_cancelled" && a.timedOut ? "timeout" : null;
				const ts = new Date(e.timestamp).getTime();
				const key = a.toolUseID ?? `${p}:${e.timestamp}`;
				if (!kind || seenFailures.has(key)) continue;
				seenFailures.add(key);
				if (!(ts >= since && ts <= until)) continue;
				// node prints a code frame or a loader path first; the line that names the error
				// ("Error: x", "SyntaxError: x", "Error [ERR_X]: x") says more.
				const errLines = String(a.stderr ?? "").replace(/^Failed with non-blocking status code: /, "").split("\n").map((l) => l.trim()).filter(Boolean);
				claudeHookFailures.push({
					when: mt(ts),
					dir,
					kind,
					tool: String(a.hookName ?? "").replace(/^PreToolUse:/, "") || "?",
					exitCode: a.exitCode ?? null,
					ms: a.durationMs ?? null,
					detail: (errLines.find((l) => /^[A-Za-z]*Error( \[[A-Z0-9_]+\])?:/.test(l)) ?? errLines[0] ?? "").slice(0, 160),
					subagent: p.includes("/subagents/"),
				});
			}
		}
		const hits = new Map();
		const neverOutcome = (reason) => (reason.includes("Never run by an agent here") ? "blocked" : "hint");
		for (const line of lines) {
			if (line.includes('"source":"hook"') && line.includes("destructive-guard (")) {
				let e;
				try {
					e = JSON.parse(line);
				} catch {
					continue;
				}
				const c = e.message?.content?.[0];
				const text = textOf(c?.content);
				const m = /^PreToolUse:(\w+) hook error: destructive-guard \(([a-z-]+)\)/.exec(text);
				if (e.type !== "user" || e.permissionDecision?.source !== "hook" || !m || !c.tool_use_id || hits.has(c.tool_use_id)) continue;
				hits.set(c.tool_use_id, { ts: new Date(e.timestamp).getTime(), dir, rule: m[2], tier: "never", tool: m[1], outcome: neverOutcome(text), subagent: p.includes("/subagents/") });
				continue;
			}
			// Unescaped, so a row that only quotes a hook answer in its text does not match.
			if (!line.includes('"hookEvent":"PreToolUse"')) continue;
			let e, h;
			try {
				e = JSON.parse(line);
				h = JSON.parse(e.attachment?.stdout || "null")?.hookSpecificOutput;
			} catch {
				continue;
			}
			const m = /^destructive-guard \(([a-z-]+)\)/.exec(h?.permissionDecisionReason ?? "");
			const id = e.attachment?.toolUseID;
			if (e.type !== "attachment" || !m || !id || hits.has(id)) continue;
			const never = h.permissionDecision === "deny";
			hits.set(id, {
				ts: new Date(e.timestamp).getTime(),
				dir,
				rule: m[1],
				tier: never ? "never" : "confirm",
				tool: String(e.attachment.hookName ?? "").replace(/^PreToolUse:/, "") || "?",
				outcome: never ? neverOutcome(h.permissionDecisionReason) : "unknown",
				subagent: p.includes("/subagents/"),
			});
		}
		if (!hits.size) continue;
		for (const line of lines) {
			if (!line.includes('"permissionDecision":{')) continue;
			const id = /"tool_use_id":"([^"]+)"/.exec(line)?.[1];
			const hit = hits.get(id);
			if (!hit || hit.tier === "never") continue;
			let d;
			try {
				d = JSON.parse(line).permissionDecision;
			} catch {
				continue;
			}
			if (d?.decision === "accept") hit.outcome = "approved";
			// A reject the user did not make is the harness's own: on chaos in 2026-12
			// every `cu` denial read source "config", reasonType "asyncAgent".
			else if (d?.decision === "reject") hit.outcome = String(d.source ?? "").startsWith("user") ? "declined" : "no-ui";
		}
		const inFile = [...hits.entries()];
		inFile.forEach(([id, hit], i) => {
			if (seenCalls.has(id)) return;
			seenCalls.add(id);
			if (!(hit.ts >= since && hit.ts <= until)) return;
			const { ts, ...rest } = hit;
			claudeGuards.push({ when: mt(ts), ...rest, repeat: inFile.slice(i + 1).some(([, x]) => x.rule === hit.rule) });
		});
	}
	claudeGuards.sort((a, b) => a.when.localeCompare(b.when));
	claudeHookFailures.sort((a, b) => a.when.localeCompare(b.when));
}

// ---- report ----
const out = [];
const P = (s = "") => out.push(s);
P(`# pi session audit: ${mt(since)} to ${mt(until)} (${TZ})`);
P();
P(`Sessions with turns in window: ${sessions.length}. Assistant turns: ${totals.turns}. User turns: ${totals.user}. Tool calls: ${totals.toolCalls} (errors ${totals.toolErrors}).`);
if (forkDupes) P(`Fork duplicates skipped: ${forkDupes} assistant turns appeared in more than one session file (counted once).`);
P(`Spend: pi-reported ${usd(totals.pi)}, true ≈ ${usd(totals.tru)}${longRetention ? " (1h cache writes repriced at 2x input; pi#9210)" : ""}. By type (pi-reported): input ${usd(totals.byType.input)}, output ${usd(totals.byType.output)}, cacheRead ${usd(totals.byType.cacheRead)}, cacheWrite ${usd(totals.byType.cacheWrite)}.`);
if (extUsage.size) {
	const byKind = {};
	let warm = { n: 0, cost: 0 };
	for (const x of extUsage.values()) {
		if (x.kind === "cache_warm") {
			warm = { n: warm.n + 1, cost: warm.cost + x.cost };
			continue;
		}
		byKind[x.kind] ??= { n: 0, cost: 0 };
		byKind[x.kind].n++;
		byKind[x.kind].cost += x.cost;
	}
	if (Object.keys(byKind).length) P(`Extension usage (pi.appendUsage, outside the totals above): ${Object.entries(byKind).map(([k, v]) => `${k} ${v.n} calls \$${v.cost.toFixed(4)}`).join(", ")}.`);
	if (warm.n) P(`Cache warming (pi, outside the totals above): ${warm.n} requests \$${warm.cost.toFixed(4)}.`);
}
if (longRetention) P(`1h TTL: premium paid ≈ ${usd(ttl.premium)}, rewrites avoided on 5-60m gaps ≈ ${usd(ttl.saved)}, net ${ttl.saved - ttl.premium >= 0 ? "+" : ""}${usd(ttl.saved - ttl.premium)}.`);
P();
P(`## Per day`);
P(`| day | sessions | turns | pi $ | true $ |`);
P(`|---|---|---|---|---|`);
for (const [d, v] of Object.entries(byDay).sort()) P(`| ${d} | ${v.sessions.size} | ${v.turns} | ${usd(v.pi)} | ${usd(v.tru)} |`);
P();
P(`## Models`);
P(`| model | sessions | turns | true $ | unexplained-miss rate |`);
P(`|---|---|---|---|---|`);
for (const [m, v] of Object.entries(byModel).sort((a, b) => b[1].tru - a[1].tru)) P(`| ${m} | ${v.sessions.size} | ${v.turns} | ${usd(v.tru)} | ${v.eligible ? `${((100 * v.unexplained) / v.eligible).toFixed(2)}% (${v.unexplained}/${v.eligible})` : "-"} |`);
P();
P(`## Context size`);
P(`| ctx | turns | share of turns | true $ | share of spend |`);
P(`|---|---|---|---|---|`);
for (const b of ["<50K", "50-100K", "100-200K", "200-400K", ">=400K"]) {
	const v = ctxBuckets[b];
	if (!v) continue;
	P(`| ${b} | ${v.turns} | ${((100 * v.turns) / totals.turns).toFixed(0)}% | ${usd(v.tru)} | ${((100 * v.tru) / totals.tru).toFixed(0)}% |`);
}
P(`Gap since previous turn: ${JSON.stringify(gapHist)}.`);
P();
P(`## Full-prefix cache misses (cacheWrite > 50% of ctx, ctx > 20K)`);
P(`| cause | n | true $ | avg ctx |`);
P(`|---|---|---|---|`);
for (const [k, arr] of Object.entries(misses)) if (arr.length) P(`| ${k} | ${arr.length} | ${usd(arr.reduce((a, x) => a + x.tru, 0))} | ${Math.round(arr.reduce((a, x) => a + x.ctxK, 0) / arr.length)}K |`);
P(`Unexplained = same model, gap < 1h, no compaction. ${clustered} of ${un.length} sit within 3 min of an unexplained miss in another session (shared momentary cause: backend switch or transport retry).`);
if (un.length) {
	P();
	P(`Unexplained, most expensive first:`);
	for (const x of [...un].sort((a, b) => b.tru - a.tru).slice(0, 8)) P(`- ${x.when} ${x.dir} ${x.model} ctx=${x.ctxK}K gap=${x.gapMin}m ≈ $${x.tru.toFixed(2)}`);
}
P();
P(`## Tools`);
P(Object.entries(tools).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(", "));
P(`Tool errors by category:`);
for (const [k, v] of Object.entries(toolErrCats).sort((a, b) => b[1] - a[1])) P(`- ${v} ${k}`);
P(`Edit tool health by model (malformed = empty edit or missing newText):`);
for (const [m, v] of Object.entries(editByModel)) P(`- ${m}: ${v.malformed}/${v.edits}${v.edits ? ` (${((100 * v.malformed) / v.edits).toFixed(1)}%)` : ""}`);
P();
P(`## Time`);
if (time.timedTurns) {
	const hrs = (ms) => `${(ms / 3_600_000).toFixed(1)}h`;
	const secs = (ms, n) => (n ? `${(ms / n / 1000).toFixed(1)}s` : "-");
	const sumOf = (rows, k) => rows.reduce((a, x) => a + x[k], 0);
	const attended = sessions.filter((x) => x.user > 2);
	const rest = sessions.filter((x) => x.user <= 2);
	P(`Model ${hrs(time.modelMs)} (avg ${secs(time.modelMs, time.timedTurns)} on ${time.timedTurns} timed turns), tools ${hrs(time.toolMs)}, typed reply gaps under 1h ${hrs(time.replyMs)} (${time.replies} replies, avg ${time.replies ? (time.replyMs / time.replies / 60_000).toFixed(1) : "-"} min).`);
	P(`Attended sessions (more than 2 user turns, n=${attended.length}): model ${hrs(sumOf(attended, "modelMs"))}, tools ${hrs(sumOf(attended, "toolMs"))}. Other sessions (n=${rest.length}): model ${hrs(sumOf(rest, "modelMs"))}, tools ${hrs(sumOf(rest, "toolMs"))}.`);
	P(`By tool: ${Object.entries(time.byTool).sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([k, v]) => `${k} ${hrs(v.ms)} (${v.n} calls, avg ${secs(v.ms, v.n)})`).join(", ")}.`);
	P(`Bash by category (a command counts once, in the first category it matches; the time is the whole command, chained steps included):`);
	P(`| category | calls | time | avg |`);
	P(`|---|---|---|---|`);
	for (const [k, v] of Object.entries(time.bashCats).sort((a, b) => b[1].ms - a[1].ms)) P(`| ${k} | ${v.n} | ${hrs(v.ms)} | ${secs(v.ms, v.n)} |`);
	const saved = time.lookRunTurns - time.lookRuns;
	P(`Turn shape: ${time.one} turns with one tool call, ${time.many} with more than one, ${time.none} with none. Lookup runs: ${time.lookTurns} turns have one read-only call; ${time.lookRunTurns} of them sit in ${time.lookRuns} runs of 2 or more. One batch per run removes at most ${saved} turns (${totals.turns ? ((100 * saved) / totals.turns).toFixed(0) : 0}% of turns).`);
	const pct = (a, b) => `${b ? ((100 * a) / b).toFixed(0) : 0}%`;
	const shapes = Object.entries(time.byModel).filter(([, v]) => v.turns >= 50).sort((a, b) => b[1].turns - a[1].turns);
	if (shapes.length) P(`Turn shape by model (50 turns or more): ${shapes.map(([k, v]) => `${k} ${v.turns} turns, ${pct(v.many, v.turns)} with more than one call, ${pct(v.look, v.turns)} single lookups, at most ${pct(v.runTurns - v.runs, v.turns)} to remove`).join("; ")}.`);
	P(`Sleep: ${time.sleepCalls} bash calls with \`sleep\`, ${hrs(time.sleepMs)} (the wait itself is in that time). ${time.sleepGh} of them call \`gh\` (a PR or CI poll; pr-wait covers it). Chains of 2 or more consecutive sleep turns: ${time.sleepChains}, ${time.sleepChainTurns} turns.`);
} else P(`No durations recorded (pi writes \`durationMs\` on assistant turns and tool results; older session files have none).`);
P();
P(`## Hard stops (${hardStops.length})`);
for (const h of hardStops) P(`- ${h.when} ${h.dir} ${h.model} ${h.stop} ${h.err}`);
P();
P(`## Top sessions by true cost`);
P(`| start | dir | user | turns | tools | err | true $ | avg ctx | max ctx | models | opener |`);
P(`|---|---|---|---|---|---|---|---|---|---|---|`);
for (const s of [...sessions].sort((a, b) => b.tru - a.tru).slice(0, topN)) P(`| ${mt(s.start).slice(5)} | ${s.dir} | ${s.user} | ${s.turns} | ${s.toolCalls} | ${s.toolErrors} | ${usd(s.tru)} | ${s.avgCtxK}K | ${s.maxCtxK}K | ${s.models.join(",")} | ${s.firstPrompt.slice(0, 70).replace(/\|/g, "/")} |`);
P();
const topPhrases = (list, title) => {
	P(`## ${title} (first 4 words, top 12)`);
	const op = {};
	for (const o of list) {
		const k = o.toLowerCase().split(/\s+/).slice(0, 4).join(" ");
		op[k] = (op[k] ?? 0) + 1;
	}
	for (const [k, v] of Object.entries(op).sort((a, b) => b[1] - a[1]).slice(0, 12)) if (v > 1) P(`- ${v}x "${k}"`);
};
topPhrases(openers, `Openers: first prompt of each session (${openers.length})`);
P();
topPhrases(userMsgs, `Recurring user messages, all turns (${userMsgs.length})`);
P();
P(`## Learning signals`);
const followUps = typedFollowUps;
const corrDirs = {};
const redirects = corrections.filter((c) => !c.retry);
P(`Corrections: ${redirects.length} typed follow-up prompts read as a correction (${followUps ? ((100 * redirects.length) / followUps).toFixed(1) : 0}% of ${followUps} follow-ups) in ${new Set(redirects.map((c) => c.dir + c.file)).size} sessions. Retries (\`try again\`, or a reply to an errored or aborted turn), not listed: ${corrections.length - redirects.length}. Pattern match on the opening words, so expect false positives: read each excerpt.`);
if (redirects.length) {
	for (const c of redirects) corrDirs[c.dir] = (corrDirs[c.dir] ?? 0) + 1;
	P(`By dir: ${Object.entries(corrDirs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}=${v}`).join(", ")}`);
	for (const c of [...redirects].sort((a, b) => b.ts - a.ts).slice(0, 25)) P(`- ${c.when} ${c.dir}${c.lastTool ? ` [after ${c.lastTool}]` : ""} "${c.text.slice(0, 160).replace(/\|/g, "/")}"`);
}
const missed = skillTriggers.filter((t) => !t.loaded);
P(`Skill triggers: ${skillTriggers.length} typed prompts (500 chars or less, so templates and briefs drop out) named a skill's quoted trigger phrase; ${skillTriggers.length - missed.length} were in a session that loaded the skill, ${missed.length} were not. Index: ${globalSkills.size} global skills with trigger phrases, plus repo-local \`.agents/skills\`.`);
if (missed.length) {
	const bySkill = {};
	for (const t of missed) (bySkill[t.skill] ??= new Set()).add(t.phrase);
	P(`Missed, by skill: ${Object.entries(bySkill).sort((a, b) => missed.filter((t) => t.skill === b[0]).length - missed.filter((t) => t.skill === a[0]).length).map(([k, v]) => `${k}=${missed.filter((t) => t.skill === k).length} ("${[...v].join('", "')}")`).join(", ")}`);
	for (const t of [...missed].sort((a, b) => b.ts - a.ts).slice(0, 15)) P(`- ${t.when} ${t.dir} ${t.skill} "${t.phrase}": "${t.text.replace(/\|/g, "/")}"`);
}
P();
const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
P(`## Counsel (pi-counsel consultations: ${counsel.length})`);
if (counsel.length) {
	const withC = sessions.filter((x) => x.counsel > 0);
	const without = sessions.filter((x) => x.counsel === 0 && x.turns >= 20);
	const cSpend = sum(counsel, (c) => c.cost);
	const cIn = sum(counsel, (c) => c.inTok);
	const cRead = sum(counsel, (c) => c.cacheRead);
	P(`Consults: ${counsel.length} in ${withC.length} sessions. Spend $${cSpend.toFixed(2)} (avg $${(cSpend / counsel.length).toFixed(2)}, ${totals.tru ? ((100 * cSpend) / totals.tru).toFixed(1) : "?"}% of session true $). Avg transcript ${Math.round(sum(counsel, (c) => c.transcriptTokens) / counsel.length / 1000)}K tokens, avg ${Math.round(sum(counsel, (c) => c.durationMs) / counsel.length / 1000)}s, cache read share ${cIn ? ((100 * cRead) / cIn).toFixed(0) : 0}%. Elided: ${counsel.filter((c) => c.elided > 0).length}, truncated: ${counsel.filter((c) => c.truncated).length}, with question: ${counsel.filter((c) => c.question).length}.`);
	const byCM = {};
	for (const c of counsel) {
		byCM[`${c.model}:${c.effort ?? "?"}`] ??= { n: 0, cost: 0 };
		byCM[`${c.model}:${c.effort ?? "?"}`].n++;
		byCM[`${c.model}:${c.effort ?? "?"}`].cost += c.cost;
	}
	P(`By counsel model: ${Object.entries(byCM).map(([k, v]) => `${k}=${v.n} ($${v.cost.toFixed(2)})`).join(", ")}.`);
	const verdicts = {};
	for (const c of counsel) {
		const k = /^\W*(proceed|revise|stop)/i.exec(c.verdict)?.[1]?.toLowerCase() ?? "other";
		verdicts[k] = (verdicts[k] ?? 0) + 1;
	}
	P(`Verdicts: ${JSON.stringify(verdicts)}.`);
	const avg = (arr, f) => (arr.length ? (sum(arr, f) / arr.length).toFixed(1) : "-");
	P(`Sessions with consults (n=${withC.length}) vs without, >=20 turns (n=${without.length}): turns/user-turn ${avg(withC, (x) => x.turns / Math.max(1, x.user))} vs ${avg(without, (x) => x.turns / Math.max(1, x.user))}; hard stops/session ${avg(withC, (x) => x.hardStops)} vs ${avg(without, (x) => x.hardStops)}; tool errors/100 calls ${avg(withC, (x) => (100 * x.toolErrors) / Math.max(1, x.toolCalls))} vs ${avg(without, (x) => (100 * x.toolErrors) / Math.max(1, x.toolCalls))}. Correlation, not causation: consults land in the harder sessions.`);
	P(`Most expensive consults:`);
	for (const c of [...counsel].sort((a, b) => b.cost - a.cost).slice(0, 6)) P(`- ${c.when} ${c.dir} ${c.model} $${c.cost.toFixed(2)} ${Math.round(c.transcriptTokens / 1000)}K→${c.outTok} ${Math.round(c.durationMs / 1000)}s${c.question ? ` q="${c.question}"` : ""} → ${c.verdict.replace(/\|/g, "/")}`);
} else P(`None recorded. pi-counsel writes a \`counsel\` custom entry per consult; zero means the tool was not called (or the extension was not loaded).`);
P();
P(`## Nudges (habit-nudges \`nudge\` entries: ${nudges.length})`);
if (nudges.length) {
	const byKey = {};
	for (const n of nudges) byKey[n.key] = (byKey[n.key] ?? 0) + 1;
	P(`By key: ${Object.entries(byKey).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(", ")}`);
	const renew = nudges.filter((n) => n.key === "renew");
	if (renew.length) {
		const acted = renew.filter((n) => n.after <= 3).length;
		P(`renew: ${renew.length} shown, ${acted} followed by <= 3 more prompts (left for /new or /fork), ${renew.length - acted} kept going (avg ${Math.round(sum(renew.filter((n) => n.after > 3), (n) => n.after) / Math.max(1, renew.length - acted))} more prompts).`);
		for (const n of renew.slice(0, 8)) P(`- ${n.when} ${n.dir} turns=${n.turns} days=${n.days} prompts after=${n.after}`);
	}
} else P(`None recorded (habit-nudges logs nudges since 2026-10-05; earlier windows cannot show them).`);
P();
const guardRows = (list) => {
	const byRule = {};
	for (const g of list) {
		const r = (byRule[g.rule] ??= { n: 0, sessions: new Set(), outcomes: {}, repeats: 0 });
		r.n++;
		r.sessions.add(g.dir);
		r.outcomes[g.outcome] = (r.outcomes[g.outcome] ?? 0) + 1;
		if (g.repeat) r.repeats++;
	}
	for (const [rule, r] of Object.entries(byRule).sort((a, b) => b[1].n - a[1].n))
		P(`- ${rule}: ${r.n} hits in ${r.sessions.size} dirs; ${Object.entries(r.outcomes).map(([k, v]) => `${k}=${v}`).join(", ")}; hit again later in the same file: ${r.repeats}`);
};
P(`## Guard hits (destructive-guard \`guard\` entries: ${guards.length})`);
if (guards.length) guardRows(guards);
else P(`None recorded (destructive-guard logs hits since 2026-12-15; earlier windows cannot show them).`);
P();
P(`### Claude Code (PreToolUse hook answers: ${claudeGuards.length})`);
if (claudeGuards.length) {
	const n = (o) => claudeGuards.filter((g) => g.outcome === o).length;
	P(`Asked and answered: ${n("approved") + n("declined")} (approved ${n("approved")}). Nobody could answer (\`no-ui\`): ${n("no-ui")}. In subagents: ${claudeGuards.filter((g) => g.subagent).length}.`);
	guardRows(claudeGuards);
} else P(`None in this window (Claude Code deletes old transcripts, so an early window can read empty).`);
if (claudeHookFailures.length) {
	const of = (k) => claudeHookFailures.filter((f) => f.kind === k);
	P(`Hook failures, each a call that went ahead unchecked: ${claudeHookFailures.length} (errors ${of("error").length}, timeouts ${of("timeout").length}) in ${new Set(claudeHookFailures.map((f) => f.dir)).size} dirs, ${claudeHookFailures[0].when} to ${claudeHookFailures.at(-1).when}.`);
	const byDetail = {};
	for (const f of of("error")) {
		const k = `exit ${f.exitCode ?? "?"}: ${f.detail || "no stderr"}`;
		byDetail[k] = (byDetail[k] ?? 0) + 1;
	}
	for (const [k, n] of Object.entries(byDetail).sort((a, b) => b[1] - a[1]).slice(0, 5)) P(`- error x${n}: ${k}`);
	if (of("timeout").length) P(`- timeout x${of("timeout").length}: cancelled after ${Math.max(...of("timeout").map((f) => f.ms ?? 0))} ms at most`);
} else P(`Hook failures (errors and timeouts): 0.`);
P();
P(`## Redactions (\`pi-redact\` entries: ${redactions.length})`);
if (redactions.length) {
	const values = sum(redactions, (r) => r.values);
	const vendor = sum(redactions, (r) => r.vendor);
	P(`Values hidden: ${values} in ${new Set(redactions.map((r) => r.dir)).size} dirs; ${vendor} with a vendor shape (${values ? Math.round((100 * vendor) / values) : 0}%).`);
	const fam = {};
	let unlabelled = 0;
	for (const r of redactions) {
		if (!r.families) unlabelled += r.values;
		else for (const [k, n] of Object.entries(r.families)) fam[k] = (fam[k] ?? 0) + n;
	}
	const famRows = Object.entries(fam).sort((a, b) => b[1] - a[1]);
	if (famRows.length) P(`By family: ${famRows.map(([k, n]) => `${k}=${n}`).join(", ")}`);
	if (unlabelled) P(`No family on ${unlabelled} values (entries written before pi-redact#7, 2026-11-11, or by a session still on the old code).`);
	const src = {};
	for (const r of redactions) src[r.source] = (src[r.source] ?? 0) + r.values;
	P(`By channel: ${Object.entries(src).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k}=${n}`).join(", ")}`);
} else P(`None recorded.`);
P();
P(`## Sigil observer (\`sigil-map-run\` entries: ${sigilRuns.length})`);
if (sigilRuns.length) {
	const usage = [...sigilUsage.values()];
	const sSpend = sum(sigilRuns, (r) => r.cost) + sum(usage, (u) => u.cost);
	const failed = sigilRuns.filter((r) => r.error);
	const bySM = {};
	for (const r of sigilRuns) {
		const k = `${r.map} (${r.model})`;
		bySM[k] ??= { n: 0, cost: 0 };
		bySM[k].n++;
		bySM[k].cost += r.cost;
	}
	for (const u of usage) {
		const k = `${u.map} (${u.model})`;
		bySM[k] ??= { n: 0, cost: 0 };
		bySM[k].cost += u.cost;
	}
	P(`Runs: ${sigilRuns.length} in ${new Set(sigilRuns.map((r) => r.dir)).size} dirs. Spend $${sSpend.toFixed(3)} (avg $${(sSpend / sigilRuns.length).toFixed(4)}, ${totals.tru ? ((100 * sSpend) / totals.tru).toFixed(2) : "?"}% of session true $). Avg ${Math.round(sum(sigilRuns, (r) => r.ms) / sigilRuns.length / 1000)}s, ${Math.round(sum(sigilRuns, (r) => r.input) / sigilRuns.length / 1000)}K in. Ops ${sum(sigilRuns, (r) => r.ops)}, applied ${sum(sigilRuns, (r) => r.applied)}, rejected ${sum(sigilRuns, (r) => r.rejected)}, unparsed replies ${sigilRuns.filter((r) => r.unparsed).length}, errors ${failed.length}.`);
	P(`By map: ${Object.entries(bySM).sort((a, b) => b[1].cost - a[1].cost).map(([k, v]) => `${k}=${v.n} ($${v.cost.toFixed(3)})`).join(", ")}.`);
	const errs = {};
	for (const r of failed) errs[r.error.slice(0, 40)] = (errs[r.error.slice(0, 40)] ?? 0) + 1;
	if (failed.length) P(`Errors: ${Object.entries(errs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(", ")}.`);
} else P(`None recorded. The observer writes one entry per run in repos with \`.sigil/\` (or with \`/sigil-map on\`).`);
P();
P(`## Familiar routing (${familiars.length} familiar sessions)`);
if (familiars.length) {
	// Mode per familiar from its summons.log line (joined on the brief path):
	// `-P` (print) familiars cannot be steered and plan dispatches open a
	// window by design, so not-steered is measured on the other window ones.
	const summonsPath = join(homedir(), "scratch/logs/summons.log");
	const modeOf = {};
	if (existsSync(summonsPath)) for (const l of readFileSync(summonsPath, "utf8").split("\n")) {
		const b = / brief=(\S+)/.exec(l)?.[1];
		if (!b || !/kind=familiar/.test(l)) continue;
		modeOf[b] = / mode=print\b/.test(l) ? "print" : / stream=plan-/.test(l) || b.includes("/.rooms/plans/") ? "plan" : "window";
	}
	for (const f of familiars) f.mode = (f.brief && modeOf[f.brief.replace(/^~(?=\/)/, homedir())]) || "unknown";
	const count = (rows) => {
		const b = {};
		for (const f of rows) b[f.bucket] = (b[f.bucket] ?? 0) + 1;
		return b;
	};
	const modes = {};
	for (const f of familiars) modes[f.mode] = (modes[f.mode] ?? 0) + 1;
	P(`By mode: ${["window", "print", "plan", "unknown"].map((m) => `${m} ${modes[m] ?? 0}`).join(", ")}. \`-P\` share of print + window: ${Math.round((100 * (modes.print ?? 0)) / ((modes.print ?? 0) + (modes.window ?? 0) || 1))}%.`);
	const win = familiars.filter((f) => f.mode === "window" || f.mode === "unknown");
	const b = count(win);
	if (win.length) P(`Window familiars (incl. unknown mode, excl. plan): steered mid-flight ${b.steered ?? 0}, review-only ${b["review-only"] ?? 0}, none ${b.none ?? 0}. Not steered: ${Math.round((100 * ((b["review-only"] ?? 0) + (b.none ?? 0))) / win.length)}% of ${win.length} (all familiars, 30 days to 11-15: 46%, 17 of 37).`);
	else P(`No window familiars outside plan dispatch.`);
	const all = count(familiars);
	P(`$ by bucket (all): ${["steered", "review-only", "none"].map((k) => `${k} ${usd(sum(familiars.filter((f) => f.bucket === k), (f) => f.tru))}`).join(", ")}; counts ${all.steered ?? 0}/${all["review-only"] ?? 0}/${all.none ?? 0}.`);
} else P(`None in window.`);
P();
P(`## Constructs`);
const summons = join(homedir(), "scratch/logs/summons.log");
if (existsSync(summons)) {
	const lines = readFileSync(summons, "utf8").split("\n").filter((l) => l && new Date(l.split(" ")[0]).getTime() >= since);
	const kinds = {};
	for (const l of lines) {
		const m = /kind=(\w+) vessel=(\S+)/.exec(l);
		if (m) kinds[`${m[1]}:${m[2]}`] = (kinds[`${m[1]}:${m[2]}`] ?? 0) + 1;
	}
	P(`summons.log: ${lines.length} dispatches. ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(", ")}`);
} else P(`summons.log not found.`);
P(`Golem spend and verdicts: \`anvil status --all --since <window>\` (anvil >= 0.3.1 records USD per attempt).`);
P();
P(`_Generated by session-audit/scripts/audit.mjs. Catalog: ${catalogPath ? "found" : "NOT FOUND (true cost = pi cost)"}._`);

console.log(out.join("\n"));
if (jsonOut) {
	writeFileSync(jsonOut, JSON.stringify({ since, until, totals: { ...totals }, byDay: Object.fromEntries(Object.entries(byDay).map(([d, v]) => [d, { ...v, sessions: v.sessions.size }])), byModel: Object.fromEntries(Object.entries(byModel).map(([m, v]) => [m, { ...v, sessions: v.sessions.size }])), ctxBuckets, misses, ttl, tools, toolErrCats, time, editByModel, hardStops, counsel, nudges, guards, claudeGuards, claudeHookFailures, sigilRuns, corrections, skillTriggers, sessions }, null, 1));
	console.error(`json: ${jsonOut}`);
}
