#!/usr/bin/env bash
# construct-term.sh -- the Rex terminal operations that summon-familiar.sh,
# summon-golem.sh, the restart extension and the /wrap and /recap construct
# checks need. Callers do not call rex themselves; this file has the commands.
#
# Usage:
#   construct-term.sh backend              print rex; exit 1 outside a Rex terminal
#   construct-term.sh open-window NAME DIR [STREAM]
#                                          new background window with a login shell; prints ID.
#                                          STREAM puts it in the Rex session of that name
#                                          (created when missing) instead of the caller's
#   construct-term.sh open-split DIR       background split beside the caller; prints ID
#   construct-term.sh send ID              type stdin into ID, then press Enter
#   construct-term.sh capture ID           print ID's screen
#   construct-term.sh command ID           foreground command of ID, or "gone"
#   construct-term.sh close-self           close the window this runs in
#   construct-term.sh close WINDOW         close a construct window from any shell. WINDOW is
#                                          its name (fam-*, golem-*) or its window id from
#                                          `list`. Every program in the window ends
#   construct-term.sh list                 construct windows (fam-*, golem-*):
#                                          "rex <name> <window id>", all sessions
#
# Rex only (dotfiles#77, 2026-12-18). backend, open-window, open-split and
# close-self need a Rex terminal ($REX_BLOCK, or the older $REX_SESSION).
# The other commands work from any shell while the Rex server runs.
#
# IDs: rex/<session id>/<block id>. Rex resolves a block target only inside
# its session, so the ID has both.
#
# Rex notes: every pane is a login shell (secrets come from the per-server
# cache in .bash_profile), `send` uses stdin so long prompts never reach
# argv (the SentinelOne rule in summon-golem.sh), and windows open with
# focus=false.

set -euo pipefail

REX_DEFAULT="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
SHELL_FLAVOR="com.superlogical.terminal.shell"
CONSTRUCT_RE='^(fam|golem)-'

die() { echo "construct-term: $*" >&2; exit 1; }

rex_bin() {
    if [[ -n "${REX_BIN_DIR:-}" && -x "$REX_BIN_DIR/rex" ]]; then echo "$REX_BIN_DIR/rex"
    elif command -v rex >/dev/null 2>&1; then command -v rex
    elif [[ -x "$REX_DEFAULT" ]]; then echo "$REX_DEFAULT"
    else return 1; fi
}

backend() {
    [[ -n "${REX_BLOCK:-}${REX_SESSION:-}" ]] || return 1
    echo rex
}

need_rex_terminal() {
    backend >/dev/null || die "not in a Rex terminal (\$REX_BLOCK is not set)"
}

# The session of the terminal this runs in. Rex server preview.23
# (2026-11-23) stopped setting REX_SESSION; REX_BLOCK names the block.
rex_self_session() {
    if [[ -n "${REX_SESSION:-}" ]]; then echo "$REX_SESSION"; return; fi
    local s
    s=$("$1" block inspect "${REX_BLOCK:?}" --json | jq -r '.session_id // empty')
    [[ "$s" == session:* ]] || die "no Rex session for block $REX_BLOCK"
    echo "$s"
}

# Splits rex/<session>/<block> into REX_S and REX_B.
parse_rex_id() {
    [[ "$1" =~ ^rex/(session:[^/]+)/(block:[^/]+)$ ]] || die "not a rex construct id: $1"
    REX_S=${BASH_REMATCH[1]} REX_B=${BASH_REMATCH[2]}
}

# A session per work stream (Rex expects one; docs/rex-assessment.md).
# Prints the session id for label STREAM, or nothing when there is none.
rex_stream_session() {
    "$1" ls --json | jq -r --arg s "$2" '[.sessions[] | select(.label == $s)][0].session_id // empty'
}

rex_open_window() {
    local name=$1 dir=$2 stream=${3:-} rex out block session=""
    rex=$(rex_bin) || die "rex not found"
    if [[ -n "$stream" ]]; then
        session=$(rex_stream_session "$rex" "$stream")
        if [[ -z "$session" ]]; then
            # rex new makes the session and its first tab in one step.
            out=$("$rex" new "$stream" --window "$name" --cwd "$dir" --json)
            session=$(jq -r '.session_id' <<<"$out")
            block=$(jq -r '.initial_windows[0].block_ids[0]' <<<"$out")
            [[ "$session" == session:* && "$block" == block:* ]] || die "rex new returned no block: $out"
            echo "rex/$session/$block"
            return
        fi
    fi
    [[ -n "$session" ]] || session=$(rex_self_session "$rex")
    out=$("$rex" "do" -s "$session" --args "$(jq -nc --arg name "$name" --arg cwd "$dir" '{name: $name, cwd: $cwd}')" -e '
        local w, err = rex.session.new_window{
            window_label = rex.args.name,
            focus = false,
            layout = rex.layout.block{ flavor = "'"$SHELL_FLAVOR"'", label = rex.args.name,
                                       options = { cwd = rex.args.cwd } },
        }
        if err then error(err, 0) end
        return w.block_ids[1]')
    block=$(jq -r . <<<"$out")
    [[ "$block" == block:* ]] || die "rex did not return a block: $out"
    echo "rex/$session/$block"
}

rex_open_split() {
    local dir=$1 rex block session
    rex=$(rex_bin) || die "rex not found"
    session=$(rex_self_session "$rex")
    block=$("$rex" split -s "$session" ${REX_BLOCK:+-b "$REX_BLOCK"} --focus=false --cwd "$dir" --json | jq -r '.block_ids[0]')
    [[ "$block" == block:* ]] || die "rex split returned no block"
    echo "rex/$session/$block"
}

# Prints "<session id>\t<window id>\t<label>" for every window of every
# session. Never starts a Rex server.
rex_all_windows() {
    local rex=$1 s
    "$rex" --autostart=false ls --json | jq -r '.sessions[].session_id' | while read -r s; do
        "$rex" --autostart=false window ls -s "$s" --json \
            | jq -r --arg s "$s" '.windows[] | [$s, .window_id, (.label // "")] | @tsv'
    done
}

rex_close_window() {
    local target=$1 rex matches n session window label
    rex=$(rex_bin) || die "rex not found"
    "$rex" --autostart=false ls --json >/dev/null 2>&1 || die "no Rex server is running"
    matches=$(rex_all_windows "$rex" | awk -F'\t' -v t="$target" '$2 == t || $3 == t')
    [[ -n "$matches" ]] || die "no window named $target (see: construct-term.sh list)"
    n=$(wc -l <<<"$matches" | tr -d ' ')
    if [[ "$n" -ne 1 ]]; then
        echo "construct-term: $n windows are named $target; close one by its window id:" >&2
        awk -F'\t' '{ print "  " $2 }' <<<"$matches" >&2
        exit 1
    fi
    IFS=$'\t' read -r session window label <<<"$matches"
    [[ "$label" =~ $CONSTRUCT_RE ]] || die "$label is not a construct window (fam-*, golem-*); close it in Rex"
    "$rex" --autostart=false window close -s "$session" "$window" >/dev/null
    echo "closed $label $window"
}

cmd=${1:-}; shift || true
case "$cmd" in
    backend)
        backend || die "not in a Rex terminal (\$REX_BLOCK is not set)"
        ;;
    open-window)
        [[ $# -eq 2 || $# -eq 3 ]] || die "usage: open-window NAME DIR [STREAM]"
        [[ -z "${3:-}" || "$3" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || die "STREAM must be lowercase words joined by hyphens: $3"
        need_rex_terminal
        rex_open_window "$@"
        ;;
    open-split)
        [[ $# -eq 1 ]] || die "usage: open-split DIR"
        need_rex_terminal
        rex_open_split "$1"
        ;;
    send)
        [[ $# -eq 1 ]] || die "usage: send ID (text on stdin)"
        parse_rex_id "$1"; rex=$(rex_bin) || die "rex not found"
        text=$(cat)
        printf '%s' "$text" | "$rex" send -s "$REX_S" -b "$REX_B"
        "$rex" send-key -s "$REX_S" -b "$REX_B" enter
        ;;
    capture)
        [[ $# -eq 1 ]] || die "usage: capture ID"
        parse_rex_id "$1"; rex=$(rex_bin) || die "rex not found"
        "$rex" capture -s "$REX_S" -b "$REX_B" --trim
        ;;
    command)
        [[ $# -eq 1 ]] || die "usage: command ID"
        parse_rex_id "$1"; rex=$(rex_bin) || { echo gone; exit 0; }
        "$rex" block call process -s "$REX_S" -b "$REX_B" 2>/dev/null \
            | jq -r '.foreground.argv0 // .foreground.name // "gone"' 2>/dev/null || echo gone
        ;;
    close-self)
        [[ -n "${REX_BLOCK:-}" ]] || die "not in a Rex terminal (\$REX_BLOCK is not set)"
        rex=$(rex_bin) || die "rex not found"
        "$rex" block close "$REX_BLOCK"
        ;;
    close)
        [[ $# -eq 1 && -n "$1" ]] || die "usage: close WINDOW (a construct window name or its window id)"
        rex_close_window "$1"
        ;;
    list)
        if rex=$(rex_bin) && "$rex" --autostart=false ls --json >/dev/null 2>&1; then
            rex_all_windows "$rex" | awk -F'\t' -v re="$CONSTRUCT_RE" '$3 ~ re { print "rex", $3, $2 }'
        fi
        ;;
    *)
        # The header comment up to its first blank line is the usage text.
        awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0" >&2
        exit 2
        ;;
esac
