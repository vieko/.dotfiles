---
description: Load a Linear issue and warm up context, then stop for direction
argument-hint: "<GTMENG-1234 | 1234 | linear.app URL> [extra context]"
---
Load Linear issue `$1` and warm up context. Do not start implementing; end with a
short report and wait for direction.

**Normalize the reference first.** `$1` may be a full identifier (`GTMENG-1234`),
a bare number (`1234`, assume team `GTMENG`), or a Linear URL
(`https://linear.app/vercel/issue/GTMENG-1234/<slug>`, take the `TEAM-N` path
segment). Use the normalized `TEAM-N` everywhere below. Anything after `$1` in
`$@` is extra context from me (a spec path, a constraint); read it too.

**Gather** (the `linear-cli` skill has the Linear MCP gotchas and the
`linearis` fallback):

1. Read the issue with Linear MCP from one `codemode` script:
   `mcp__linear__RetrieveEntities({ entities: [{ type: "Issue", id }],
   selectByType: { Issue: { identifier: true, title: true, status: true,
   assignee: true, project: true, labels: true, description: true,
   parentIssue: true, subIssues: { select: { identifier: true, title: true,
   status: true } }, relations: true, comments: { select: { body: true,
   author: true } } } } })`. Read each
   related or parent issue that the description or comments point at, at
   least its title, state, and description. If MCP is not authenticated, use
   `linear issues read TEAM-N` (fall back to `--api-token "$LINEAR_API_KEY"`
   if `LINEAR_API_TOKEN` is unset).
2. Prior art on this machine: `rg -n -o ".{0,160}(TEAM-N|team-n).{0,240}"
   .bonfire/index.md .bonfire/index-archive.md 2>/dev/null` (the lines there
   run to several KB; the `-o` window keeps a hit to one screen line),
   `git branch -a | rg -i "team-n"`, `ls ~/dev/*-worktrees* 2>/dev/null | rg -i
   "team-n"`, `gh pr list --search "TEAM-N" --state all --limit 5`, and
   `ls ~/scratch | rg -i "team-n"` for specs, handoffs, or notes.
3. Only then find the code the issue points at. When the `scout` tool is
   available, hand it the reading: one task per area, each with the issue
   text and the question (a scout has not seen this conversation). Work from
   its reports and open only the cited lines the approach depends on. Without
   `scout`, read enough yourself to know where things live and what already
   exists. Skim, do not audit.

**Report** (compact; I know the codebase):

- Title, state, assignee, project, labels; one-line scope in my words.
- Description asks, then comment asks, numbered separately when they differ.
- Existing artifacts found in step 2 (branch, worktree, PR, spec, bonfire notes)
  with paths.
- Where things live: the 3-6 files that matter.
- Open questions or ambiguities that would change the approach.
- Your recommended session shape: inline, familiar (brief), or golem (spec +
  gate), with one sentence why.

End with lettered options for the next step, the recommended one marked.
When the open questions would change the approach, include "check the plan
with counsel" as one of them.

Then stop and wait.
