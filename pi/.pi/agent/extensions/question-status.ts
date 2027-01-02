/**
 * question-status
 *
 * Reports a turn that ends on a lettered menu as `blocked` (kind
 * `question`) over OSC 7501, so Rex's Activity list, tab marks and
 * notifications show which sessions wait for an answer. Pi itself reports
 * such a turn as `done`, the same as finished work.
 *
 * Pi writes the root status record and its API has no record id, so this
 * extension writes a child record (`id=question`) beside it. The two never
 * overwrite each other. The record is cleared on the next prompt, on a new
 * run, on a session switch and on shutdown; terminals also drop `blocked`
 * records when the process exits.
 *
 * Decision header: the global AGENTS.md ("Ask or proceed") asks for three
 * labelled lines above a menu (`Goal:`, `Where it stands:`, `This choice:`),
 * for a user who comes from another session. When the reply has them, the
 * Rex row starts with the goal, and a `goal: …` line stays above the editor
 * until a later reply states a new one. It is a widget, not a footer item:
 * the footer takes one-token items only (docs/agent-packages.md). No model
 * call; a reply without the lines shows what it showed before.
 *
 * The menu parser is the one behind the 2026-11-03 menu baseline;
 * tab-title imports it from here. The row text names the options and the recommended one, never
 * the reply. `PI_QUESTION_STATUS=off` turns it off.
 *
 * Spec: https://www.superlogical.com/rex/docs/build/program-status
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export type Menu = { letters: string[]; options: Record<string, string>; rec: string | null };

// Option line: "- **a)** ...", "a) ...", "(a) ...", "- (b) ...", "**(c)** ..."
const OPTION = /^\s*(?:[-*]\s+)?\**\(?([a-h])\)\**[.:]?\s+(.+)$/;

/** The lettered menu in the tail of an assistant message, or null. */
export function parseMenu(text: string): Menu | null {
	const found: Record<string, string> = {};
	for (const line of text.slice(-4000).split("\n")) {
		const m = OPTION.exec(line);
		if (m && !found[m[1]!]) found[m[1]!] = m[2]!.trim();
	}
	if (!found.a || !found.b) return null;
	const letters: string[] = [];
	for (const l of "abcdefgh") {
		if (found[l]) letters.push(l);
		else break;
	}
	const rec = letters.find((l) => /recommend/i.test(found[l]!)) ?? null;
	return { letters, options: Object.fromEntries(letters.map((l) => [l, found[l]!])), rec };
}

/** The labels AGENTS.md asks for; a test keeps the two equal. */
export const HEADER_LABELS = ["Goal", "Where it stands", "This choice"] as const;

export type Header = { goal: string; stands?: string; choice?: string };

// Header line: "- **Goal:** ...", "**Goal**: ...", "Goal: ..."
const headerLine = (label: string) => new RegExp(`^\\s*(?:[-*]\\s+)?\\**${label}\\**:\\**\\s+(.+)$`, "i");
const HEADER_LINES = HEADER_LABELS.map(headerLine);

/** The decision header in the tail of an assistant message, or null. The last line of each label wins. */
export function parseHeader(text: string): Header | null {
	const found: (string | undefined)[] = [];
	for (const line of text.slice(-6000).split("\n")) {
		HEADER_LINES.forEach((re, i) => {
			const m = re.exec(line);
			if (m) found[i] = m[1]!.trim();
		});
	}
	const [goal, stands, choice] = found;
	return goal ? { goal, stands, choice } : null;
}

const ID = "question";
const WIDGET = "goal";
const MAX_MSG = 160;
const MAX_ROW_GOAL = 90;
const MAX_WIDGET_GOAL = 110;

function b64(text: string): string {
	return Buffer.from(text, "utf8").toString("base64");
}

/** One plain line: markdown marks and control characters removed, cut to `max`. */
function plain(text: string, max = MAX_MSG): string {
	const s = text
		.replace(/[*`_#]/g, "")
		.replace(/[\x00-\x1f\x7f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Row text, e.g. "Rate limits on the public API · Choose a-c; recommends (a) Keep 100 a minute…". */
export function messageOf(menu: Menu, header?: Header | null): string {
	const range = `${menu.letters[0]}-${menu.letters.at(-1)}`;
	let ask = `Choose ${range}`;
	if (menu.rec) {
		const option = menu.options[menu.rec]!.replace(/\(?\brecommended\b\)?[:.]?/i, "");
		ask += `; recommends (${menu.rec}) ${option}`;
	}
	return plain(header ? `${plain(header.goal, MAX_ROW_GOAL)} · ${ask}` : ask);
}

/** The line above the editor. */
export function goalLine(header: Header): string {
	return `goal: ${plain(header.goal, MAX_WIDGET_GOAL)}`;
}

export function blockedReport(message: string, title?: string): string {
	const pairs = [`state=blocked`, `id=${ID}`, `app=pi`, `kind=question`];
	if (title) pairs.push(`title=${b64(plain(title))}`);
	pairs.push(`msg=${b64(message)}`);
	return `\x1b]7501;${pairs.join(":")}\x1b\\`;
}

export const CLEAR_REPORT = `\x1b]7501;state=clear:id=${ID}\x1b\\`;

function textOf(content: readonly { type: string }[]): string {
	return content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("\n");
}

/** Text of the last assistant message on the branch, if it is the leaf. */
function lastAssistantText(ctx: ExtensionContext): string | null {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i]!;
		if (e.type !== "message") continue;
		if (e.message.role !== "assistant") return null;
		return textOf(e.message.content);
	}
	return null;
}

/** The newest decision header in the last 40 assistant messages, for a resumed session. */
function latestHeader(ctx: ExtensionContext): Header | null {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1, seen = 0; i >= 0 && seen < 40; i--) {
		const e = branch[i]!;
		if (e.type !== "message" || e.message.role !== "assistant") continue;
		seen++;
		const header = parseHeader(textOf(e.message.content));
		if (header) return header;
	}
	return null;
}

export default function (pi: ExtensionAPI) {
	if (process.env.PI_QUESTION_STATUS === "off" || !process.stdout.isTTY) return;

	let shown = false;

	const write = (seq: string) => {
		try {
			process.stdout.write(seq);
		} catch {
			// Status only: a failed write must not touch the session.
		}
	};
	const clear = () => {
		if (!shown) return;
		shown = false;
		write(CLEAR_REPORT);
	};
	const showGoal = (ctx: ExtensionContext, header: Header | null) => {
		if (!ctx.hasUI) return;
		try {
			ctx.ui.setWidget(WIDGET, header ? [ctx.ui.theme.fg("dim", goalLine(header))] : undefined);
		} catch {
			// The context went stale (session replaced); the next event refreshes.
		}
	};

	pi.on("agent_settled", (event, ctx) => {
		if (!ctx.hasUI || event.aborted) return clear();
		try {
			const text = lastAssistantText(ctx);
			const header = text ? parseHeader(text) : null;
			// A reply without a header keeps the goal that is on screen.
			if (header) showGoal(ctx, header);
			const menu = text ? parseMenu(text) : null;
			if (!menu) return clear();
			write(blockedReport(messageOf(menu, header), ctx.sessionManager.getSessionName()));
			shown = true;
		} catch {
			clear();
		}
	});

	pi.on("input", () => clear());
	pi.on("agent_start", () => clear());
	pi.on("session_start", (_event, ctx) => {
		clear();
		try {
			showGoal(ctx, latestHeader(ctx));
		} catch {
			// Display only.
		}
	});
	pi.on("session_shutdown", () => clear());
}
