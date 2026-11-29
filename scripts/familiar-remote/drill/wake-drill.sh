#!/usr/bin/env bash
# The dark-wake drill (dotfiles#44): stop the driver, resume it for two seconds a few times
# during a familiar's command, cut its network on the last resume, then give the network back.
# The familiar must finish and report; its log must hold no failed model step.
#
# It runs a second driver on its own state directory and behind drill/proxy.mjs, so the
# launchd driver, its familiars and this Mac's network are not touched.
#
#   drill/wake-drill.sh [name]      (from scripts/familiar-remote; needs PI_SESSION_ADDRESS for the report)
#
# It ends with drill/check-run.mjs on the session's event files and deletes the VM (KEEP_VM=1 keeps it).
#
# Env: STOPS (4), STOP_S (75), CUT_S (240), INVOCATION_MS (180000), RUNS (1), DRILL_DIR (/tmp/rf-wake-drill), PORT (18999)
#
# A plain drive end, with no stop and no cut (the familiar must get no "continue" nudge):
#   STOPS=0 RUNS=2 INVOCATION_MS=120000 drill/wake-drill.sh
set -euo pipefail
cd "$(dirname "$0")/.."
name=${1:-rf-wake-drill}
dir=${DRILL_DIR:-/tmp/rf-wake-drill}
port=${PORT:-18999}
stops=${STOPS:-4}; stopS=${STOP_S:-75}; cutS=${CUT_S:-240}
logs=$HOME/scratch/logs
say() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }

rm -rf "$dir"; mkdir -p "$dir"
cp "$HOME/.local/state/remote-familiars/image.json" "$dir/" 2>/dev/null || true
export REMOTE_FAMILIARS_DIR=$dir

node drill/proxy.mjs "$port" > "$logs/rfam-drill-proxy.log" 2>&1 &
proxy=$!
REMOTE_FAMILIAR_HARNESS_LOG=1 REMOTE_FAMILIAR_DRILL_INVOCATION_MS=${INVOCATION_MS:-180000} \
  NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:$port HTTP_PROXY=http://127.0.0.1:$port \
  node driver.mjs > "$logs/rfam-drill-driver.log" 2>&1 &
driver=$!
cleanup() { kill -CONT "$driver" 2>/dev/null || true; kill "$driver" "$proxy" 2>/dev/null || true; }
trap cleanup EXIT
sleep 6
say "driver $driver, proxy $proxy, state $dir"

brief=$(mktemp)
cat > "$brief" <<'BRIEF'
This is a drill. Change no file and do not call request_publish.

1. Clone the repository as you were told.
2. Run this exact command in one bash call, with a timeout of 150 seconds:
   for i in $(seq 1 9); do sleep 10; echo tick $i; done
   If the call is cut off, or returns an error instead of "tick 9", write down the error text and run the same command again. Repeat until RUNS calls have printed "tick 9", one call after the other, never two at once.
3. Then call report with: how many bash calls the command took, and the error text of each call that failed.
BRIEF
sed -i '' "s/RUNS calls have/${RUNS:-1} call(s) have/" "$brief"
node cli.mjs start -r vieko/pi-redact -n "$name" -m haiku -c 2 "$brief"
flog=$logs/rfam-$name.log
until grep -q 'seq 1 9' "$flog" 2>/dev/null; do sleep 2; done
say "the command runs"
sleep 15

i=0
while [ "$i" -lt "$stops" ]; do
  i=$((i + 1))
  kill -STOP "$driver"; say "stop $i of $stops (${stopS} s)"
  sleep "$stopS"
  if [ "$i" = "$stops" ]; then kill -USR1 "$proxy"; say "network cut"; fi
  kill -CONT "$driver"; say "resume $i"
  [ "$i" = "$stops" ] || sleep 2
done
if [ "$stops" -gt 0 ]; then
  say "awake and offline for ${cutS} s"
  sleep "$cutS"
  kill -USR2 "$proxy"; say "network back"
fi

for i in $(seq 1 180); do
  status=$(node cli.mjs list --json | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).find((x)=>x.name===process.argv[1]);console.log(r?.status,r?.reported?"reported":"")' "$name")
  case "$status" in done*|failed*) break;; esac
  sleep 5
done
say "familiar: $status"
sleep 5
run=$(node cli.mjs show "$name" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).sessionId)')
ok=0
node drill/check-run.mjs "$run" "$dir/world" || ok=1
case "$status" in done\ reported) ;; *) ok=1;; esac
if [ "${KEEP_VM:-}" = 1 ]; then say "VM kept; clean it with: REMOTE_FAMILIARS_DIR=$dir node cli.mjs clean $name"
else node cli.mjs clean "$name" || say "clean failed; run: REMOTE_FAMILIARS_DIR=$dir node cli.mjs clean $name"; fi
[ "$ok" = 0 ] && say "PASS" || say "FAIL (see $logs/rfam-drill-driver.log and $flog)"
exit "$ok"
