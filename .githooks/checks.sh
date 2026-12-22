#!/usr/bin/env bash
# checks.sh: the dotfiles house-rule checks. CI and the pre-push hook both
# run this, so a rule added here runs in both places.
#
# Usage: .githooks/checks.sh [--typecheck]
#
#   always       destructive-guard, tab-title, lookup-batch, session-audit, golem-lane,
#                construct-term, summon-golem, summon-familiar, pr-merge,
#                slack-pr-mark and remind-at unit tests
#                (remind-at: macOS only, skipped elsewhere);
#                verbs.json in sync with the Claude settings.base.json
#   --typecheck  also pi-typecheck.sh on this checkout's extensions only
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
      tail -25 "$work/$n.out" | sed 's/^/      /'
    fi
  done
}

step "destructive-guard tests" node --test pi/.pi/agent/extensions/destructive-guard/*.test.mjs
step "tab-title tests" node --experimental-strip-types --test pi/.pi/agent/tests/tab-title.test.ts
step "lookup-batch tests" node --experimental-strip-types --test pi/.pi/agent/tests/lookup-batch.test.ts
step "session-audit tests" node --test agents/.agents/skills/session-audit/scripts/*.test.mjs
step "golem lane tests" node --test scripts/sandbox/golem-request.test.mjs
step "construct-term tests" node --test scripts/.scripts/tests/construct-term.test.mjs
step "summon-golem tests" node --test scripts/.scripts/tests/summon-golem.test.mjs
step "summon-familiar tests" node --test scripts/.scripts/tests/summon-familiar.test.mjs
step "pr-merge tests" node --test scripts/.scripts/tests/pr-merge.test.mjs
step "slack-pr-mark tests" node --test scripts/.scripts/tests/slack-pr-mark.test.mjs
step "remind-at tests" node --test scripts/.scripts/tests/remind-at.test.mjs
step "verbs.json sync" node agents/.agents/scripts/sync-verbs.mjs --check

if [[ "${1:-}" == "--typecheck" ]]; then
  version="${PI_VERSION:-$(pi --version 2>/dev/null)}"
  if [[ -z "$version" ]]; then
    skipped="skip  pi typecheck (no pi and no PI_VERSION)"
  else
    # A blank repo list skips the ~/dev checkouts: they are not this push.
    step "pi typecheck ($version)" env PI_TYPECHECK_REPOS=" " scripts/.scripts/pi-typecheck.sh "$version"
  fi
fi

report
[[ -z "${skipped:-}" ]] || echo "$skipped"
exit "$fail"
