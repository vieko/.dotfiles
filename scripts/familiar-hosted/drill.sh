#!/usr/bin/env bash
# Start a drill familiar on the hosted driver, or read one (dotfiles#45).
#
#   drill.sh start [name]       start it; prints the session id (RUNS=2 crosses a Function invocation)
#   drill.sh state <sessionId>  status, report, failed steps
#   drill.sh wait <sessionId>   poll state until the turn ends or the run fails
#   drill.sh clean <sessionId>  delete the session's VM and Drive
#   drill.sh whoami             the deployment's OIDC claims and egress address
#
# BASE is the app: http://127.0.0.1:18945 for `npm run local` (default), or a deployment URL, which is
# reached with `vercel curl` (deployment protection). SECRET is HOSTED_FAMILIAR_SECRET's value.
set -euo pipefail
cd "$(dirname "$0")"
base=${BASE:-http://127.0.0.1:18945}
secret=${SECRET:-local-local-local-local-local}
call() { # method path [json body]
  local method=$1 path=$2 body=${3:-}
  if [[ $base == http://127.0.0.1* ]]; then
    curl -sS -X "$method" "$base$path" -H "x-familiar-secret: $secret" ${body:+-H 'content-type: application/json' --data "$body"}
  else
    vercel curl "$path" --deployment "$base" -- -sS -X "$method" -H "x-familiar-secret: $secret" ${body:+-H 'content-type: application/json' --data "$body"}
  fi
}
case ${1:-} in
  start)
    name=${2:-rf-hosted-drill}
    brief="This is a drill. Change no file and do not call request_publish.

1. Clone the repository as you were told.
2. Run this exact command in one bash call, with a timeout of 150 seconds:
   for i in \$(seq 1 9); do sleep 10; echo tick \$i; done
   If the call is cut off, or returns an error instead of \"tick 9\", write down the error text and run the same command again. Repeat until ${RUNS:-1} call(s) have printed \"tick 9\", one call after the other, never two at once.
3. Then call report with: how many bash calls the command took, and the error text of each call that failed."
    call POST /api/start "$(node -e 'console.log(JSON.stringify({ name: process.argv[1], repo: "vieko/pi-redact", brief: process.argv[2] }))' "$name" "$brief")"
    ;;
  state) call GET "/api/state?id=$2" ;;
  wait)
    for _ in $(seq 1 240); do
      out=$(call GET "/api/state?id=$2" || true)
      if node -e 'const s=JSON.parse(process.argv[1]);process.exit(s.turnEnded||s.status==="failed"||s.error?0:1)' "$out" 2>/dev/null; then printf '%s\n' "$out"; exit 0; fi
      sleep 10
    done
    echo "still running after 40 minutes" >&2; exit 1
    ;;
  clean) call DELETE "/api/state?id=$2" ;;
  whoami) call GET /api/whoami ;;
  *) sed -n 2,11p "$0"; exit 2 ;;
esac
