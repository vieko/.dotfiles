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
 * cannot stop every session. `PI_DESTRUCTIVE_GUARD=off` turns it off.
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
	} catch {
		// fail open
	}
	process.exit(0);
});
