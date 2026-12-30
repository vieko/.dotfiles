#!/usr/bin/env bash
# remind-at.sh -- one-shot macOS reminder for a pi session: at a local date and
# time it sends a brief to the session over pi-post and shows a short alert
# whose Resume button opens that session.
#
# Usage:
#   remind-at.sh [--to <target>] --title <text> --ask <text> <slug> "<YYYY-MM-DD HH:MM>" <brief|->
#   remind-at.sh --list [--tsv]      pending and open reminders (--tsv: for scripts)
#   remind-at.sh --resume <slug> [--same]  open the reminder's session, then close it
#                                    (--same: the old session, also when it is large)
#   remind-at.sh --done <slug>       close an open reminder
#   remind-at.sh --now <slug>        fire a pending reminder now, as at its time
#   remind-at.sh --cancel <slug>     remove a pending or open reminder
#   remind-at.sh --open <address> [label] [--same-pane]  focus or resume any
#                                    pi session the way Resume does (used by
#                                    pi-halted.sh). --same-pane: in the pane it
#                                    last ran in, when that is an idle shell
#   remind-at.sh --start-rex         open Rex if it is not running and wait for
#                                    its server
#
#   <slug>   lowercase id, e.g. gtmeng-3924-flip (label dev.vieko.reminder.<slug>)
#   --title  alert title, max 60 chars: what this is about
#   --ask    alert text, max 140 chars, one line: the one thing to do now
#   <brief>  full context for the session agent, sent over pi-post only; it
#            never appears in the alert. "-" reads it from stdin.
#   --to     pi-post target (address, name, or session id). Default: the
#            calling pi session (pi-post whoami). It is pinned to an address
#            at schedule time.
#
# Alert buttons: Resume opens the session and closes the reminder once pi
# runs. Snooze 1h shows the alert again in an hour. Later (or no answer for
# 6h) leaves it open in --list. A live session's Rex tab gets focus; an
# offline session resumes with `pi --session <id>` in a new Rex tab, named
# for the slug, where the queued brief is the first thing it reads. The tab
# goes in the Rex session where that conversation last ran, or else in the
# repo's standing Rex session (e.g. gtm), created when missing. A
# session with no file to resume gets a new pi session there, seeded with the
# brief. A failed resume leaves the reminder open with its brief. Rex is the
# only terminal this script opens or focuses: without a Rex server, Resume
# fails and prints the command to run by hand.
#
# Large offline session: when the target is offline and its last turn had more
# than REMIND_FRESH_LIMIT tokens of context (default 100000), the brief is not
# sent to it. Resume starts a new session in the same directory, with the same
# model, seeded with the brief, and the old session gets a one-line note.
# Resuming a large session writes its whole context to the cache again: 35
# such wakes cost $57 in 30 days (2026-11). REMIND_FRESH=off turns this off;
# --resume <slug> --same opens the old session for one reminder.
#
# Why it looks like this:
#   - GTMENG-3924 (2026-10-08): the first hand-rolled version fired on time and
#     delivered nothing. launchd gives jobs PATH=/usr/bin:/bin:/usr/sbin:/sbin,
#     so everything here uses absolute paths, and scheduling smoke-tests pi-post
#     under an empty environment before it installs anything.
#   - Every channel's result goes to ~/scratch/logs/reminders.log.
#   - `launchctl bootout` of the job's own label kills the running process, so
#     the job removes its plist first and boots itself out as the last step.
#   - `display notification` from a launchd job is attributed to Script Editor
#     and can be dropped silently; the job uses a modal `display alert`.
#   - RunAtLoad fires a reminder missed while the Mac was off at next login;
#     --fire exits quietly when it is not due yet.
#   - 2026-10-09: the alert showed 900 chars of the brief and only an OK button,
#     so it was unclear and led nowhere. Hence the --title/--ask limits, the
#     brief going to the session only, and the Resume button.

set -euo pipefail

[[ "${OSTYPE:-}" == darwin* ]] || { echo "error: remind-at.sh needs macOS launchd" >&2; exit 2; }

# CDPATH= : with CDPATH set, cd to a relative path prints the directory, and
# the launchd job got a two-line program path that does not exist.
SELF=$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/$(basename "${BASH_SOURCE[0]}")
STATE_DIR="$HOME/.local/state/reminders"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG="$HOME/scratch/logs/reminders.log"
PIPOST="$HOME/.pi/agent/post/bin/pi-post"
REGISTRY="$HOME/.pi/agent/post/registry"
PANES_DIR="$HOME/.local/state/pi-halted/panes"
PI_BIN="$HOME/.pi/agent/bin/pi"
# REMIND_REX_BIN: a stand-in rex for the tests.
REX_BIN="${REMIND_REX_BIN:-$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex}"
REX_APP_ID=com.superlogical.rex
LABEL_PREFIX="dev.vieko.reminder"
UID_DOMAIN="gui/$(id -u)"
TITLE_MAX=60 ASK_MAX=140
FRESH_LIMIT=${REMIND_FRESH_LIMIT:-100000}

die() { echo "error: $*" >&2; exit 2; }
log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$1" "$2" >> "$LOG"; }
plist_of() { echo "$AGENTS_DIR/$LABEL_PREFIX.$1.plist"; }
valid_slug() { [[ "$1" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || die "slug must be lowercase [a-z0-9-]"; }
close_state() { rm -f "$STATE_DIR/$1".{meta,txt,sent,snooze,fresh}; }
reg_field() { /usr/bin/plutil -extract "$2" raw -o - "$REGISTRY/$1.json" 2>/dev/null; }

# Modal alert with argv passing, so no AppleScript quoting of user text.
# Prints the button name, or "gave-up".
alert() {
  /usr/bin/osascript - "$@" <<'OSA'
on run argv
  set btns to {"OK"}
  if (count of argv) > 2 then set btns to {"Later", "Snooze 1h", "Resume"}
  set r to display alert (item 1 of argv) message (item 2 of argv) buttons btns default button (last item of btns) giving up after 21600
  if gave up of r then return "gave-up"
  return button returned of r
end run
OSA
}

# pi-post sweeps a registry record once its session is offline for 7 days
# with an empty inbox, so a reminder set further out finds no record
# (GTMENG-4181, 2026-10-28). The address is sha256("session\0" + session id),
# so the session file is still findable. Prints "sid<TAB>cwd".
session_by_address() {
  "${NODE:-node}" - "$1" "$HOME/.pi/agent/sessions" <<'JS'
const { createHash } = require("node:crypto");
const { readdirSync, openSync, readSync, closeSync } = require("node:fs");
const { join } = require("node:path");
const [addr, root] = process.argv.slice(2);
for (const dir of readdirSync(root)) {
  let files;
  try { files = readdirSync(join(root, dir)); } catch { continue; }
  for (const f of files) {
    const id = f.match(/_([0-9a-f-]+)\.jsonl$/)?.[1];
    if (!id || `s-${createHash("sha256").update(`session\0${id}`).digest("hex").slice(0, 12)}` !== addr) continue;
    const buf = Buffer.alloc(4096), fd = openSync(join(root, dir, f), "r");
    const n = readSync(fd, buf, 0, buf.length, 0); closeSync(fd);
    const cwd = JSON.parse(buf.subarray(0, n).toString().split("\n")[0]).cwd;
    if (cwd) { console.log(`${id}\t${cwd}`); process.exit(0); }
  }
}
process.exit(1);
JS
}

# Rex: never --autostart from here, a probe must not start a server.
rex() { "$REX_BIN" --autostart=false "$@"; }
rex_up() { [[ -x "$REX_BIN" ]] && rex server status >/dev/null 2>&1; }

# Opens the Rex app when no server runs, and waits for the server: the app
# starts it. At login the app may be closed or still starting (2026-12-25: 25
# resumes failed 40 s before the server was up).
start_rex() {
  local i
  rex_up && return 0
  # A stand-in rex (tests) must not start the real app.
  [[ -n "${REMIND_REX_BIN:-}" ]] || /usr/bin/open -b "$REX_APP_ID" || true
  for (( i = 0; i < ${REMIND_REX_TRIES:-120}; i++ )); do
    sleep 1
    rex_up && return 0
  done
  return 1
}

# Prints a dotted field of the JSON on stdin, or nothing.
json_field() {
  "${NODE:-node}" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const v=process.argv[1].split(".").reduce((o,k)=>o?.[k],JSON.parse(d));if(v!=null)console.log(v)}catch{}})' "$1"
}

# Prints "<session id> <block id>" of the pane a pi session last ran in (the
# pane-record extension writes it), once a shell waits at its prompt there.
# Right after a reboot the shell is still in its startup files, and typed text
# could go to them; the prompt has come when the shell itself has reported its
# directory. Exit 1 when the pane is gone, busy, or not ready in time.
idle_pane_of() {
  local block sess fg pid i
  read -r block 2>/dev/null < "$PANES_DIR/$1" && [[ "$block" == block:* ]] || return 1
  sess=$(rex block inspect "$block" --json 2>/dev/null | json_field session_id)
  [[ "$sess" == session:* ]] || return 1
  for (( i = 0; i < ${REMIND_PANE_TRIES:-30}; i++ )); do
    (( i == 0 )) || sleep 1
    fg=$(rex block call -s "$sess" -b "$block" process 2>/dev/null) || return 1
    [[ "$(json_field foreground.name <<<"$fg")" =~ ^-?(bash|zsh|fish|sh)$ ]] || return 1
    pid=$(json_field foreground.pid <<<"$fg")
    [[ -n "$pid" && "$(rex block call -s "$sess" -b "$block" pwd 2>/dev/null | json_field owner.pid)" == "$pid" ]] || continue
    echo "$sess $block"
    return 0
  done
  return 1
}

# Types the resume command into an idle pane and waits until pi is up.
# Args: session, block, cwd, address, pi args...
type_pi_rex() {
  local sess=$1 block=$2 cwd=$3 waddr=$4 i
  shift 4
  rex send -s "$sess" -b "$block" "cd $(printf '%q' "$cwd") && $(printf '%q ' "$PI_BIN" "$@")" >/dev/null 2>&1 &&
    rex send-key -s "$sess" -b "$block" enter >/dev/null 2>&1 || return 1
  for (( i = 0; i < ${REMIND_PI_TRIES:-40}; i++ )); do
    sleep 0.5
    reg_live_pid "$waddr" >/dev/null && return 0
  done
  return 1
}

# Prints "<session id> <block id>" of the Rex terminal that runs the given
# pid: the block whose login process is an ancestor of it. (A pi's own env
# would say, but node rewrites its argv area, so ps cannot show it.)
rex_place_of_pid() {
  local p=$1 chain="" sess out
  while [[ -n "$p" && "$p" -gt 1 ]]; do chain+="$p "; p=$(ps -o ppid= -p "$p" | tr -d ' '); done
  # A script reaches a session's blocks only when attached to it (-s).
  for sess in $(rex ls --json 2>/dev/null | grep -o '"session:[^"]*"' | tr -d '"'); do
    out=$(rex "do" -s "$sess" --args "{\"chain\": \"$chain\"}" -e '
      local chain = {}
      for p in rex.args.chain:gmatch("%d+") do chain[tonumber(p)] = true end
      for _, w in ipairs((rex.session.view{} or {}).windows or {}) do
        for _, l in ipairs(w.layers or {}) do
          for _, b in ipairs(l.blocks or {}) do
            local pr = rex.block.call("com.superlogical.terminal", "process", { block_id = b.block_id })
            if pr and pr.child and chain[pr.child.pid] then return b.block_id .. " " .. (w.window_id or "") end
          end
        end
      end' 2>/dev/null) || continue
    out=${out//\"/}
    # Prints the session, the block and the block's window (the tab the app shows).
    [[ "$out" == block:* ]] && { echo "$sess $out"; return 0; }
  done
  return 1
}

# Shows a Rex session in the app. The app takes this only with Remote
# Control on (Settings, Rex Server); without it the app still comes to the
# front and the caller says where to look. With a window, the app shows that
# tab: the app keeps its own selected tab per session, so without it a
# session already open stays on whatever tab it had (2026-12-02).
rex_show() {
  local sess=$1 window=${2:-} client
  client=$(rex client ls --json 2>/dev/null \
    | "${NODE:-node}" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const c=JSON.parse(d).clients.find(c=>c.info?.kind==="app");if(c)console.log(c.client_id)})' 2>/dev/null) || true
  # A stand-in rex (tests) must not bring the real app to the front.
  [[ -n "${REMIND_REX_BIN:-}" ]] || /usr/bin/open -b "$REX_APP_ID" || true
  [[ -n "$client" ]] && rex -C "$client" "do" session.select session_id="$sess" ${window:+window_id="$window"} >/dev/null 2>&1
}

# Closes one Rex session that has no tabs and no blocks, and logs it. Rex keeps
# such a session when its last tab closes ("Keep session" in its settings).
# Closes nothing when it cannot read the session. Exit 1 when none is empty.
close_empty_rex_session() {
  local id info blocks
  for id in $(rex ls --json 2>/dev/null | grep -o '"session:[^"]*"' | tr -d '"'); do
    info=$(rex session inspect "$id" --json 2>/dev/null) && blocks=$(rex block ls -s "$id" --json 2>/dev/null) || continue
    "${NODE:-node}" -e '
      const [id, info, blocks] = process.argv.slice(1), none = (v) => v == null || (Array.isArray(v) && v.length === 0);
      const s = JSON.parse(info), b = JSON.parse(blocks);
      process.exit(s.session_id === id && none(s.windows) && Array.isArray(b.blocks) && b.blocks.length === 0 ? 0 : 1)' \
      "$id" "$info" "$blocks" 2>/dev/null || continue
    rex kill "$id" >/dev/null 2>&1 || continue
    log rex "session limit reached; closed empty session $(json_field label <<<"$info") ($id)"
    return 0
  done
  return 1
}

# The label of the standing Rex session for a directory: its repo's name, the
# same for every worktree, or the directory's own name outside a repo.
standing_label() {
  local dir=$1 common
  common=$(/usr/bin/git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && dir=$(dirname "$common")
  dir=$(basename "$dir")
  printf '%s\n' "${dir#.}" | tr '[:upper:]' '[:lower:]'
}

# Prints the Rex session a conversation belongs in, when it is there: the one
# with its last pane (the user may have moved the tab), else the recorded one
# (the pane closed with pi), else the standing session. Args: pi session id
# (or ""), standing label.
rex_home_of() {
  local block="" recorded="" sess
  if [[ -n "$1" && -f "$PANES_DIR/$1" ]]; then { read -r block; read -r recorded; } < "$PANES_DIR/$1" || true; fi
  if [[ "$block" == block:* ]]; then
    sess=$(rex block inspect "$block" --json 2>/dev/null | json_field session_id)
    [[ "$sess" == session:* ]] && { echo "$sess"; return 0; }
  fi
  if [[ "$recorded" == session:* ]] && rex session inspect "$recorded" --json >/dev/null 2>&1; then
    echo "$recorded"; return 0
  fi
  rex ls --json 2>/dev/null | "${NODE:-node}" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const s=JSON.parse(d).sessions.find(s=>s.label===process.argv[1]);if(!s)process.exit(1);console.log(s.session_id)})' "$2" 2>/dev/null
}

# Opens pi in a new Rex tab and waits until pi is up. Rex runs the command
# through the login shell's environment, so PATH and secrets are right even
# from launchd. Args: cwd, tab label, pi session id whose Rex session to use
# (or ""), address to wait for (or ""), pi args... Prints "<session id>
# <window id> <session label>", or on exit 1 the reason.
# One Rex session per resume filled the server's limit of 64, which failed
# four resumes on 2026-12-28 and 29. Hence a tab; and when a session must be
# made at the limit, one empty session makes room.
open_pi_rex() {
  local cwd=$1 label=$2 home_sid=$3 waddr=$4 standing cmd out sess="" window="" i try err="" errfile lock="$STATE_DIR/.rex-open"
  shift 4
  cmd="$(printf '%q ' "$PI_BIN" "$@"); rc=\$?; echo; echo \"[INFO] pi exited (rc=\$rc)\"; exec $(printf '%q' "${SHELL:-/bin/bash}") -l"
  standing=$(standing_label "$cwd")
  mkdir -p "$STATE_DIR"
  errfile=$(mktemp) || { echo "could not make a temporary file"; return 1; }
  # Alerts answered together must not each make the standing session. A lock
  # that stays longer than the wait was left by a killed run.
  for (( i = 0; i < 50; i++ )); do mkdir "$lock" 2>/dev/null && break; sleep 0.2; done
  sess=$(rex_home_of "$home_sid" "$standing") || sess=""
  if [[ "$sess" == session:* ]]; then
    window=$(rex window new "$label" -s "$sess" --cwd "$cwd" --focus=false --json -- /bin/bash -c "$cmd" 2>"$errfile" | json_field window_id)
  else
    for try in 1 2; do
      out=$(rex new "$standing" --window "$label" --cwd "$cwd" --json -- /bin/bash -c "$cmd" 2>"$errfile") || true
      sess=$(json_field session_id <<<"$out") window=$(json_field initial_windows.0.window_id <<<"$out")
      [[ "$sess" == session:* ]] && break
      err=$(tr '\n' ' ' < "$errfile")
      [[ "$try" == 1 && "$err" == *"maximum of"*sessions* ]] && close_empty_rex_session || break
    done
  fi
  err=$(tr '\n' ' ' < "$errfile")
  rm -f "$errfile"
  rmdir "$lock" 2>/dev/null || true
  [[ "$sess" == session:* && "$window" == window:* ]] || { echo "Rex opened no tab: ${err:-no error text}"; return 1; }
  # REMIND_PI_TRIES: half-second checks before pi counts as not started.
  for (( i = 0; i < ${REMIND_PI_TRIES:-40}; i++ )); do
    sleep 0.5
    if [[ -n "$waddr" ]]; then reg_live_pid "$waddr" >/dev/null || continue
    elif (( i < 8 )); then continue; fi
    echo "$sess $window $(rex session inspect "$sess" --json 2>/dev/null | json_field label)"
    return 0
  done
  echo "pi did not start in Rex tab $label"
  return 1
}

reg_live_pid() {
  local pid; pid=$(reg_field "$1" pid) || return 1
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && [[ "$(ps -o comm= -p "$pid")" =~ (pi|node)$ ]] && echo "$pid"
}

# Sets T_SID, T_CWD, T_NAME, T_PID (empty when offline) and T_FILE for a
# pi-post address. Exit 1 when no record and no session file match it.
target_info() {
  local addr=$1
  T_SID="" T_CWD="" T_NAME=$addr T_PID="" T_FILE=""
  if [[ -f "$REGISTRY/$addr.json" ]]; then
    T_SID=$(reg_field "$addr" sessionId || true) T_CWD=$(reg_field "$addr" cwd || true)
    T_NAME=$(reg_field "$addr" name || echo "$addr") T_PID=$(reg_live_pid "$addr" || true)
  else
    IFS=$'\t' read -r T_SID T_CWD < <(session_by_address "$addr") || return 1
  fi
  [[ -n "$T_SID" ]] && T_FILE=$(find "$HOME/.pi/agent/sessions" -name "*_$T_SID.jsonl" -print -quit 2>/dev/null)
  return 0
}

# Prints "tokens|provider|model|thinking" for a session file: the context
# size of its last assistant turn and the model that ran it. Reads the head
# and the last 4 MB only; a session file can be tens of MB.
session_tail_info() {
  "${NODE:-node}" - "$1" <<'JS'
const fs = require("node:fs");
const file = process.argv[2];
const size = fs.statSync(file).size, fd = fs.openSync(file, "r");
const chunk = (pos, len) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b.toString("utf8").split("\n"); };
const TAIL = 4 * 1024 * 1024;
const head = size > TAIL ? chunk(0, Math.min(65536, size - TAIL)) : [];
const tail = chunk(Math.max(0, size - TAIL), Math.min(TAIL, size));
fs.closeSync(fd);
let tokens = 0, provider = "", model = "", thinking = "";
for (const line of [...head, ...tail]) {
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  if (e.type === "thinking_level_change" && e.thinkingLevel) thinking = e.thinkingLevel;
  const m = e.type === "message" ? e.message : null;
  if (m?.role === "assistant" && m.usage?.totalTokens > 0) { tokens = m.usage.totalTokens; provider = m.provider ?? ""; model = m.model ?? ""; }
}
if (!tokens) process.exit(1);
console.log([tokens, provider, model, thinking].join("|"));
JS
}

# Prints session_tail_info when a reminder for this address should start a
# new session: the target is offline, has a session file, and its last turn
# was above the limit. Exit 1 otherwise.
fresh_plan() {
  local info
  [[ "${REMIND_FRESH:-}" != off ]] || return 1
  target_info "$1" || return 1
  [[ -z "$T_PID" && -n "$T_FILE" && -d "$T_CWD" ]] || return 1
  info=$(session_tail_info "$T_FILE") || return 1
  (( ${info%%|*} > FRESH_LIMIT )) || return 1
  echo "$info"
}

# Sends the brief to the target once. Args: slug, seconds late (or "").
send_brief() {
  local slug=$1 late=${2:-0} brief out rc
  [[ -f "$STATE_DIR/$slug.sent" ]] && return 0
  brief=$(cat "$STATE_DIR/$slug.txt" 2>/dev/null)
  (( late > 120 )) && brief="[late by $(( late / 60 )) min] $brief"
  out=$(printf '%s' "$brief" | "${NODE:-node}" "$PIPOST" send --to "$TARGET" --from "reminder:$slug" 2>&1); rc=$?
  log "$slug" "pi-post send --to $TARGET rc=$rc ${out//$'\n'/ }"
  : > "$STATE_DIR/$slug.sent"
}

# Starts a new pi session for a reminder whose target is offline and large
# ($slug.fresh has its session_tail_info). The session runs in the target's
# directory with the target's model, seeded from a file, never from argv
# (the SentinelOne rule in summon-golem.sh). Exit 0 only when pi is running.
start_fresh() {
  local addr=$1 slug=$2 tokens provider model thinking seed where note opened rsess rwindow rlabel fresh_sid fresh_addr
  local -a args=()
  target_info "$addr" || { echo "$addr matches no session"; return 1; }
  [[ -d "$T_CWD" ]] || { echo "$addr has no cwd"; return 1; }
  [[ -s "$STATE_DIR/$slug.txt" ]] || { echo "reminder $slug has no brief to start from"; return 1; }
  IFS='|' read -r tokens provider model thinking < "$STATE_DIR/$slug.fresh"
  seed="$(dirname "$LOG")/reminder-$slug-$(date +%Y%m%d-%H%M%S).md"
  {
    printf 'This is reminder %s, due %s. Session %s (%s) set it. That session is offline with %sK tokens of context, so the reminder starts this new session and not that one.\n\n' \
      "$slug" "$(date -r "${DUE:-$(date +%s)}" '+%Y-%m-%d %H:%M %Z')" "$T_NAME" "$addr" "$(( tokens / 1000 ))"
    printf 'You have none of the context of that session. The brief below was written to stand alone. If it lacks a fact you need, search the old session file for that fact (grep); do not read the whole file: %s\n\n' "$T_FILE"
    printf 'Give the result to the user here. The old session gets a note that points to this file, not your result.\n\n--- Brief ---\n\n'
    cat "$STATE_DIR/$slug.txt"
    printf '\n'
  } > "$seed"
  [[ -n "$provider" && -n "$model" ]] && args+=(--provider "$provider" --model "$model${thinking:+:$thinking}")
  # Choose the new session's id here, so its address is known before pi
  # starts. Two reminders resumed in the same second in one directory both
  # reported the newest record there (2026-11-12, 3725 and 4470).
  fresh_sid=$("${NODE:-node}" -e 'console.log(require("node:crypto").randomUUID())') ||
    { echo "could not make a session id"; return 1; }
  fresh_addr=$("${NODE:-node}" -e 'const c=require("node:crypto");console.log("s-"+c.createHash("sha256").update("session\0"+process.argv[1]).digest("hex").slice(0,12))' "$fresh_sid")
  args+=(--session-id "$fresh_sid" "@$seed" "Do the reminder in the attached file.")
  rex_up || { echo "no Rex server; run: cd $T_CWD && pi @$seed"; return 1; }
  opened=$(open_pi_rex "$T_CWD" "$slug" "$T_SID" "$fresh_addr" "${args[@]}") ||
    { echo "$opened; run: cd $T_CWD && pi @$seed"; return 1; }
  read -r rsess rwindow rlabel <<<"$opened"
  rex_show "$rsess" "$rwindow" || true
  where="tab $slug of Rex session $rlabel"
  note="Reminder $slug fired while this session was offline with $(( tokens / 1000 ))K tokens of context, so it ran in a new session ($fresh_addr) in $where, not here. Its brief is in $seed. No action is needed in this session; do not do the task of the reminder again."
  printf '%s' "$note" | "${NODE:-node}" "$PIPOST" send --to "$addr" --from "reminder:$slug" >/dev/null 2>&1 || true
  echo "started a new session $fresh_addr in $where; $T_NAME is offline with $(( tokens / 1000 ))K tokens and got a note"
}

# Opens the session for a reminder. A reminder marked fresh starts a new
# session while its target is still offline. With --same, or when the target
# is live again, the target gets the brief it was not sent and is opened.
open_for() {
  local slug=$1 same=${2:-}
  if [[ -f "$STATE_DIR/$slug.fresh" && -z "$same" ]] && target_info "$TARGET" && [[ -z "$T_PID" ]]; then
    start_fresh "$TARGET" "$slug"
    return
  fi
  if [[ -f "$STATE_DIR/$slug.fresh" ]]; then
    send_brief "$slug" >/dev/null 2>&1
    rm -f "$STATE_DIR/$slug.fresh"
  fi
  resume_session "$TARGET" "$slug"
}

# Opens the session behind a pi-post address: focuses its Rex tab when it is
# live, resumes it in a new Rex tab when it is offline, and starts a new
# session with the brief when there is nothing to resume. Exit 0 only when
# pi is running; otherwise prints the reason and a manual command.
# With --same-pane, an offline session goes back to its own idle pane.
resume_session() {
  local addr=$1 slug=${2:-} same_pane=${3:-} sid cwd name pid file wname brief opened rsess rblock rwindow rlabel
  if [[ -f "$REGISTRY/$addr.json" ]]; then
    sid=$(reg_field "$addr" sessionId) cwd=$(reg_field "$addr" cwd)
    name=$(reg_field "$addr" name || echo "$addr") pid=$(reg_live_pid "$addr" || true)
  else
    IFS=$'\t' read -r sid cwd < <(session_by_address "$addr") ||
      { echo "$addr is not in the pi-post registry and no session file matches it"; return 1; }
    name=$addr pid=""
  fi
  wname=${slug:-$name}
  if [[ -n "$pid" ]]; then
    rex_up && read -r rsess rblock rwindow < <(rex_place_of_pid "$pid") ||
      { echo "$name is live but not in a Rex terminal; switch to it by hand"; return 1; }
    rex focus -s "$rsess" "$rblock" >/dev/null 2>&1 || true
    if rex_show "$rsess" "$rwindow"; then echo "focused live session $name in Rex"
    else echo "Rex is in front; live session $name is in Rex session $(rex ls 2>/dev/null | awk -v id="${rsess: -6}" '$NF==id {print $1}') (turn on Remote Control to have it shown)"; fi
    return 0
  fi
  [[ -d "$cwd" ]] || { echo "$addr has no cwd"; return 1; }
  # Ephemeral sessions register with pi-post but never write a file.
  [[ -n "$sid" ]] && file=$(find "$HOME/.pi/agent/sessions" -name "*_$sid.jsonl" -print -quit 2>/dev/null)
  rex_up || { echo "no Rex server; run: cd $cwd && pi --session $sid"; return 1; }
  if [[ -n "${file:-}" && -n "$same_pane" ]] && read -r rsess rblock < <(idle_pane_of "$sid"); then
    # No new session when pi does not start here: it may only be slow, and
    # two pi processes on one session file corrupt it.
    type_pi_rex "$rsess" "$rblock" "$cwd" "$addr" --session "$file" ||
      { echo "pi did not start in its old pane; run: cd $cwd && pi --session $sid"; return 1; }
    echo "resumed offline session $name in its old pane"
    return 0
  fi
  if [[ -n "${file:-}" ]]; then
    opened=$(open_pi_rex "$cwd" "$wname" "$sid" "$addr" --session "$file") ||
      { echo "$opened; run: cd $cwd && pi --session $sid"; return 1; }
    read -r rsess rwindow rlabel <<<"$opened"
    echo "resumed offline session $name in tab $wname of Rex session $rlabel"
  else
    [[ -n "$slug" && -s "$STATE_DIR/$slug.txt" ]] || { echo "$name has no session file and no brief to start from"; return 1; }
    brief="Reminder $slug was for session $name ($addr), which cannot be resumed. Its brief follows."$'\n\n'"$(cat "$STATE_DIR/$slug.txt")"
    opened=$(open_pi_rex "$cwd" "$wname" "$sid" "" "$brief") ||
      { echo "$opened; brief: $STATE_DIR/$slug.txt"; return 1; }
    read -r rsess rwindow rlabel <<<"$opened"
    echo "$name had no session file; started a new session with the brief in tab $wname of Rex session $rlabel"
  fi
  rex_show "$rsess" "$rwindow" || true
}

# Prints pending, "snoozed to HH:MM", or open.
status_of() {
  local slug=$1
  if [[ -f "$(plist_of "$slug")" ]]; then echo pending
  elif [[ -f "$STATE_DIR/$slug.snooze" ]] && launchctl print "$UID_DOMAIN/$LABEL_PREFIX.$slug" >/dev/null 2>&1; then
    echo "snoozed to $(date -r "$(cat "$STATE_DIR/$slug.snooze")" '+%H:%M')"
  else echo open; fi
}

# --tsv: one line per reminder, for the pi /reminders extension:
# slug, status, due epoch, target, title, ask (tabs in text become spaces).
cmd_list() {
  local tsv=${1:-} meta slug found=0
  shopt -s nullglob
  for meta in "$STATE_DIR"/*.meta; do
    found=1
    slug=$(basename "$meta" .meta)
    (
      # shellcheck disable=SC1090 # reason: written by this script with printf %q
      source "$meta"
      status=$(status_of "$slug")
      if [[ -n "$tsv" ]]; then
        printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$slug" "$status" "$DUE" "$TARGET" "${TITLE//$'\t'/ }" "${ASK//$'\t'/ }"
      else
        printf '%-36s %-18s due %s  -> %s\n    %s: %s\n' "$slug" "$status" \
          "$(date -r "$DUE" '+%Y-%m-%d %H:%M %Z')" "$TARGET" "$TITLE" "$ASK"
      fi
    )
  done
  (( found )) || [[ -n "$tsv" ]] || echo "no pending or open reminders"
}

cmd_cancel() {
  local slug=$1 meta="$STATE_DIR/$1.meta"
  [[ -f "$meta" || -f "$(plist_of "$slug")" ]] || die "no reminder named $slug"
  rm -f "$(plist_of "$slug")"
  close_state "$slug"
  launchctl bootout "$UID_DOMAIN/$LABEL_PREFIX.$slug" 2>/dev/null || true
}

cmd_resume() {
  local slug=$1 same=${2:-} out
  [[ -f "$STATE_DIR/$slug.meta" ]] || die "no reminder named $slug"
  # shellcheck disable=SC1090 # reason: written by this script with printf %q
  source "$STATE_DIR/$slug.meta"
  if out=$(open_for "$slug" "$same"); then
    log "$slug" "resume: $out"; echo "[OK] $out"
    cmd_cancel "$slug"
  else
    log "$slug" "resume failed: $out"; die "$out"
  fi
}

# --fire is launchd's entry point and does nothing before the due time, and
# it waits on a modal alert, so a caller cannot run it inline. --now moves the
# due time to now and has launchd start the job: same alert, same delivery.
cmd_now() {
  local slug=$1 meta="$STATE_DIR/$1.meta" tmp
  [[ -f "$meta" ]] || die "no reminder named $slug"
  [[ -f "$(plist_of "$slug")" ]] || die "$slug already fired"
  tmp=$(mktemp "$meta.XXXXXX")
  sed "s/^DUE=.*/DUE=$(date +%s)/" "$meta" > "$tmp" && mv "$tmp" "$meta"
  log "$slug" "run now: due time moved to now"
  /bin/launchctl kickstart "$UID_DOMAIN/$LABEL_PREFIX.$slug" >/dev/null 2>&1 || die "launchd could not start $slug"
  echo "[OK] firing $slug now"
}

# Full wake = graphics capability on. A dark wake has only CPU and network.
full_wake() { /usr/bin/pmset -g systemstate 2>/dev/null | /usr/bin/grep -q Graphics; }

# Runs under launchd. Must not exit on error before the final bootout.
cmd_fire() {
  local slug=$1 label="$LABEL_PREFIX.$1" meta="$STATE_DIR/$1.meta"
  set +e
  if [[ ! -f "$meta" ]]; then log "$slug" "fired with no state; removing job"; rm -f "$(plist_of "$slug")"
    /bin/launchctl bootout "$UID_DOMAIN/$label" 2>/dev/null; exit 0; fi
  # shellcheck disable=SC1090 # reason: written by this script with printf %q
  source "$meta"
  local now late out rc msg name
  now=$(date +%s)
  if (( now < DUE )); then log "$slug" "loaded, not due until $(date -r "$DUE" '+%Y-%m-%d %H:%M %Z')"; exit 0; fi
  # launchd also fires in a dark wake (Mac asleep, no display). A brief
  # sent then starts a turn whose request dies when the Mac sleeps again
  # seconds later: 14 timeouts on 2026-12-14. Wait for a full wake.
  if ! full_wake; then
    log "$slug" "due in a dark wake; waiting for a full wake"
    while ! full_wake; do sleep 20; done
    log "$slug" "full wake; delivering"
    now=$(date +%s)
  fi
  late=$(( now - DUE ))
  if (( late > 30 * 86400 )); then
    log "$slug" "more than 30 days late; dropping without delivery"
    rm -f "$(plist_of "$slug")"; close_state "$slug"
    /bin/launchctl bootout "$UID_DOMAIN/$label" 2>/dev/null; exit 0
  fi
  rm -f "$(plist_of "$slug")"

  # A large offline target does not get the brief: Resume starts a new
  # session with it (start_fresh). Every other target gets it now.
  local plan
  if [[ ! -f "$STATE_DIR/$slug.sent" && ! -f "$STATE_DIR/$slug.fresh" ]]; then
    if plan=$(fresh_plan "$TARGET"); then
      printf '%s\n' "$plan" > "$STATE_DIR/$slug.fresh"
      log "$slug" "target is offline with ${plan%%|*} tokens (limit $FRESH_LIMIT); brief held, Resume starts a new session"
    else
      send_brief "$slug" "$late"
    fi
  fi

  name=$(reg_field "$TARGET" name || echo "$TARGET")
  msg=$ASK
  (( late > 120 )) && msg="$msg (late by $(( late / 60 )) min)"
  msg="$msg"$'\n\n'"Session: $name"
  if [[ -f "$STATE_DIR/$slug.fresh" ]]; then
    plan=$(cat "$STATE_DIR/$slug.fresh")
    msg="$msg (offline, $(( ${plan%%|*} / 1000 ))K tokens)"$'\n'"Resume opens a new session with the brief."
  fi
  while [[ -f "$meta" ]]; do
    out=$(alert "$TITLE" "$msg" buttons 2>&1); rc=$?
    log "$slug" "alert rc=$rc ${out//$'\n'/ }"
    (( rc == 0 )) || break
    case "$out" in
      gave-up|Later) log "$slug" "left open"; break ;;
      "Snooze 1h")
        local snooze_until=$(( $(date +%s) + 3600 ))
        echo "$snooze_until" > "$STATE_DIR/$slug.snooze"
        # Wall-clock poll: sleep's clock pauses while the Mac sleeps.
        while (( $(date +%s) < snooze_until )) && [[ -f "$meta" ]]; do sleep 30; done
        rm -f "$STATE_DIR/$slug.snooze" ;;
      Resume)
        # The reminder closes only once pi runs; a failed resume leaves it
        # open in --list with its brief, for remind-at.sh --resume <slug>.
        if out=$(open_for "$slug"); then log "$slug" "resume: $out"; close_state "$slug"
        else log "$slug" "resume failed: $out"
          alert "Resume failed: $TITLE" "$out"$'\n\n'"The reminder stays open. Retry: remind-at.sh --resume $slug" >/dev/null 2>&1; fi
        break ;;
      *) break ;;
    esac
  done
  log "$slug" "done; booting out $label"
  /bin/launchctl bootout "$UID_DOMAIN/$label" 2>/dev/null
}

case "${1:-}" in
  --list) [[ -z "${2:-}" || "$2" == --tsv ]] || die "usage: remind-at.sh --list [--tsv]"; cmd_list "${2:-}"; exit 0 ;;
  --cancel) valid_slug "${2:?usage: remind-at.sh --cancel <slug>}"; cmd_cancel "$2"; echo "[OK] canceled $2"; exit 0 ;;
  --done) valid_slug "${2:?usage: remind-at.sh --done <slug>}"
    [[ -f "$STATE_DIR/$2.meta" ]] || die "no reminder named $2"
    cmd_cancel "$2"; log "$2" "closed with --done"; echo "[OK] closed $2"; exit 0 ;;
  --resume) valid_slug "${2:?usage: remind-at.sh --resume <slug> [--same]}"
    [[ -z "${3:-}" || "$3" == --same ]] || die "usage: remind-at.sh --resume <slug> [--same]"
    cmd_resume "$2" "${3:-}"; exit 0 ;;
  --fire) valid_slug "${2:?}"; cmd_fire "$2"; exit 0 ;;
  --now) valid_slug "${2:?usage: remind-at.sh --now <slug>}"; cmd_now "$2"; exit 0 ;;
  --open) usage="usage: remind-at.sh --open <s-address> [label] [--same-pane]"
    [[ "${2:-}" =~ ^s-[0-9a-f]{12}$ ]] || die "$usage"
    addr=$2 label="" same_pane=""; shift 2
    for arg in "$@"; do
      if [[ "$arg" == --same-pane ]]; then same_pane=1
      elif [[ -z "$label" ]]; then valid_slug "$arg"; label=$arg
      else die "$usage"; fi
    done
    out=$(resume_session "$addr" "$label" "$same_pane") || die "$out"
    echo "[OK] $out"; exit 0 ;;
  --start-rex) start_rex || die "the Rex server did not start"; exit 0 ;;
esac

to="" title="" ask=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --to) to=${2:?--to needs a value}; shift 2 ;;
    --title) title=${2:?--title needs a value}; shift 2 ;;
    --ask) ask=${2:?--ask needs a value}; shift 2 ;;
    -h|--help) sed -n '2,42p' "$0"; exit 0 ;;
    --) shift; break ;;
    -*) die "unknown flag $1" ;;
    *) break ;;
  esac
done
[[ $# -eq 3 ]] || die "usage: remind-at.sh [--to target] --title text --ask text <slug> \"YYYY-MM-DD HH:MM\" <brief|->"
slug=$1 when=$2 body=$3
valid_slug "$slug"
[[ -n "$title" && -n "$ask" ]] || die "--title and --ask are required; the brief never appears in the alert"
(( ${#title} <= TITLE_MAX )) || die "--title is ${#title} chars; max $TITLE_MAX"
(( ${#ask} <= ASK_MAX )) || die "--ask is ${#ask} chars; max $ASK_MAX. Put detail in the brief"
[[ "$title$ask" != *$'\n'* ]] || die "--title and --ask must be one line"
[[ "$body" == "-" ]] && body=$(cat)
[[ -n "$body" ]] || die "empty brief"

due_epoch=$(date -j -f "%Y-%m-%d %H:%M:%S" "$when:00" +%s 2>/dev/null) || die "bad time '$when' (want YYYY-MM-DD HH:MM, local)"
(( due_epoch > $(date +%s) )) || die "time '$when' is in the past"

# fnm's per-shell multishell path dies with the shell; the default alias does not.
node_bin="$HOME/.local/share/fnm/aliases/default/bin/node"
if [[ ! -x "$node_bin" ]]; then
  node_bin=$(command -v node) || die "node not found"
  node_bin=$(cd "$(dirname "$node_bin")" && pwd -P)/$(basename "$node_bin")
fi
[[ -x "$PIPOST" ]] || die "pi-post CLI missing at $PIPOST"

if [[ -z "$to" ]]; then
  to=$("$node_bin" "$PIPOST" whoami 2>/dev/null | grep -oE 's-[0-9a-f]{12}' | head -1) \
    || die "no --to and pi-post whoami found no session; pass --to <address>"
fi
resolved=$(env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin "$node_bin" "$PIPOST" resolve "$to" 2>&1) \
  || die "pi-post cannot resolve '$to' under launchd's environment: $resolved"
addr=$(awk '/^address:/ {print $2}' <<<"$resolved")
[[ "$addr" =~ ^s-[0-9a-f]{12}$ ]] || die "could not read an address from pi-post resolve: $resolved"

label="$LABEL_PREFIX.$slug"
plist=$(plist_of "$slug")
mkdir -p "$STATE_DIR" "$AGENTS_DIR" "$(dirname "$LOG")"
launchctl bootout "$UID_DOMAIN/$label" 2>/dev/null || true
close_state "$slug"

printf '%s' "$body" > "$STATE_DIR/$slug.txt"
{
  printf 'TITLE=%q\n' "$title"
  printf 'ASK=%q\n' "$ask"
  printf 'TARGET=%q\n' "$addr"
  printf 'DUE=%q\n' "$due_epoch"
  printf 'NODE=%q\n' "$node_bin"
} > "$STATE_DIR/$slug.meta"

cal_month=$(date -r "$due_epoch" +%-m) cal_day=$(date -r "$due_epoch" +%-d)
cal_hour=$(date -r "$due_epoch" +%-H) cal_min=$(date -r "$due_epoch" +%-M)
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SELF</string><string>--fire</string><string>$slug</string></array>
  <key>StartCalendarInterval</key><dict>
    <key>Month</key><integer>$cal_month</integer><key>Day</key><integer>$cal_day</integer>
    <key>Hour</key><integer>$cal_hour</integer><key>Minute</key><integer>$cal_min</integer>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
EOF
plutil -lint "$plist" >/dev/null || die "generated plist is invalid: $plist"
launchctl bootstrap "$UID_DOMAIN" "$plist" || die "launchctl bootstrap failed for $plist"
launchctl print "$UID_DOMAIN/$label" >/dev/null 2>&1 || die "$label is not loaded after bootstrap"

echo "[OK] $slug due $(date -r "$due_epoch" '+%Y-%m-%d %H:%M %Z') -> $addr"
echo "     log $LOG; see remind-at.sh --list"
