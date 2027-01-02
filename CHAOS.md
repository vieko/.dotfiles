# CHAOS session lexicon

Personal, machine-local naming convention for multi-agent work on this host
(personal machine; the work-machine counterpart is `PHYREXIA.md`). Not a team
convention -- never propagate into team repos. Surfaced via the pointer in
`~/.claude/CLAUDE.md`; this file is the source of truth for CHAOS.

## Topology

    CHAOS             plane      Rex sessions / machine
      |
      +- <window>     project    one window per project
      |
      +- <window>     construct  named per task (fam-2551, golem-2683),
      |                          pruned on merge
      |
      +- panes        agents     each pane runs an agent session

Same shape as PHYREXIA. `anvil` and `pi` are installed here. chaos runs
its own Rex server (`docs/rex-assessment.md`, "Linux hosts"), and the
summon scripts and `construct-term.sh` are Rex only since dotfiles#77:
window and pane constructs need a Rex terminal, and `summon-familiar.sh
-P` works in any shell.

tmux stays installed here with its config (the `tmux` stow package,
restored 2026-12-31) for plain terminal use; `summon` attaches to its
standing `CHAOS` session. It is not a plane: no construct script starts
it or reads its state, and Rex cannot see agent activity inside it.

## Roles

Inherits PHYREXIA's roles and standing invariants unmodified (Summoner /
Familiar / Golem / Legion, steerability-defined Familiars, the standing
review gate -- see `~/.dotfiles/PHYREXIA.md`). Both former CHAOS amendments
were backported into PHYREXIA.md on 2026-07-24; they were earned in the
field here (Bootleg Arcade hardening epic, 2026-07-22 -- two constructs
corrected mid-run instead of re-run from scratch).

## Vessels

PHYREXIA's binding policy applies: the default model per construct is in
`PHYREXIA.md`, "Vessels", and is not repeated here, because a copy went
stale. Where a CHAOS delta below says something else, the delta wins:

- **Claude Code on the Max plan (2026-11-25, revised 2026-12-24):** the
  Summoner runs opus at medium effort and does the work itself unless
  `~/.claude/CLAUDE.md` gives a reason to delegate. `fable` is an
  escalation for one session (`/model fable`) or one spawn (Agent `model`
  override), with the reason named; never for pattern work
  (pilot/deck/list). The advisor is gone (Claude Code turns it off
  2027-01-05). Why: week of 2026-11-18, about 81% of the Fable cap went to
  Fable builders and their Fable-on-Fable advisor calls (82 runs, mostly
  battlemox pilot/deck/list work), against 18% for the directing sessions.
  Evidence: `~/scratch/claude-token-usage-assessment.md`.
- **Main-session trial (2026-12-24, review 2027-01-07):** small fixes and
  open designs stay in the opus session instead of going to a `fixer` or
  `builder`. Read one number: the share of `fixer` and `builder` runs that
  work mostly alone (another one active in under half of their active
  5-minute blocks). Baseline 2026-11-22 to 12-24: 65 of 206, 32%. Count
  redone work separately. Do not compare Max usage with the weeks before:
  the advisor, effort and model changed at the same time. Most delegation
  (183 of 255 calls) came from battlemox's directing-session role, so the
  rule that matters there is in its `references/workflow.md`: delegate
  when work can run in parallel or the session is above about 150K of
  context. The 150K line is a first guess; adjust it at the review.
- **Builder trials (2026-11-25, review 2026-12-09):** `effort: medium`
  (thinking was 31% of builder output at high) and `autoCompactWindow:
  250000` (was 400K; 59% of builder cache reads came from calls above
  200K). Keep both if finish and merge rates hold; revert either one if
  runs fail or redo work more often.
- **Directing-session handoff:** hand off at about 250K of context or 150
  turns. One battlemox Summoner ran 989 turns over 3.5 days; every late
  turn re-read 300-600K.

- **Wider pool (unrestricted gateway key):** `kimi-k3:high` and
  `grok-4.5:high` are also enabled here -- they join the consult pool and
  are viable alternate Golem / Legion vessels when even more family
  diversity is wanted under the review gate.
- **Stakes discount:** personal work (sites, game spikes, agent tooling)
  carries no prod migrations or governance gates -- binding down
  (`sonnet` Summoner for small sessions, `haiku` Legion members) is fine
  here in ways it isn't on PHYREXIA.

## Summoning discipline

PHYREXIA's discipline applies in full (check `anvil status` /
`git worktree list` / panes before summoning; in-band worktree isolation;
push-not-poll; prune worktrees after merge; tsc in hand-rolled gates).
CHAOS addition:

- **Capacity (measured 2027-01-01; Ryzen 9 5950X, 16 cores / 32 threads,
  125 GB):** the limit is heavy jobs, not sessions. 18 Claude sessions
  were open at about 0.3 GB and under 5% of a thread each, with 72 GB of
  memory still available and no memory pressure. CPU is what runs out:
  battlemox's `pnpm sim` pool has one slot per core, so the machine
  carries about one 16-slot job at a time and the rest queue (9 waiting
  that day, the oldest 0.7 h; load average 40 to 47). A further session
  that starts heavy runs makes the queue longer and finishes nothing
  sooner. Before summoning a construct that will run sims, read
  `pnpm sim status` in `~/dev/battlemox/play/packages/engine`: when jobs
  are waiting, wait or give the work to a session already in the queue.
  The machine is full in bursts, not always: since boot (75 days) the
  CPUs were 79% idle.
- **How the CPU is shared:** each Rex terminal is a cgroup with the same
  CPU weight, so a session cannot take another terminal's share however
  many processes it starts. A session's subagents run in its terminal and
  share that one cgroup; there, priority is by niceness, and `pnpm sim`
  runs its jobs at nice 10 (battlemox#1367) so a test run beside them
  goes first. Hyprland's login scope sits beside the whole user service
  at the same weight, so everything under Rex together cannot take more
  than half the CPU from the desktop.
