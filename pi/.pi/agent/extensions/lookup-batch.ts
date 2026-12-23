/**
 * lookup-batch
 *
 * Reminds the model to batch lookups. The 14 days to 2026-12-22 had 5,576
 * turns with one tool call against 420 with more; 1,280 single-lookup
 * turns sat in runs of two or more (session-audit, Time section). Each
 * of those turns is one model round and one read of the whole context.
 *
 * When a second consecutive turn makes one read-only lookup, the model
 * gets one hidden message before its next request. At most 3 per session,
 * 25 turns apart: the message stays in context, so it does not need to
 * repeat. Unlike habit-nudges this one is in model context; that is its
 * purpose.
 *
 * Each reminder also appends a `nudge` entry with key `batch`, so
 * session-audit counts it. `PI_LOOKUP_BATCH=off` turns the extension off.
 *
 * An experiment (started 2026-12-22): compare "Lookup runs" in the audit
 * against the 13% baseline, by model. Remove the extension if the rate
 * does not move in two windows.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type Call = { name: string; arguments?: Record<string, unknown> };

// A lookup is one tool call that only reads: `read`, or a bash command
// that only lists, searches or prints. session-audit counts the same
// thing in its Time section ("Lookup runs", audit.mjs `isLookup`); keep
// the two in step when one changes.
const NOT_LOOKUP = [
	/\bsleep\b/,
	/-wait\.sh\b|\bremind-at\b/,
	/check-types|\btsc\b|pi-typecheck/,
	/\bvitest\b|\b(?:pnpm|npm|bun)\b[^|;&]*\btest\b|\bnode\b[^|;&]*--test\b/,
	/\beslint\b|\bprettier\b|\b(?:pnpm|npm)\b[^|;&]*\b(?:lint|check-format|format)\b/,
	/\b(?:pnpm|npm)\b[^|;&]*\b(?:build|install|ci)\b|\bnext build\b|\bturbo\b/,
	/\bgh\s/,
	/\b(?:node|python3?|curl|vercel|anvil|rex|psql|agent-browser)\b/,
];
const GIT = /\bgit\s/;
const GIT_WRITE = /\bgit\s+(?:-C\s+\S+\s+)?(?:fetch|add|commit|push|pull|merge|rebase|checkout|switch|worktree|stash|reset|restore|clone|apply|cherry-pick|tag)\b/;
const READS = /\b(?:rg|grep|find|ls|cat|sed\s+-n|wc|head|tail|jq|awk)\b/;

export function isLookup(call: Call): boolean {
	if (call.name === "read") return true;
	if (call.name !== "bash") return false;
	const cmd = String(call.arguments?.command ?? "");
	if (cmd.includes("<<") || NOT_LOOKUP.some((re) => re.test(cmd))) return false;
	if (GIT.test(cmd)) return !GIT_WRITE.test(cmd);
	return READS.test(cmd);
}

/**
 * Counts consecutive turns with exactly one lookup call.
 *   after     run length that makes a reminder due
 *   cooldown  turns to wait after a reminder before the next one
 *   max       reminders per session
 */
export function createTracker({ after = 2, cooldown = 25, max = 3 }: { after?: number; cooldown?: number; max?: number } = {}) {
	let run = 0;
	let turns = 0;
	let shown = 0;
	let lastShownAt = -Infinity;
	return {
		/** A user prompt ends a run: the next lookup answers a new request. */
		prompt(): void {
			run = 0;
		},
		/** One finished assistant turn. Returns the run length when a reminder is due, else null. */
		turn(calls: Call[]): number | null {
			turns++;
			if (calls.length !== 1 || !isLookup(calls[0])) {
				run = 0;
				return null;
			}
			run++;
			if (run !== after || shown >= max || turns - lastShownAt <= cooldown) return null;
			shown++;
			lastShownAt = turns;
			return run;
		},
	};
}

export const reminder = (run: number): string =>
	`The last ${run} turns each made one read-only lookup. When the next lookups do not depend on each other's results, send them in one turn: several tool calls in one reply, or one codemode script. Each turn reads the whole context again.`;

export default function (pi: ExtensionAPI) {
	if (process.env.PI_LOOKUP_BATCH === "off") return;
	let tracker = createTracker();

	pi.on("session_start", () => {
		tracker = createTracker();
	});

	pi.on("input", () => {
		tracker.prompt();
	});

	pi.on("turn_end", (event) => {
		if (event.outcome !== "completed" || event.message.role !== "assistant") return;
		const calls: Call[] = [];
		for (const part of event.message.content) {
			if (part.type === "toolCall") calls.push({ name: part.name, arguments: part.arguments });
		}
		const run = tracker.turn(calls);
		if (run === null) return;
		return {
			entries: [
				...event.entries,
				{ type: "custom_message", customType: "lookup-batch", content: reminder(run), display: false },
				{ type: "custom", customType: "nudge", data: { key: "batch", run } },
			],
		};
	});
}
