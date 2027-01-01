#!/usr/bin/env bash
# guard-selftest.sh: check that the destructive guard's Claude Code hook works.
#
# The PreToolUse hook fails open: a broken one stops no call (see
# pi/.pi/agent/extensions/destructive-guard/claude-hook.mjs). This runs the
# hook command from settings.json the way Claude Code does, with a call the
# guard must ask about, under the hook's own time limit. It writes one line to
# $XDG_STATE_HOME/destructive-guard/claude-hook:
#
#   ok <epoch seconds> <ms>ms
#   fail <epoch seconds> <reason>
#
# statusline.sh reads that file and shows guard:OFF! on a fail or an old file,
# and reruns this script when the file is due. SessionStart runs it with --hook.
#
# It reads the user settings file only. A hook switched off in another layer
# (a project's .claude/settings*.json, managed settings, --settings) is not seen.
# disableAllHooks there fails the test, but only a run by hand says so: it
# also turns off SessionStart hooks and the status line.
#
# GUARD_SELFTEST_PATIENCE: the most seconds to wait for the hook (15).
#
# Usage: guard-selftest.sh [--hook]
#   --hook  on a fail, print a systemMessage (Claude Code shows it to the user)
#           and a note for the agent; print nothing when ok; always exit 0
# Exit: 0 ok, 1 fail.

set -uo pipefail

hookMode=0
[[ "${1:-}" == "--hook" ]] && hookMode=1

settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
stateDir="${XDG_STATE_HOME:-$HOME/.local/state}/destructive-guard"
stateFile="$stateDir/claude-hook"
gated="vercel --prod"
payload="{\"hook_event_name\":\"PreToolUse\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"$gated\"},\"cwd\":\"/tmp\"}"

tmp=""
trap '[[ -n "$tmp" ]] && rm -rf "$tmp"' EXIT

# Milliseconds. EPOCHREALTIME is bash 5; whole seconds are enough without it.
clock() {
  if [[ -n "${EPOCHREALTIME:-}" ]]; then
    echo $((${EPOCHREALTIME/[.,]/} / 1000))
  else
    echo $(($(date +%s) * 1000))
  fi
}

# finish STATUS DETAIL: write the state file, report, exit.
finish() {
  local status="$1" detail="${2//[$'\n\r\t']/ }"
  detail="${detail:0:200}"
  # Written beside the file and renamed, so a reader never sees half a line.
  mkdir -p "$stateDir" 2>/dev/null &&
    printf '%s %s %s\n' "$status" "${EPOCHSECONDS:-$(date +%s)}" "$detail" >"$stateFile.$$" 2>/dev/null &&
    mv -f "$stateFile.$$" "$stateFile" 2>/dev/null
  if [[ "$status" == ok ]]; then
    ((hookMode)) || echo "destructive-guard: ok ($detail)"
    exit 0
  fi
  if ((hookMode)); then
    local fix="Fix it, then run ~/.claude/guard-selftest.sh."
    if command -v jq >/dev/null 2>&1; then
      jq -cn --arg user "destructive-guard is OFF: $detail. Calls are not being checked. $fix" \
        --arg agent "The destructive-guard PreToolUse hook failed its self-test ($detail), so this session does not gate destructive commands. Tell the user now. Until it is fixed, run nothing that deploys, migrates a database, publishes a package, force-pushes or deletes without the user's word in the turn." \
        '{systemMessage: $user, hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $agent}}'
    else
      echo '{"systemMessage":"destructive-guard is OFF: jq is not installed, so the hook could not be tested. Calls may not be checked."}'
    fi
    exit 0
  fi
  echo "destructive-guard: hook is OFF: $detail" >&2
  exit 1
}

command -v jq >/dev/null 2>&1 || finish fail "jq is not installed"
[[ -r "$settings" ]] || finish fail "no settings file at $settings"

# One jq start for all three: disableAllHooks, then the timeout and the command
# of the guard's entry among the PreToolUse hooks that run for a Bash call.
# Claude Code's limit for a command hook with no timeout of its own is 600 s.
# shellcheck disable=SC2016
read='([.hooks.PreToolUse[]?
    | select((.matcher // "") as $m | $m == "" or $m == "*" or ($m | test("(^|[^A-Za-z])Bash([^A-Za-z]|$)")))
    | .hooks[]?
    | select(.type == "command" and ((.command // "") | contains("destructive-guard/claude-hook.mjs")))][0]) as $e
  | (.disableAllHooks // false), ($e.timeout // 600), ($e.command // "")'
disabled="" limit="" command=""
{
  IFS= read -r disabled
  IFS= read -r limit
  IFS= read -r -d '' command
} < <(jq -r "$read" "$settings" 2>/dev/null)
command="${command%$'\n'}"
[[ "$disabled" == true ]] && finish fail "disableAllHooks is set in $settings, so no hook runs"
[[ -n "$command" ]] || finish fail "no destructive-guard PreToolUse hook for Bash in $settings (run setup-claude.sh)"
[[ "$limit" =~ ^[0-9]+$ ]] || limit=600
# This test does not wait past 15 s: statusline.sh gives a run 20 s to land.
patience="${GUARD_SELFTEST_PATIENCE:-15}"
[[ "$patience" =~ ^[0-9]+$ ]] || patience=15
((patience > limit)) && patience=$limit

tmp="$(mktemp -d)" || finish fail "mktemp failed"

start="$(clock)"
# The off switch is one session's choice; statusline.sh shows it for that session.
# The writer ignores SIGPIPE and exits 0 whatever happens to its write. A hook
# that ends without reading its input (the `|| true` kind with no guard file)
# can be gone before the write; SIGPIPE then killed the writer, and under
# pipefail the run read as "the hook command exited 141" (seen once in CI).
{ trap '' PIPE; printf '%s' "$payload" 2>/dev/null; exit 0; } | PI_DESTRUCTIVE_GUARD='' sh -c "$command" >"$tmp/out" 2>"$tmp/err" &
pid=$!
# Claude Code cancels a hook at its limit and allows the call.
(
  # Stopped early (the hook answered): not a timeout.
  sleep "$patience" || exit 0
  : >"$tmp/timedOut"
  pkill -P "$pid" 2>/dev/null
  kill "$pid" 2>/dev/null
) </dev/null >/dev/null 2>&1 &
dog=$!
wait "$pid" 2>/dev/null
rc=$?
pkill -P "$dog" 2>/dev/null
kill "$dog" 2>/dev/null
wait "$dog" 2>/dev/null
ms=$(($(clock) - start))

# node prints a code frame first; the line that names the error ("Error: x",
# "SyntaxError: x", "Error [ERR_X]: x") says more.
why=""
if [[ -s "$tmp/err" ]]; then
  why="$(grep -m1 -E '^[A-Za-z]*Error( \[[A-Z0-9_]+\])?:' "$tmp/err" || tail -n 1 "$tmp/err")"
fi

if [[ -e "$tmp/timedOut" ]]; then
  if ((patience < limit)); then
    finish fail "the hook did not answer in ${patience}s (its limit is ${limit}s)"
  fi
  finish fail "the hook did not answer in ${limit}s"
fi
if ((rc != 0)); then
  finish fail "the hook command exited $rc${why:+: $why}"
fi
decision="$(jq -r '.hookSpecificOutput.permissionDecision // empty' "$tmp/out" 2>/dev/null)"
if [[ "$decision" != ask ]]; then
  finish fail "the hook answered '${decision:-nothing}' to \`$gated\`, not 'ask'${why:+: $why}"
fi
finish ok "${ms}ms"
