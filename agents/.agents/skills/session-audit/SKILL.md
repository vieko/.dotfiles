---
name: session-audit
description: Use for the weekly session and workflow review, when the user asks to assess, audit, or review the week's (or any window's) sessions, or says "another week", "emerging patterns and practices", "workflow review", "what did we spend", "anything we should look into", or "it's friday, let's run it". Runs a deterministic script over ~/.pi/agent/sessions (cost, cache, context, tool failures, constructs, prompt patterns) and reports footguns, opportunities, and gaps.
---

# session-audit

Numbers come from the script; judgment comes from you. Never estimate what the
script can count.

## Run

```bash
node ~/.agents/skills/session-audit/scripts/audit.mjs --since 7d            # default window
node ~/.agents/skills/session-audit/scripts/audit.mjs --since 2026-08-31 --until 2026-09-06 --json ~/scratch/data/audit-<week>.json
anvil status --all --since 7d        # golem verdicts + USD (anvil >= 0.3.1); golems are NOT in pi sessions
```

The script counts each session entry once: `/fork` copies the parent's
entries (same ids) into the child file, and before 2026-10-05 the audit
summed both (week 40: +443 turns, +$36, +$4.44 counsel). A `Fork duplicates
skipped` line prints when it happens. Dates are local midnight (`AUDIT_TZ`, default: the system time zone). `--json` keeps
the raw per-session rows for follow-up questions. The script reprices 1h cache
writes at 2x input on Anthropic models for turns pi billed at the 5m rate
(pi#9210, fixed in pi 0.99.0 on 2026-09-29; detected per turn from the billed
rate, so sessions still running an older pi process are also caught); "true $"
is the number to quote. Once every turn in the window is post-0.99, true $
converges on pi-reported $ and the repricing note can be dropped.

## Read the report in this order

1. **Spend split.** cacheWrite and cacheRead dominate long Claude sessions;
   output is usually <20%. If cacheWrite > cacheRead, misses are the story.
   The `1h TTL` line must stay net positive; if the premium exceeds the
   rewrites avoided, `PI_CACHE_RETENTION=long` is costing money. The TTL
   line covers `anthropic/*` only. Read the OpenAI-family share separately
   (`gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`): their cache is best-effort
   (12% misses at 5-15m idle, 29% at 15-60m, measured 2026-09-18) and astra
   reads cost 4x fable's. Weeks 37-38 astra took 50% of spend on 24% of
   turns; PHYREXIA.md now binds astra only for one-sitting work. An astra
   Summoner living past a few hours is the first footgun to name.
2. **Context size.** Share of spend above 200K vs share of turns. Week 36
   baseline: 40% of turns, 65% of spend. Pi's auto-compaction never fires on
   1M-window models; the `context-cost` extension nudges, habits (/new per
   work item, /compact before stepping away) do the rest.
3. **Cache misses by cause.**
   - `first`: session starts, cheap, ignore.
   - `idle`: resume after >= 1h. Each is a full rewrite at ~$4-9 for a
     200-500K context. Count x avg ctx is the "start a new session instead"
     bill.
   - `unexplained`: same model, gap < 1h, not even the system prompt hit.
     Baseline 1-2% of eligible turns on every model. The cross-session
     clustering number separates shared momentary causes (gateway storm,
     transport retry after a dropped connection) from the size tax. Check
     `Hard stops` for "Connection error" / "Request timed out" in the same
     hours. Routing pins (`gateway-routing.ts` + `only` in models.json,
     live since 2026-09-05) did NOT lower the rate in weeks 37-38 (1.86%
     fable, 20% clustered), so backend switching is ruled out as the main
     cause; the rate scales with context size (1.3% under 100K, 4.6% at
     400K+). Report it as a size tax unless clustering jumps back above
     ~35%. Since week 42 most "unexplained" misses are prompt
     changes: look for a `system` message entry before the turn with
     `toolsAdded`/`toolsRemoved` (tool description changed: live
     `~/dev` package edits, sigil board name in its descriptions) or a
     `project_context` section (AGENTS.md edited). With
     `supportsMidConvoToolChanges: false` each one is a full rewrite.
     Week 45 added two more: an `mcp_servers`-only change (an MCP server
     with no static `description` in `~/.pi/agent/mcp.json` gains its
     summary on connect; give every server one; since pi 1.9.0 a
     connected server is listed in the `codemode` section instead, which
     pi appends to the conversation when it changes, so look for a
     `codemode`-only change too) and a `pi-redact` entry
     with fresh values just before the miss (pi-redact#4). Sigil
     feature merges that change its tool descriptions cost one rewrite
     per live session (~$1.30; 5 misses, $6.43 on 11-15/16): accepted
     2026-11-16 as the cost of developing sigil on PHYREXIA. Count them,
     do not propose a fix.
     Since pi 1.10 the common case is the codemode "connecting" flip:
     servers are listed as `(connecting: ...)` at start, and the
     append when they connect is a full rewrite (cacheRead falls to
     ~9K; week 51: 12 misses, $19, mostly fable familiars). Reported
     as pi#13419; count them until it is fixed.
   - `modelswitch` / `compaction`: expected, small.
4. **Models.** Per-model unexplained-miss rate should be roughly equal; an
   outlier model points at its provider path.
5. **Tools.** `bash: nonzero exit` is normal work. Flag `schema validation`
   errors, and read the edit-health lines: a model above ~2% malformed edits
   is a provider/stream problem, not a prompt problem. sonnet-5 via the
   gateway ran 12% (week 36) and 10.7% (weeks 37-38) and neither strict
   tool sampling (pi 0.86 default + `supportsStrictTools` override, 09-08)
   nor the fine-grained-streaming A/B (09-22) moved it (pi#9212). Resolution
   2026-09-22: sonnet-5 dropped from the picker, familiar default moved to
   `gpt-6-sol` (0 malformed edits across 600+ GPT-family edit calls). What
   to check now: sonnet turns should be near zero (only `-m sonnet` A/B
   dispatches); any GPT-family or opus-5.5 malformed edits above ~1% is a
   new finding.
6. **Hard stops.** Aborts are the user; `error` rows are transport. Cluster in
   time with the unexplained misses.
7. **Top sessions.** Anything above ~$100 deserves one sentence: was the
   context size earned (real multi-day work) or drift (a triage session that
   became a workspace)? Summoners doing 400+ tool calls at 300K context are a
   delegation opportunity: familiars run at worker-tier (sol) prices in
   fresh contexts.
8. **Openers.** Repeated first-4-word patterns are prompt-template candidates
   (`/issue`, `/lede`, `/pr` exist; check `~/.pi/agent/prompts/` before
   proposing).
9. **Counsel.** pi-counsel (since 2026-09-29) writes a `counsel` custom
   entry per consult; the section reports consults, $ (outside session
   true $, since it rides the tool result), transcript size, cache-read
   share, verdict split, and a with/without-consults comparison on
   turns-per-user-turn, hard stops and tool-error rate. The comparison is
   selection-biased (consults happen in hard sessions); read it for
   direction only. Zero consults with the Summoner on opus means the model
   is not reaching for the tool: check the tool description before adding
   steering to AGENTS.md. Avg $/consult above ~$3 or cache-read share
   under 30% on repeat consults points at the serialiser, not the model.
10. **Nudges.** `habit-nudges.ts` appends a `nudge` custom entry per nudge
   shown (since 2026-10-05; keys `shell`, `abort`, `fork`, `renew`, and
   `stale` since 2026-11-01: the process runs an older pi than installed). The
   section reports counts by key and, for `renew` (40 prompts or day 3),
   how many were followed by <= 3 prompts (the user left for `/new` or
   `/fork`) vs kept going. The renew nudge exists because weeks 39 and 40
   each had two "lookup became a workspace" sessions carrying ~35% of
   spend; if shown-but-ignored dominates for two windows, the nudge is the
   wrong lever and the next step is a harder one (auto `/compact` at the
   line, or a cost banner), not more text.
11. **Sigil observer.** sigil's map observer writes a `sigil-map-run`
   custom entry per run (tokens, ms, ops applied/rejected, error). The
   cost of each run is in a `sigil-map` pi usage record with the map id
   as its note, which the footer also counts; older run entries have the
   cost themselves. The section sums both by map and model, outside
   session true $, and keeps `sigil-map` off the extension-usage line.
   Week 41 baseline: ~$0.005/run, 0.16% of spend. Act on errors or
   rejected ops before cost.
12. **Constructs.** `summons.log` gives dispatch counts by kind/vessel;
   `anvil status --all --since` gives verdicts, attempts, and USD. Compute
   first-attempt pass rate and how often escalation rescued a run. Crashes
   with no result JSON (`~/scratch/logs/golem-*.json` empty) are
   infrastructure, not model, failures; read the `.log` next to them.
   Vessel names changed 2026-09-22 (`luna` = gpt-6-luna, `sol` = gpt-6-sol,
   then gpt-6.1-sol for golems from 2026-09-29 and familiars from 2026-10-09,
   `opus` = claude-opus-5.5, strong rung is opus not fable, `glm` dropped;
   `terra` = gpt-6.1-terra since 2026-11-02, a trial vessel); older rows
   in `summons.log` and `anvil status` carry the old ids, so group by alias, not by model id, across the boundary.
13. **Learning signals** (since 2026-11-19). Two lists feed "Proposed
   changes" in the write-up.
   - **Corrections**: typed follow-ups whose opening words push back
     ("don't we have a script for that?", "you should push it", "sent it
     already"). Retries after an errored or aborted turn are counted, not
     listed. The match is a regex, so read every excerpt and drop requests
     that only look like pushback. Group the rest by the behavior they
     correct, not by wording. First run (14 days to 11-19): 20 in 1,202
     follow-ups, most of them "the agent asked or waited where the rules
     already let it act".
   - **Skill triggers**: typed prompts of 500 chars or less that contain
     a quoted trigger phrase from a skill description, split by whether
     the session loaded that skill (a read of its `SKILL.md` or a
     `/skill:` expansion). A miss is a description problem or a phrase too
     generic to keep. Templates and briefs drop out on length.
14. **Guard hits** (since 2026-12-15). destructive-guard appends a `guard`
   custom entry per hit; the section lists hits by rule, outcome (`hint`,
   `blocked`, `no-ui`, `approved`, `declined`, `inbox-*`) and how many
   were followed by another hit of the same rule in that file. A house
   rule (`hint`) hit again means the agent did not take the hint: fix the
   hint text. A rule with zero hits for a month is a removal candidate.
   When the Corrections list shows the same yes/no rule broken twice,
   propose it as a CI step or a house rule (dotfiles `AGENTS.md`, "Rules
   as checks"), not as more AGENTS.md text.
   The **Claude Code** subsection reads the hook's answers from
   `~/.claude/projects/**` (the transcripts Claude Code still keeps), with
   the same outcome names. Read `no-ui` first: a `confirm` hit in a `cu`
   session or a background agent, which Claude Code turns into a denial
   the user never sees. Many `no-ui` hits on one rule mean the rule
   matches commands that do not need a yes (fix the matcher), or that
   unattended sessions need a way to ask. A `never` hit has no hook row
   in the transcript; the script reads it from the tool result. Baseline,
   2026-12 on chaos: 47 asks and 1 block (merge-bypass); 44 asks were
   `no-ui`, and 22 were Vercel listings the matcher passes since
   dotfiles#127.
   The **Hook failures** line counts calls that went ahead unchecked
   because the hook exited non-zero (`error`) or passed its time limit
   (`timeout`). The hook fails open, so any number above zero is a
   finding: report the first and last time, the dirs and the error text.
   An error can only show since the settings command stopped ending in
   `|| true` (2027-01); before that, only timeouts were recorded, and
   chaos had none in 2026-12.
15. **Time** (since 2026-12-22). Pi records `durationMs` on assistant
   turns and tool results. The section splits wall time into model,
   tools and typed reply gaps under 1 h, by attended (more than 2 user
   turns) and other sessions. Tool time in the other sessions costs
   nobody's attention; read the attended numbers first.
   - **Bash by category**: a command counts once, in the first category
     it matches, with its whole duration, so `git add && git commit`
     includes the hooks. A week of benchmark work inflates `tests` and
     `typecheck`; read the top sessions before you call it check cost.
   - **Lookup runs**: consecutive turns with one read-only call (`read`,
     or a bash lookup, or git with no write subcommand). "At most N
     turns" is an upper bound: a lookup that depends on the one before
     cannot batch. Each turn removed saves one model round and one
     full-context cache read. Baseline 13% of turns. The by-model line
     separates a model change from the `lookup-batch` reminder (open
     experiment below).
   - **Sleep**: the time includes the wait, so it is not waste by
     itself. The `gh` count is the part a waiter already covers
     (`pr-wait.sh --detach --notify`); those are a rule not followed.
     Chains are repeated polling turns. Sleeps on a local background
     run have no waiter yet.
   The one-token menu rate is not in this section (closed 2026-11-09).
   Change one lever at a time and compare the next window against the
   baseline in `references/baselines.md`.

## Optional Luna Decisions labels (after step 8)

**Experimental: intent and report labels are provisional.** Shape was tried
with two rubrics and dropped: sampled prompts do not show the work trajectory.
The auditing agent judges step 7 by reading session evidence.

Export with --prompts 40 and --json ~/scratch/data/audit-<window>-labels-input.json.
Use a fixed window when comparing versions. Without --prompts, the text report
and JSON stay unchanged. The deterministic script never calls a model.

Each row adds the first N full-file user prompts (300 characters each) and
received completion/blocked reports (2,000 characters each), including forks.
Read [the report selection rules](references/luna-inputs.md) before interpreting
counts. The filter excludes dispatches, coordination, and progress messages.

Read [the version-3 rubric](references/luna-rubric.json) verbatim.
Run [the codemode script](references/luna-labels.js), setting its window name.
It labels opener intent, each selected report's verification and deviations,
and each non-retry correction from step 13 (`is_correction`,
`corrected_behavior`; the agent's last 300 chars and last tool go with it).
It uses vercel-ai-gateway / openai/gpt-6-luna-decisions, four concurrent calls,
and a $0.10 budget. Classifier failures skip labels, never the audit.
Do not redact inputs or paste more than short prompt excerpts.

Save labels to ~/scratch/data/audit-<window>-labels.json. Report counts per
question, errors, skipped jobs, and cost. A boolean label is true at probability
>= 0.5. Preserve probabilities, but do not treat them as calibrated accuracy.
Cutoffs can hide evidence. Read representative openers and reports before
proposing templates or interpreting a false report label as an omission.

**Correction labels** (rubric v3, 2026-11-19). Count a correction only when
`is_correction` is true and `corrected_behavior` is not "not a correction";
read the rows where the two disagree yourself. Group proposals by
`corrected_behavior`. First run, 14 days to 11-19: 18 candidates, 9 kept,
$0.0013. Kept: asked instead of acting 4, wrong scope 2, missed existing
tool or rule 1, wrong or unverified claim 1, output quality 1. Labels are
one sample: two runs flipped one row ("you should be able to know when
the review lands"). Do not tune the rubric's examples on the window you
measure.

## Open experiments (settle before proposing new ones)

- **Decision header** (started 2027-01-01, #139): the global AGENTS.md
  asks for `Goal:`, `Status:` and `Choice:` above a lettered list (the last
  two were `Where it stands:` and `This choice:` on the first day), and
  `question-status.ts` shows the goal in the Rex row and above the
  editor. Baseline, 2026-11-30 to 2027-01-01: 56% of the user's turns
  follow a switch from another session (median day: 42 turns in 7.5
  sessions); about 15 of 282 replies to a menu, read by hand, ask where
  things stand, what a term means, or if the work is still needed. The
  header targets those replies, not the number of menus ("One-token
  decisions" stays closed). Read on 2027-01-08: the share of menus with a
  `Goal:` line, the same hand-read, and the user's word. Keep it if the
  user says the lines help. Under 80% of menus with the header means the
  sentence is not read at the menu: the next lever is a count in
  `question-status.ts`, not more text. Remove the sentence and the line
  above the editor if the user says they do not help.

- **Lookup batching** (started 2026-12-22): the `lookup-batch`
  extension gives the model one hidden reminder when a second
  consecutive turn makes one read-only lookup (at most 3 per session, 25
  turns apart; each is a `nudge` entry with key `batch`). Baseline, 14
  days to 12-22: at most 13% of turns to remove; opus-5.5 and fable-5.2
  both 27% single lookups and 6-7% turns with more than one call. One
  opus-5.6 session (52 turns) had 4% and 50% with no reminder, so read
  the by-model line: a move of the bindings to 5.6 can lower the rate by
  itself. Runs of 2 are 233 of the 418 runs, so a reminder at the second
  turn reaches little directly; the test is whether the rate falls later
  in the same session. Keep it if "at most N% to remove" for opus-5.5 or
  fable-5.2 falls under 9% in two windows; remove the extension if it
  does not move.

- **Terra familiars**: closed 2026-11-15 (week 46). 8 tasks, $0.007/turn,
  all landed through review, but 2/92 malformed edits (`newText` key lost)
  against a fixed bar of 0. Familiar default back to sol, alias dropped.
  Report any raw-id terra familiar's edit health if one runs.
- **Routing at dispatch** (started 2026-11-15): PHYREXIA.md routes by the
  decision the work needs (gate: golem; no decision: `-P`; decision:
  window familiar). Read "Familiar routing": not-steered share was 46%
  (17 of 37) in the 30 days before. Target under 25% by week 48; if it
  does not move, the rule is prose nobody reads at dispatch and the next
  lever is a prompt in `summon-familiar.sh` ("does this brief expect a
  decision?").
  Week 48: 4 of 6 print + window dispatches were `-P` (0 of 29 in
  11-15..19), so the rule moved routing and the prompt is not needed.
  The old share counted `-P` familiars, which cannot be steered. From
  week 49 read the window-only not-steered share (plan dispatches
  excluded) and the `-P` share; n is small, so read the rows.
- **Needs-you view and phone push**: closed 2026-11-27 (week 48). Rex
  Activity is the list; `question-status.ts` reports a turn that ends on
  a lettered menu as `blocked`. Menu wait p90 fell from 22.7 min (week
  47) to 11.1 min (week 48, n=63), under the 15 min line, and Rex iOS
  0.1.1 has no push (iOS push is `accepted` in Rex feedback). No ntfy
  script. Reopen only if Rex ships iOS push for `blocked`.
- **Fable seat** (agreed 2026-11-09): the Summoner stays on opus and
  reaches fable through counsel. Report any session switched to fable
  with its $/ut and whether the work was architecture or review.

- **Redaction families** (started 2026-11-11, pi-redact#6): each
  `pi-redact` entry now counts its new values by family (a vendor shape,
  or `uuid`, `prefixed-id`, `identifier`, `high-entropy`). The detector
  hides identifiers that are not secrets (session ids, snapshot ids,
  constant names). After one full window, read "Redactions, by family":
  a shape family that is most of the count and has no vendor shape is an
  allowlist candidate, `uuid` first. The allowlist is the second half of
  pi-redact#6 and is not built.

- **Menu shadow**: closed 2026-11-20 (week 47); `menu-shadow.ts` removed
  2026-11-27. 41 `proceed` verdicts, free + other 39% against a 25% drop
  line: a live "proceed" nudge would often go against the reply. Do not
  propose the nudge again.

- **One-token decisions**: closed 2026-11-09. 16-23% of user turns
  across weeks 39-45; the 10-11 rule and the 11-01 end-of-step sentence
  did not move it. Accepted as working style: the cost is attention, not
  money. Do not report the rate or propose more prompt text for it.

- **Sol repair-spec pilot**: closed 2026-10-26 with no data. Repair specs
  stopped appearing (2 in weeks 39-43, both fable); golems run luna and
  pass attempt 1.
- **opus-5.5 Summoner + fable-5.1 counsel** (started 2026-09-29): opus at
  40% of fable's price on every axis with fable reachable via pi-counsel.
  Compare $/user-turn (including counsel $) and abort rate against the
  fable-Summoner weeks 37-39; report consults per session and whether
  verdicts were "stop"/"revise" often enough to have earned their cost.
  Week 43: $0.98/ut including counsel vs $1.02-1.22 in fable weeks;
  counsel 14% of session spend with 0% cache read (pi-counsel fix open).
  Week 44: $0.77/ut, counsel 7.9%. Week 45: $0.87/ut with counsel
  (10.5%), opus-only sessions $0.76/ut, hand-picked fable seats $1.41/ut.
  The cache fix (0.2.1) is proven: 2 consults within 5 min of the prior
  one read 95K and 352K from cache for ~$0.30 each.
- **sonnet-5 edit loss**: `-m sonnet` dispatches keep feeding the A/B;
  report the malformed-edit rate if any ran.
- **1h TTL net**: +$362 (wk 36) then +$120/12d (wks 37-38). If it goes
  negative, `PI_CACHE_RETENTION=long` comes off. Week 51: -$4 (first
  negative; short fable familiars, few 5-60 min gaps). Kept one more
  week on 12-20: if week 52 is below zero too, take it off.
- **`cacheWarming: "idle"`**: closed 2026-09-29. Never fired on a 1h tier
  (refresh at 54 min vs a fixed 30 min idle cap; pi#10180). Pi 1.5.1 made
  `"idle"` the default with the same cap, so `settings.base.json` pins
  `"streaming"`; reopen if upstream scales the cap with the TTL.

## Write-up shape

Lead with the one number that changed since the last audit, then footguns
(things that cost money or runs and have a fix), opportunities (a habit, a
template, an extension), gaps (things nobody can see), minor. Each item: the
number, the cause, the fix or the experiment that would settle it.

End with **Proposed changes**: rule, skill, or script edits drawn from the
learning signals (and from any other section). Each item has:

- the evidence: count, sessions, and two or three excerpts;
- the target: one named file (global `AGENTS.md`, a skill's `SKILL.md`
  description, a prompt template, a script);
- the draft: the exact text to add or replace, kept short.

Propose only a pattern seen in two or more sessions. Read the target first:
if a rule already covers the behavior, the proposal is to sharpen or move
that rule, not to add a second one. Never propose changes to the
destructive-command guard or the delegation rules. Do not apply anything:
the user accepts or rejects each item, and the accepted ones go in as one
commit, since each edit to `AGENTS.md` costs one full cache rewrite per live
session. Save the
report to `~/scratch/sessions-<window>-assessment-notes.md`; baselines to
compare against live in `references/baselines.md` next to this file. Update
that file when a week moves a number materially.

## Known artifacts this audit has produced

pi#9210 (1h cache accounting), pi#9211 (gateway routing inert), pi#9212
(sonnet-5 truncated edit inputs), npm/cli#9715 comment (cooldown vs fresh
worktrees), vieko/anvil#40, vieko/anvil#44 (alias refresh, strong tier
opus-5.5), dotfiles extensions `gateway-routing.ts` and `context-cost.ts`
(TTL keyed on model family since 09-22), prompt templates `/issue` and
`/lede`, `summon-golem -e`, anvil per-attempt USD cost, PHYREXIA.md rules
"astra is a bounded vessel" and "split repair specs", pi AGENTS.md
"posted closes the loop", matter-of-fact lettered options (pi-prose 0.3.1),
model picker trimmed to 6 per host (09-22), sigil#77 (board name in
tool descriptions), pi-redact#4 (echo hiding rewrites sent messages),
habit-nudges `stale` key (11-01), static MCP `description` rule (11-09), pi#13419 (codemode
"connecting" flip), remind-at waits for a full wake (12-20). Check their state before
re-recommending.
