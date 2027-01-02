#!/usr/bin/env bash
# checks.sh: the dotfiles house-rule checks. CI and the pre-push hook both
# run this, so a rule added here runs in both places.
#
# Usage: .githooks/checks.sh [--typecheck]
#
#   always       destructive-guard, tab-title, question-status, lookup-batch, session-audit, golem-lane,
#                construct-term, summon-golem, summon-familiar, pr-merge,
#                slack-pr-mark, familiar-remote, bash-prompt, claude-guard and
#                remind-at unit tests (remind-at: macOS only, skipped elsewhere);
#                every summon-mutants.mjs entry still matches its script
#                (the full run takes minutes: summon-mutants.yml);
#                verbs.json in sync with the Claude settings.base.json;
#                every sh and bash script passes shellcheck -S warning
#                (skipped when shellcheck is not installed, but not in CI)
#   --typecheck  also pi-typecheck.sh on this checkout's extensions only
#                (skipped on a host without the managed pi install, but not in CI)
#                (no ~/dev repos), against PI_VERSION or `pi --version`
#
# Exit: 0 when every check passes, 1 otherwise.

set -uo pipefail

root="$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DOTFILES="$root"
cd "$root" || exit 1
fail=0

# Steps run at the same time; the report keeps their order.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
labels=()
skipped=()

step() {
  local n=${#labels[@]}
  labels+=("$1"); shift
  ( "$@" >"$work/$n.out" 2>&1; echo $? >"$work/$n.rc" ) &
}

report() {
  wait
  local n
  for n in "${!labels[@]}"; do
    if [[ "$(cat "$work/$n.rc" 2>/dev/null)" == 0 ]]; then
      echo "ok    ${labels[$n]}"
    else
      fail=1
      echo "FAIL  ${labels[$n]}"
      tail -60 "$work/$n.out" | sed 's/^/      /'
    fi
  done
}

# Tracked files with an sh or bash first line, plus the sourced lib/*.sh files.
# bash/ (interactive startup files) and *.retired are left out.
shellScripts() {
  local f first
  while IFS= read -r f; do
    [[ -f "$f" && ! -L "$f" ]] || continue
    first=""
    IFS= read -r first <"$f" 2>/dev/null
    [[ "$first" =~ ^#!.*[/\ ](ba)?sh([[:space:]]|$) || "$f" == */lib/*.sh ]] && printf '%s\0' "$f"
  done < <(git ls-files -- ':!bash/' ':!*.retired')
}

runShellcheck() {
  shellScripts >"$work/scripts"
  [[ -s "$work/scripts" ]] || { echo "no shell scripts found"; return 1; }
  xargs -0 shellcheck -S warning -f gcc <"$work/scripts"
}

step "destructive-guard tests" node --test pi/.pi/agent/extensions/destructive-guard/*.test.mjs
step "tab-title tests" node --experimental-strip-types --test pi/.pi/agent/tests/tab-title.test.ts
step "question-status tests" node --experimental-strip-types --test pi/.pi/agent/tests/question-status.test.ts
step "lookup-batch tests" node --experimental-strip-types --test pi/.pi/agent/tests/lookup-batch.test.ts
step "session-audit tests" node --test agents/.agents/skills/session-audit/scripts/*.test.mjs
step "golem lane tests" node --test scripts/sandbox/golem-request.test.mjs
step "construct-term tests" node --test scripts/.scripts/tests/construct-term.test.mjs
step "summon-golem tests" node --test scripts/.scripts/tests/summon-golem.test.mjs
step "summon-familiar tests" node --test scripts/.scripts/tests/summon-familiar.test.mjs
step "summon mutants match" node scripts/.scripts/tests/summon-mutants.mjs --stale
step "pr-merge tests" node --test scripts/.scripts/tests/pr-merge.test.mjs
step "slack-pr-mark tests" node --test scripts/.scripts/tests/slack-pr-mark.test.mjs
step "familiar-remote tests" node --test scripts/familiar-remote/test/*.test.mjs
step "bash-prompt tests" node --test scripts/.scripts/tests/bash-prompt.test.mjs
step "claude-guard tests" node --test scripts/.scripts/tests/claude-guard.test.mjs
step "remind-at tests" node --test scripts/.scripts/tests/remind-at.test.mjs
step "verbs.json sync" node agents/.agents/scripts/sync-verbs.mjs --check
if [[ -n "${CI:-}" ]] || command -v shellcheck >/dev/null; then
  step "shellcheck" runShellcheck
else
  skipped+=("skip  shellcheck (not installed)")
fi

if [[ "${1:-}" == "--typecheck" ]]; then
  version="${PI_VERSION:-$(pi --version 2>/dev/null)}"
  if [[ -z "$version" ]]; then
    skipped+=("skip  pi typecheck (no pi and no PI_VERSION)")
  elif [[ -z "${CI:-}" && ! -d "$HOME/.pi/agent/install/releases/$version/node_modules" ]]; then
    # pi-typecheck.sh reads the managed install. A host with pi from npm (chaos)
    # has no release there, and the pre-push hook refused every push under pi/.
    skipped+=("skip  pi typecheck (no managed pi $version install here; CI runs it)")
  else
    # A blank repo list skips the ~/dev checkouts: they are not this push.
    step "pi typecheck ($version)" env PI_TYPECHECK_REPOS=" " scripts/.scripts/pi-typecheck.sh "$version"
  fi
fi

report
for s in ${skipped[@]+"${skipped[@]}"}; do echo "$s"; done
exit "$fail"
