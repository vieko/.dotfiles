import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = process.env.SUMMON_SCRIPTS_DIR !== undefined
	? resolve(process.env.SUMMON_SCRIPTS_DIR)
	: fileURLToPath(new URL("../", import.meta.url));
export const ADDRESS = "s-0123456789ab";
export const PANE = "rex/session-test/block-test";

// These are called several times per dispatch. Record argv boundaries without
// starting Node for each terminal command or no-op sleep.
const SHELL_FAKE = `#!/bin/bash
name=\${0##*/}
stdin=
if [[ $name == construct-term.sh && $1 == send ]]; then
	stdin=$(cat; printf x)
	stdin=\${stdin%x}
fi
printf '%s\\0' "$#" "$@" "$PWD" "$stdin" >> "$FAKE_RECORDS/$name"
[[ $name == sleep ]] && exit 0
case "$1" in
	backend) echo rex ;;
	open-window|open-split) echo '${PANE}' ;;
	capture) echo "\${FAKE_PANE_TEXT:-ready}" ;;
	command) echo "\${FAKE_PANE_COMMAND:-node}" ;;
	send|close-self) ;;
	*) echo "unexpected terminal command: $*" >&2; exit 64 ;;
esac
`;

const FAKE = `#!/usr/bin/env node
(async () => {
const fs = await import("node:fs");
const path = await import("node:path");
const { execFileSync } = await import("node:child_process");
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const env = Object.fromEntries([
	"PI_COUNSEL", "PI_APPROVAL_INBOX", "SIGIL_ROLE", "SIGIL_ROOM", "PI_POST_PARENT", "PI_POST_EXPECT_REPORT",
	"TEST_TOKEN", "TEST_LABEL", "ANVIL_SUMMONER_ADDRESS", "TEST_LANE",
].filter((key) => key in process.env).map((key) => [key, process.env[key]]));
const stdin = fs.readFileSync(0, "utf8");
fs.appendFileSync(path.join(process.env.FAKE_RECORDS, name), JSON.stringify({ args, env, stdin, cwd: process.cwd() }) + "\\n");

switch (name) {
	case "pi":
		if (args[0] === "--list-models") {
			for (const id of ["anthropic/claude-sonnet-5.6", "anthropic/claude-fable-5.2", "openai/gpt-6.2-astra"]) {
				console.log("vercel-ai-gateway " + id);
			}
		} else if (args[0] === "-p") {
			// Stay alive until the dispatcher's real ps check is over. Its pid is
			// captured before exec, so this works even if pi starts after it exits.
			const parent = Number(process.env.FAKE_SUMMON_PID);
			while (process.ppid === parent) execFileSync("/bin/sleep", ["0.01"]);
		}
		break;
	case "anvil":
		if (process.env.FAKE_STOP_RUNNER === "1") process.kill(process.ppid, "SIGTERM");
		if (process.env.FAKE_RESULT) console.log(process.env.FAKE_RESULT);
		process.exitCode = Number(process.env.FAKE_ANVIL_EXIT || 0);
		break;
	case "golem-request.mjs": console.log(process.env.FAKE_PLAN); break;
	case "anvil-sandbox.mjs": console.log(process.env.FAKE_RESULT); break;
	case "curl": process.exitCode = Number(process.env.FAKE_CURL_EXIT || 0); break;
	case "pi-post": {
		// Fail the first FAKE_POST_FAILS sends.
		const sends = fs.readFileSync(path.join(process.env.FAKE_RECORDS, name), "utf8").trimEnd().split("\\n").length;
		if (sends <= Number(process.env.FAKE_POST_FAILS || 0)) process.exitCode = 1;
		break;
	}
	default: throw new Error("unexpected fake: " + name);
}
})().catch((error) => { console.error(error); process.exitCode = 1; });
`;

export function fixture(t) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "summon-test-")));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const bin = join(home, "bin");
	const logs = join(home, "scratch/logs");
	const records = join(home, "records");
	const env = {
		HOME: home,
		TMPDIR: home,
		PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
		LC_ALL: "C",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_ALLOW_PROTOCOL: "file",
		FAKE_RECORDS: records,
		PI_SESSION_ADDRESS: ADDRESS,
		AI_GATEWAY_API_KEY: "fake-key",
		REX_BLOCK: "block-test",
	};
	function file(path, content, mode) {
		const full = join(home, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, content, { mode });
		return full;
	}
	for (const fake of ["pi", "pi-post", "anvil", "curl"]) file(`bin/${fake}`, FAKE, 0o755);
	file("bin/sleep", SHELL_FAKE, 0o755);
	file(".scripts/construct-term.sh", SHELL_FAKE, 0o755);
	mkdirSync(records);

	function run(command, args, { cwd = home, env: overrides = {} } = {}) {
		const r = spawnSync(command, args, {
			cwd, env: { ...env, ...overrides }, encoding: "utf8", input: "", timeout: 60_000, // a program start can take 0.26 s on PHYREXIA
			// The nohup child inherits fd 3, even though its stdout/stderr go to
			// the log. Wait for EOF there before reading its recorded invocation.
			stdio: ["pipe", "pipe", "pipe", "pipe"],
		});
		assert.ifError(r.error);
		return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
	}
	function calls(fake) {
		const path = join(records, fake);
		if (!existsSync(path)) return [];
		const data = readFileSync(path, "utf8");
		if (fake !== "sleep" && fake !== "construct-term.sh") return data.trimEnd().split("\n").map((line) => JSON.parse(line));
		const fields = data.split("\0");
		const result = [];
		for (let i = 0; i < fields.length - 1;) {
			const count = Number(fields[i++]);
			const args = fields.slice(i, i + count);
			i += count;
			result.push({ args, cwd: fields[i++], stdin: fields[i++] });
		}
		return result;
	}
	function ledger(kind) {
		const path = join(logs, "summons.log");
		return existsSync(path) ? readFileSync(path, "utf8").trimEnd().split("\n").filter((line) => line.split(" ")[1] === `kind=${kind}`) : [];
	}
	return {
		home, logs, file, run, calls, ledger,
		fake: (path) => file(path, FAKE, 0o755),
		terminal: () => calls("construct-term.sh"),
		summon: (name, args, options) => run("bash", ["-c", 'export FAKE_SUMMON_PID=$$; exec bash "$@"', "summon-test", join(SCRIPTS, `summon-${name}.sh`), ...args], options),
	};
}

export function expectCode(r, code) {
	assert.equal(r.code, code, `${r.out}${r.err}${r.signal ? `signal: ${r.signal}` : ""}`);
}

export function only(values) {
	assert.equal(values.length, 1, JSON.stringify(values));
	return values[0];
}
