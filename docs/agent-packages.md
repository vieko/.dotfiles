# Agent-related packages: reference

Detail for the `pi/`, `agents/`, `claude/`, `fx/`, and `opencode/` packages. The
operative rules live in `AGENTS.md`; read this file when you change one of
these packages, bootstrap a machine, or need to know why something is laid
out the way it is. Moved out of `AGENTS.md` on 2026-10-11 so the per-session
prompt only carries the rules.

## `pi/`

Pi coding agent config. `~/.pi/agent/` is a real directory with
per-file stow symlinks into `pi/.pi/agent/`, so tracked files *are* the repo
working tree while untracked machine state (`sessions/`, `auth.json`,
`models-store.json`, …) coexists alongside them. Tracks: `AGENTS.md`, `settings.base.json`, `hosts/*.json`, `setup-pi.sh`,
`models.json`, `keybindings.json`, `prompts/`, `themes/`. **Does NOT track**
`auth.json`, `git/`, `sessions/`, `models-store.json`, `skills/`, or the generated
`settings.json` (auto-generated / machine-local).

`models.json` registers custom models (or models newer than Pi's built-in registry)
for the configured providers. It merges into the built-in providers — most useful
for adding bleeding-edge gateway models that Pi's bundled registry doesn't know
about yet. It is shared across all hosts: `modelOverrides` are inert unless a
model is actually used, so host-restricted models (e.g. Kimi K3, Grok 4.7) can
carry routing/cost overrides everywhere without affecting hosts that lack access.

**Per-host `settings.json` (generated, not tracked).** Pi has only two settings
layers (global + per-project) with no env interpolation or includes, so
per-machine differences can't live inside the tracked file. `enabledModels` (the
`/model` picker + Ctrl+P cycle set) must differ per host because each machine's
Vercel AI Gateway key has different model access — Chaos (unrestricted) enables
Kimi K3 + Grok 4.7; Phyrexia (Vercel Team key) does not. `setup-pi.sh` switches
on `hostname` (mirroring `hypr/scripts/host.sh`), merges `settings.base.json`
with `hosts/enabledModels.<host>.json` via `jq`, and writes
`~/.pi/agent/settings.json` directly (the live file is a real file, not a
stow symlink -- Pi's atomic writes replace symlinks). It preserves the
Pi-managed `lastChangelogVersion` and `extensionChangelogVersions` keys
(`extensionChangelogVersions`, pi 1.5.0+, gates package changelogs after
an update) and warns if live package pins drifted
from the base (base wins; sync base first if live is newer after `pi update`). An
unknown host falls back to `hosts/enabledModels.default.json` (the restricted
set). Add a host by dropping in a new `hosts/enabledModels.<host>.json` fragment.
An optional `hosts/packages.<host>.json` lists local dev checkouts loaded as pi
packages (e.g. `"../../dev/sigil"`, relative to `~/.pi/agent`, so it only
resolves where the clone exists). A path replaces the shared pin with the same
package name in place (`../../dev/pi-redact` replaces `npm:@vieko/pi-redact@…`);
paths without a pin are appended. PHYREXIA lists all five packages (pi-prose, pi-post, pi-counsel, pi-redact, sigil), so it runs the `~/dev`
working copies and needs no install after a release; other hosts keep the
pins. Without the file, a dev path added to the live file is dropped on the
next `setup-pi.sh` run.

**pi-prose** (`~/dev/pi-prose`, published as `pi-prose` on npm, pinned via
the `packages` array) follows the same pattern as the other packages: pinned
hosts run the release, PHYREXIA runs the checkout. Footgun: the package and a
local copy cannot load simultaneously -- both register the `--style` flag, and
flag collisions fail the extension load. The in-place replacement above keeps
them apart; never add a second entry for the same package. On a pinned host,
test in-flight changes with `pi -ne -e ~/dev/pi-prose/extensions/pi-prose.ts`
(isolated, no hot reload). The always-on contract has no copy here:
`pi/.pi/agent/prose/config.json` sets `"contract": "matter-of-fact"`, so it
is the built-in style's text. Edit the rules in pi-prose. This key needs
pi-prose v0.4.0 or later; older releases ignore it and run with no contract.

**pi-redact** (`~/dev/pi-redact`, npm `@vieko/pi-redact`, pinned via
`packages`) keeps secrets out of session transcripts: placeholders in, real
values back only for local tools. It logs each first sighting as a
`pi-redact` custom entry (counts and channel, no value).
`scripts/scrub-sessions.ts` in that repo rewrites vendor-shaped keys out of
old sessions. Same dev footgun as pi-prose: the pinned package and a local
path both register `/redact`, so load only one. Pinned hosts keep
`min-release-age=2` in `~/.npmrc`, so a fresh npm pin does not install for
two days; run `npm_config_min_release_age=0 npm install
@vieko/pi-redact@<version>` in `~/.pi/agent/npm` for your own release. `pi
update` does not move an npm package that already satisfies the caret range.

**Footer status convention.** Every extension that calls
`ctx.ui.setStatus` uses one shape so the footer line reads as one list.
Pi sorts items by status key and joins them with one space, so each item
is one token with no spaces inside:

- `name:value`, with a six-letter lowercase name (`styles`, `redact`,
  `remind`, `boards`, `follow`) so the line reads evenly; pick words that
  read without knowing the extension.
- `dim` at rest. `warning` only when the user must act, with `!` after the
  value (`remind:1!`, `boards:status!`, `follow:#3146!`);
  put the detail in a one-time notify, not the footer. Use semantic theme
  colors only; literal names throw on themes that lack them.
- Clear the status (`undefined`) when there is nothing to say.
- Keep cost and other telemetry out of the footer. Record it in a custom
  entry (`pi.appendEntry`) and report it in `session-audit` (counsel,
  `sigil-map-run`).

| Item | Source | Value |
|---|---|---|
| `styles:` | pi-prose | active output style |
| `redact:` | pi-redact | distinct values kept out of the transcript |
| `remind:` | `extensions/reminders.ts` (also the agent's `remind` tool) | pending reminders; `N!` when one fired and is open |
| `boards:` | sigil (`integrations/pi/boards.ts`) | `<sketch board>+status`, each part a link to its canvas; `!` when an observer run failed; `/sigil` lists the URLs |
| `follow:` | `extensions/waits.ts` | detached host `pr-wait.sh` or gtm `pr-wait`/`deploy-wait --notify` runs (`#N`, `deploy#N`, `deploy@main`, or a count); `!` when one exited without a delivered message (`/waits` shows its log) |

Example: `styles:ste redact:1 remind:2 boards:gtm+status follow:#3146`.
`turn-clock.ts` prints its "done 15:30 · 13s" line in the chat, not the
footer. `question-status.ts` shows `goal: …` in a one-line widget above the
editor, because a sentence is not a footer item: the goal comes from the
`Goal:` line that the global `AGENTS.md` asks for above a lettered list.

Run `pi/.pi/agent/setup-pi.sh` once after stowing on a fresh machine, and again
whenever `settings.base.json` or a host fragment changes. Because the generated
`settings.json` is gitignored, the old `lastChangelogVersion` churn is gone —
Pi writes into a file git no longer tracks.

Claude Code follows the same pattern: run `claude/.claude/setup-claude.sh`
once after `stow claude` on a fresh machine, and again whenever
`claude/.claude/settings.base.json` or `claude/.claude/hosts/settings.<host>.json`
changes. It generates the gitignored `claude/.claude/settings.json` that
`~/.claude/settings.json` links to. Unlike Pi, Claude Code and other tools
write into that file at runtime (/model, /effort, "always allow",
`rex skill setup`). The script saves the plain base + fragment result to
`~/.claude/settings.generated.json`; the next run diffs the live file against
it, keeps those edits on top of the new output, and lists them so you can
promote them. Arrays merge as sets. When a tracked file changed the same key,
the tracked value wins. `--reset` drops all runtime edits, `--check` writes
nothing, and the previous file is kept at `~/.claude/settings.prev.json`.

## Host PR waiter

`scripts/.scripts/pr-wait.sh` stows to `~/.scripts/pr-wait.sh`. It works in any
GitHub checkout, or with a PR URL or `--repo owner/name` from another directory:

```bash
~/.scripts/pr-wait.sh 42 --detach --notify
~/.scripts/pr-wait.sh https://github.com/owner/repo/pull/42 --for checks,review
```

The default waits for checks only. `review` uses GitHub's review decision,
not gtm's review-bot pool. In a repo with no required reviews the decision
stays empty, so `--for review` times out there; use the default `checks`. Without required checks, every failing check gates.
Base changes that touch PR files appear in the log and final notification.
The waiter compares both names of renamed files and retries failed base reads.
It sends no extra notification for an overlap event and saves no restart state.
An OS lock prevents duplicate waits for the same PR and notification target.
The second command exits 4 and prints the existing waiter's PID. Different
targets wait independently. Conditions do not change the lock key. Pi target
names resolve to addresses before locking. Without notifications, duplicate
commands share one target. A Python supervisor holds the lock while the shell
waiter runs; hooks do not inherit its lock descriptor. Lock files stay in
`~/.local/state/pr-wait/locks/` (one empty file per PR and target, never
unlinked while a waiter may hold it); deleting the directory when no waiter
runs is safe.
The copied library keeps the existing wait-record contract, so `follow:` and
`/waits` show detached notifications without an extension change. Gtm keeps
its own scripts and policy; neither checkout depends on the other.

Run the hermetic contracts with
`python3 scripts/.scripts/lib/pr-wait/pr-wait.test.py`. Use `--help` for the
conditions, timeouts, notification transports, hooks, and exit codes.

## `agents/`

cross-agent shared skills. Stows to `~/.agents/`. Single source
of truth for skills that any agent (Pi, Claude, Codex) should see.

One skill is a symlink to a dev repo:
- `~/.agents/skills/anvil` → `~/dev/anvil/packages/cli/skills/anvil`

It points into a machine-local `~/dev` clones, so their absolute target differs
per OS (`/Users/...` on macOS, `/home/...` on Linux) — a single committed symlink
can't be right for both. It is **gitignored and regenerated per machine**: on a
fresh machine, clone `~/dev/anvil`, then run
`agents/.agents/setup-skill-symlinks.sh` after stowing `agents/`. Other skills are
self-contained directories.

`~/.agents/skills/rex` is a third kind: a 13-line stub that `rex skill setup`
writes on a Mac with Rex (it runs `rex __internal skill`, so the guide follows
the installed Rex). It is gitignored too; run `rex skill setup` once per
machine. The same command adds a `SessionStart` hook to the generated
`claude/.claude/settings.json`; the hook is also in `settings.base.json`, so
every host gets it, and it ends in `|| true`, so it does nothing where `rex`
is missing. `rex skill status` shows what is
installed, `rex skill remove` undoes it.

(Lineage notes for retired names — forge, bonfire — live in
`docs/agent-maintenance.md`.)

## Bonfire (retired 2026-11-26)

The Pi package, the Claude Code `Stop` hook and the skill symlink are
removed. Old `.bonfire/` folders stay on disk as frozen local data. Why:
`docs/agent-maintenance.md`, "History & lineage".

## Skill layout convention

- **Tracked skills** live as real directories under `agents/.agents/skills/<name>/`
  in this repo. They ship via stow with the rest of the dotfiles. Use this for
  stable, machine-agnostic skills that don't change often.
- **Symlinked skills** live at `~/dev/<name>/skills/<name>/` and are symlinked
  in from `agents/.agents/skills/<name>`. Use this for skills under active
  development that benefit from their own git history, releases, and PRs. These
  symlinks are gitignored and regenerated per machine via
  `agents/.agents/setup-skill-symlinks.sh` (absolute `~/dev` targets differ by OS).

Both resolve to the same path at runtime (`~/.agents/skills/<name>`). The
choice is purely about where the source of truth lives. Migrate a skill
between modes by replacing the dotfiles entry with the opposite kind
(symlink → directory or vice versa) and re-stowing `agents/`.

## Writing skill descriptions

The model reads only the `description` when it picks a skill, so the
description decides whether the skill loads. A 90-day pass over pi sessions
(2026-10) found skills that missed the phrases actually used, and one that
loaded for the wrong request. Rules:

- Lead with when, in the user's own words ("use sigil", "freshen up",
  "it's friday, let's run it"), not with what the skill is.
- Add one clause on what it produces.
- Add a "Not for" line when a neighbouring skill or a known misfire exists
  (`web-design-guidelines`: not for HTML artifacts or diagrams).
- Stay under about 500 characters.
- Name skills with an active verb where one fits (`revisit-pr`, not
  `modernize`, which also matches code upgrades).

Skills installed from upstream (`web-design-guidelines`, `agent-browser`)
lose local description edits on reinstall; reapply them. `agent-browser`
also has a "Local additions" section and no upstream `hidden: true` (pi
ignores the key); keep both when syncing. Skills in their own repos
(`sigil`, `anvil`) take description changes through a PR there.

## Spinner verb dictionary (shared across agents)

The occult/metallurgical agent-spinner verbs are centralized in one
canonical file: `agents/.agents/verbs.json` (structured by section).
Two consumers read it:

- **Pi** — `pi/.pi/agent/extensions/spinner-verbs.ts` reads
  `~/.agents/verbs.json` at runtime. Always current; nothing to regenerate.
- **Claude Code** — `claude/.claude/settings.base.json` `spinnerVerbs.verbs`
  (flat array, lives in dotfiles, synced; rerun
  `claude/.claude/setup-claude.sh` to regenerate `settings.json`).

Claude's synced copy is regenerated from the canonical JSON by
`agents/.agents/scripts/sync-verbs.mjs`. Both the canonical file and the synced
copy now live in this repo, but there is intentionally **no** commit hook
enforcing sync — it's a manual discipline:

```bash
# 1. edit the canonical dictionary
$EDITOR agents/.agents/verbs.json

# 2. regenerate the synced copy
node agents/.agents/scripts/sync-verbs.mjs

# 3. (optional) confirm no drift remains
node agents/.agents/scripts/sync-verbs.mjs --check   # exit 1 on drift

# 4. regenerate settings.json, then commit verbs.json + claude/settings.base.json together
claude/.claude/setup-claude.sh
```

## `claude/`

Claude Code config. Stows to `~/.claude/`. Tracks `settings.base.json`,
`hosts/settings.<host>.json`, `setup-claude.sh`, `agents/` (subagent
definitions), `statusline.sh` and `guard-selftest.sh` -- the same "config
not state" philosophy as `pi/`. The generated `settings.json` is gitignored;
see the end of the `pi/` section for how `setup-claude.sh` builds it.
It has no output styles: the copies of pi-prose's styles were never stowed
or selected, so they were removed rather than kept in sync.

### Guard self-test

The destructive guard's `PreToolUse` hook fails open, so a broken hook stops
no session. It loads from the main checkout on every call, so one bad edit
there turns it off for every session on the host. A dead hook has to be seen.
What Claude Code does with each failure (checked on 2.1.358; the hooks
reference does not cover the transcript rows):

| Failure | The call | In the session | In the transcript |
| --- | --- | --- | --- |
| The hook exits non-zero (file missing, no `node`, syntax error, crash) | goes ahead | `PreToolUse:Bash hook failed` and the stderr, on each call | `hook_non_blocking_error` |
| The hook passes its `timeout` | goes ahead | nothing | `hook_cancelled` with `timedOut` |
| The hook is not in `settings.json` | goes ahead | nothing | nothing |

So the hook command does not end in `|| true`: a failure exits 1 (never 2,
which blocks the call). The last two rows show nothing, and
`guard-selftest.sh` covers them. It reads the hook command and its timeout
from `~/.claude/settings.json`, pipes in a `vercel --prod` call, expects
`ask` inside the limit, and writes `ok` or `fail` with the time and the
reason to `~/.local/state/destructive-guard/claude-hook`. It runs:

- at `SessionStart` (`--hook`): a fail prints a warning to the user and
  tells the agent that nothing is gated;
- from `statusline.sh`, always in the background (Claude Code cancels a
  status line that is still running at the next update): when the result is
  older than two minutes, or 30 seconds after a fail. No hook event fires on
  a timer, and the status line runs on each assistant message.

`statusline.sh` shows, in front of the label:

- `guard:OFF!` when the last result is a fail, when there is no self-test
  to run, when the state folder cannot be written, or when there is no
  result from the last 15 minutes and a started self-test wrote none in 20
  seconds. Once a run is lost it stays `OFF!` until a result lands;
- `guard:?` when there is no result from the last 15 minutes and the first
  self-test is still running. The run that starts it waits 2 to 3 seconds,
  so a working hook shows nothing; a host with slow program starts
  (PHYREXIA) can show `?` on the first line of a session;
- `guard:off` in a session with `PI_DESTRUCTIVE_GUARD=off`.

A result with a time in the future (the clock went back) counts as no
result. Run `~/.claude/guard-selftest.sh` by hand for the reason. It waits
15 seconds at most whatever the hook's limit.

Not covered: the self-test reads `~/.claude/settings.json` only, so a hook
switched off in another settings layer (a project's
`.claude/settings*.json`, managed settings, `--settings`) is not seen. And
`disableAllHooks` turns off the `SessionStart` hook and the status line
with the rest, so the only sign is that the `SUMMONING DEMONS` label is
gone; a run by hand names it. session-audit counts the two
transcript rows next to the guard hits. Tests:
`scripts/.scripts/tests/claude-guard.test.mjs`.

## `opencode/`

OpenCode V2 config. Stows to `~/.config/opencode/`. Tracks
`opencode.jsonc` (server config: model, agents, permissions, policies) and
`cli.json` (TUI theme/keybinds; V2 collapsed the old layered `tui.json` into
this one global file). Models route through Vercel AI Gateway via the catalog
provider `vercel`, which activates from `AI_GATEWAY_API_KEY` in the background
server's environment -- no key is stored in OpenCode. Because every client
attaches to one shared server, that server must have been started from a login
shell where the key is hydrated; if `opencode auth list` does not show
`Vercel AI Gateway ... environment`, run `opencode service restart` from such a
shell. An `experimental.policies` block denies every provider except `vercel` so
stray stored accounts (e.g. the legacy Anthropic key in the SQLite db) stay out
of `/models`. `AGENTS.md` is a relative symlink to `pi/.pi/agent/AGENTS.md`
(one global instruction set for both agents; relative, so it is committed and
works on both OSes). Not tracked: `service.json`, `package.json`/`node_modules`
(plugin deps), and `skills/` (machine-local; `~/.agents/skills` is
auto-discovered anyway). Skills, `AGENTS.md`, and `.opencode/` project dirs
follow the same conventions as Pi; OpenCode reads `~/.agents/skills` and
`~/.claude/skills` natively.

Status (2026-12-15): the trial ended with no standing role (no use after
2026-09-26); this package stays as maintained config, and fx (below) took the
trial slot. The rest of this section is the trial record.

Status (2026-09-26): OpenCode is a **bounded trial**, not a Summoner runtime.
Use it for fresh-start, single-sitting work (cross-family second reads,
one-shot reviews, `opencode run` in scripts, harness A/Bs against Pi); Pi
remains the Summoner and constructs stay Pi/Anvil. Known gaps, investigated
and deliberately not built yet: no pi-post bridge (the server has per-session inboxes with
steer/queue delivery, but no addresses, registry, offline queue, or path to
Pi/anvil senders, so `summon-golem.sh` refuses to dispatch from an OpenCode
pane without `-R`), and no pi-prose (agent `system` replaces the base prompt
rather than appending, so the native half-measure is not worth configuring).
Both are buildable on the V2 plugin API (`@opencode/plugin`: `context` /
`compaction` hooks, `session.prompt` steer, `command.transform`). Build
trigger: OpenCode earns a standing weekly role. Build the pi-post
bridge if so; skip pi-prose. If the trial shows nothing Pi
lacks, keep this package as maintained config and stop.

## `fx/`

[fx](https://github.com/vercel-labs/fx) is Vercel Labs' native coding agent
(Zig, one binary in `~/.local/bin`, `fx upgrade` to update). Stow it with
`stow fx`, then run `~/.fx/setup-fx.sh` once per machine. Assessment that
led to the trial: `~/scratch/fx-harness-assessment.md` (ephemeral).

Tracked in `fx/.fx/`:

- `AGENTS.md`: a relative link to `pi/.pi/agent/AGENTS.md`, as for
  OpenCode. fx allows a link here only for `~/.fx/AGENTS.md`.
- `hooks.json`: a `PreToolUse` hook that runs the destructive guard's
  `claude-hook.mjs`. fx hooks use Claude Code's JSON, but fx's tool names
  (`shell`, `edit_file`, `write_file`, `read_file`, `grep_files`) map to
  the Pi names in `match.mjs`. Hooks are experimental and off by default,
  and fx runs a personal hook file only after `fx hook trust`; a change to
  the file stops its hooks until the next trust, so run `~/.fx/setup-fx.sh`
  on each host after one. A guard that fails does not stop the call; fx shows
  `destructive-guard is OFF` on it. `fx hook log` shows decisions. Without the hook, fx's `auto` mode lets force-pushes, deploys
  and migrations run: its model reviewer looks only for prompt injection
  and harm to the machine.
- `setup-fx.sh`: turns on `experimental.hooks`, trusts the hook file (from
  a temp folder, because `fx hook trust` also trusts the current folder and
  refuses `~/.fx`), and adds the `linear`, `superlogical` and (where
  `~/dev/sigil` exists) `sigil` MCP servers. Sign in once with
  `fx mcp login linear` and `fx mcp login superlogical`.

Not tracked: `settings.json` and `mcp.json` (fx writes both at runtime;
Pi's `mcp.json` keys differ), `sessions/`, `hooks-trust.json`, login
files. Do not put links in `~/.fx/skills/`: fx ignores them by design. fx
reads `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` itself.

Known gaps: fx ignores `disable-model-invocation`, so manual-only skills
appear in its skill menu; the menu shows only the first sentence of a
description (up to 100 bytes); `terminal-browser` has a Claude and a Codex
copy with different descriptions, so `$terminal-browser` loads neither.
There is no pi-post, remind, counsel, redact or prose contract, and
session-audit does not read `~/.fx/sessions`.

Status (2026-12-15): **bounded trial**, not a Summoner runtime, with the
same role OpenCode had: fresh-start single-sitting work, `fx ask --json`
in scripts, cross-family second reads, and dogfooding a Vercel harness.
Exit: if by 2027-01-31 fx has no standing weekly use, keep the package as
maintained config and stop. If it earns one, the first builds are a
UserPromptSubmit hook for the prose contract and sigil board context, and
fx sessions in session-audit.
