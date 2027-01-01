#!/usr/bin/env bash
# Claude Code status line: a fixed label and the folder, with a warning in
# front when the destructive guard's hook is not working.
#
#   guard:OFF!  the last guard-selftest.sh run failed, or there is no recent
#               result (the self-test itself is missing or broken)
#   guard:off   this session has PI_DESTRUCTIVE_GUARD=off
#
# Claude Code runs this on each assistant message, so it is also the timer for
# the self-test: sessions live for days and the hook can break after
# SessionStart. The usual path starts no program it did not start before:
# the self-test runs when its result is due, in the background, and the next
# run reads it.

input=$(cat)

CWD=$(jq -r '.workspace.current_dir' <<<"$input")
# Not ${CWD/#$HOME/~}: bash 5.2 expands the ~ back to $HOME.
[[ "$CWD" == "$HOME"* ]] && CWD="~${CWD#"$HOME"}"

refresh=120 # seconds before an ok result is tested again
retry=30    # the same for a fail, so a fix shows soon
old=900     # seconds after which a result says nothing

guard=""
if [[ "${PI_DESTRUCTIVE_GUARD:-}" == off ]]; then
  guard=$'\033[33mguard:off\033[0m '
else
  stateFile="${XDG_STATE_HOME:-$HOME/.local/state}/destructive-guard/claude-hook"
  selftest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/guard-selftest.sh"
  now="${EPOCHSECONDS:-$(date +%s)}"
  readState() {
    status="" stamp=0
    [[ -r "$stateFile" ]] && read -r status stamp _ <"$stateFile"
    [[ "$stamp" =~ ^[0-9]+$ ]] || stamp=0
  }
  readState
  age=$((now - stamp))
  [[ "$status" == ok ]] || refresh=$retry
  if ((age > old)); then
    # Nothing recent to go on (a first session after a quiet spell): wait for
    # an answer instead of showing a warning that the next run takes back.
    "$selftest" </dev/null >/dev/null 2>&1
    readState
  elif ((age > refresh)) && [[ ! "$stateFile.run" -nt "$stateFile" ]]; then
    # One run per result: the marker is newer than the file until it lands.
    : 2>/dev/null >"$stateFile.run"
    ("$selftest" </dev/null >/dev/null 2>&1 &)
  fi
  if [[ "$status" != ok ]] || ((now - stamp > old)); then
    guard=$'\033[1;31mguard:OFF!\033[0m '
  fi
fi

printf "%s\033[1mSUMMONING DEMONS\033[22m ▲ %s" "$guard" "$CWD"
