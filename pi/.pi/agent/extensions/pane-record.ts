/**
 * pane-record
 *
 * Records which Rex pane each pi session runs in, one file per session id in
 * ~/.local/state/pi-halted/panes/. Rex keeps block ids across a restart, so
 * `remind-at.sh --open --same-pane` (used by pi-halted.sh after a reboot) can
 * resume a session in the pane it had. Rex has its own resume record, but a
 * macOS reboot ends pi before Rex saves, and the record goes with it
 * (2026-12-25: 25 panes came back as empty shells).
 *
 * Line 1 is the block, line 2 the Rex session it was in. When the pane closed
 * with pi, a reminder still opens its tab in that Rex session.
 *
 * The record stays when pi exits: a reader must check that the pane is idle.
 * Print-mode runs inherit REX_BLOCK from their caller, so they write nothing.
 */

import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const block = process.env.REX_BLOCK;
		if (!ctx.hasUI || !block?.startsWith("block:")) return;
		try {
			const dir = join(homedir(), ".local/state/pi-halted/panes");
			mkdirSync(dir, { recursive: true });
			const file = join(dir, ctx.sessionManager.getSessionId());
			writeFileSync(file, `${block}\n`);
			const bin = process.env.REX_BIN_DIR;
			if (!bin) return;
			execFile(join(bin, "rex"), ["--autostart=false", "block", "inspect", block, "--json"], { timeout: 10_000 }, (err, out) => {
				if (err) return;
				try {
					const session = JSON.parse(out).session_id;
					if (typeof session === "string" && session.startsWith("session:")) writeFileSync(file, `${block}\n${session}\n`);
				} catch {
					// The block alone is still a usable record.
				}
			});
		} catch {
			// Without a record the session resumes in the repo's standing Rex session.
		}
	});
}
