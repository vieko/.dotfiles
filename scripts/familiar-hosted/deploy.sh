#!/usr/bin/env bash
# Deploy the hosted driver to production, and write this Mac's hosted.json (what the local driver reads
# to reach it: the production address, the route secret and the project's protection bypass).
#
#   ./deploy.sh            deploy, then write hosted.json
#   ./deploy.sh --config   only write hosted.json (a new Mac, or after a secret changed)
#
# It refuses while a hosted familiar is live: the queue delivers every session to the newest production
# deployment, and a session replays against the instructions and tools it began with. A hosted familiar
# that is done is not woken after a deploy that changed either; the driver tells its sender so.
set -euo pipefail
cd "$(dirname "$0")"
state=${REMOTE_FAMILIARS_DIR:-$HOME/.local/state/remote-familiars}

if [ "${1:-}" != --config ]; then
  live=$(node ../familiar-remote/cli.mjs list --json | node -e '
    const rows = JSON.parse(require("fs").readFileSync(0, "utf8"));
    console.log(rows.filter((r) => r.host === "hosted" && !r.cleaned && ["starting", "running", "waiting-approval"].includes(r.status)).map((r) => r.name).join(" "));')
  if [ -n "$live" ]; then echo "deploy.sh: hosted familiars are live ($live); let them finish first" >&2; exit 5; fi
  node sync-shared.mjs
  vercel deploy --prod --yes
fi

# The secret is made once and kept on this Mac; the project has it as HOSTED_FAMILIAR_SECRET (production).
[ -s "$state/hosted-secret" ] || { echo "deploy.sh: no $state/hosted-secret; make one (openssl rand -hex 32) and set it as HOSTED_FAMILIAR_SECRET" >&2; exit 3; }
project=$(node -p 'const p = require("./.vercel/project.json"); `/v9/projects/${p.projectId}?teamId=${p.orgId}`')
vercel api "$project" 2>/dev/null | STATE="$state" node -e '
  const fs = require("fs");
  const p = JSON.parse(fs.readFileSync(0, "utf8"));
  const alias = p.targets?.production?.alias?.[0];
  const bypass = Object.entries(p.protectionBypass ?? {}).find(([, v]) => v?.scope === "automation-bypass")?.[0];
  if (!alias) { console.error("deploy.sh: the project has no production deployment"); process.exit(3); }
  if (!bypass) console.error("deploy.sh: the project has no Protection Bypass for Automation; requests will stop at Vercel Authentication");
  const path = `${process.env.STATE}/hosted.json`;
  const secret = fs.readFileSync(`${process.env.STATE}/hosted-secret`, "utf8").trim();
  fs.writeFileSync(path, `${JSON.stringify({ base: `https://${alias}`, secret, ...(bypass ? { bypass } : {}) })}\n`, { mode: 0o600 });
  fs.chmodSync(path, 0o600);
  console.log(`wrote ${path} (base https://${alias}); restart the local driver to read it`);'
