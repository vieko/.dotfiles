#!/usr/bin/env bash
# Claude Code status line: a fixed label and the folder, with a warning in
# front when the destructive guard's hook is not working.
#
#   guard:OFF!  the last guard-selftest.sh run failed, or there is no recent
#               result and a self-test did not write one (it is missing or
#               broken)
#   guard:?     no recent result yet; the first self-test is still running
#   guard:off   this session has PI_DESTRUCTIVE_GUARD=off
#
# Claude Code runs this on each assistant message, so it is also the timer for
# the self-test: sessions live for days and the hook can break after
# SessionStart. The usual path starts no program it did not start before. The
# self-test always runs in the background, since Claude Code cancels a status
# line that is still running when the next update comes.

input=$(cat)

CWD=$(jq -r '.workspace.current_dir' <<<"$input")
# Not ${CWD/#$HOME/~}: bash 5.2 expands the ~ back to $HOME.
[[ "$CWD" == "$HOME"* ]] && CWD="~${CWD#"$HOME"}"

refresh=120 # seconds before an ok result is tested again
retry=30    # the same for a fail, so a fix shows soon
old=900     # seconds after which a result says nothing
grace=20    # seconds a started self-test has to write its result (it gives up at 15)
patience=3  # seconds the run that starts a test waits for it, when there is no recent result

off=$'\033[1;31mguard:OFF!\033[0m '
guard=""
stateFile="${XDG_STATE_HOME:-$HOME/.local/state}/destructive-guard/claude-hook"
selftest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/guard-selftest.sh"
now="${EPOCHSECONDS:-$(date +%s)}"

readState() {
  status="" stamp=0
  [[ -r "$stateFile" ]] && read -r status stamp _ <"$stateFile"
  [[ "$stamp" =~ ^[0-9]+$ ]] || stamp=0
}

# startTest LOST: the marker holds when this run started, and whether the run
# before it was lost (it started after the last result and wrote none).
startTest() {
  [[ -d "${stateFile%/*}" ]] || mkdir -p "${stateFile%/*}" 2>/dev/null
  printf '%s %s\n' "$now" "$1" 2>/dev/null >"$stateFile.run"
  ("$selftest" </dev/null >/dev/null 2>&1 &)
}

if [[ "${PI_DESTRUCTIVE_GUARD:-}" == off ]]; then
  guard=$'\033[33mguard:off\033[0m '
elif [[ ! -x "$selftest" ]]; then
  # Nothing can vouch for the hook.
  guard=$off
else
  readState
  started=0 lost=0
  [[ -r "$stateFile.run" ]] && read -r started lost _ <"$stateFile.run"
  [[ "$started" =~ ^[0-9]+$ ]] || started=0
  [[ "$lost" == 1 ]] || lost=0
  # A run that has not written its result yet: leave it to land.
  pending=0
  ((started > stamp && now - started <= grace)) && pending=1
  [[ "$status" == ok ]] || refresh=$retry

  if ((now - stamp > old)); then
    # Nothing recent to go on (a first session after a quiet spell).
    if ((!pending)); then
      lost=$((started > stamp))
      startTest "$lost"
      # A short wait, so a working hook shows no warning at all.
      SECONDS=0
      while ((SECONDS < patience && now - stamp > old)); do
        sleep 0.1
        readState
      done
    fi
  elif ((now - stamp > refresh && !pending)); then
    startTest 0
  fi

  if ((now - stamp > old)); then
    if ((lost)); then
      guard=$off
    else
      guard=$'\033[33mguard:?\033[0m '
    fi
  elif [[ "$status" != ok ]]; then
    guard=$off
  fi
fi

printf "%s\033[1mSUMMONING DEMONS\033[22m ▲ %s" "$guard" "$CWD"
