# Hosted remote-familiar driver (spike, dotfiles#45)

The local driver (`../familiar-remote`) runs every familiar's agent loop on the Mac. This app runs one on
Vercel: durable-harness on Vercel's World, driven by a queue, so a familiar goes on while the Mac sleeps.
It is a spike: one haiku agent, public repositories, `report` only (no publish, no approvals).

| Path | What |
|---|---|
| `api/flow.mjs` | the queue's consumer (`vercel.json` has the trigger; `npm run vercel-json` rewrites it) |
| `api/start.mjs` | POST `{ name, repo, brief }` starts a familiar |
| `api/state.mjs` | GET `?id=` status, report, failed steps; DELETE `?id=` closes it and deletes its VM |
| `api/whoami.mjs` | the deployment's OIDC claims and egress address (gh-sts decides on both) |
| `lib/agent.mjs` | the agent: the local driver's instructions and coding tools |
| `shared/` | not tracked: `sync-shared.mjs` copies the prompt, the network rules and the model from the local driver |
| `local.mjs`, `drill.sh` | the same routes on world-local, and the drill |

Every route but the flow needs the header `x-familiar-secret` (`HOSTED_FAMILIAR_SECRET`, at least 24
characters; with none set the routes refuse everybody). Deployment protection is in front of that.

## Try it without a deploy

    npm install && npm run local          # another shell:
    RUNS=2 ./drill.sh start && ./drill.sh wait <sessionId> && ./drill.sh clean <sessionId>

## Rules

- `package.json` pins the `@workflow/*` packages to the versions durable-harness 0.0.2 was built against.
  With newer ones (world-local 5.6.0) a session fails at its first step ("step_started ... did not take").
- Run `node sync-shared.mjs` before a deploy: the Function gets only this directory.
- Never deploy while a hosted familiar is live: the queue delivers to the newest production deployment,
  and a session replays against the instructions and tools it began with.
- Never call gh-sts from here until a policy for this deployment's claims exists: a refusal bans the address.
