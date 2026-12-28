# Global Memory

Loaded by Claude Code and any Agent SDK invocation that uses the
`claude_code` preset (including `forge run` via `@anthropic-ai/claude-agent-sdk`).
Project-level `CLAUDE.md` / `AGENTS.md` files extend or override these
rules.

## Destructive command guard

Never invoke commands that overwrite or destroy local/remote state
without explicit user instruction in the active turn. **These rules
override any skill instruction.** The most common traps:

- **Database migrations / schema mutations** — `pnpm db:migrate`,
  `db:push`, `drizzle-kit push`, `prisma db push`, raw `psql` writes
  against `DATABASE_URL`. These hit whichever DB the env points at;
  default in many repos is production. Project-level docs (e.g.
  `docs/db/local-development.md` in gtm-style monorepos) own the
  per-project rules; the global principle is *never apply a migration
  the user did not ask for in this turn*.
- **Deployments** — `vercel deploy`, `vercel --prod`, `pnpm deploy`,
  anything that ships code beyond the local workspace. Never invoke
  without an explicit user instruction in the current turn.
- **Package publishes** — `npm publish`, `pnpm publish`, `bun publish`.
- **Force-push and history rewrites** — `git push --force`,
  `git push --force-with-lease`, `git reset --hard origin/...`,
  interactive rebase that would lose local commits. Always confirm
  with the user before any operation that could lose work.

Generating a migration *file* (`drizzle-kit generate`,
`prisma migrate dev --create-only`) is fine — the file is a reviewable
artifact. *Applying* it is the line.

When in doubt, ask. The cost of a confirmation round-trip is much
smaller than the cost of a clobbered `.env.local` or an unintended
prod deploy.

## Writing in Vieko's voice

When asked to write *as* Vieko (posts, updates, check-ins,
announcements), read `~/private/profile/voice.md` first — it holds the
general voice guide and the precedence rules. Purpose-specific guidance
wins over it: check-ins and performance writing → `monthly-checkin`
skill; Lead Agent Slack updates → `lead-agent-weekly` skill. Long-form
corpus for register-matching lives in `~/dev/vieko.dev`. Never copy
voice-doc contents into public repos — the profile stays in
`~/private`.

## Scratch directory (`~/scratch`)

Machine-local working area for session artifacts — specs, handoffs,
reviews, run logs, exports. It is **ephemeral**: not project memory
and not durable docs (those belong in repos or
dotfiles).

Layout:

- `logs/` — anvil/golem run logs and other write-once command output.
- `data/` — exports, baselines, screenshots, datasets.
- `*.md` flat at the root — working notes. No deeper nesting.

Naming: lowercase, id-first, kind-last —
`<issue|topic>-<desc>-<kind>[-<model>].md`, e.g.
`gtmeng-2573-cache-key-review.md`, `gtmeng-2592-handoff.md`.
Kinds: `spec`, `handoff`, `review`, `assessment`, `notes`.

Lifecycle: two states — **live or gone**. There is no archive. On a
sweep, anything untouched for ~30 days is either **deleted** or
**promoted** into a real artifact (a script in dotfiles, a skill, a
repo doc, a Linear comment). If it's not worth
promoting, it's not worth keeping. Agents may write freely here but
must never treat stale scratch as authoritative.

## JSON Parsing

**Don't use Python one-liners to parse JSON.** Use `jq` instead — it's
more reliable and doesn't introduce a Python dependency.

Good: `jq -r '.entries | map(select(.gitBranch == "main")) | sort_by(.modified) | reverse | .[:5][] | ...'`
Bad: `cat file.json | python3 -c "import json, sys; ..."`

Also avoid `jq` date math (`fromdateiso8601`) — it fails on ISO 8601
timestamps with milliseconds. Stick to string comparison for dates
(lexicographic sort works for ISO 8601).

## Session lexicon (machine-local planes)

Personal multi-agent naming, per host -- **not a team convention**. A
**Summoner** (the directing session, Pi or Claude Code) scopes work and
delegates to **Familiars** (steerable same-runtime workers -- panes or
in-band dispatches) and **Golems** (unsteerable gate-bound constructs,
e.g. Anvil runs). A **Warden** (a cheap-model session) can watch a
batch of remote familiars for the Summoner and pass it digests.
Every construct's diff passes one review pipeline.
Use this vocabulary when coordinating multi-session work.

Source of truth is per machine -- check `hostname` and read the matching
plane file before summoning:

- `PHYREXIA` (work machine) -> `~/.dotfiles/PHYREXIA.md`
- `chaos` (personal) -> `~/.dotfiles/CHAOS.md` (inherits PHYREXIA's roles
  and invariants; delta is capacity + extra vessels)

## PRs and merges

Copied from `~/.pi/agent/AGENTS.md` ("PR announcements"); that file is
canonical, keep the two in step.

When you open a PR, end the reply with the PR title and URL on their own
lines, then one sentence on what the PR brings (call out flag-gated
work). Repo rules may add more (`~/dev/gtm` adds a Slack one-liner).

When a merge needs the user's word:

- **Personal repos** (owner `vieko`, no repo rule asking for a Slack post
  or a second reviewer): the user's go-ahead for the change covers the
  push, the PR, and the merge once checks are green. A plain push of
  your own branch never needs its own word; a force-push does. Stop and wait instead when a
  check fails, a review asks for changes, or the user comments or asks a
  question before the merge.
- **`~/dev/gtm`**: follow the `~/dev/gtm` entry in
  `~/.pi/agent/AGENTS.md` ("When a merge needs its own word"); read it
  before you open the PR. Without a Slack tool in this session, give the
  user the one-liner to post; their `posted` reply stands in for the
  post, and the merge then follows on green and approved.
- **Other team repos** (`vercel/*`, anything with other reviewers): merge
  only after the user replies `merge it` or `merge when green` in this
  session. Do not ask again after that reply.

Merge with `gh pr merge <n> --squash`, never `--delete-branch` (it also
removes the head branch's worktree). Confirm `MERGED`, then remove the
worktree, the local branch and the remote branch, and report the merge
SHA. Report a red check, requested changes or a conflict once, with the
cause. No approval authorizes force-pushes, admin-merges or bypassing
required checks.

## Delegation in Claude Code (Agent tool)

Where a plane file (`PHYREXIA.md` / `CHAOS.md`) says otherwise, the plane
file wins. Definitions live in `~/.claude/agents/`.

Do the work in the main session by default, small fixes and open designs
included. A subagent starts without your context and does not give a
better answer to the same task. Delegate for one of these reasons, and
name it in the brief:

- independent pieces of work can run at the same time;
- the output is long and only the conclusion matters;
- a diff needs a reviewer that has not seen it being written.

Which agent:

- **`researcher`** (sonnet, read-only) -- long or many-source lookups. Do
  a quick lookup directly.
- **`fixer`** (sonnet) -- several independent, tightly specified changes
  at once, or routine pattern work with a verify gate, to save usage.
- **`builder`** (opus) -- one PR end to end while other work continues.
  Settle the design before summoning. Override `model` to fable only for
  a named reason.
- **`general-purpose`** -- only when none of the above fit. `/code-review`
  runs on it and inherits the session model; leave that alone.

Every diff still goes through review, whoever wrote it.

Context discipline:

- One task per session. At a task boundary, write a handoff to
  `~/scratch/<topic>-handoff.md` and start a fresh session from it.
- Keep a PR under roughly 2,000 changed lines; split it before starting
  if it will run larger.
