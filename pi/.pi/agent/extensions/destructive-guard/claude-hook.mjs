#!/usr/bin/env node
/**
 * Claude Code and fx PreToolUse hook for the destructive guard (rules in
 * match.mjs). fx sends the same JSON with its own tool names (`shell`, …).
 * Prefix deny rules in settings.json miss argument order (`git push origin x
 * --force`); this hook uses the same matcher as the Pi extension.
 *
 *   never    permissionDecision "deny"
 *   confirm  permissionDecision "ask": a prompt even in auto mode
 *
 * A session that cannot prompt (`cu` sets denyInsteadOfPrompting; a background
 * agent) turns the "ask" into a denial and shows the agent the reason. So a
 * Claude Code shell command's reason ends with the way on: hand the user the
 * exact command for the `!` prefix, which runs it in the session. On chaos in
 * 2026-12, 44 of 47 asks ended as that denial.
 *
 * Fails open: a parse error or a crash allows the call, so a broken hook
 * cannot stop every session. It must still be seen, since it loads from the
 * main checkout and one bad edit turns it off for every session on the host:
 * a failure exits 1 with a line on stderr, and the hook commands in the Claude
 * Code settings and in fx's hooks.json do the same when node cannot start this
 * file. Both harnesses show that on each call. Claude Code cancels a hook past
 * its time limit with nothing shown; `~/.claude/guard-selftest.sh` finds that
 * one, and the status line shows `guard:OFF!`.
 * `PI_DESTRUCTIVE_GUARD=off` turns it off.
 */

import { checkToolCall } from "./match.mjs";

if (process.env.PI_DESTRUCTIVE_GUARD === "off") process.exit(0);

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
	raw += d;
});
process.stdin.on("end", () => {
	try {
		const { tool_name, tool_input, cwd } = JSON.parse(raw);
		const hit = checkToolCall(tool_name, tool_input ?? {}, { cwd });
		if (!hit) process.exit(0);
		const never = hit.tier === "never";
		// `Bash` is Claude Code's name for the shell tool; fx calls it `shell` and has no `!` prefix.
		// Not for a credential read: `!` runs in the session, so the contents would land in the transcript.
		const byHand = !never && tool_name === "Bash" && hit.rule !== "secret-read" ? " If this session cannot ask, give the user the exact command, ready to run with the `!` prefix, and go on with the rest." : "";
		const tail = (hit.hint ? ` ${hit.hint}` : never ? " Never run by an agent here; the user runs it by hand." : "") + byHand;
		const reason = `destructive-guard (${hit.rule}): ${hit.reason}.${tail}`;
		process.stdout.write(
			JSON.stringify({
				hookSpecificOutput: {
					hookEventName: "PreToolUse",
					permissionDecision: never ? "deny" : "ask",
					permissionDecisionReason: reason,
				},
			}),
		);
	} catch (e) {
		// Fails open, but not in silence: Claude Code lets the call through on
		// exit 1 (never 2, which blocks), shows the line below in the session
		// and writes a hook_non_blocking_error row that session-audit counts.
		process.stderr.write(`destructive-guard: the hook failed and did not check this call: ${e?.message ?? e}\n`);
		process.exit(1);
	}
	process.exit(0);
});
