#!/usr/bin/env bash
# summon-golem.sh -- dispatch an Anvil golem in a named Rex window with a
# guaranteed completion ping back to the summoner via pi-post.
#
# Encodes the invariants from the 2026-08-21 golem-2055 dispatch review:
#   1. The completion ping is wired HERE, at dispatch, not trusted to the
#      spec or the summoner's memory. The spec describes the outcome; the
#      wrapper owns logistics. The agent inside an anvil run is gate-bound
#      and never does messaging.
#   2. The summoner's address is captured from this shell's env and baked
#      into the runner as a literal. A Rex window gets a fresh login env,
#      never the dispatching pane's -- interpolation-by-luck is not a
#      mechanism.
#   3. `anvil run --json` writes the result to a file; the ping reports the
#      parsed verdict. No `$?`-through-tee: with --json the stream goes to
#      stderr and stdout is the result, so anvil's exit status is direct.
#   4. The ping fires on EVERY exit path (green, red, crash, killed window)
#      via an EXIT trap, so silence always means "still running".
#   6. The ping body is piped over stdin. This host runs SentinelOne, which
#      SIGKILLs processes whose argv looks like shell (gate commands do);
#      see ping() below. Rule for anything in this script: no code-like
#      text on a command line.
#   5. -v --reasoning are on by default (AGENTS.md dispatch rule).
#   7. With -B, the golem shows on the sigil session map as a task: `doing`
#      at dispatch, updated from the same EXIT trap as the ping (sigil#51).
#      The map is a view, never a gate: a down sigil server only warns.
#   8. The sandbox is the default lane (dotfiles#73). golem-request.mjs
#      builds the controller's request from the anvil args; a run the
#      controller would refuse (no --verify gate, a private repo it cannot
#      clone, a dirty checkout, a flag it does not pass on) runs on the Mac,
#      and the reason is printed and logged. summons.log gets lane= on the
#      dispatch line and a kind=golem-result line on every exit.
#
# The ping is a claim, not a review: every golem diff still passes the one
# review pipeline (PHYREXIA.md standing invariant).
#
# Usage:
#   summon-golem.sh [-m alias] [-r reason] [-e K=V]... [-n] [--sandbox|--local=<why>] [-R] [-k] [-B board] [-S stream] <name> <spec-or-prompt> [anvil args...]
#
#   (default)  sandbox lane when the run fits it, else the Mac with a reason
#   --sandbox  sandbox or nothing: refuse instead of falling back to the Mac
#   --local=<why>  run on the Mac; skip the sandbox. <why> is the real
#              cause, logged as why="--local: <why>" in summons.log
#              (e.g. "rerun after sandbox void", "sigil has no snapshot").
#              A bare --local is refused: the trial in dotfiles#73 could
#              not tell five of six Mac runs apart.
#   ANVIL_SANDBOX_REQUEST=<file>  use a hand-written request instead of
#              building one (the bake-off's way)
#
#   -m alias   vessel: haiku|sol|sonnet|opus|fable|astra|luna|terra|glm (anvil's aliases;
#              astra needs anvil >= 0.3.1, sol the 2026-09-22 alias refresh).
#              Default: sol (PHYREXIA golem binding since the 2026-11-28
#              bake-off; still cross-family under an Anthropic reviewer)
#   -r reason  why the base is not sol, as one word or a hyphenated phrase
#              (moderation, governance-paths, ...). Logged as reason=<...> in
#              summons.log. A fable or opus base without it prints a nag
#              and still runs (PHYREXIA.md Vessels, open proof 3)
#   -n         dry run: print the runner script and window command, run nothing
#   -R         no report-back: skip the completion ping. Deliberate opt-out
#              only -- the golem then finishes silently (golem-2055 mode:
#              poll the pane or anvil status)
#   -e K=V     export an env var into the golem's process tree only (anvil,
#              its worktree install, the agent's shell, the gate). Repeatable.
#              Canonical use: `-e npm_config_min_release_age=0` when the target
#              repo's lockfile pins a package inside npm's release cooldown
#              (npm/cli#9715: with omit-lockfile-registry-resolved the
#              min-release-age-exclude list is ignored at extract time, so a
#              fresh worktree install fails with ETARGET). Scoped here, not in
#              .npmrc, so the cooldown stays on for everything else. Review the
#              lockfile diff of such a run: transitives inside the cooldown
#              can move too.
#   -B board   put the golem on the session map that sigil board binds to
#              (map-<board up to '--'>), as task golem-<name>: `doing` at
#              dispatch; `done` (detail: review pending) on a green exit,
#              still `doing` with the exit code otherwise. '@' means the
#              summoner's board, as in summon-familiar.sh. sigil#51.
#   -S stream  open the window in the Rex session named <stream>, created
#              when missing, instead of the summoner's session. One
#              session per work stream, e.g. the epic or issue; Rex shows the
#              session name under each tab. Lowercase words joined by hyphens.
#   -k         keep the window open. Default: a golem that wrote a result
#              and delivered its ping closes its window after 10s, green or
#              red (the log + result JSON on disk are the forensic artifacts;
#              the pane adds nothing). A crash, a missing result or an
#              undelivered ping keeps the window. With -R only green closes.
#
#   <name>     construct name; window becomes golem-<name> (convention:
#              the issue number, e.g. 2055)
#   <spec>     path to a spec file (absolutized) or a literal prompt string
#   [args...]  passed to `anvil run` verbatim (--from, --verify, --scope,
#              --contract, --effort, -C, ...)
#
# Requires a Rex terminal (construct-term.sh has the Rex commands). The
# window opens with a login shell (env hydration), then runs a generated
# runner script; the pane closes itself once the result is on disk and the
# ping is delivered (-k to keep it). The summoner closes a window that
# stays: construct-term.sh close golem-<name>.

set -euo pipefail

# Long-form lane switches are removed before getopts. Only switches before
# <name> count; anything after it is anvil's.
sandbox_mode=auto
local_why=""
filtered_args=()
lane_flags_done=0
for arg in "$@"; do
    if [[ $lane_flags_done -eq 0 && "$arg" == "--sandbox" ]]; then sandbox_mode=require
    elif [[ $lane_flags_done -eq 0 && "$arg" == "--local" ]]; then
        echo "error: --local needs a reason: --local=<why> (e.g. --local='rerun after sandbox void')" >&2; exit 2
    elif [[ $lane_flags_done -eq 0 && "$arg" == --local=* ]]; then
        sandbox_mode=off
        local_why="$(tr -d '"\n' <<<"${arg#--local=}")"
        [[ -n "${local_why// /}" ]] || { echo "error: --local= needs a reason after the '='" >&2; exit 2; }
    else
        [[ "$arg" == "--" ]] && lane_flags_done=1
        filtered_args+=("$arg")
    fi
done
set -- "${filtered_args[@]+"${filtered_args[@]}"}"
sandbox_enabled=0

LOG_DIR="$HOME/scratch/logs"
PIPOST_SHIM="$HOME/.pi/agent/post/bin/pi-post"   # stable, extension-owned (pi-post v0.7.0+, issue #6)
PIPOST_CACHE="$HOME/.pi/agent/git/github.com/vieko/pi-post/bin/pi-post.mjs"  # last resort: pi's cache layout is not a contract

alias_ok() {
    case "$1" in
        haiku|sol|sonnet|opus|fable|astra|luna|terra|glm) return 0 ;;
        *) return 1 ;;
    esac
}

# Default sol since 2026-11-28: the sandbox bake-off (PHYREXIA.md Vessels).
vessel="sol"
dry_run=0
no_report=0
keep_window=0
golem_env=()
board=""
reason=""
stream=""

while getopts "m:r:e:nRkB:S:" opt; do
    case "$opt" in
        m) vessel="$OPTARG" ;;
        r) reason="${OPTARG//[[:space:]]/-}" ;;
        e) [[ "$OPTARG" == *=* ]] || { echo "error: -e expects KEY=VALUE, got: $OPTARG" >&2; exit 2; }
           golem_env+=("$OPTARG") ;;
        n) dry_run=1 ;;
        R) no_report=1 ;;
        k) keep_window=1 ;;
        B) board="$OPTARG" ;;
        S) stream="$OPTARG" ;;
        *) exit 2 ;;
    esac
done
shift $((OPTIND - 1))

[[ -z "$stream" || "$stream" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "error: -S takes lowercase words joined by hyphens: $stream" >&2; exit 2; }
[[ $# -ge 2 ]] || { echo "usage: summon-golem.sh [-m alias] [-r reason] [-e K=V]... [-n] [--sandbox|--local=<why>] [-R] [-k] [-B board] [-S stream] <name> <spec-or-prompt> [anvil args...]" >&2; exit 2; }

alias_ok "$vessel" || { echo "error: unknown vessel alias: $vessel (anvil aliases: haiku|sol|sonnet|opus|fable|astra|luna|terra|glm)" >&2; exit 2; }

# Strong-base nag (2026-11-11): in 30 days, 4 fable-base golems were $44.84 of
# about $50 of golem spend and luna was tried on none of them, so open proof 3
# (PHYREXIA.md Vessels) had no data. Warn, never refuse; -r records the reason.
case "$vessel" in
    fable|opus)
        if [[ -z "$reason" ]]; then
            echo "nag: $vessel golem with no -r reason -- sol is the base, and the ladder reaches fable on its own." >&2
            echo "     A purge/delete/redact spec is a reason (-r moderation). Name any other with -r; it goes in summons.log." >&2
        fi
        ;;
esac

# A scoped PATH must still reach the tools the runner needs. golem-gtmeng-3319
# (2026-09-22) died twice with `anvil: command not found` / `pnpm: command not
# found` because the dispatcher wrote `-e PATH=<fnm bin>:/usr/bin:/bin` and
# dropped the `:$PATH` tail. Check here, where the mistake is cheap.
for kv in "${golem_env[@]+"${golem_env[@]}"}"; do
    [[ "${kv%%=*}" == "PATH" ]] || continue
    scoped_path="${kv#*=}"
    for tool in anvil node pnpm npm; do
        PATH="$scoped_path" command -v "$tool" >/dev/null 2>&1 \
            || { echo "error: -e PATH=... does not resolve '$tool'; append :\$PATH to the value (see docs/agent-maintenance.md)" >&2; exit 2; }
    done
done

name="$1"; spec="$2"; shift 2

# Spec: absolutize if it's a readable file, else pass through as a prompt.
if [[ -r "$spec" ]]; then
    spec="$(cd "$(dirname "$spec")" && pwd)/$(basename "$spec")"
    # Kind check: warn, never refuse (the suffix is unreliable; see
    # summon-familiar.sh and PHYREXIA.md summoning discipline).
    if [[ "$spec" == *-brief.md ]]; then
        echo "warn: $spec is named as a brief -- if it needs steering, use summon-familiar.sh -W fam-$name" >&2
        echo "      if it has a gate and needs no steering, rename it to *-spec.md" >&2
    fi
fi

# -B: the session map the golem shows on (sigil#51). Same '@' resolution as
# summon-familiar.sh; the map id follows sigil's mapForRoom rule (a map-*
# board is its own map, else map-<board before -->).
map_id=""
map_task=""
map_title=""
sigil_server="${SIGIL_SERVER:-http://127.0.0.1:5858}"
if [[ -n "$board" ]]; then
    if [[ "$board" == "@" ]]; then
        pins_dir="${SIGIL_PINS_DIR:-$HOME/dev/sigil/.rooms/pins}"
        board="${SIGIL_ROOM:-}"
        if [[ -z "$board" && -n "${PI_SESSION_ADDRESS:-}" && -r "$pins_dir/$PI_SESSION_ADDRESS" ]]; then
            board="$(tr -d '[:space:]' < "$pins_dir/$PI_SESSION_ADDRESS")"
        fi
        [[ -n "$board" ]] || { echo "error: -B @: the summoner has no SIGIL_ROOM and no sigil pin -- draw on a board first or name it" >&2; exit 2; }
    fi
    [[ "$board" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || { echo "error: -B: invalid board id: $board" >&2; exit 2; }
    if [[ "$board" == map-* ]]; then map_id="$(printf '%s' "$board" | tr '[:upper:]' '[:lower:]')"
    else map_id="$(printf 'map-%s' "${board%%--*}" | tr '[:upper:]' '[:lower:]' | cut -c1-64)"; fi
    map_task="$(printf 'golem-%s' "$name" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-' | cut -c1-64)"
    if [[ -r "$spec" ]]; then map_title="golem $name: $(basename "$spec" .md)"; else map_title="golem $name"; fi
    map_title="${map_title:0:80}"
fi

# Report-back address: captured here, where the summoner's env exists.
# Hard error without one -- a silent golem is the failure mode this script
# exists to prevent (symmetric with summon-familiar.sh).
summoner_address="${PI_SESSION_ADDRESS:-${PI_SESSION_ID:-}}"
report_to=""
if [[ $no_report -eq 0 ]]; then
    report_to="$summoner_address"
    if [[ -z "$report_to" ]]; then
        echo "error: no PI_SESSION_ADDRESS/PI_SESSION_ID in env -- cannot wire the completion ping" >&2
        echo "       run from inside a pi session's bash tool, or pass -R to deliberately summon without one" >&2
        exit 1
    fi
    # Resolve the pi-post CLI now, not in the window (whose PATH we don't own).
    if command -v pi-post >/dev/null 2>&1; then
        pipost_cmd="pi-post"
    elif [[ -x "$PIPOST_SHIM" ]]; then
        pipost_cmd="$(printf '%q' "$PIPOST_SHIM")"
    elif [[ -f "$PIPOST_CACHE" ]]; then
        pipost_cmd="node $(printf '%q' "$PIPOST_CACHE")"
    else
        echo "error: pi-post CLI not found (PATH or $PIPOST_CACHE) -- cannot wire the completion ping" >&2
        echo "       pass -R to deliberately summon without one" >&2
        exit 1
    fi
fi

mkdir -p "$LOG_DIR"
ts="$(date +%Y%m%d-%H%M%S)"

# Lane (dotfiles#73): sandbox when the run fits, else the Mac with a reason.
sandbox_request="${ANVIL_SANDBOX_REQUEST:-}"
sandbox_controller="${ANVIL_SANDBOX_CONTROLLER:-$HOME/.dotfiles/scripts/sandbox/anvil-sandbox.mjs}"
sandbox_builder="${ANVIL_SANDBOX_BUILDER:-$(dirname "$sandbox_controller")/golem-request.mjs}"
sandbox_lane_env="${ANVIL_SANDBOX_LANE_ENV:-$HOME/private/lanes/sandbox-golem.env}"
lane=local
lane_reason=""
req_dir=""
if [[ $sandbox_mode == off ]]; then
    lane_reason="--local: $local_why"
elif [[ -n "$sandbox_request" ]]; then
    [[ $dry_run -eq 1 || -r "$sandbox_request" ]] || { echo "error: ANVIL_SANDBOX_REQUEST is not a readable request JSON: $sandbox_request" >&2; exit 2; }
    lane=sandbox
else
    req_dir="$LOG_DIR/golem-$name-$ts.request"
    dispatch_id="$(printf '%s-%s' "$name" "$ts" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-80)"
    # The builder gets the lane env (non-secret ids) in a subshell only.
    plan="$(set -a; [[ -r "$sandbox_lane_env" ]] && source "$sandbox_lane_env"; set +a
            node "$sandbox_builder" --name "$name" --spec "$spec" --model "$vessel" --out "$req_dir" --dispatch "$dispatch_id" -- "$@" 2>/dev/null)" \
        || plan='{"lane":"local","reason":"the sandbox request builder failed"}'
    lane="$(jq -r '.lane // "local"' <<<"$plan" 2>/dev/null)" || lane=local
    if [[ "$lane" == sandbox ]]; then
        sandbox_request="$(jq -r '.request' <<<"$plan")"
    else
        lane=local
        lane_reason="$(jq -r '.reason // "the sandbox request builder gave no answer"' <<<"$plan" 2>/dev/null)" || lane_reason="the sandbox request builder gave no answer"
    fi
fi
if [[ $lane == local && $sandbox_mode == require ]]; then
    echo "error: --sandbox: this run cannot go to the sandbox: $lane_reason" >&2
    exit 2
fi
if [[ $lane == sandbox ]]; then
    [[ -r "$sandbox_controller" ]] || { echo "error: sandbox controller not found: $sandbox_controller" >&2; exit 2; }
    sandbox_enabled=1
fi

term="$HOME/.scripts/construct-term.sh"
backend="$("$term" backend 2>/dev/null)" || backend=""
[[ $dry_run -eq 1 || -n "$backend" ]] || { echo "error: summon-golem.sh requires a Rex terminal (\$REX_BLOCK is not set)" >&2; exit 1; }

log="$LOG_DIR/golem-$name-$ts.log"
result="$LOG_DIR/golem-$name-$ts.json"
runner="$LOG_DIR/golem-$name-$ts.runner.sh"
window="golem-$name"

# Build the anvil command with args quoted for the generated script.
anvil_cmd="anvil run $(printf '%q' "$spec") --model $(printf '%q' "$vessel") --json -v --reasoning"
for a in "$@"; do
    anvil_cmd+=" $(printf '%q' "$a")"
done

# --- generate the runner -------------------------------------------------
{
    cat <<EOF
#!/usr/bin/env bash
# generated by summon-golem.sh -- golem $name, $ts (window $window)
set -uo pipefail

RESULT=$(printf '%q' "$result")
LOG=$(printf '%q' "$log")
NAME=$(printf '%q' "$name")
WINDOW=$(printf '%q' "$window")
LANE=$(printf '%q' "$lane")
SUMMONS=$(printf '%q' "$LOG_DIR/summons.log")
PINGED=0
REPORTED=0   # 1 once the summoner has the outcome; the window may then close
EOF
    if [[ $sandbox_enabled -eq 1 ]]; then
        cat <<EOF
SANDBOX=1
REQUEST=$(printf '%q' "${sandbox_request:-${ANVIL_SANDBOX_REQUEST:-$HOME/scratch/logs/golem-$name-$ts.request.json}}")
CONTROLLER=$(printf '%q' "$sandbox_controller")
LANE_ENV=$(printf '%q' "$sandbox_lane_env")
[[ ! -r "\$LANE_ENV" ]] || source "\$LANE_ENV"
EOF
    fi
    for kv in "${golem_env[@]+"${golem_env[@]}"}"; do
        printf 'export %s=%q   # -e: scoped to this golem\n' "${kv%%=*}" "${kv#*=}"
    done
    if [[ $sandbox_enabled -eq 1 && -n "$summoner_address" ]]; then printf 'export ANVIL_SUMMONER_ADDRESS=%q\n' "$summoner_address"; fi
    if [[ -n "$map_id" ]]; then
        cat <<EOF

# -B: update the golem's map task once, on any exit. A view, never a gate.
MAPPED=0
map_close() {
    [[ \$MAPPED -eq 1 ]] && return 0
    MAPPED=1
    local status="\$1" passed=""
    [[ -s "\$RESULT" ]] && passed="\$(jq -r '.passed // empty' "\$RESULT" 2>/dev/null)"
    local state=doing detail="gate red or no result (exit \$status); see \$RESULT"
    if [[ "\$status" == 0 && "\$passed" == true ]]; then state=done; detail="gate green; review pending"; fi
    jq -n --arg id $(printf '%q' "$map_task") --arg status "\$state" --arg detail "\${detail:0:160}" --arg session $(printf '%q' "golem:$name") \\
        '{ops: [{op: "upsert", id: \$id, status: \$status, detail: \$detail}], session: \$session, role: "golem", source: ["summon-golem"]}' \\
        | curl -sf -m 5 -H 'content-type: application/json' --data-binary @- $(printf '%q' "$sigil_server/maps/$map_id/patch") >/dev/null \\
        || echo "warn: could not update map task $map_task on $map_id" >&2
}
EOF
    else
        printf '\nmap_close() { :; }\n'
    fi
    if [[ $no_report -eq 0 ]]; then
        cat <<EOF

ping() {
    [[ \$PINGED -eq 1 ]] && return 0
    PINGED=1
    local status="\$1"
    local verdict="no JSON result (crashed or killed before anvil finished)"
    if [[ -s "\$RESULT" ]]; then
        # The provenance fields say how strong a green is: the commit the gate
        # passed, whether the gate was red before the work, and which guards
        # held. A green on an already-green gate with no contract shows only
        # that nothing broke, so the ping says so. "?" is unknown: an older
        # anvil, or the sandbox lane, whose handoff has no commit because the
        # work comes back as a patch.
        verdict="\$(jq -r '"passed=\(.passed) attempts=\(.attempts) branch=\(.branch // "?") commit=\(if .commit then .commit[0:12] elif .passed == true then "?" else "none" end) baseline=\(.baseline // "?") contract=\(.contract | if . == null then "?" else tostring end) scope=\(.scope | if . == null then "?" else tostring end) gate[\(.gate.source // "?")]=\((.gate.commands // []) | join("; "))" + (if .passed == true and .baseline == "green" and .contract != true then "\nweak green: the gate already passed before the work and no contract was set, so the pass shows only that nothing broke, unless the work added checks" else "" end) + (if .errors then "\nerrors: \(.errors)" else "" end)' "\$RESULT" 2>/dev/null)" \\
            || verdict="result JSON present but unparseable: \$RESULT"
    fi
EOF
        if [[ $sandbox_enabled -eq 1 ]]; then
            cat <<'EOF'
    if [[ "$status" == 4 ]]; then
        local controller_error=""
        controller_error="$(grep -a 'controller error:' "$LOG" | tail -n 1)"
        if [[ -n "$controller_error" ]]; then
            verdict="${controller_error#*controller error: }"
            verdict="${verdict%%$'\n'*}"
            verdict="${verdict:0:300}"
            verdict="controller refused the request before dispatch: $verdict"
        fi
    fi
EOF
        fi
        cat <<EOF
    local body="golem $name (anvil) finished: exit \${status}. \${verdict}
result: \$RESULT
log: \$LOG
worktree: see anvil status (prune after merge)
Gate green is a claim, not a review -- run the review pass before integrating."
EOF
        if [[ $sandbox_enabled -eq 1 ]]; then
            cat <<'EOF'
    local handoff="${SANDBOX_HANDOFF:-}"
    local details="" refresh=""
    if [[ -s "$handoff" ]]; then
        refresh="$(jq -r 'if .anvilRefresh then "anvilRefresh=\(.anvilRefresh.from)..\(.anvilRefresh.to)" else empty end' "$handoff" 2>/dev/null)"
        details="sandbox=$(jq -r '.sandboxId // "?"' "$handoff" 2>/dev/null) stop=$(jq -r '.stopStatus // "?"' "$handoff" 2>/dev/null) retrieval=$(jq -r '.retrievalStatus // "?"' "$handoff" 2>/dev/null) import=$(jq -r '.importStatus // "?"' "$handoff" 2>/dev/null) branch=$(jq -r '.branch // "?"' "$handoff" 2>/dev/null) worktree=$(jq -r '.worktree // "?"' "$handoff" 2>/dev/null) artifacts=$(dirname "$handoff") verdict=$(jq -r '.verdict // "?"' "$handoff" 2>/dev/null) voidReason=$(jq -r '.voidReason // "?"' "$handoff" 2>/dev/null) anvilRunning=$(jq -r '.anvilRunning | if . == null then "?" else tostring end' "$handoff" 2>/dev/null) attempts=$(jq -r '.attempts // "?"' "$handoff" 2>/dev/null) cost=$(jq -r '.cost // "?"' "$handoff" 2>/dev/null) timeoutMs=$(jq -r '.timeoutMs // "?"' "$handoff" 2>/dev/null) provenance=$(jq -c '.provenance // {}' "$handoff" 2>/dev/null)${refresh:+ $refresh}"
    else
        details="sandbox=?, stop=?, retrieval=unknown, import=unknown, artifacts=see controller log"
    fi
    body="$body
$details"
EOF
        fi
        cat <<EOF

    # Body goes over stdin, never argv. SentinelOne (this host's EDR) SIGKILLs
    # processes whose command line looks like obfuscated shell; the verdict
    # carries the gate commands (grep -E, sed, xargs, \$(...)) and tripped it
    # on every golem run of 2026-09-02 (golem-3251, -3251c, -3256: "Killed: 9",
    # exit 137, no kernel or syspolicyd log). Reproduced on demand: the same
    # 2 KB body dies as --body and delivers via stdin. Retries cannot help
    # with an argv-content rule, so a single attempt with a short fallback
    # is the right shape.
    if printf '%s' "\$body" | $pipost_cmd send --to $(printf '%q' "$report_to") --from $(printf '%q' "golem:$name"); then
        REPORTED=1
        return 0
    fi
    local rc=\$?
    echo "warn: completion ping failed (exit \$rc); sending a short fallback" >&2
    if printf 'golem $name (anvil) finished: exit %s. Full verdict in %s (ping body was rejected; see summon-golem.sh).' "\$status" "\$RESULT" \\
        | $pipost_cmd send --to $(printf '%q' "$report_to") --from $(printf '%q' "golem:$name"); then
        REPORTED=1
    else
        echo "warn: fallback ping to $report_to also failed -- report manually" >&2
    fi
}
EOF
    else
        printf '\n# -R: report-back deliberately disabled at summon time. Nobody is told of\n# a red run, so only a green one counts as reported.\nping() { [[ "$1" != 0 ]] || REPORTED=1; }\n'
    fi
    cat <<'EOF'

# Program status (OSC 7501): a spinner in Rex while anvil runs, then done
# or error. Its own record id, so it never replaces another program's root
# record. Written only to a terminal, so a redirected run stays clean.
# Messages are short and built in-process: no gate commands, and nothing
# code-like on an argv (the SentinelOne rule above). The pi-post ping stays
# the delivery; a reported window closes after 10s and takes its record along.
status() {
    [[ -t 1 ]] || return 0
    local msg title
    msg="$(printf '%s' "$2" | base64 | tr -d '\n')"
    title="$(printf 'golem %s' "$NAME" | base64 | tr -d '\n')"
    printf '\033]7501;state=%s:id=golem:app=golem:title=%s:msg=%s\033\\' "$1" "$title" "$msg"
}
# One line of anvil's own reason: first line, "anvil: " prefixes and any
# parenthetical (it can carry a command) removed. A failed gate command
# says only that, never the command.
reason_line() {
    local r="$1"
    r="${r%%$'\n'*}"
    while [[ "$r" == "anvil: "* ]]; do r="${r#anvil: }"; done
    r="${r%% (*}"
    [[ "$r" == "Command failed"* ]] && r="a gate command failed"
    printf '%s' "${r:0:100}"
}
STATUSED=0
# Rex groups records by state, so the state and the first words of msg say
# why the golem stopped: green, void (scope breach), setup failure before
# the agent ran, red gate, or stopped by the user (idle, per OSC 7501).
status_close() {
    [[ $STATUSED -eq 1 ]] && return 0
    STATUSED=1
    local code="$1" passed="" attempts="" verdict="" reason="" line
    if [[ -s "$RESULT" ]]; then
        passed="$(jq -r '.passed // empty' "$RESULT" 2>/dev/null)"
        attempts="$(jq -r '.attempts // empty' "$RESULT" 2>/dev/null)"
        verdict="$(jq -r '.timeline[-1].verdict // .verdict // empty' "$RESULT" 2>/dev/null)"
        reason="$(jq -r '.voidReason // .timeline[-1].errors // empty' "$RESULT" 2>/dev/null)"
    elif [[ -s "$LOG" ]]; then
        line="$(grep -a 'anvil: ' "$LOG" | tail -n 1)"
        reason="${line#*anvil: }"
    fi
    reason="$(reason_line "$reason")"
    local tries="${attempts:-?} attempt"; [[ "$attempts" == 1 ]] || tries+=s
    if [[ "$code" == 0 && "$passed" == true ]]; then
        status done "$NAME: gate green, review pending ($tries)"
    elif [[ "$code" == interrupted || "$code" == 130 || "$code" == 143 ]]; then
        status idle "$NAME: stopped before the gate finished"
    elif [[ "$verdict" == void ]]; then
        status error "$NAME: void, ${reason:-see the result JSON}"
    elif [[ -z "$attempts" || "$attempts" == 0 ]]; then
        status error "$NAME: setup failed before the agent ran, ${reason:-see the log}"
    else
        status error "$NAME: gate red after $tries${reason:+, $reason}"
    fi
}
# Outcome ledger (dotfiles#73): one countable line per golem, on any exit.
LEDGERED=0
ledger() {
    [[ $LEDGERED -eq 1 ]] && return 0
    LEDGERED=1
    local passed="?"
    # Not `.passed // "?"`: jq's // takes false as missing, so a red run was logged as passed=?.
    [[ -s "$RESULT" ]] && { passed="$(jq -r '.passed | if . == null then "?" else tostring end' "$RESULT" 2>/dev/null)" || passed="?"; }
    echo "$(date +%Y-%m-%dT%H:%M:%S%z) kind=golem-result window=$WINDOW lane=$LANE exit=$1 passed=$passed" >> "$SUMMONS"
}
trap 'status_close "${ANVIL_STATUS:-interrupted}"; map_close "${ANVIL_STATUS:-interrupted}"; ledger "${ANVIL_STATUS:-interrupted}"; ping "${ANVIL_STATUS:-interrupted}"' EXIT
status working "$NAME: anvil running"

EOF
    if [[ $sandbox_enabled -eq 1 ]]; then
        cat <<'EOF'
REQ_REPO="$(jq -r '.localRepo' "$REQUEST")"
REQ_DISPATCH="$(jq -r '.dispatchId' "$REQUEST")"
SANDBOX_HANDOFF="$HOME/scratch/logs/golem-$(basename "$REQ_REPO")-$REQ_DISPATCH/handoff-result.json"
node "$CONTROLLER" "$REQUEST" >"$RESULT" 2> >(tee "$LOG" >&2)
ANVIL_STATUS=$?
[[ -s "$SANDBOX_HANDOFF" ]] && cp "$SANDBOX_HANDOFF" "$RESULT"
EOF
    else
        cat <<EOF
$anvil_cmd >"\$RESULT" 2> >(tee "\$LOG" >&2)
ANVIL_STATUS=\$?
EOF
    fi
    cat <<EOF
status_close "\$ANVIL_STATUS"
map_close "\$ANVIL_STATUS"
ledger "\$ANVIL_STATUS"
ping "\$ANVIL_STATUS"
echo
if [[ $keep_window -eq 0 && \$REPORTED -eq 1 && -n "\${REX_BLOCK:-}" ]] \\
    && jq -e '.passed != null' "\$RESULT" >/dev/null 2>&1; then
    echo "[DONE] $window finished (exit \$ANVIL_STATUS). Closing this window in 10s (Ctrl-C to keep). result: \$RESULT"
    sleep 10 && $(printf '%q' "$term") close-self
else
    echo "[DONE] $window finished (exit \$ANVIL_STATUS). Pane stays open; result: \$RESULT"
    echo "       close it from the summoner: construct-term.sh close $window"
fi
EOF
} > "$runner"
chmod +x "$runner"
# -------------------------------------------------------------------------

# -B: open the map task now, from the summoner's side, before the window exists.
map_open() {
    jq -n --arg id "$map_task" --arg title "$map_title" --arg session "golem:$name" \
        '{ops: [{op: "upsert", id: $id, kind: "task", title: $title, status: "doing", detail: "dispatched"}], session: $session, role: "golem", source: ["summon-golem"]}' \
        | curl -sf -m 5 -H 'content-type: application/json' --data-binary @- "$sigil_server/maps/$map_id/patch" >/dev/null
}

if [[ $dry_run -eq 1 ]]; then
    [[ -n "$map_id" ]] && echo "dry-run: would open map task $map_task (\"$map_title\") on $map_id at $sigil_server"
    echo "dry-run: would open Rex window $window${stream:+ in session $stream} (login shell, cwd $PWD), then type:"
    echo "  bash $runner"
    echo "--- runner ---"
    cat "$runner"
    if [[ $lane == sandbox ]]; then
        echo "--- lane: sandbox, request $sandbox_request ---"
        cat "$sandbox_request" 2>/dev/null
    else
        echo "--- lane: local ($lane_reason) ---"
    fi
    rm -f "$runner"
    [[ -n "$req_dir" ]] && rm -rf "$req_dir"
    exit 0
fi

# sigil#51 roles, set here and never guessed: the construct reads SIGIL_ROLE,
# and the summoner gets a role file under its pi-post address, which sigil
# reads on every draw and map patch. A down or missing sigil only skips it.
mark_summoner() {
    [[ "${PI_SESSION_ADDRESS:-}" =~ ^[A-Za-z0-9_-]+$ ]] || return 0
    local roles_dir="${SIGIL_ROLES_DIR:-$HOME/dev/sigil/.rooms/roles}"
    mkdir -p "$roles_dir" 2>/dev/null && printf 'summoner\n' > "$roles_dir/$PI_SESSION_ADDRESS" 2>/dev/null || true
}
mark_summoner

# Login shell first (env hydration), then the runner typed in -- same
# discipline as summon-familiar.sh pane mode.
pane_id="$("$term" open-window "$window" "$PWD" ${stream:+"$stream"})"
sleep 1
printf 'bash %q' "$runner" | "$term" send "$pane_id"
# Summon ledger: shared with summon-familiar.sh (one grep audits all
# constructs' vessel bindings -- see the 2026-08-30 fable-drift audit).
# Keys only: -e values can be credentials, and summons.log is plaintext.
env_keys=()
for kv in "${golem_env[@]+"${golem_env[@]}"}"; do env_keys+=("${kv%%=*}"); done
why=""
if [[ $lane == local ]]; then why=" why=\"$(tr -d '"\n' <<<"$lane_reason")\""; fi
echo "$(date +%Y-%m-%dT%H:%M:%S%z) kind=golem lane=$lane${why} vessel=$vessel window=$window${PI_SESSION_ADDRESS:+ by=$PI_SESSION_ADDRESS}${stream:+ stream=$stream} pane=$pane_id spec=$spec${reason:+ reason=$reason}${env_keys[*]+ env=${env_keys[*]}}" >> "$LOG_DIR/summons.log"
echo "summoned: window $window${stream:+ in session $stream} (pane $pane_id), vessel $vessel"
if [[ $lane == sandbox ]]; then echo "lane: sandbox (request $sandbox_request)"; else echo "lane: local -- $lane_reason"; fi
echo "log: $log"
echo "result: $result"
[[ $no_report -eq 0 ]] && echo "ping: wired to $report_to (fires on every exit path)"
if [[ -n "$map_id" ]]; then
    if map_open; then echo "map: task $map_task doing on $map_id"; else echo "warn: could not open map task $map_task on $map_id (sigil server down?)" >&2; fi
fi

# Startup verification: fail loudly here, not silently in a pane.
sleep 15
if "$term" capture "$pane_id" 2>/dev/null | grep -qE "No API key found|error:|Error:|command not found"; then
    echo "error: golem reported a startup error -- pane $pane_id tail:" >&2
    "$term" capture "$pane_id" | grep -vE '^\s*$' | tail -6 >&2
    exit 1
fi
echo "verified: pane $pane_id clean after 15s (watch: construct-term.sh capture $pane_id; presence: anvil status)"
