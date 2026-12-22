# Baselines

Numbers to compare against. Update when a week moves one materially; keep the
old row so drift is visible.

## Week 36 (2026-08-31 to 2026-09-05, Mon-Sat), PHYREXIA

- 108 sessions with turns, 8,533 assistant turns, 768 user turns, 8,539 tool
  calls (247 errors). pi-reported $1,485; true $1,807.
- Split (pi-reported): cacheRead $690, cacheWrite $547, output $248.
- 1h TTL: premium $332 vs $695 of rewrites avoided; net +$362. Keep `long`.
- Context: 40% of turns >= 200K carried 65% of spend; max ctx 620K;
  auto-compaction fired 4x all week.
- Misses: idle 56 ($247, avg 234K); unexplained 96 ($392, avg 233K), ~1% of
  eligible turns on every model (fable 1.0%, sonnet 0.9%, astra 2.3%, sol
  2.5%), 17-31 of them clustered within 3 min across sessions. Routing pins
  were inert this whole week (pi#9211); `gateway-routing.ts` + `only` went
  live 2026-09-05 ~12:30. Next week's unexplained rate is the experiment.
- Edit health: sonnet-5 19/154 malformed (12.3%); fable 0/196; astra 0/29.
- Hard stops: 18 (10 user aborts, 6 transport errors, 2 probe 400s).
- Constructs: 46 golems (42 luna, 2 opus, 2 fable), 17 familiars (11 sonnet).
  Golems 37 passed / 8 failed / 2 crashed (npm/cli#9715). Escalation to
  opus/fable rescued 10 on attempt 2.
- Openers: "load details for GTMENG-…" x6, "check/investigate/assess this:
  <clipboard>" x12 -> `/issue` template added.

## Weeks 37-38 (2026-09-06 to 2026-09-17, 12 days), PHYREXIA

- 90 sessions with turns, 9,413 assistant turns, 771 user turns, 9,776 tool
  calls (431 errors). pi-reported $2,088; true $2,362 (~$1,380/week).
- Split (pi-reported): cacheRead $937, cacheWrite $948, output $201.
- gpt-6-astra: 24% of turns, 50% of spend ($1,183). cacheRead $1/M vs
  fable-5.1 $0.25/M; 175 of 197 turns >= 400K. Astra cache is OpenAI's:
  miss rate 3.3% at <5m gaps, 12% at 5-15m, 29% at 15-60m. Do not model it
  with a 1h TTL (audit.mjs fixed 2026-09-18; context-cost.ts still does).
- 1h TTL (anthropic/* only): premium $274 vs $394 avoided; net +$120/12d
  (fable-5.1 +$100). Thinner than week 36; keep `long`, re-check.
- Context: 26% of turns >= 200K carried 58% of spend (week 36: 40% / 65%);
  max ctx 523K; compaction 30 events in 17 sessions (week 36: 4).
- Misses: idle 79 ($292, avg 183K); unexplained 208 ($670, avg 187K); rate
  fable-5.1 1.86%, astra 3.80%, sonnet 1.25%, fable-5 2.73%; 20% clustered
  cross-session (was 37%). Scales with ctx: 1.3% <100K -> 4.6% >=400K.
  Routing pins (`only`) live all window and did not lower the rate.
- Edit health: sonnet-5 24/224 schema failures (10.7%) AFTER the strict-tools
  fix of 09-08; fable/astra 0. Strict is not landing on the gateway route.
- Hard stops: 56 (30 in the 09-10 gateway storm, 16 user aborts).
- Constructs: 62 golems (53 luna, 9 fable), 21 familiars (18 sonnet). anvil
  56 runs: 51 passed / 4 failed / 1 stale verifying; 39 first-attempt passes,
  12 fable rescues on attempt 2; $240 (fable $238.56). 2 crashes with empty
  JSON (luna moderation, fnm alpha node).
- Recurring messages: "draft a lede for" x43 (/lede), bare pi-clipboard path
  x31 (57 incl. prefixed), "proceed[ with a|b]" x44, "posted, merge it" x13.

## Week 39 (2026-09-18 to 2026-09-26, 7 working days), PHYREXIA

- 162 sessions with turns (52 of them one-shot sol image-batch familiars, 10
  probes), 8,900 assistant turns, 770 user turns, 8,779 tool calls (323
  errors). pi-reported $763; true $892 (~$640/week, from ~$1,380).
- Split (pi-reported): cacheRead $345, cacheWrite $237, output $177.
- gpt-6-astra: 165 turns, $30 (from $1,183). 8 of 9 sessions were one-sitting
  review familiars. The "astra is a bounded vessel" rule held.
- 1h TTL (anthropic/* only): premium $128 vs $563 avoided; net +$435.
- Context: 20% of turns >= 200K carried 31% of spend (was 26% / 58%); max
  ctx 565K; all 175 turns >= 400K in one $104 session (09-23 screenshots).
- Misses: idle 35 ($70, avg 132K); unexplained 60 ($72, avg 124K), 14/60
  clustered. fable-5.1 0.39% (22/5,587), 18 of 22 in two morning clusters
  (09-18, 09-22); 09-23 onward 4 in ~3,000 turns. sonnet 1.42%, sol 1.57%,
  astra 1.28%. Cause of the drop unproven (compat mirroring 09-21, pi 0.87.1
  09-22, or cluster luck); next window decides.
- Edit health: sonnet-5 28/233 (12.0%, 9 familiars, all before 09-22 15:00);
  sol 0/272; fable-5.1 0/160; fable-5 0/43; astra 0/8. Sonnet question closed.
- Hard stops: 15 (8 aborts, 2 `pi update` module-not-found, 2 Connection
  error, 1 timeout, 1 413 on a 50-image sol familiar).
- Constructs: 31 golem dispatches (28 luna, 3 fable) -> 22 anvil runs, 21
  passed / 1 failed (spec assumption), 19 first-attempt passes (86%), 1 luna
  same-model retry, 1 fable rescue; $7.41 total (luna $0.66). 93 familiars
  (72 sol incl. 52 print-mode image batches, 9 sonnet, 8 astra, 4 fable).
  5 infra crashes with empty JSON (2 runner PATH, 1 `.git/config` lock race
  between parallel golems, 1 bad --contract path, 1 transient npm ETARGET).
- `cacheWarming: "idle"` produced 0 `cache_warm` usage entries: the 54-min
  refresh (90% of 1h TTL) is past pi's fixed 30-min idle cap. Inert.
- Recurring messages: "proceed with (a)" x21 + "proceed with a" x10 +
  "proceed" x8; "posted" x11 + "posted, merge it" x9; "draft a lede for" x14;
  bare pi-clipboard path x17; "anything else for this" x8 (new).

## Week 40 (2026-09-27 to 2026-10-04, 7 working days), PHYREXIA

- 55 sessions with turns, 5,852 assistant turns, 632 user turns, 5,254 tool
  calls (230 errors). pi-reported $458; true $486 (~$420-490/week, from
  ~$640). First window with fork dedupe in `audit.mjs`: two `/fork`s had
  duplicated 443 turns / $36 / $4.44 counsel; earlier baselines are
  inflated by whatever forking they contained (direction holds).
- Split (pi-reported): cacheRead $205, cacheWrite $149, output $104.
- Models: fable-5.1 2,834 turns $318 (312 user turns, $1.02/ut; $1.22
  excluding the $112 drift session); opus-5.5 2,199 turns $145 (305 user
  turns, $0.48/ut); sol 810 turns $22 (7 familiars). Aborts: fable 9, opus 8.
- 1h TTL (anthropic/* only): premium $65 vs $275 avoided; net +$210.
- Context: 26% of turns >= 200K carried 35% of spend; max ctx 491K. Two
  drift sessions (09-22 index transcription $112, 4 active days, 5
  compactions; 09-28 3758 handoff $61, 457K) = 36% of spend.
- Misses: idle 24 ($45, avg 128K); unexplained 12 ($5): fable 0.07%
  (2/2,772), opus 0.05%, sol 1.13% (9/798, OpenAI best-effort at 0-1m gaps).
  Size-tax finding retired.
- Edit health: fable 1/77, opus 0/52, sol 0/240 malformed.
- Hard stops: 40. 8 = gateway 400 `messages.N.content: Invalid input` on
  `tool_addition` blocks (10-03, fixed by `supportsMidConvoToolChanges:
  false`, dotfiles ede7e5b); 14 Request timed out in two clusters (09-30
  18:40-21:10, 10-02 14:1x); 17 aborts; 1 503.
- Counsel: 7 consults (5 fable:high $7.78, 2 haiku probes), avg $1.11,
  1.6% of session spend, 5 revise / 2 stop, cache-read share 0%.
- Constructs: 1 golem (luna, passed attempt 1, $0.03), 7 sol familiars
  (3 of them `*-spec.md` executions, golem-shaped).
- Recurring messages: "proceed with (a)" x28, "(a)" x27, "a)" x14 (81 of 632
  user turns are one-token decisions); "draft a lede for" x12 (all `/lede`
  expansions); "anything else for this session?" x8; "pi was just updated"
  x3 as an opener.

## Week 41 (2026-10-05 to 2026-10-11 10:00, Mon-Sun), PHYREXIA

- 67 sessions with turns, 4,661 assistant turns, 406 user turns, 4,495 tool
  calls (170 errors). pi-reported $259 = true $259: the pi#9210 repricing
  has converged. Spend down 47% from week 40 ($486).
- Split (pi-reported): cacheRead $113, cacheWrite $95, output $51.
- Models: opus-5.5 is the Summoner (369 user turns, $221, $0.60/ut; $0.64
  with counsel); fable-5.1 2 sessions $15; sonnet-5.5 17 sessions $24 (all
  test-audit familiars); sol 8 sessions $12. Aborts: 5 (week 40: 17).
- 1h TTL: premium $34 vs $87 avoided; net +$52.
- Context: 18% of turns >= 200K carried 25% of spend (week 40: 26%/35%);
  max ctx 372K, no turns at 400K+. Top session $25; none above $100.
- Misses: idle 17 ($17, avg 117K); unexplained 13 ($7, 0% clustered):
  opus 0.23% (7/3,054), sol 1.04%.
- Edit health: 0 malformed across 171 edits (opus 0/91, sol 0/75).
- Hard stops: 5, all aborts; 0 transport errors (week 40: 23).
- Counsel: 15 consults in 9 sessions, all fable:high, $14.26 (avg $0.95,
  5.5% of spend), 13 revise / 2 proceed, cache-read share 0%.
- Nudges (first window): renew 9 shown, 3 followed by /new or /fork, 6
  kept going (avg 12 more prompts).
- Constructs: 6 golems (3 luna, 3 haiku), 6/6 passed attempt 1, $0.23.
  Familiars: sol 8, opus 2, sonnet-5.5 15 full runs for 5 briefs (3x each,
  ~$16 duplicate) after `summon-familiar.sh -P -m <raw/id>` built a log
  path with a slash and the hand-rolled relaunches showed empty logs.
- Recurring messages: "proceed with (a)" x59 + "(a)" x14 + "- proceed with
  (a)" x7 (80 of 406 user turns); `/wrap` x10, `/pi-update` x2, `/lede` x5
  in use.
- Setup assessment (2026-10-11): fixed prompt prefix ~30K tokens at session
  start (`first` misses avg 33K): ~7.7K two AGENTS.md files, ~6.5K skill
  descriptions (35 vercel-plugin + 19 agents), rest tools + base prompt.
  Prefix ≈ 20% of cacheRead spend. Changes landed the same day: vercel
  skills moved to per-project `.pi/settings.json` (dotfiles sessions now
  list 15 skills, gtm 57), dotfiles AGENTS.md 14.7K -> 4.2K chars, and an
  "Ask or proceed" rule in the global AGENTS.md. Next audit: `first`-miss
  avg ctx (expect ~23-25K) and the "proceed with (a)" share (was 16-20%).

## Week 42 (2026-10-12 to 2026-10-16 10:00, Mon-Fri, partial), PHYREXIA

- 46 sessions with turns, 3,598 assistant turns, 320 user turns, 3,318 tool
  calls (142 errors). True $250 in 4.4 days ($57/day; week 41 $40/day),
  $0.78/user turn (week 41 $0.64). 10-14 alone $115.
- Split: cacheRead $91, cacheWrite $116, output $42 (cacheWrite > cacheRead:
  misses are the story).
- Models: opus-5.5 $180 (27 sessions), gpt-6.1-sol $36 (15), fable-5.1 $27
  (1 session).
- 1h TTL: premium $39 vs $78 avoided; net +$39.
- Context: 21% of turns >= 200K carried 38% of spend; max ctx 438K (a sol
  familiar). Top session $76 (GTMENG-3938 Summoner, 3 days, 69 user turns).
- Misses: first 18 (dev-gtm 41-42K, dotfiles/worktrees 21K); idle 23 ($27,
  avg 151K); unexplained 24 ($39, 17% clustered). 12 ($28) in the 3938
  Summoner on 10-14 evening; opus outside it 4/~1,700 (~0.23%, baseline).
  Causes: pi-redact re-minting random tags after `/reload` of the ~/dev
  checkout (4 events, two full rewrites each, ~$19); AGENTS.md edits
  mid-session (3, $6.50). 4 of 7 sol misses are 30-34 min OpenAI expiry.
- Custom-triggered (pi-post) runs drop prose_contract/output_style/
  mcp_servers sections; they return on the next user prompt (since
  10-08/09). Mostly cache-neutral (2 breaks, ~$5.4); behaviour gap.
- Edit health: 0/189 malformed. Hard stops: 4 (1 x 503, 3 aborts).
- Counsel: 15 consults, $15.72 (6.3%), 8 revise / 1 stop / 5 proceed.
- Nudges: renew 9 shown, 4 left, 5 kept going (avg 23 more prompts).
  Second window where ignored dominates.
- Constructs: 16 golem runs, 14 passed attempt 1, 2 void (gate inconclusive;
  scope), 1 stale; $45.87, fable 3 runs = $44.84 (two of them repair specs,
  the sol pilot still has no data). 14 sol familiars.
- Recurring messages: ~60 of 320 user turns are one-token decisions (19%).

## Week 43 (2026-10-16 10:00 to 2026-10-26 08:50, 5.5 working days), PHYREXIA

- 43 sessions with turns, 3,743 assistant turns, 323 user turns, 3,484 tool
  calls (116 errors). True $276 (= pi-reported), $0.85/ut ($0.98 with
  counsel). Normal week 10-19..23: $195 + $28 counsel = $45/day. 10-16
  afternoon $80 (sigil + pi-counsel dogfooding).
- Split: cacheRead $101, cacheWrite $128, output $47.
- Models: opus-5.5 $235 (32 sessions), fable-5.1 $22 (3), gpt-6.1-sol $18 (8).
- 1h TTL: premium $45 vs $83 avoided; net +$37.
- Context: 19% of turns >= 200K carried 26% of spend; max 412K. Top session
  $50; none above $100.
- Misses: first 20 (dev-gtm 42-44K, dotfiles/worktrees 22-23K); idle 39
  ($43, avg 149K); compaction 20 ($14, all on resume after 1-95h idle,
  post-compaction ctx 77-96K); unexplained 12 ($14), 10 of them tool-
  description changes (13 events in all, ~$16.60): live
  `~/dev` package edits (counsel `model` param, sigil_flag x3), sigil
  descriptions embedding the current board, codemode's release path.
- Edit health: 0/150 malformed. Hard stops: 4, all aborts.
- Counsel: 30 consults in 18 sessions, $39.44 (14.3% of session spend; week
  42 6.3%), 27 revise / 3 proceed, cache-read share 0%. After pi-counsel
  0.2.0 (10-16 16:47): avg input 36K -> 121K, avg $0.60 -> $1.79. 9
  consults within 60 min of a prior one in the same session ($10.28).
- Nudges: renew 15 shown, 3 left, 12 kept going (avg 15). 14 of 15 fired in
  already-compacted sessions. Third window ignored dominates.
- Constructs: 5 golem runs (4 luna + 1 haiku smoke), 5/5 first attempt,
  $1.14; fable $0. 7 sol + 3 opus familiars. No repair specs.
- Recurring messages: 71 of 323 user turns are one-token decisions (22%);
  sampled, mostly merges/pushes and wording/scope forks.

## Week 44 (2026-10-26 08:50 to 2026-11-01 18:00), PHYREXIA

- 56 sessions with turns, 3,892 assistant turns, 373 user turns, 3,547
  tool calls (156 errors; 112 bash nonzero exit, 20 timeout after the
  classifier fix). True $267 (= pi-reported), $0.72/ut ($0.77 with
  counsel). Weekdays $229 = $46/day; 10-31 $31 (Rex trial).
- Split: cacheRead $97, cacheWrite $132, output $38.
- Models: opus-5.5 $244 (38 sessions), gpt-6.1-sol $13 (15), fable $5 (1).
- 1h TTL: premium $47 vs $99 avoided; net +$52.
- Context: 15% of turns >= 200K carried 26% of spend; max 396K. Top
  session $61 (GTMENG-3938 Summoner, $182 lifetime over 19 days).
- Misses: first 28; idle 50 ($55, avg 142K; 24 at 1-3h); compaction 23
  ($15, avg 82K); unexplained 16 ($19), opus 0.48%, sol 0.27%, 0
  clustered. 4 were the pi-post section flip in one pre-1.2.0 process
  (fixed upstream #10267), 3 sigil description changes (sigil#77).
- Edit health: 0/172 malformed. Hard stops: 6 (3 aborts, 3 transport).
- Counsel: 15 consults in 6 sessions, $20.92 (7.9%), 10 revise / 5
  proceed, cache read 0% with no eligible repeat (5m TTL; one pair 8 min
  apart). Budget cap refused 2.
- Nudges: renew 17 shown, 8 left, 9 kept going (avg 8). First window
  without ignored dominating.
- Constructs: 18 dispatches, 13 sol familiars; 4 haiku golem smoke tests
  (Rex), no production golems.
- One-token decisions: 75 of 372 user turns (20%), flat since the 10-11
  rule.
- Open trial: terra familiars (`-m terra`, gpt-6.1-terra) from 11-02.
  Week-46 audit: compare terra vs sol on edit health, $/turn, and review
  rounds per familiar task (PHYREXIA.md Vessels has the decision rule).

## Week 45 (2026-11-01 18:00 to 2026-11-09 15:43, 8 days incl. weekend), PHYREXIA

- 70 sessions with turns, 5,770 assistant turns, 584 user turns, 5,309
  tool calls (159 errors; 107 bash nonzero, 27 timeout). True $462 (=
  pi-reported), $0.79/ut ($0.87 with counsel). Weekdays $406 = $68/day.
- Split: cacheRead $180, cacheWrite $200, output $82.
- Models: opus-5.5 $316 (57 sessions, $0.67/ut), fable-5.1 $142 (7
  sessions, all switched by hand at start, $1.38/ut), sol $4, terra $0.45.
- 1h TTL: premium $74 vs $253 avoided; net +$179.
- Context: 24% of turns >= 200K carried 31% of spend; max 545K (one
  stacked-PR session, 139 turns >= 400K). Top session $49.
- Misses: first 33; idle 52 ($72, avg 143K); compaction 12 ($11);
  unexplained 16 ($27): 7 superlogical `mcp_servers` description flip
  (fixed 11-09, static description in mcp.json), 4 pi-redact echo
  rewrites (pi-redact#4), 2 sigil board name (sigil#77), 2 pi 1.5.0
  reload, 1 transport. opus 0.13%, fable 0.77%.
- Edit health: 0/141 malformed. Hard stops: 12 (8 aborts, 4 timeouts in
  one internet drop).
- Counsel: 36 consults in 22 sessions, $48.59 (10.5%), 26 revise / 10
  proceed. First cache reads: 2 consults (95K for $0.34, 352K for $0.29).
- Nudges: renew 16 shown, 6 left, 10 kept going; stale 2 (new key).
- Constructs: 15 dispatches (10 luna golems, 3 sol + 2 terra familiars).
  anvil 6 local runs, 5 passed, $0.35; 4 sandbox-lane runs not in anvil
  status (import failed / 403). Terra 2 tasks, both first-review accepts.
- One-token decisions: 136 of 585 (23%), up from 20% after the 11-01
  end-of-step sentence.

## Week 46 (2026-11-09 16:43 to 2026-11-15 11:31 CST, 6 days incl. weekend), PHYREXIA

- 77 sessions with turns, 5,343 assistant turns, 500 user turns, 5,072
  tool calls (167 errors). True $385 (= pi-reported), $0.77/ut ($0.90 with
  counsel). Weekdays 11-10..13 $323 = $81/day.
- Split: cacheRead $146, cacheWrite $157, output $82.
- Models: opus-5.5 $261 (60 sessions, $0.60/ut), fable-5.2/5.1 $122 (10
  sessions, 6 switched by hand at start, $2.14/ut), terra $3 (6).
- 1h TTL: premium $58 vs $134 avoided; net +$75.
- Context: 23% of turns >= 200K carried 34% of spend; max 464K.
- Misses: first 35; idle 30 ($31, avg 119K); compaction 17 ($15);
  unexplained 14 ($17), opus 0.30%: 2 transport retries, 2 prompt
  changes, rest size tax.
- Edit health: opus 0/87, fable 0/25, terra 2/86 (closed the trial).
- Hard stops: 56 (12 aborts, 26 DNS in one outage, 16 timeouts).
- Counsel: 47 consults in 20 sessions, $65.46 (17.0%), 42 revise / 5
  proceed, cache read 0% (no same-model repeat within 5 min; 1h TTL
  modeled worse). Familiars with -C: 6 consults, $7.93.
- Nudges: renew 14 shown, 7 left, 7 kept going.
- Menu shadow: 20 entries from 11-12, 3 proceed.
- Redactions (partial): identifier 57% of tagged values.
- Constructs: 39 dispatches; anvil 23 runs, 19 first-attempt, $4.85.
- Terra trial closed: familiar default back to sol, alias dropped.
- Three reboots; 12 recovery sessions, $39.
- Fix checks (re-run 11-16 over 11-09 15:43..11-16 09:17): superlogical
  `mcp_servers` 0, pi-redact `context` 0 (tool 1/286 = no-redact rate),
  sigil board name 0 after 11-09 16:22; 5 misses ($6.43) from sigil
  feature merges changing tool descriptions (11-15/16). Counsel
  unprompted 52/61 (85%, week 45 42%).

## Week 47 (2026-11-13 18:02 to 2026-11-20 18:02 CET, 7 days incl. weekend), PHYREXIA

- 104 sessions with turns, 8,545 assistant turns, 738 user turns. True
  $526 (= pi-reported), $0.71/ut ($0.81 with counsel); opus-only $0.67/ut.
- Split: cacheRead $217, cacheWrite $216, output $94. 1h TTL net +$97.
- Context: 19% of turns >= 200K carried 30% of spend; max 379K.
- Misses: idle 53 ($61, avg 142K, week 46 30); unexplained 26 ($26,
  opus 0.39%); compaction 30 ($23).
- Fable 3 sessions, $69, triage not architecture.
- Counsel 53 consults, $71.63 (13.6%): before-a-choice trigger stays.
- Menu shadow: 41 proceed, free+other 39%: drop criterion met. Menu wait
  p90 after 2400c8b 22.7 min (before 118 min).
- Familiar not-steered 45% (target < 25% by week 48).
- anvil 24 runs, 12/23 first-attempt pass, $4.11.
- Corrections: 11 candidates, 2 kept by label rule, 6 on reading.

## Week 48 (2026-11-20 13:29 to 2026-11-27 13:29 CET, 7 days, US holiday), PHYREXIA

- 56 sessions with turns, 4,187 assistant turns, 374 user turns. True
  $320 (= pi-reported), $0.86/ut ($0.96 with counsel); opus-only $0.79/ut.
- Split: cacheRead $129, cacheWrite $132, output $59. 1h TTL net +$15.
- Context: 26% of turns >= 200K carried 42% of spend; max 511K (sigil
  console builds in the Summoner).
- Misses: idle 25 ($33); unexplained 19 ($30, opus 0.47%, 0 clustered;
  6 prompt changes, 2 `context_edit`); compaction 11 ($7).
- Fable 1 session, $51, $1.66/ut, operational work.
- Counsel 29 consults, $39.50 (12.3%), 27 revise / 2 proceed.
- Menu wait p90 667 s (n=63): phone push dropped, menu-shadow removed.
- Familiars 8: 4 `-P`, 2 plan, 2 window (1 steered, 1 review-only).
- anvil 7 runs, 6/7 first-attempt pass, $5.66.
- Redactions: identifier 55% of 874 values (allowlist criterion met).
- Corrections: 3 candidates, 1 kept by label rule, 3 on reading (left a
  step to the user or a queue).

## Week 51 (2026-12-13 14:09 to 2026-12-20 14:09, 7 days incl. weekend), PHYREXIA

- 67 sessions with turns, 3,446 assistant turns, 296 user turns. True
  $326 (= pi-reported); opus-only $0.73/ut. Fable familiars $119 (36%).
- Split: cacheRead $108, cacheWrite $157 (write > read), output $61.
  1h TTL net -$4 (first negative; premium $59 vs avoided $55).
- Context: 28% of turns >= 200K carried 34% of spend; max 520K.
- Misses: idle 46 ($47); unexplained 23 ($28; opus 0.65%): 12 ($19)
  pi 1.10 codemode "connecting" flip, 5 ($4) sigil tools added late.
- Hard stops: 15 timeouts in DarkWake (reminder woke a session while
  the Mac slept), 2 x 429, 12 aborts.
- Counsel 10 consults, $11.06 (3.4%), all revise.
- Familiars 15 window, 0 `-P`, not steered 53%.
- anvil 8 runs, 6 passed, 2 void (scope), $3.40.

## Time baseline (2026-12-08 12:17 to 2026-12-22, 14 days), PHYREXIA

First run of the Time section. $548 of the $674 is 12-18 to 12-21, and
four worktrees ran check benchmarks (gtmeng-5708, 5731, 5732, 5739).

- Model 20.4 h (10.7 s per turn, 6,838 turns), tools 19.0 h, typed
  reply gaps under 1 h 17.1 h (385 replies, avg 2.7 min).
- Attended (48 sessions): model 15.3 h, tools 13.5 h. Other (50):
  model 5.1 h, tools 5.5 h.
- Bash 18.0 h of tool time: sleep 4.0 h (229 calls), tests 3.0 h (369,
  avg 29 s), typecheck 2.7 h (244, avg 40 s), git 1.8 h, lookup 1.7 h,
  run 1.4 h, gh 1.2 h.
- Turn shape: 5,576 turns with one tool call, 420 with more than one.
  Lookup runs: 1,280 turns in 414 runs; at most 866 turns (13%) to
  remove.
- Sleep: 54 of 229 call `gh`; 28 chains, 82 turns.
