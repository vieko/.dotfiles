# Hosted remote-familiar driver

The local driver (`../familiar-remote`) runs a familiar's agent loop on the Mac, so a sleeping or offline
Mac stops it. This app runs the loop on Vercel: durable-harness on Vercel's World, driven by a queue. A
hosted familiar goes on while the Mac sleeps (dotfiles#50).

    remote-familiar start --host hosted -r owner/repo -m haiku -c 2 brief.md

Everything else is the same: `list`, `show`, `send`, `clean`, the report over pi-post, the approval
inbox, the Sigil overview.

## Who does what

The deployment runs the model and the VM, and nothing more. The driver on the Mac is the bridge
(`../familiar-remote/lib/hosted.mjs`): it reads the session's events, relays pi-post messages both ways,
and does the two host tools.

| | Hosted (this app) | The Mac's driver |
|---|---|---|
| Agent loop, VM commands | yes | |
| `report` | records the call | sends it over pi-post |
| `request_publish` | records the call | snapshot, checks, review, approval inbox, the PR (the Mac's GitHub login) |
| Messages to the familiar | takes them on `/api/send` | stamps the sender, delivers once |

So approvals, the GitHub login and pi-post stay on the Mac, and the deployment has no credential but its
own Vercel identity. While the Mac sleeps, reports and publish requests wait in the session's log.

| Path | What |
|---|---|
| `api/flow.mjs` | the queue's consumer (`vercel.json` has the trigger; `npm run vercel-json` rewrites it) |
| `api/start.mjs` | POST `{ agent, name, repo, prompt }` |
| `api/send.mjs` | POST `{ id, text, kind }` |
| `api/events.mjs` | GET `?id=&cursor=` the session's live events, as a long poll |
| `api/state.mjs` | GET `?id=` the session's state; DELETE `?id=` closes it and deletes its VM |
| `api/info.mjs` | the context fingerprint and the agents; `?claims=1` adds the OIDC claims and egress address |
| `lib/agent.mjs` | the agents: one per model and VM size, made at deploy time |
| `shared/` | not tracked: `sync-shared.mjs` copies the prompt, tool text, network rules and models from the local driver |
| `deploy.sh` | deploy and write the Mac's `hosted.json` |
| `local.mjs` | the same routes on world-local, to try a change without a deploy |

Every route but the flow needs the header `x-familiar-secret` (`HOSTED_FAMILIAR_SECRET`, at least 24
characters; with none set the routes refuse everybody). Vercel Authentication is in front of that; the
driver passes it with the project's Protection Bypass for Automation.

## Try a change without a deploy

    npm install && npm run local                       # the app on 127.0.0.1:18945, world-local
    mkdir -p /tmp/rf-b && printf '{"base":"http://127.0.0.1:18945","secret":"local-local-local-local-local"}\n' > /tmp/rf-b/hosted.json
    REMOTE_FAMILIARS_DIR=/tmp/rf-b node ../familiar-remote/driver.mjs        # a second driver, its own state
    REMOTE_FAMILIARS_DIR=/tmp/rf-b node ../familiar-remote/cli.mjs start --host hosted -r vieko/pi-redact -m haiku -c 2 brief.md

Add `PI_APPROVALS_DIR=/tmp/rf-b/approvals REMOTE_FAMILIAR_DRILL_NO_ALERT=1 REMOTE_FAMILIAR_DRILL_APPROVAL_MS=90000`
to that driver for a publish drill that asks nobody and expires. Without them the publish asks the user
and, if approved, opens a real PR.

## Rules

- **Never deploy while a hosted familiar is live** (`deploy.sh` refuses): the queue delivers every session
  to the newest production deployment, and a session replays against the instructions and tools it began with.
- **The tool text and the prompt are the local driver's** (`../familiar-remote/lib/toolspec.mjs`,
  `prompt.mjs`). `/api/info` returns the same fingerprint as the local driver when they match.
- **Models and VM sizes are fixed at deploy time**: `HOSTED_FAMILIAR_MODELS=haiku,fable` (default) when
  `sync-shared.mjs` runs. A model that is not there is refused at `start`.
- **Private repositories are off until two variables are set** in production:
  `HOSTED_FAMILIAR_GH_STS_POLICY` (the gh-sts policy id) and `HOSTED_FAMILIAR_GH_STS_REPOS` (for example
  `vercel/gtm`; `vercel/*` only). Without both, the deployment never calls gh-sts and the Mac's driver
  refuses a private hosted start. With them, `start` mints a read token for that one repository once (a
  refusal fails the start), and every attach mints again for the VM's network rule (`shared/clone.mjs`).
  The token is not stored and never enters the VM.
- **Set them only after the policy matches this deployment.** Compare `/api/info?claims=1` (`owner_id`,
  `project_id`, `environment`) with the policy's `match` in vercel/infra first. gh-sts blocks a source
  address with no decay after 30 policy refusals or 3 failed authentications, and a Function's address is
  shared. So one refusal is the last question: at `start`, the Mac's driver writes
  `hosted-sts-refused.json` in its state directory and starts no private hosted familiar until the user
  removes it; in a running session, the refusal is written into the session as a message and that
  session is not minted for again.
- `package.json` pins the `@workflow/*` packages to the versions durable-harness 0.0.2 was built against.
  With newer ones (world-local 5.6.0) a session fails at its first step.
