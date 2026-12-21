/**
 * destructive-guard
 *
 * Pi has no permission layer: every tool call runs. This extension adds the
 * deny-rule layer for the commands the "Destructive command guard" in
 * ~/.pi/agent/AGENTS.md names (deploys, publishes, migrations,
 * force-push, credential reads). Rules live in match.mjs, which the Claude
 * Code PreToolUse hook (claude-hook.mjs) also uses.
 *
 *   never    blocked; the user runs it by hand
 *   confirm  a 60 s dialog that defaults to no; blocked outright without a UI
 *            (print mode, RPC), so an unattended familiar never hangs on it
 *
 * Approval inbox (approvals.mjs): with PI_APPROVAL_INBOX=1 (`summon-familiar.sh
 * -A`) a session holds a `confirm` call instead of blocking it or asking in
 * its own window (a window familiar's dialog expires unseen),
 * writes a request the Sigil overview and the `approvals` CLI show, and runs
 * the call only after the user approves it. A session with a UI also opens
 * its own dialog, which Rex shows as a blocked permission on the tab (desktop
 * and mobile); the first answer wins. A session with no UI (print mode) opens
 * a macOS alert instead, since Rex cannot see it. It waits
 * PI_APPROVAL_WAIT_MS (default 30 min). The flag also makes plain pushes and
 * PR creates and merges ask. Without the flag nothing changes.
 *
 * Every hit appends a `guard` custom entry ({rule, tier, tool, outcome}; never
 * in model context) so session-audit can count which rules fire and how they
 * end: hint, blocked, no-ui, approved, declined, or inbox-<answer>.
 *
 * Nested calls (bash inside codemode) reach tool_call too. It is an accident
 * guard, not a sandbox. `PI_DESTRUCTIVE_GUARD=off` turns it off.
 */

import { execFileSync, spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { askVia, DEFAULT_WAIT_MS, describeCall, pushDir, request, waitFor, waitWithDialog } from "./approvals.mjs";
import { checkToolCall } from "./match.mjs";

const CONFIRM_MS = 60_000;

/** A Slack post shows its full text (Slack caps it at 5000 chars); anything else stops at 400. */
function describe(input: Record<string, unknown>): string {
	const s = describeCall(input);
	const max = typeof input.message === "string" ? 5000 : 400;
	return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** The alert runs detached through the CLI; a missing CLI only loses the alert. */
function alert(id: string) {
	try {
		const child = spawn(`${process.env.HOME}/.scripts/approvals`, ["prompt", id], { detached: true, stdio: "ignore" });
		child.on("error", () => {});
		child.unref();
	} catch {}
}

/**
 * The commit a push would publish, so the approval applies to that commit only.
 * It is read in the folder the push runs in (`cd <dir> && git push`); an
 * unknown folder gives no commit, and the approval is then not pinned.
 */
function headOf(cwd: string, input: Record<string, unknown>): string | undefined {
	const command = String(input.command ?? "");
	if (!/\bgit\b[^\n;&|]*\bpush\b/.test(command)) return undefined;
	const dir = pushDir(command, cwd);
	if (!dir) return undefined;
	try {
		return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }).trim() || undefined;
	} catch {
		return undefined;
	}
}

export default function (pi: ExtensionAPI) {
	if (process.env.PI_DESTRUCTIVE_GUARD === "off") return;
	const inbox = process.env.PI_APPROVAL_INBOX === "1";
	const waitMs = Number(process.env.PI_APPROVAL_WAIT_MS) || DEFAULT_WAIT_MS;

	pi.on("tool_call", async (event, ctx) => {
		const input = (event.input ?? {}) as Record<string, unknown>;
		const hit = checkToolCall(event.toolName, input, { inbox, cwd: ctx.cwd });
		if (!hit) return undefined;
		const log = (outcome: string) => pi.appendEntry("guard", { rule: hit.rule, tier: hit.tier, tool: event.toolName, outcome });

		// House rules name the right way; the agent can take it without the user.
		if (hit.hint) {
			log("hint");
			return { block: true, reason: `destructive-guard (${hit.rule}): ${hit.reason}. ${hit.hint}` };
		}

		const tell = (outcome: string, why: string) => {
			log(outcome);
			return { block: true, reason: `destructive-guard (${hit.rule}): ${hit.reason}. ${why} Do not retry it another way; ask the user.` };
		};

		if (hit.tier === "never") return tell("blocked", "This command is never run by an agent here; the user runs it by hand.");

		const via = askVia({ hasUI: ctx.hasUI, inbox });
		if (via === "block") return tell("no-ui", "It needs the user's yes, and this session has no UI to ask.");
		if (via === "inbox") {
			const head = headOf(ctx.cwd, input);
			const req = request({
				tool: event.toolName,
				input,
				rule: hit.rule,
				reason: hit.reason,
				address: process.env.PI_SESSION_ADDRESS,
				cwd: ctx.cwd,
				head,
				waitMs,
			});
			let answer: string;
			if (ctx.hasUI) {
				const body = `${hit.reason}\n\n  ${describe(input)}\n\nRun it? Also answerable in Sigil or with \`approvals approve ${req.id}\`.`;
				answer = await waitWithDialog(
					req,
					({ timeout, signal }) => ctx.ui.confirm(`destructive-guard: ${hit.rule}`, body, { timeout, signal, blockedKind: "permission" }),
					{ signal: ctx.signal },
				);
			} else {
				alert(req.id);
				answer = await waitFor(req.id, req.hash, { signal: ctx.signal });
			}
			if (answer === "approved") {
				if (head && headOf(ctx.cwd, input) !== head) return tell("inbox-stale", `Approval request ${req.id} was for commit ${head.slice(0, 12)}, and HEAD moved since.`);
				log("inbox-approved");
				return undefined;
			}
			return tell(`inbox-${answer}`, `Approval request ${req.id} was ${answer}.`);
		}

		const ok = await ctx.ui.confirm(
			`destructive-guard: ${hit.rule}`,
			`${hit.reason}\n\n  ${describe(input)}\n\nRun it? (no in ${CONFIRM_MS / 1000}s)`,
			{ timeout: CONFIRM_MS },
		);
		if (!ok) return tell("declined", "The user declined or did not answer.");
		log("approved");
		return undefined;
	});
}
