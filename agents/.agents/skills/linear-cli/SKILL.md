---
name: linear-cli
description: Manage Linear issues from Pi or the shell. Covers the Linear MCP server (preferred in agent sessions) and the linearis CLI (scripts, cron, shell one-liners, fallback). Use for reading, creating, updating, or commenting on Linear issues, projects, and cycles.
allowed-tools: Bash(linear:*), Bash(curl:*)
---

# Linear CLI (linearis)

## Which path to use

**In a Pi session, prefer Linear MCP** (pi's built-in MCP support, server
`linear` in `~/.pi/agent/mcp.json`, exposed as `codemode`: call
`mcp__linear__<tool>` from a `codemode` script; `tool_search` does not
reach it). It is the
workspace-sanctioned agent route now that personal API keys are disabled,
needs no shell key, resolves `assignee: "me"`, and its default payloads are
2-3x smaller than linearis's full-object dumps (measured 2026-09-24: list
8.8 KB vs 23 KB, read 5 KB vs 11 KB; latency equal or better). Trim with
`select: {...}` on `ListIssues`. If the server shows as needing sign-in,
ask the user to run `/mcp login linear` (or `pi mcp login linear` in a
shell); don't try to authenticate for them.

### Linear MCP from codemode (local additions -- keep when regenerating)

The server was rewritten by 2026-12 (183 PascalCase tools; the old
snake_case `list_issues` / `save_issue` / `list_cycles` /
`list_comments` / `whoami` are gone). These are the mistakes sessions
make that the server does not warn about (checked 2026-12-21):

- Tool names: `ListIssues`, `RetrieveEntities` (get one or up to 10 by
  `GTMENG-123`, with comments), `CreateIssue`, `UpdateIssue`,
  `BulkUpdateIssue` (same change on up to 100), `PostComment`,
  `ListCycles`, `ListIssueViews`, `ListProjects`, `ListIssueLabels`,
  `GetCurrentUser`. Signatures: `return await api("ListIssues",
  "UpdateIssue")`; search: `return await api({ query: "cycle",
  namespace: "mcp__linear" })`. `tools.mcp__linear` is the namespace,
  not a callable tool.
- `ListIssues` needs a `view`: `{type: "CustomView", id}`, `{type:
  "Cycle", cycleId}`, `{type: "User", userId, facet: "assigned"}`,
  `{type: "All"}`. No `"me"`: get the UUID from `GetCurrentUser`
  (Vieko: `ed9c0bc0-0e38-44a6-a020-59d2fd7ac474`).
- `filter` uses `$is` / `$not` / `$after` / `$before`:
  `{statusType: {$is: "started"}}`, `{completedAt: {$after:
  "2026-12-13"}}` (calendar date, not a timestamp). The field is
  `statusType` or `status`, never `state`. There is no `number` filter:
  fetch by identifier with `RetrieveEntities`.
- `select: {identifier: true, status: true, ...}` picks fields; an unknown
  field fails with the list of valid ones. The parent is `parentIssue`.
- Read `r.structuredContent` (an object), not `content[0].text` (YAML-ish
  text). Lists are `{totalCount, page: {offset, count}, issues}`: page
  with `skip` until `skip >= totalCount`; there is no `hasNextPage` (max
  `limit` 50).
- List fields (`subIssues`, `comments`) are windowed objects, `{page:
  {totalCount, hasMore}, items}`. `subIssues.length` is undefined: a
  saga check is `subIssues.page.totalCount > 0`.
- Comments: `RetrieveEntities({entities: [{type: "Issue", id}],
  selectByType: {Issue: {comments: {select: {body: true, author: true}}}}})`;
  replies come nested. Give `comments` a `limit` (e.g. 50): without one the
  items can come back empty even when the issue has comments (seen
  2026-12-21). A Slack-synced thread is the root comment whose
  body starts "This comment thread is synced"; reply with
  `PostComment({target: {type: "Comment", id: <root id>}, body})`.
- Writes take UUIDs only: `UpdateIssue`, `BulkUpdateIssue`, `PostComment`
  and relation/parent fields reject `GTMENG-123`. Resolve with
  `RetrieveEntities` first (10 per call; `e.id` is the UUID).
- `UpdateIssue({issue: {id}, cycle: {id} | {type: "current"} | null})`
  sets or clears the cycle. `labels` is delta ops (`[{type: "add",
  labels: [{name}]}]`), not a replacement set.
- `PrepareFileUpload` returns markdown to embed; `CreateAttachmentFromUpload`
  adds it to an issue's Resources.

**Use linearis (the rest of this file) for shell scripts, cron, one-liners in
`bash`, agents without MCP, or when MCP isn't authenticated.** It runs on the
personal key described under auth. The gtm repo's `scripts/linear/*.sh` are
linearis/curl territory; MCP has no shell surface.

The installed `linear` command is **linearis** (https://github.com/czabaj/linearis
lineage; `linear --version` prints a calver like `2026.6.0`), a JSON-output CLI
for Linear.app. It is NOT schpet's `linear-cli`, which this skill previously
documented — command syntax differs (`issues create` vs `issue create`, no
`--description-file`, no `api`/`schema` subcommands).

## Prerequisites & auth

```bash
linear --version        # linearis calver, e.g. 2026.6.0
linear auth status      # authenticated? which source?
```

Token resolution order: `--api-token <token>` flag, `LINEAR_API_TOKEN` env var,
`~/.linearis/token` file (via `linear auth login`).

**On this machine**: 1Password injects `LINEAR_API_KEY` (see
`~/.dotfiles/bash/env.op`), and `~/.dotfiles/bash/.bash_exports` bridges it to
`LINEAR_API_TOKEN`. Interactive shells just work. If a non-interactive context
lacks the bridge, pass `--api-token "$LINEAR_API_KEY"` explicitly. Never write
the token to `~/.linearis/token` (plaintext; 1Password is the source of truth).

**Credential types.** `LINEAR_API_KEY` holds either a personal API key
(`lin_api_*`, the current setup) or an OAuth access token, which the API wants
as `Bearer lin_oauth_*`. The bridge adds the `Bearer ` prefix when the value
isn't a `lin_api_*` key, and linearis sends the header verbatim, so both work
without touching the CLI. The workspace is phasing out personal-key minting;
the OAuth path is `~/.scripts/linear-oauth` (`authorize` once, `refresh` when
expired, `status` to check), which stores tokens in 1Password. If linearis
starts returning 401s, the OAuth token has probably expired: run
`linear-oauth refresh` and reload the shell. Never run it from an agent turn
(it calls `op`, which prompts).

The `scripts/linear/*.sh` helpers in the gtm repo use `LINEAR_API_KEY` directly
against GraphQL with the same verbatim header — they follow whatever the bridge
exports and need no change either.

## Output & identifiers

- All output is JSON. `--compact` for single-line; `--fields <dot-paths>` to
  trim (e.g. `--fields identifier,title,state.name`). **On `list` commands the
  paths must start with `nodes.`** (`--fields nodes.identifier,nodes.title`);
  without the prefix the output is an empty `{}`, not an error.
- Commands accept UUIDs or human-readable identifiers: issue `ABC-123`, team
  key (`GTMENG`), project/label/user names.
- **Do not name git branches from the `branchName` field.** Linear generates it
  from the account's full-name slug plus the full issue title (SCIM prevents
  changing the username), e.g. `viekofranetovic/gtmeng-2433-persist-botid-...`.
  Repo convention is the short form: `vieko/<issue-id>` (e.g. `vieko/gtmeng-878`).

## Command surface

Domains: `issues`, `labels`, `projects`, `cycles`, `milestones`, `documents`,
`files`, `attachments`, `teams`, `users`, `initiatives`, `auth`.

Discovery is built in — prefer it over guessing:

```bash
linear usage                  # overview of all domains
linear issues usage           # detailed per-domain usage (any domain)
linear issues create --help   # flags for a specific command
```

Key issue commands: `list`, `search <query>`, `read <issue>`, `create <title>`,
`update <issue>`, `archive`, `delete`, `relations add/list/remove`,
`discuss <issue>` (start comment thread), `activity`, `discussions`, `reply`,
`resolve`. The top-level `comments` domain is a deprecated facade — use the
`issues` discussion commands.

## Common workflows

```bash
# Find where existing work lives (project, state) before filing
linear issues read GTMENG-2162 --fields identifier,title,project.name,state.name

# Create an issue with a markdown body (no --description-file in linearis —
# write the markdown to a file, then command-substitute; see below)
linear issues create "Title here" \
  --team GTMENG --project Coach --status Triage \
  --description "$(cat /tmp/desc.md)" \
  --relates-to GTMENG-2362 \
  --fields identifier,title

# List my in-progress issues on a team
linear issues list --team GTMENG --assignee vieko.franetovic@vercel.com --status "In Progress" \
  --fields nodes.identifier,nodes.title,nodes.state.name

# Full-text search
linear issues search "account association" --team GTMENG --limit 10

# Comment on an issue
linear issues discuss GTMENG-2362 --body "$(cat /tmp/comment.md)"

# Update state / assignee
linear issues update GTMENG-2362 --status "In Progress" --assignee vieko.franetovic@vercel.com
```

## Markdown content

linearis has **no file-based flags** (`--description-file` / `--body-file` do
not exist). For multi-line markdown, write to a temp file and pass
`--description "$(cat /tmp/desc.md)"` / `--body "$(cat /tmp/comment.md)"`.
This preserves newlines and avoids shell-escaping issues; the file content is
data, not re-evaluated by the shell. Avoid heredocs inline in the command —
they mangle easily in agent harnesses.

## Raw GraphQL fallback

linearis has **no `api`/`schema` subcommands**. For queries the CLI doesn't
cover, hit the API directly:

```bash
curl -s -X POST https://api.linear.app/graphql \
  -H "Content-Type: application/json" \
  -H "Authorization: $LINEAR_API_TOKEN" \
  -d '{"query": "{ viewer { id name } }"}'
```

For queries with variables, build the JSON body with `jq -n` to avoid escaping
pitfalls:

```bash
jq -n --arg term "onboarding" '{query: "query($term: String!) { searchIssues(term: $term, first: 10) { nodes { identifier title } } }", variables: {term: $term}}' \
  | curl -s -X POST https://api.linear.app/graphql \
      -H "Content-Type: application/json" \
      -H "Authorization: $LINEAR_API_TOKEN" \
      -d @-
```

## Known quirks (local additions — keep when regenerating)

- **Any single argument of ~1000+ bytes gets the process SIGKILLed on PHYREXIA**
  (`Killed: 9`, exit 137, within 50 ms, before any network call; `--help` dies
  too). Not linearis-specific: `node <script.js> <arg >= ~1023 bytes>` is
  killed at exec while `node -e`, python, and curl are untouched, which points
  at an EDR exec rule (SentinelOne is installed). Symptom in practice: a long
  `--description "$(cat file.md)"` / `--body "$(cat file.md)"` produces no
  output and nothing is created or updated. Workaround: keep CLI text under
  ~900 bytes, or send long markdown via the raw GraphQL fallback with
  `jq --rawfile` (curl carries the body, not argv):

  ```bash
  jq -n --arg id GTMENG-1234 --rawfile desc /tmp/desc.md \
    '{query: "mutation($id: String!, $desc: String!) { issueUpdate(id: $id, input: { description: $desc }) { success } }", variables: {id: $id, desc: $desc}}' \
    | curl -s -X POST https://api.linear.app/graphql -H "Content-Type: application/json" -H "Authorization: $LINEAR_API_TOKEN" -d @-
  ```

  `issueCreate(input: { teamId, title, description, assigneeId, parentId, stateId })`
  and `commentCreate(input: { issueId, body })` take the same shape; `id` on
  `issueUpdate` accepts the identifier. Verify with `linear issues read <id>
  --fields description`.

- **`--assignee` resolves by exact `displayName`, then email, then UUID.**
  `vieko`, `me`, and the full name `"Vieko Franetovic"` all return `User
  "..." not found` (linearis 2026.6.0) because none is the displayName.
  Email is the reliable human-readable form; the UUID also works:

  ```bash
  linear issues update GTMENG-1234 --assignee vieko.franetovic@vercel.com
  # or: --assignee ed9c0bc0-0e38-44a6-a020-59d2fd7ac474  (Vieko's UUID)
  ```

  There is no `linear users me`; the `users` domain takes no positional arg.
  `--project` accepts the project UUID reliably; names may work but the UUID
  is the safe path.
- **`linear projects list` fails with `Query too complex`** in this workspace
  even with `--fields name` (too many projects; no `--team` filter). Find a
  project via GraphQL instead:

  ```bash
  jq -n '{query: "{ projects(filter: { name: { containsIgnoreCase: \"index\" } }, first: 10) { nodes { id name state teams { nodes { key } } } } }"}' \
    | curl -s -X POST https://api.linear.app/graphql -H "Content-Type: application/json" -H "Authorization: $LINEAR_API_TOKEN" -d @- | jq -c '.data.projects.nodes[]'
  # GTMENG "Index" project: 7f53b968-16db-4a15-aa8f-27fae00dc5d5
  ```

- **Only one `linear` binary should be on PATH.** schpet's `linear-cli` was
  installed via Homebrew alongside linearis until 2026-07 (shadowed, but
  `which -a linear` showed both). It is not in any Brewfile, so it will not
  come back; if `which -a linear` ever lists `/opt/homebrew/bin/linear` again,
  `brew uninstall --formula linear`.
- **Auth misses look like "No API token found"** even when `LINEAR_API_KEY` is
  set — linearis only reads `LINEAR_API_TOKEN`. The dotfiles bridge fixes
  interactive shells; pass `--api-token "$LINEAR_API_KEY"` elsewhere.
- **`--fields` with a path into a nullable object** (e.g. `project.name` on an
  issue with no project) can produce output `jq` chokes on if you assume shape —
  handle nulls in your jq filter.
- **Linear ORs the keys of an object inside `or`.** `or: [{ assignee: me },
  { creator: me, team: GTMENG }]` matched every GTMENG Triage issue (79
  instead of 5, 2026-11-19). Wrap multi-key branches in an explicit `and:
  [{ creator }, { team }]`, the way saved views store them. A top-level
  `or` next to sibling filters also dropped a matching issue once; when a
  count matters, split the query in two.
- **Verify writes with a fresh read** (`linear issues read <id>`) when a
  mutation matters — cheap insurance, and read-replica lag of a few seconds has
  been observed on the API.

## Vieko's views and cycles (local additions)

The workflow is seven personal views in Linear (not in any repo) plus
GTMENG's two-week cycles. The view descriptions in Linear are the spec;
keep them in sync with this table when a filter changes.

| View | Shows | Target |
|---|---|---|
| Inbox `f7de0253-e0a4-4ff3-9bda-26fb85d90280` | Triage issues created by or assigned to me | 0 |
| Unsorted `e0fd5f4a-80ca-45bf-b025-f4eb7c303559` | Open leaves (Todo, Backlog, started; not VULN) with no priority or no project | 0 |
| Next `8d9dcb66-1901-4595-9738-a06563d1b79a` | Prioritized Todo leaves in the current or next cycle | ~10 |
| Active `23606cc0-ebd9-48cc-b671-839c7e4ad6db` | Started leaves, not VULN | - |
| Sagas `4f99528b-1ca9-4b19-89e5-0dc877aea93f` | My parents with open sub-issues | - |
| Backlog `8fe866ae-0b0f-467c-9f80-7e2f98e2ea76` | Planning pool: Backlog state, plus Todo with no cycle | - |
| Vulns `d0bf8691-c0cb-4491-8088-dc88c7fc1994` | Open VULN findings (Verify Fix waits on security) | - |

- **Started work joins the active cycle (decided 2026-11-18).** GTMENG
  has cycle auto-add off, and most of my issues are filed and done in a
  day, so before this rule the cycle charts showed about 3% of my work.
  When you move one of my GTMENG issues to a started state, or file one
  and do it in the same session, set `cycle` to the active cycle
  (MCP `UpdateIssue` takes `cycle`). After a merge, the agent checks the
  merged issue through MCP (`pr-merge.sh` only names it), and `linear-cycle-sync.sh --apply`, run once a day from the first login shell (`.bash_profile`), sweeps the rest (started,
  or completed since the cycle began; no saga parents). Backlog and
  unstarted Todo stay out: putting planned Todo work into the current or
  next cycle is a planning call, so propose it, do not add it without Vieko.
  At cycle end, move each unfinished issue to the next cycle or back to
  Backlog.
- **Fill in new issues when you create them.** An issue filed for me
  gets a priority and a project at creation, so it does not land in
  Unsorted (36% of 143 issues filed 11-04 to 11-18 had no priority).
  Use the project of the code it touches (Index, Lead, Event-Driven GTM,
  GTM Workflows; monorepo platform, CI and DB work goes in Misc). Three
  or more related issues get a parent issue (a saga), not a flat list.
  When the right priority or project is unclear, set your best guess and
  say so in the reply, rather than leaving it empty.
- **Grooming** is the `/groom` prompt (`/groom close` at cycle end): it
  reads every view, proposes, and applies only what Vieko picks.
- **Views are writable only through GraphQL.** Linear MCP lists views
  (`ListIssueViews`) and their issues (`ListIssues` with `view: {type:
  "CustomView", id}`), but `UpdateIssueView` is not tested here, and it returns metadata, not
  filters. Read `customView(id) { filterData issues { nodes { ... } } }`;
  write `customViewUpdate(id, input: { filterData, description })`. Cycle
  filters use `cycle: { or: [{ isActive: { eq: true } }, { isNext: { eq: true } }] }`
  and `cycle: { null: true }`.
- **Priority numbers**: 0 none, 1 urgent, 2 high, 3 medium, 4 low. A "P0"
  in raw API output means no priority, not urgent.
- **Replying to an Ask reaches Slack only inside the synced thread.** The
  root comment "This comment thread is synced to ... Slack" has
  `syncedWith { service }` set. Post the reply with `commentCreate(input:
  { issueId, parentId: <that root id>, body })`. MCP: `PostComment({target: {type:
  "Comment", id: <root id>}, body})`. A top-level comment (target the
  Issue) stays in Linear only. Replies post
  as Vieko, so draft them and get approval first; `@displayName` in the
  body resolves to a mention.

## Writing Style: Comments vs Descriptions (local additions)

The *description* is the canonical spec — put durable scope/design there.
*Comments* are the decision trail (decisions, deltas, answers), not a place for
analysis that really belongs in the description. Lead with the decision (BLUF:
first line = takeaway / next action). Right-size to stakes: an ack is one line;
a real fork (architecture, scope split) is verdict + 2–3 bullets + links — never
an essay. Keep only the 1–2 non-obvious facts a future reader (human or agent)
can't quickly re-derive, and cite files/IDs (`webhook/route.ts:565`,
`GTMENG-1768`) over re-explaining. Long comments get skimmed past or truncated
and cost agents context to re-ingest.
