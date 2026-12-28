# Agent Maintenance Notes

Rarely-needed procedures for the agent tooling on this machine. Referenced
from `~/.pi/agent/AGENTS.md`.

## Where Pi is installed (managed install)

Since 1.0.1 Pi runs from the pi.dev managed install, not global npm (npm
dropped its shrinkwrap in 1.0.1, so `npm i -g` no longer pins transitive
deps). Layout:

- `~/.pi/agent/install/releases/<version>/` holds a release with its own
  pinned `node_modules`; `~/.pi/agent/install/current-version` names the
  active one. `pi-ai`, `pi-tui`, etc. are hoisted to that release's
  `node_modules/@earendil-works/`, not nested under `pi-coding-agent`.
- `~/.pi/agent/bin/pi` is the launcher; `~/.local/bin/pi` symlinks to it.
  `type -a pi` should list only those (plus `~/.local/share/../bin/pi`, the
  same file). A `~/.npm-global/bin/pi` means a stray `npm i -g` -- remove it
  with `npm rm -g @earendil-works/pi-coding-agent`.
- `pi update` is the whole upgrade path. Since 1.1.0 it prunes
  `releases/` to the new version and the one it updated from, so the
  previous release stays on disk for diffing changelogs and catalogs.
  After an update, run `/pi-update`; its type and catalog check is
  `~/.scripts/pi-typecheck.sh [version]` (extensions, pi packages and
  anvil against the new release's types, plus the gateway catalog diff).
  Older directories left over from pre-1.1.0 updates are safe to `rm -rf`
  (never the one `current-version` names). The installer
  (`curl -fsSL https://pi.dev/install.sh | sh`) also offers reinstall /
  uninstall / migrate-from-npm.

Anything that hardcodes the old `~/.npm-global/lib/node_modules/...` path
should resolve through `current-version` instead (the session-audit
`audit.mjs` catalog lookup does).

## Refreshing Pi's model catalog

Pi (0.80.8+) keeps a dynamic model catalog in `~/.pi/agent/models-store.json`
(machine-local, gitignored). `/model` refreshes it in the background, but if a
newly added gateway model isn't showing up, force an immediate refresh with:

```
pi update --models
```

No pi/extension update happens — catalog only.

Since 0.82.0, `/model` also reloads `models.json` when the picker opens, so
edits to custom model config (routing pins, cost overrides) take effect
without restarting Pi. Restart is only needed for `settings.json` changes
(e.g. `enabledModels` after re-running `setup-pi.sh`).

## Adding a Claude model to the gateway overrides (`models.json`)

Pi's `vercel-ai-gateway` catalog entries for Claude carry only
`allowEmptySignature` / `forceAdaptiveThinking`. The native `anthropic`
entries carry more, and because our overrides pin routing to
`only: ["anthropic"]` the transport is the real Messages API, so the native
flags hold. When a new Claude model lands, copy its native compat onto the
gateway override in `pi/.pi/agent/models.json`:

```bash
cd ~/.pi/agent/install/releases/"$(cat ~/.pi/agent/install/current-version)"/node_modules/@earendil-works/pi-ai/dist
node --input-type=module -e 'import * as m from "./models.generated.js"; console.log(JSON.stringify(m.MODELS.anthropic["claude-<id>"].compat))'
```

The override needs, as of pi 0.87:

- `promptCache: { short: 300, long: 3600 }` -- without it cache warming
  (`cacheWarming` in settings) is inert for the model ("cache lifetime
  unavailable" in `/session`).
- `compat.supportsStrictTools: true` -- strict tool sampling is the pi
  default since 0.86 but only goes out when the model advertises it
  (pi#9212 malformed-edit fix).
- `compat.supportsEagerToolInputStreaming: false` on **sonnet-5 only**,
  as an A/B started 2026-09-22. ~11% of sonnet edit calls arrive as
  `edits:[{}]` with output tokens proving the body was generated (transit
  truncation, not sampling; strict did not move it: 12.3% -> 10.7%). With
  this off, pi sends the `fine-grained-tool-streaming` beta instead of
  per-tool `eager_input_streaming`. Judge at the next session audit
  (sonnet-edits script); drop the override if the rate does not fall.
- `compat.supportsMidConvoSystemMessages` + `supportsMidConvoToolChanges`
  when the native entry has them -- turns prompt-section and tool-set changes
  (e.g. a pi-prose `/style` switch) into a small system patch instead of a
  full-prefix rewrite. Measured on fable-5.1: cacheWrite 14337 -> 50.
- `compat.supportsMidConvoEffort` when the native entry has it.
- `compat.vercelGatewayRouting: { only: ["anthropic"], order: ["anthropic"] }`
  -- enforced by `extensions/gateway-routing.ts` until pi#9211 lands.

Do not copy `supportsMidConvoEffort` onto gateway `openai/*` overrides, even
though pi 1.3.0's native OpenAI entries carry it. The gateway serves GPT-6
over `anthropic-messages`; with the flag, pi pins the request effort to
`high` and sends the level only as an in-conversation `output_config`
marker, which the gateway ignores for OpenAI upstreams (probe 2026-10-16:
marker-low out-thought request-low). The cache then "holds" across a
Shift+Tab change only because effort never changes.

Anvil keeps its own copy of this overlay in
`~/dev/anvil/packages/core/src/node/model-resolver.ts` (`withGatewayCompat`);
update both. Verify with a `-ne` probe that logs `ctx.model` on
`session_start` using `--provider vercel-ai-gateway --model <id>` (without
`--provider`, `anthropic/<id>` resolves the provider prefix, not the gateway).

## Updating pinned git packages in Pi (pi-post)

Applies to hosts that run the pins. PHYREXIA loads the `~/dev` checkouts
instead (see "Pi packages run from `~/dev` on PHYREXIA" below) and skips this.

Pi packages pinned via the `packages` array in `~/.pi/agent/settings.json`
(e.g. `git:github.com/vieko/pi-post@vX.Y.Z`) are cloned to
`~/.pi/agent/git/<host>/<path>`. Two gotchas when bumping the pin:

1. **Editing the pin in settings.json does NOT move the clone.** Pi's startup
   package resolution loads existing git clones as-checked-out and only
   reconciles a pinned ref via `pi update` / `pi install` — restarting Pi
   will silently keep running the old version. After changing (or to change)
   the pin, run:

   ```
   pi install git:github.com/vieko/pi-post@vX.Y.Z
   ```

   Idempotent: writes the settings pin, fetches + hard-resets the managed
   clone to the tag, and runs `npm install` in it. Verify with
   `git -C ~/.pi/agent/git/github.com/vieko/pi-post log --oneline -1`.

2. **Already-running sessions keep the old code.** Extensions load at session
   start; only sessions started after the reconcile get the new version.

Release procedure for pi-post itself (bump, tag, npm publish via OIDC) is in
the repo: `~/dev/pi-post/docs/releasing.md`.

## Pi MCP servers (`~/.pi/agent/mcp.json`, machine-local)

Pi uses its built-in MCP support (pi >= 0.99). `pi-mcp-adapter` was
retired 2026-09-29 (dotfiles `26d2d1e`); if a startup warning says an
extension registers `/mcp` and the built-in was skipped, the adapter is
still installed: `pi remove npm:pi-mcp-adapter`.

Server config is **not in dotfiles** because the Index entry carries a
Vercel deployment-protection bypass token. On a new host, create
`~/.pi/agent/mcp.json` by hand:

```json
{
  "mcpServers": {
    "linear": {
      "description": "Linear issues, projects, cycles, comments, and documents for the Vercel workspace (OAuth; resolves assignee \"me\").",
      "url": "https://mcp.linear.app/mcp",
      "oauth": { "scope": "read write" }
    },
    "index": {
      "description": "Index: Vercel internal knowledge graph of people, teams, projects, and docs (via mcp-remote; first call opens Okta login).",
      "command": "npx",
      "args": [
        "--yes", "--registry=https://registry.npmjs.org", "mcp-remote@0.1.38",
        "https://index-p6x988u8l.vercel.tools/eve/v1/mcp",
        "--header", "x-vercel-protection-bypass:<token>"
      ],
      "timeout": 180,
      "exposure": "direct"
    }
  }
}
```

- **Linear**: OAuth via dynamic client registration. `pi mcp login linear`
  opens the browser; tokens land in `~/.pi/agent/mcp-auth.json`. Default
  `codemode` exposure is deliberate (89 tools as of 2026-12-10); the
  model looks tools up with `api("linear", { query })` (pi >= 1.9.0) and
  calls `mcp__linear__<tool>` from `codemode` scripts. `tool_search` is
  only active for `deferred` servers, so it does not reach Linear. Add a
  `toolExposure` block to declare hot tools directly.
- **Index**: the `<token>` is the Index project's protection-bypass secret
  (Vercel dashboard, or copy from PHYREXIA's file). Goes through `mcp-remote`
  over stdio because native HTTP clients cannot carry the bypass header
  across every OAuth request (Cameron, 2026-08-19). mcp-remote owns the Okta
  flow and stores tokens in `~/.mcp-auth`; the first Index tool call opens
  the browser. Never `pi mcp login index`.
- `description` (pi >= 0.99.2) is the one-liner that lists the server in
  the system prompt and the text tool search ranks the server's tools by.
  With codemode on (`+codemode` in `settings.base.json`), pi >= 1.9.0
  lists a connected server in the `codemode` section as a namespace;
  servers not yet connected stay in `mcp_servers`. Without it pi falls back to the first line of the server's own
  instructions, which for Linear is a formatting note, not a summary.
- Verify with `pi mcp list` (exit 0 = every enabled server connected).
  Running sessions pick up config changes on `/reload`.

**Migrating a host that still runs the adapter** (adapter-schema
`mcp.json` uses `requestTimeoutMs`, `auth: "oauth"`, `lifecycle`,
`settings`; the built-in rejects those keys): `pi remove
npm:pi-mcp-adapter`, rewrite `mcp.json` to the shape above (`requestTimeoutMs`
ms -> `timeout` s), `pi mcp login linear`, `pi mcp list`, then delete
`~/.pi/agent/mcp-cache.json` and the adapter's keychain item
(`security delete-generic-password -s pi-mcp-adapter.oauth`).

## vercel-plugin skills path (`current` symlink)

The vercel-plugin skills (35 of them, ~4K tokens of descriptions) load
per project, not globally. Until 2026-10-11 `settings.base.json` listed
them for every session; a dotfiles session has no use for `eve`,
`microfrontends`, or `flags-sdk`. Opt a repo in with a gitignored
`.pi/settings.json` (Pi combines project and user resource lists):

```
mkdir -p <repo>/.pi && cat > <repo>/.pi/settings.json <<'EOF'
{
  "skills": [
    "~/.claude/plugins/cache/claude-plugins-official/vercel/current/skills"
  ]
}
EOF
```

`~/dev/gtm` has one (its `.gitignore` already covers `.pi/`). Since
2026-12-28 it lists only `vercel-sandbox`: in the 14 days before, that was
the only one of the 37 skills any session read. Add a folder name after
`skills/` to load one more. The path
ends in a stable `current` symlink, not a version directory:

```
~/.claude/plugins/cache/claude-plugins-official/vercel/current/skills
```

(The plugin's own dev skills under `current/.claude/skills` are intentionally
NOT loaded globally — their trigger words are too generic, e.g. `release`.
Re-add that path in a per-project `.pi/settings.json` when actively working
on vercel-plugin itself.)

`current` -> the installed version dir (e.g. `0.43.0`), so the project
settings never change on a plugin bump. BUT the symlink lives inside the
plugin-managed cache: a plugin update creates a new version dir and removes
the old one, which leaves `current` dangling (or clobbers it). Symptom: the
skill set shrinks at startup with no error.

This now self-heals in two places (both act only when `current` is missing
or dangling):

- `bash/.bash_profile` — every login shell.
- `pi/.pi/agent/setup-pi.sh` — covers fresh-machine bootstrap.

Manual fix, if ever needed before a login shell runs:

```
cd ~/.claude/plugins/cache/claude-plugins-official/vercel
ln -sfn "$(ls -d [0-9]* | sort -V | tail -1)" current   # newest version dir
```

Caveat: `current` is NOT tracked in dotfiles (it lives in the runtime cache);
on a fresh machine it appears after the plugin installs + the next login
shell or `setup-pi.sh` run.

## Pi packages run from `~/dev` on PHYREXIA

`pi/.pi/agent/hosts/packages.phyrexia.json` replaces every shared pin
(pi-prose, pi-post, pi-counsel, pi-redact) with its `~/dev`
checkout, plus sigil, so this machine runs the working copies. Consequences,
the same as for anvil below:

- **Keep each `~/dev/<package>` on `main`.** A branch checked out there is
  what every new pi session (and `/reload`) on the machine loads, half-done
  work included. Do feature work in a worktree, as for any repo.
- **A release does not touch this machine.** After merging, the update here
  is `git -C ~/dev/<package> pull` and `/reload`; the tag and pin bump are
  for the other hosts.
- **pi-post's CLI follows the loaded copy.** The extension re-points
  `~/.pi/agent/post/bin/pi-post` at `~/dev/pi-post/bin/pi-post.mjs` on load.

Hosts without the fragment still run the pinned releases; test in-flight
changes there with `pi -ne -e <path to extension>`, or add the fragment.

## Anvil runs from the working tree, not a global install

`~/.scripts/anvil` (dotfiles `scripts/.scripts/anvil`) execs
`node --conditions=anvil-source ~/dev/anvil/packages/cli/src/bin.ts`, so the
`anvil` every human and agent sees is whatever `~/dev/anvil` has checked out.
No build, no reinstall, no version skew. Consequences:

- **Never `npm i -g @vieko/anvil` on a machine with the checkout.**
  `~/.npm-global/bin` precedes `~/.scripts` in PATH, so a global install
  shadows the shim and pins the machine to a stale release. It happened
  2026-08-05 and again 2026-09-21 (both times as a workaround for anvil#39,
  which the `anvil-source` condition fixed). Check with `type -a anvil`: only
  `~/.scripts/anvil` should be listed. Undo with `npm rm -g @vieko/anvil`.
- **Cutting an anvil release does not touch this machine.** The tag exists
  for chaos-without-checkout, CI, and `npx`; after merging to `main`, the
  update here is `git -C ~/dev/anvil pull`.
- **A pi SDK bump needs a scoped npm override.** If a merge bumped
  `@earendil-works/*`, follow the pull with
  `npm_config_min_release_age=0 npm ci && npm run build` in `~/dev/anvil`.
  Plain `npm ci` fails with ETARGET for two days after a pi release: the
  `min-release-age-exclude` glob is ignored at extract time when the
  lockfile has no `resolved` URLs (npm/cli#9715). Never put the override
  in an `.npmrc`; scope it to that one command and check the lockfile
  stays unchanged.
- **Keep `~/dev/anvil` on `main`.** File-touching anvil work goes in
  `~/dev/anvil-worktrees/<branch>` like any other repo; a WIP branch checked
  out in `~/dev/anvil` is what every golem on the machine runs.
- The pi packages (pi-prose, pi-post, pi-counsel, pi-redact) load
  through pi's `packages` array: from `~/dev` on PHYREXIA (see "Pi packages
  run from `~/dev` on PHYREXIA" above), as pinned releases elsewhere, where a
  release plus pin bump is the update path.

## Anvil worktree footguns (gtm)

Learned on GTMENG-3352 (2026-09-17). Both cost a wasted dispatch.

- **fnm's default Node must be a release build.** A fresh anvil worktree
  runs `pnpm install`, which rebuilds `better-sqlite3` from source against
  headers that nodejs.org does not publish for alphas (404, `ELIFECYCLE`,
  run dies before the agent starts). Resolved 2026-09 by setting
  `fnm default 24.21.0` and uninstalling the 26.x alpha. Two things keep it
  fixed: do not `fnm install` a pre-release, and remember that
  `FNM_RESOLVE_ENGINES=true` resolves gtm's `"node": ">=18"` to the
  *newest installed* version, so any alpha on disk wins inside the repo
  regardless of `fnm default`. If one is needed temporarily, pin a release
  Node into the golem's tree at dispatch instead:
  `summon-golem.sh -e "PATH=$HOME/.local/share/fnm/node-versions/v24.21.0/installation/bin:$PATH" ...`.
- **`agents/feedback` contracts must be hermetic per file.** Server modules
  there `import 'server-only'` (throws under vitest) and pull in clients that
  parse env at import (`@/lib/db`, `product-categories/cache`,
  `search/request-candidates`, `request-completion/flag`). A frozen contract
  that imports one of them needs `vi.mock('server-only', () => ({}))` plus
  stubs for those seams, the same way the sibling `*.test.ts` files do. If
  the contract does not stub them, the golem will "fix" it by editing
  `vitest.config.ts` (out of scope, run void) or by lazy-importing the
  clients in production code (in scope, wrong).
- **A sweep that may add a workspace dependency needs `--scope pnpm-lock.yaml`.**
  `pnpm add` in a package rewrites the root lockfile; without the scope
  entry the run voids on a change the spec required. Verify each target
  package's `package.json` for the dependency before writing "already
  depends on X" into a spec.
- **A lint-only gate does not prove a new import resolves.** eslint never
  resolves workspace packages; a file can import `@repo/shared` from a
  package that does not depend on it and lint green. `tsc` and the test
  runner both fail on it. When a sweep adds imports to a package, its gate
  needs `check-types` (or `test`) for that package, not just `lint`
  (#3776: `agents/revoa` shipped to CI missing the dep).

## Sandbox golem lane

The sandbox lane is the default of `summon-golem.sh` since dotfiles#73
(2026-12-17). The wrapper calls `scripts/sandbox/golem-request.mjs` with the
anvil arguments it got; that script writes the controller's request (below)
or names the reason the run goes to the Mac instead. Reasons: no `--verify`
gate (anvil detects a gate only on the Mac), a flag the controller does not
pass on (`--effort`, `--link`, `--no-install`, `--no-baseline`,
`--gate-crash-pattern`, `-q`), a private repo outside `vercel/*`, a
`vercel/*` repo not in `ANVIL_SANDBOX_GH_STS_REPOS` (default `vercel/gtm`),
uncommitted tracked changes, `-n` above 5, a gate with a host path, or a
`--contract` that no gate refers to at `.anvil-input/<name>` (the controller
seeds contracts there, not at their repo path). The wrapper prints the
lane, and `~/scratch/logs/summons.log` gets `lane=` (plus `why=` for a
fallback) on the dispatch line and a `kind=golem-result ... lane= exit=
passed=` line on every exit. `--sandbox` refuses instead of falling back;
`--local=<why>` skips the sandbox and logs `why="--local: <why>"`; a bare
`--local` is refused, so every Mac run says why. Generated requests set `rebuildSnapshot: true`
(a repo with no exact or near snapshot gets one built on first use),
`vcpus` from `ANVIL_SANDBOX_VCPUS` (default 4, and 8 for vercel/gtm: its
type-check gate is killed for memory at 4 vCPU / 8 GB) and `timeoutMs` from
`ANVIL_SANDBOX_TIMEOUT_MS` (default 2 hours). The controller still refuses
some runs after dispatch starts (an exit 4 before any sandbox spend); the
ping quotes why, and the summoner reruns with
`--local='<cause>'`. The controller appends a "Sandbox run" note to the
spec: no network, skip `git fetch` and installs even when AGENTS.md asks. It runs the controller in
`scripts/sandbox/anvil-sandbox.mjs`, not anvil-side orchestration. This lane is
live since the GTMENG-4177 replay of 2026-11-09 (ledger on anvil#59), and went
per-repo in anvil#63: snapshots are built and selected per repository (by
`repo` + lockfile hash in the registry, not one environment-pinned id), the
GitHub clone credential is optional (public repos clone anonymously; the
private non-`vercel/*` credential case is still out of scope), and the
builder detects pnpm or npm from the target repo instead of assuming pnpm. It
creates a snapshot only when a request says `rebuildSnapshot: true`, and never
a Vercel project. Tests run with `npm test` in `scripts/sandbox` (after
`npm install` there) or `node --test scripts/sandbox/anvil-sandbox.test.mjs
scripts/sandbox/snapshot-registry.test.mjs scripts/sandbox/snapshot-toolchain.test.mjs`;
a bare directory argument is a module path on Node 24, not a glob.
`golem-request.test.mjs` has no dependencies and runs in `.githooks/checks.sh`.

### Required configuration and request

The dispatching shell must provide `AI_GATEWAY_API_KEY` and `VERCEL_TOKEN`
(when unset, the controller uses the `vercel login` CLI auth store),
plus `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`; their values must match
`teamId` and `projectId` in the request. `ANVIL_SANDBOX_SNAPSHOT_ID` and the
request's `snapshotId` are optional (anvil#63): when the request sets
`snapshotId`, it must still match `ANVIL_SANDBOX_SNAPSHOT_ID`, and the
pre-check below runs as before; when it is absent, the pre-check is the
selection -- the controller picks the newest registered snapshot for the
request's repo slug and fork lockfile hash itself. In `--sandbox` mode the
generated runner (and the request builder) source `~/private/lanes/sandbox-golem.env` (override the
path with `ANVIL_SANDBOX_LANE_ENV` at summon time) before any `-e` export,
so the team and project ids no longer need `-e`; a missing file is skipped.
The two credentials come from the login shell that executes the runner (the
wrapper does not write values into the runner). `ghStsPolicy`
in the request is also optional: when present, the GitHub clone credential is
minted at dispatch from the linked Vercel development project's OIDC identity
via gh-sts, scoped to the requested repository with `contents: read` only,
and the minted credential is short-lived (one-hour lifetime); the controller
rejects it unless at least ten minutes remain for setup. When `ghStsPolicy` is
absent, no gh-sts call is made at all and the clone runs anonymously over
https -- that only reaches public repos, and an unreachable repo with no
policy fails with an error naming the credential gap rather than a generic
probe failure. No GitHub token is configured in the environment, request,
`-e`, snapshot, or remote environment. The controller mints at most once per
dispatch and never retries a denial: gh-sts bans a
source IP after repeated policy denials with no decay. `PI_SESSION_ADDRESS`
is captured by the wrapper for the completion ping and exported to the
controller as `ANVIL_SUMMONER_ADDRESS` (provenance only); it is not copied
to the sandbox.

One-time local setup: run `vercel login`, then run
`cd ~/.dotfiles/scripts/sandbox && vercel link` and link this directory to the
`vieko-constructs` project in the `vercel-internal-playground` team (named
`vieko-golem-sandbox` until 2026-12-02; the project id is the same). The
controller runs OIDC lookup from `scripts/sandbox`, so linking only the repo
root or a caller's unrelated project is not sufficient. The required gh-sts
policy id is `vieko-constructs-development`; it is tracked in
vercel/infra #42514. Do not retry a 403 or otherwise repeat a policy denial:
repeated denials have no decay and can ban the source IP.

`golem-request.mjs` writes the request under
`~/scratch/logs/golem-<name>-<ts>.request/`. To write one by hand instead,
point `ANVIL_SANDBOX_REQUEST` at it before running `summon-golem.sh`. It contains only the controller's
allowlisted inputs: `repoUrl`, `forkSha` (40-hex commit), `specPath` (relative
to the request file), `gate` (non-empty commands), `scopes`, `contracts`
(relative request-local files), `model`, optional `ghStsPolicy` (safe policy
identifier; see above), optional `gateTimeout` (default `600s`), optional `maxAttempts` (integer 1
to 5, passed to anvil as `--max-attempts`; absent means anvil's default of 3
with the escalation ladder, and `1` means the base model only), optional
`rebuildSnapshot` (default false; see below), optional `snapshotId`, `teamId`,
`projectId`, `vcpus`, `timeoutMs`, `localRepo`, `dispatchId`, and optional
`summonerAddress` (defaults to `ANVIL_SUMMONER_ADDRESS`). An empty string for `snapshotId` or `ghStsPolicy` is still
rejected -- omit the key to mean "absent", not `""`. Contracts are seeded into
the clone at `.anvil-input/` and excluded from the patch. Keep wall-clock
budgets out of the gate: a 4 vCPU sandbox runs slower than this Mac, and on
2026-11-15 `pi-redact-public-ids-1` failed a 5 s budget at 6.8 s, then bent
the scanner to beat it on attempt 2 (dropped in review). Gate and contract
checks in the gate should pin field names, not exact expectation literals:
attempt 1 of `gtmeng-4305-1` had correct code and failed on a contract grep
for `sameCampaignMember: true`, and attempt 2 added a redundant assertion
only to satisfy it. The timeout must leave
at least five minutes for collection. Use a unique dispatch ID. The controller
refuses staged or unstaged changes to tracked files in `localRepo`, and
branch/worktree collisions; untracked files, including earlier golem
worktrees under `.anvil-worktrees/`, do not block, so one checkout can carry
several dispatches.
`--link`, symlinked inputs, traversal, unknown keys, and host paths in gate
commands are rejected. The wrapper still uses the completion ping over stdin
(required by the SentinelOne rule).

### Snapshot build and approval

`scripts/sandbox/build-snapshot.mjs --repo <path> [--ref <ref>]` builds the
snapshot for one local checkout outside dispatch: build-essential, shellcheck
(so actionlint checks `run:` blocks), actionlint, the repo's package manager
(pnpm via corepack, or npm, detected per `scripts/sandbox/snapshot-toolchain.mjs`
from the ref's tree -- `packageManager` in `package.json` wins, else the
lockfile on disk; a repo with both lockfiles, neither, or a `yarn.lock` is
refused), a store or cache warmed from a local `git archive` of one commit of
that repo (no GitHub credential), and anvil at a pinned revision on PATH as
`anvil`. It keeps no checkout, credential, or run record, and writes the
lockfile SHA-256 (with the real lockfile's name) to
`/opt/anvil-snapshot/lockfile.sha256` and the pins (including `repo`,
`packageManager`, and `lockfile`) to `/opt/anvil-snapshot/build.json`; the
seal phase also re-runs the install offline in a copy of the seed without
`node_modules` to prove the store or cache serves the lockfile with no
network. An npm snapshot sets `offline=true` in the user npmrc first and the
proof is plain `npm install`, the command anvil runs in a fresh worktree. The controller compares the hash with the fork checkout before
changing from setup egress to gateway-only egress, so a lockfile change in
the target repo means a rebuild (about 3 minutes). It prints the snapshot
record as JSON and appends it to the local registry
`$XDG_STATE_HOME/anvil-sandbox/snapshots.json` (`scripts/sandbox/snapshot-registry.mjs`),
recording `repo`, `repoSha`, `lockfile`, `lockfileHash`, `packageManager`,
`anvilSha`, `vcpus`, and `builtAt`; older records keep their `gtmSha`/`pnpm`
fields as-is (readers do not need them, so the file is never rewritten).
Export the id as `ANVIL_SANDBOX_SNAPSHOT_ID` only if pinning one snapshot;
leaving it unset and omitting `snapshotId` from the request lets the
controller select by repo instead (see below).

Before `Sandbox.create`, the controller resolves which snapshot to dispatch
on, in this order. **Exact**: a registered snapshot of the request's repo slug
built from the fork's lockfile (a pinned `snapshotId` wins when it is one; a
pinned snapshot the registry does not know relies on the in-sandbox hash
check). **Near** (since 2026-11-15): with no exact match, the newest snapshot
of the same repo with the same lockfile file name and, when the fork pins
`packageManager`, the same manager version (a pinned qualifying snapshot
wins). A near match adds `registry.npmjs.org` to the setup policy only and
runs the delta fetch in the clone before the policy drops to gateway-only:
`pnpm fetch --frozen-lockfile`, or for npm `npm ci --ignore-scripts
--offline=false --prefer-offline` and removing `node_modules`. The stores
are content-addressed, so this fetches only what the lockfile changed
(`phase delta-install` in the log; a failure is exit 4 before dispatch).
Records without `lockfile` and `packageManager` fields are never near
candidates. **Rebuild**: only with no exact and no near candidate, or with
`exactSnapshot: true` in the request; then `rebuildSnapshot: true` runs
`build-snapshot.mjs --repo <localRepo> --ref <forkSha>` and dispatches on the
new snapshot, and without it the controller exits 4 naming the repo slug and
the rebuild command. The match kind is logged and recorded as
`snapshotMatch` in the manifest and handoff result.
After selection it compares the snapshot's registered `anvilSha` with
`origin/main` of `~/dev/anvil` (no fetch; push anvil first). When they
differ, the setup phase updates the snapshot's anvil clone to the current
sha (`git fetch` + `checkout`, and `npm ci` only when anvil's
`package-lock.json` changed), with `registry.npmjs.org` allowed in setup
only; the log has `anvil refresh <old>..<new>` and `phase anvil-refresh`,
and `anvilRefresh` is recorded in the manifest, the handoff result, and the
completion ping. A failed refresh is exit 4 before dispatch. An anvil
release therefore never forces a snapshot rebuild. An exit 4
ping quotes the controller's refusal line.
Spend needs no approval per dispatch or per snapshot build since
2026-11-27 (a $10K monthly budget, PHYREXIA.md "Sandbox lane"). IDs must
still refer to the existing team and project: do not use this lane to
create Vercel projects or other resources.

The setup firewall is deny-by-default except for gateway access and the two
GitHub upload-pack matchers that attach the minted credential for the one
requested repository only; with no `ghStsPolicy` there is no credential to
attach, so github.com is a plain allow for the setup phase. After clone and
lockfile verification, egress is reduced to the AI gateway only. Both
policies are probed before anvil starts. A contradictory probe aborts; never
work around it by widening policy. The host requests a finite sandbox
lifetime and reserves the final five minutes for retrieval and stop.

### Artifacts and recovery

Artifacts are written under
`~/scratch/logs/golem-<local-repo-name>-<dispatchId>/`: `request.json`,
`manifest.json`, `controller.log`, `anvil.log`, `anvil-result.json`,
`golem.patch`, `anvil-state.tgz`, `timings.json`, and
`handoff-result.json`. The patch is collected from the sandbox worktree using
a temporary Git index and imported only into the dedicated local worktree;
records are staged and imported to `$XDG_STATE_HOME/anvil/<repo-bucket>/` (or
`~/.anvil/<repo-bucket>/`) under `runs/` and `sessions/`. Patch conflicts,
unsafe paths, archive links, and record collisions retain the downloaded
artifacts but block successful handoff. A green remote gate remains a review
claim, not approval to integrate.

The controller starts anvil detached and waits for its exit code with
requests of at most 20 seconds, one after the other (dotfiles#73); no request
lasts for the whole run, and a failed one is logged with its error code and
retried. The wait is a `wait` request with a short limit: the Sandbox API
reports a detached command's exit code only to a wait request. The shell in
the sandbox writes `anvil.log` and `anvil-result.json`, so they have partial
content when a run has no verdict. The API kills anvil at the run budget
(sandbox lifetime less the five-minute reserve); the exit code is then 137. A void run keeps its work: when the patch and the
records arrive they are imported as for a green run, and the exit status
stays `2`. `handoff-result.json` then has the cause in `voidReason` (the
controller's error, the interrupt, the budget, or anvil's own reason) and
`anvilRunning`: whether anvil was still running when the controller gave up
(`null` when no poll answered).

If the controller dies, do not redispatch automatically. Read
`manifest.json` for the dispatch ID, sandbox ID (when recorded), fork SHA,
local branch/worktree, and artifact directory. If the sandbox is still live,
retrieve the patch, `~/.anvil` archive, result, log, and timings before stopping
it; check paths and collisions, run `git apply --check` in the named dedicated
worktree, then import records with the branch rewritten and remote PID removed.
If the sandbox has expired, mark retrieval as lost and recover only the local
artifacts already present. SIGKILL cannot guarantee collection or a ping; the
saved manifest is the recovery point. A stop failure may leave continuing
spend: use the sandbox ID and recorded expiry for manual cleanup.

Controller exit status: `0` green and imported; `1` gate red; `2` void or
inconclusive; `3` green but retrieval/import failed; `4` controller error
before dispatch. Stop failure is recorded but does not change that status.

## Local Postgres for DB integration tests (`pg-test.sh`)

In `~/dev/gtm`, `*.integration.test.ts` suites skip unless a
`*_TEST_DATABASE_URL` points at a localhost database, and no CI job
provides one, so they run only on this machine. `postgresql@17` is
keg-only in Homebrew, so `postgres`/`initdb` are not on PATH (only
libpq's clients are); `pg-test.sh` finds the keg. Docker is not needed.

```bash
cd ~/dev/gtm   # or a worktree
eval "$(pg-test.sh up)"   # throwaway server on 127.0.0.1:54329, one DB per env var
pnpm --filter @repo/db exec vitest run src/access/calendar-meetings.integration.test.ts
pg-test.sh down          # stop and delete the data directory
```

The server uses trust auth and listens on 127.0.0.1 only. Its data lives in `$TMPDIR/pg-test`.
Override the port with `PG_TEST_PORT` and the directory with `PG_TEST_DIR`.

## History & lineage

Context for names that appear in old sessions, bonfire entries, or scratch
notes. None of this shapes current behavior.

- **Bonfire retired 2026-11-26.** Its log (`.bonfire/index.md`) was the last
  session's state; in repos with parallel sessions it described another
  task, and `/resume` gives continuity with the full session. Durable notes
  moved to docs and Linear; old `.bonfire/` folders are frozen local data.
  Assessment: `~/scratch/workflow-latest-models-assessment.md`.
- **bonfire 7.0 removed `/skill:bonfire start` and `/skill:bonfire handoff`.**
  `start` was redundant: cwd discovery already loads `.bonfire/index.md`.
  Handoff is better served by Pi's first-party `handoff` extension, by
  Linear, or by `pi @file` injection of a notes file.
- **forge is frozen; anvil is its successor.** The old `~/dev/forge/skills/forge`
  symlink is gone. forge was also a third consumer of the shared spinner-verb
  dictionary via `~/dev/forge/src/display.ts`; that file is gone, and anvil
  does not consume the shared verbs.
