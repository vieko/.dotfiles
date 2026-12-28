#!/usr/bin/env bash
# summon-familiar.sh -- spawn a Pi Familiar with correct gateway binding.
#
# Encodes the invariants from the 2026-08-17 summoning post-mortem:
#   1. Gateway model IDs contain a slash (anthropic/claude-sonnet-5), so pi
#      --model alone parses the prefix as a direct provider with no key on
#      this host. Always pass --provider vercel-ai-gateway explicitly.
#   2. Pane familiars get a default login shell first, then the command typed
#      in -- a split with a direct command skips env hydration.
#   3. Panes are targeted by an immutable id (rex/<session>/<block>),
#      never by position -- closing a pane moves the others and you end up
#      steering the wrong session.
#   4. Startup is verified: "No API key found", a killed pi or a pane back
#      at its shell fail loudly here, not silently in a background pane.
#
# Usage:
#   summon-familiar.sh [-m alias] [-P] [-n] [-R] [-C] [-A] [-B board] [-w name] [-W name [-S stream]] <brief-path> [prompt override]
#
#   -m alias   vessel: haiku|sol|sonnet|opus|fable|luna|astra (default: fable),
#              or a raw gateway id with an explicit effort when the alias's
#              default level is not what the summoning wants, e.g.
#              openai/gpt-6.3-astra:xhigh (astra's ceiling; the alias binds :high)
#   -P         print mode: in-band `pi -p` dispatch (nohup + log) instead of
#              an interactive Rex pane
#   -W name    construct window: open a new Rex window named <name>
#              (convention: fam-<issue>, e.g. fam-2551) instead of a pane in
#              the current window. The window name is the in-flight signal
#              (PHYREXIA.md topology) -- close it on merge with the worktree:
#              construct-term.sh close <name>.
#              Usually paired with -w for file-touching dispatches.
#   -S stream  with -W: open the window in the Rex session named <stream>,
#              created when missing, instead of the summoner's session.
#              One session per work stream, e.g. the epic or issue
#              (gtmeng-5068, lead-agent-queue); Rex shows the session name
#              under each tab. Lowercase words joined by hyphens.
#   -n         dry run: print what would be executed, run nothing
#   -C         allow counsel: familiars run with PI_COUNSEL=off so a worker
#              cannot spend on pi-counsel consults; -C lifts that for a
#              dispatch that should be able to ask for a second read
#   -A         approval inbox: gated tool calls (deploys, force-push, and
#              with this flag plain pushes and PR creates and merges) wait for
#              the user's answer in the Sigil overview, a macOS alert, or the
#              `approvals` CLI instead of being blocked (or, in a window, of
#              a 60 s dialog nobody watches), so the familiar can
#              push and open its PR itself. Sets PI_APPROVAL_INBOX=1; read
#              destructive-guard/approvals.mjs.
#   -R         no report-back: summon without injecting the report-back
#              footer. Deliberate opt-out only -- a familiar summoned this
#              way finishes silently (the fam-2649 failure mode).
#   -B board   sigil board: the familiar draws on <board> (SIGIL_ROOM) instead
#              of its worktree's default <repo>--<branch> board. '@' means the
#              summoner's board: $SIGIL_ROOM, else the summoner's sigil pin.
#              A board without '--' also moves the familiar's session map to
#              map-<board> (sigil#51).
#   -w name    file-touching familiar: create a git worktree at
#              <repo-parent>/<repo>-worktrees/<name> (new branch <name>) and
#              summon there. Enforces the PHYREXIA.md isolation invariant
#              (2026-08-06: sibling `reset --hard` in a shared checkout wiped
#              another session's uncommitted work). Requires running inside
#              the target repo. Fails loudly on a stale worktree or branch.
#
# Pane and window modes require a Rex terminal (construct-term.sh has the
# Rex commands); -P works in any shell. Default pane mode opens in the
# current window (quick same-project helpers); -W opens a named construct
# window (dispatched task work -- familiars are summoned, never
# conscripted; see PHYREXIA.md summoning discipline).

set -euo pipefail

PROVIDER="vercel-ai-gateway"
LOG_DIR="$HOME/scratch/logs"
SUMMON_LEDGER="$LOG_DIR/summons.log"

# Append a one-line summon record. Durable vessel audit trail: pane-mode
# familiars otherwise leave no record of their binding (the 2026-08-30
# fable-drift audit had to grep session jsonl to reconstruct three weeks
# of summons). One line per dispatch; drift shows up in a single grep.
log_summon() {
    mkdir -p "$LOG_DIR"
    echo "$(date +%Y-%m-%dT%H:%M:%S%z) kind=familiar vessel=$vessel model=$model${PI_SESSION_ADDRESS:+ by=$PI_SESSION_ADDRESS} $*" >> "$SUMMON_LEDGER"
}

alias_to_model() {
    case "$1" in
        haiku)  echo "anthropic/claude-haiku-5.5:low" ;;
        sol)    echo "openai/gpt-6.2-sol:high" ;;  # 6.2 since 2026-11-20 (pi 1.6.0), matching anvil's alias and the picker
        sonnet) echo "anthropic/claude-sonnet-5.6:medium" ;;  # 5.6 since 2026-12-28, see the edit probe note below
        opus)   echo "anthropic/claude-opus-5.6:medium" ;;
        fable)  echo "anthropic/claude-fable-5.2:high" ;;
        luna)   echo "openai/gpt-6-luna:high" ;;
        astra)  echo "openai/gpt-6.3-astra:high" ;;  # 6.3 since 2026-12-28, same price as 6.2: $8/$40, cache read $0.40
        # Raw gateway id passthrough (provider/model[:effort]). Still goes
        # through the catalog check below, so a typo surfaces.
        */*)    echo "$1" ;;
        *)      return 1 ;;
    esac
}

# Default vessel moved sonnet -> sol (2026-09-22): same $2/$10 tier, but
# sonnet-5 via the gateway still drops ~11% of edit tool bodies in transit
# (edits: [{}]) after strict sampling and the fine-grained-streaming A/B;
# gpt-6-sol has 0 malformed edits across 600+ GPT-family edit calls in the
# same window. sonnet stays an alias for the A/B and for anything that needs
# an Anthropic worker under a same-family summoner. Since 2026-09-28 the alias
# is sonnet-5.5 (released that day; pi 0.87.1 does not ship it, so it is a
# `models` entry in models.json). The sonnet-5 question is closed at 12.3 /
# 10.7 / 12.0% across three audits; the open question is whether 5.5 drops
# edits the same way. Read the edit-health line in the next audit.
# Terra trial (2026-11-02..11-15) closed at the week-46 audit: 8 tasks, cheap
# and clean in review, but 2 of 92 edit calls lost the newText key, and the
# rule fixed before the trial needed 0. Default back to sol, alias dropped;
# a raw `openai/gpt-6.1-terra:high` still passes through for a one-off.
# Edit probe (2026-12-28): sonnet, opus and astra moved to sonnet-5.6,
# opus-5.6 and gpt-6.3-astra. The week in the picker gave too few edit
# calls to judge (opus 5.6 changes files through bash), so a probe ran 120
# edit calls per model with only read and edit available: 0 malformed, all
# 360 tasks verified. sonnet-5 itself lost 0 of 139 on pi 1.12.0, so the
# September failure does not occur on the current pi and gateway.
# Default fable since 2026-11-27 (quality first, PHYREXIA.md Vessels): a
# familiar has a brief and no gate, so the model's judgment is its quality.
# The fable/opus escalation nag went with it.
vessel="fable"
print_mode=0
dry_run=0
no_report=0
allow_counsel=0
approval_inbox=0
worktree_name=""
window_name=""
stream=""
board=""

while getopts "m:PnRCAB:w:W:S:" opt; do
    case "$opt" in
        m) vessel="$OPTARG" ;;
        P) print_mode=1 ;;
        n) dry_run=1 ;;
        R) no_report=1 ;;
        C) allow_counsel=1 ;;
        A) approval_inbox=1 ;;
        B) board="$OPTARG" ;;
        w) worktree_name="$OPTARG" ;;
        W) window_name="$OPTARG" ;;
        S) stream="$OPTARG" ;;
        *) exit 2 ;;
    esac
done
shift $((OPTIND - 1))

[[ $print_mode -eq 1 && -n "$window_name" ]] && { echo "error: -P and -W are mutually exclusive" >&2; exit 2; }
[[ -n "$stream" && -z "$window_name" ]] && { echo "error: -S needs -W (a split stays beside the summoner)" >&2; exit 2; }
[[ -z "$stream" || "$stream" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "error: -S takes lowercase words joined by hyphens: $stream" >&2; exit 2; }

[[ $# -ge 1 ]] || { echo "usage: summon-familiar.sh [-m alias] [-P] [-n] [-R] [-C] [-A] [-B board] [-w name] [-W name [-S stream]] <brief-path> [prompt]" >&2; exit 2; }

# -B: share a sigil board (sigil#51). Pane familiars start from a fresh login
# shell, so the summoner's env never reaches them; SIGIL_ROOM goes on the
# command line in both modes.
board_env=""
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
    board_env="SIGIL_ROOM=$board"
fi
role_env="SIGIL_ROLE=familiar"
# Parent binding (pi-post#9): the worker records this session as its parent,
# and pi-post stamps this session's messages as the summoner's. pi-post reads
# the variable once and deletes it, so the worker's children do not inherit
# it. A pi-post without #9 ignores it.
parent_env=""
[[ "${PI_SESSION_ADDRESS:-}" =~ ^s-[0-9a-f]{12}$ ]] && parent_env="PI_POST_PARENT=$PI_SESSION_ADDRESS"
# The worker owes this session a report, unless -R: pi-post reminds it once if
# it stops without one, then tells this session. Also read once and deleted.
report_env=""
[[ -n "$parent_env" && $no_report -eq 0 ]] && report_env="PI_POST_EXPECT_REPORT=1"

# sigil#51 roles, set here and never guessed: the construct reads SIGIL_ROLE,
# and the summoner gets a role file under its pi-post address, which sigil
# reads on every draw and map patch. A down or missing sigil only skips it.
mark_summoner() {
    [[ "${PI_SESSION_ADDRESS:-}" =~ ^[A-Za-z0-9_-]+$ ]] || return 0
    local roles_dir="${SIGIL_ROLES_DIR:-$HOME/dev/sigil/.rooms/roles}"
    mkdir -p "$roles_dir" 2>/dev/null && printf 'summoner\n' > "$roles_dir/$PI_SESSION_ADDRESS" 2>/dev/null || true
}

# Familiars are workers, not summoners: the counsel tool (pi-counsel) stays
# off unless -C says this dispatch may consult. Same env var for both modes.
counsel_env="PI_COUNSEL=off"
[[ $allow_counsel -eq 1 ]] && counsel_env=""

# -A: the destructive guard holds gated calls for the user's answer instead of
# blocking them (destructive-guard/approvals.mjs). Same env var for both modes.
inbox_env=""
[[ $approval_inbox -eq 1 ]] && inbox_env="PI_APPROVAL_INBOX=1"

brief="$1"; shift
brief_abs="$(cd "$(dirname "$brief")" 2>/dev/null && pwd)/$(basename "$brief")" || true
[[ -r "$brief_abs" ]] || { echo "error: brief not readable: $brief" >&2; exit 1; }

# Session name: the brief's slug without its kind. Pi reports it as the
# message on its Rex Activity row (working, done), and pi-post lists the
# familiar under it; unnamed, the row says only "pi".
session_name="$(basename "$brief_abs" .md)"
for kind in brief spec handoff notes; do session_name="${session_name%-"$kind"}"; done
session_name="${session_name//[^A-Za-z0-9._-]/-}"
[[ "$session_name" == -* || -z "$session_name" ]] && session_name="fam$session_name"

# Kind check: warn, never refuse. A 2026-10-09 audit found the suffix
# unreliable -- most *-spec.md files sent to familiars read as briefs
# (gtmeng-3910-spec.md opens with "Familiar brief. Steerable").
if [[ "$brief_abs" == *-spec.md ]]; then
    echo "warn: $brief is named as a spec -- if it has a gate and needs no steering, use summon-golem.sh" >&2
    echo "      if it is a brief, rename it to *-brief.md (PHYREXIA.md summoning discipline)" >&2
fi

model="$(alias_to_model "$vessel")" || { echo "error: unknown vessel alias: $vessel" >&2; exit 2; }

# Warn if the model id (effort suffix stripped) is not in pi's catalog for
# this provider. Checks existence, not the picker: enabledModels.<host>.json
# deliberately omits worker-only vessels (haiku, luna, opus:medium), so the
# old picker check warned on every such summon and trained people to ignore it.
model_id="${model%:*}"
if ! pi --list-models 2>/dev/null | awk -v p="$PROVIDER" -v m="$model_id" '$1 == p && $2 == m { found = 1 } END { exit !found }'; then
    echo "warn: $model_id not in pi's $PROVIDER catalog (typo, or a model pi does not know yet) -- summoning anyway" >&2
fi

prompt="${*:-Read $brief_abs and execute it exactly.}"
[[ $approval_inbox -eq 1 ]] && prompt+=" APPROVAL INBOX: gated steps (git push, gh pr create or merge, deploys, migrations) wait for the user's answer. Start each gated command with a one-line comment that tells the user why, in plain words, e.g. '# why: bring PR #123 up to date with main before review' on its own line; the approval shows it. Run them as usual and wait; a block means the user denied it or the request expired, so report it and do not try another way."

# Report-back injection (2026-08-20 post-mortem). Two observed failure modes:
# fam-2649's brief omitted the report-back mechanism entirely (finished
# silently; report lived only in its own transcript), and fam-2651's brief
# addressed it to a directory path (~/dev/gtm -- ambiguous, 7 registered
# sessions; first send bounced). The footer is injected HERE, not trusted to
# the brief author: concrete summoner session id, never a directory path.
# Appended to the prompt (not the brief file) so it applies to pane and
# print mode alike and never mutates the scratch artifact.
# Target preference: PI_SESSION_ADDRESS (s-... form, exported by pi-post
# v0.6.3+ at session_start -- matches what list_sessions displays and is
# prefix-ambiguity-proof), falling back to the raw PI_SESSION_ID for
# sessions started before the pin bump. Both resolve as send_message targets.
report_to="${PI_SESSION_ADDRESS:-${PI_SESSION_ID:-}}"
if [[ $no_report -eq 1 ]]; then
    : # deliberate opt-out (-R): no footer injected
elif [[ -n "$report_to" ]]; then
    prompt+=" MANDATORY REPORT-BACK: when you finish -- success, blocked, or giving up -- send your full report (summary, verification results, numbered deviations) with the send_message tool to ${report_to} (your summoner). Never target a directory path. The transcript is not the delivery; the message is. If the send fails, retry once via list_sessions, then say so loudly in your final output."
    # Summoner authority is in the pi-post delivery stamp since v0.9.0
    # (pi-post#9, bound by PI_POST_PARENT above), so the prompt has no footer
    # for it. The prose footer it replaced was removed 2026-11-11.
else
    # Hard error, not a warning: a warning on stderr in a tool result is
    # exactly the kind of signal that gets scrolled past, and the resulting
    # familiar finishes silently (the fam-2649 failure mode this footer
    # exists to prevent).
    echo "error: no PI_SESSION_ADDRESS/PI_SESSION_ID in env -- cannot inject a report-back address" >&2
    echo "       run from inside a pi session's bash tool, or pass -R to deliberately summon without report-back" >&2
    exit 1
fi

# Long-argv kill (2026-10-12, fam-35): PHYREXIA SIGKILLs a process whose
# argv holds a ~1 KB argument (the linearis limit in AGENTS.md). The footer
# above makes the prompt ~1.4 KB, so `pi "<prompt>"` died with "Killed: 9"
# before it started. Past PROMPT_ARGV_MAX, the full prompt goes to a
# write-once file and pi gets a short instruction to read it. The brief
# itself is still never mutated.
PROMPT_ARGV_MAX=600
prompt_file=""
if (( ${#prompt} > PROMPT_ARGV_MAX )); then
    mkdir -p "$LOG_DIR"
    prompt_file="$LOG_DIR/familiar-prompt-$(date +%Y%m%d-%H%M%S)-$(basename "$brief_abs" .md).md"
    if [[ $dry_run -eq 1 ]]; then
        echo "dry-run (prompt file, ${#prompt} bytes): $prompt_file"
    else
        printf '%s\n' "$prompt" > "$prompt_file"
    fi
    prompt="Read $prompt_file and follow it exactly. It holds your task and the mandatory report-back."
fi

# Edit-tool shape history (2026-09-05 week-36 audit): sonnet-5 familiars lost
# 18 of 134 edit calls to schema validation -- arguments arrived as
# `edits: [{}]` or a trailing edit without newText; fable had 0 of 193.
# Strict tool sampling (pi 0.86 default + `supportsStrictTools` in
# models.json) did not move it (12.3% -> 10.7%), nor did the 2026-09-22
# fine-grained-streaming A/B (2/22 so far). Resolution was to move the
# default vessel to sol (above) rather than keep chasing the transport; the
# sonnet-5 override stays in models.json so `-m sonnet` keeps feeding the A/B.

# -w: isolate a file-touching familiar in its own worktree.
work_dir="$PWD"
if [[ -n "$worktree_name" ]]; then
    repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" \
        || { echo "error: -w requires running inside the target git repo" >&2; exit 1; }
    wt_dir="$(dirname "$repo_root")/$(basename "$repo_root")-worktrees/$worktree_name"
    # Branch from origin's default branch, never the checkout's HEAD: the main
    # checkout is often parked on another session's branch, and a worktree
    # branched from it inherits stray commits (the fam-2902-pr2 / fam-2967
    # contamination incidents, 2026-08-24/25). Falls back to HEAD only when
    # there is no origin (local-only repos).
    wt_base="HEAD"
    if git -C "$repo_root" remote get-url origin >/dev/null 2>&1; then
        git -C "$repo_root" fetch origin >/dev/null 2>&1 || true
        default_branch="$(git -C "$repo_root" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo origin/main)"
        git -C "$repo_root" rev-parse --verify -q "$default_branch" >/dev/null && wt_base="$default_branch"
    fi
    if [[ $dry_run -eq 1 ]]; then
        echo "dry-run (worktree): git -C $repo_root worktree add $wt_dir -b $worktree_name $wt_base"
    else
        if [[ -e "$wt_dir" ]]; then
            echo "error: worktree dir exists: $wt_dir" >&2
            echo "       stale summon? review it, then: git -C $repo_root worktree remove $wt_dir" >&2
            exit 1
        fi
        git -C "$repo_root" worktree add "$wt_dir" -b "$worktree_name" "$wt_base" >/dev/null 2>&1 \
            || { echo "error: git worktree add failed (branch '$worktree_name' already exists?)" >&2; exit 1; }
        echo "worktree: $wt_dir (branch $worktree_name, base $wt_base)"
    fi
    work_dir="$wt_dir"
fi

[[ $dry_run -eq 1 ]] || mark_summoner

if [[ $print_mode -eq 1 ]]; then
    # In-band dispatch: inherits this shell's env (must be hydrated).
    if [[ -z "${AI_GATEWAY_API_KEY:-}" ]]; then
        echo "error: AI_GATEWAY_API_KEY not in env -- run from a hydrated shell" >&2
        exit 1
    fi
    mkdir -p "$LOG_DIR"
    # Raw ids carry '/' and ':' (anthropic/claude-sonnet-5.5:high); a '/' in
    # the filename sends the redirect to a missing dir and the familiar never
    # starts. The brief slug keeps same-second parallel dispatches apart.
    brief_slug="$(basename "$brief_abs" .md)"
    log="$LOG_DIR/familiar-$(date +%Y%m%d-%H%M%S)-${brief_slug}-${vessel//[\/:]/-}.log"
    cmd=(env ${counsel_env:+"$counsel_env"} ${inbox_env:+"$inbox_env"} ${board_env:+"$board_env"} "$role_env" ${parent_env:+"$parent_env"} ${report_env:+"$report_env"} pi -p --name "$session_name" --provider "$PROVIDER" --model "$model" "$prompt")
    if [[ $dry_run -eq 1 ]]; then
        echo "dry-run (print mode):"
        printf '  '; printf '%q ' "${cmd[@]}"; printf '\n  log: %s\n' "$log"
        exit 0
    fi
    cd "$work_dir"
    nohup "${cmd[@]}" > "$log" 2>&1 &
    pid=$!
    log_summon "mode=print pid=$pid brief=$brief_abs${worktree_name:+ worktree=$worktree_name}${board:+ board=$board}${inbox_env:+ inbox=1}"
    echo "dispatched: pid $pid, vessel $vessel ($model)"
    echo "log: $log"
    sleep 15
    if ! ps -p "$pid" > /dev/null; then
        echo "error: familiar exited within 15s -- log tail:" >&2
        tail -5 "$log" >&2
        exit 1
    fi
    if grep -qE "No API key found|Error:" "$log"; then
        echo "error: familiar reported a startup error -- log tail:" >&2
        tail -5 "$log" >&2
        kill "$pid" 2>/dev/null || true
        exit 1
    fi
    echo "verified: running clean after 15s"
    # pi -p writes nothing until the run ends; an empty log is not a dead run.
    # Week 41 relaunched 5 briefs twice on that misread (15 runs, 3x spend).
    echo "note: the log stays empty until the run ends -- check liveness with: ps -p $pid"
else
    # Pane/window familiar: default shell first (env hydration), command typed in.
    # construct-term.sh does the Rex terminal work.
    term="$HOME/.scripts/construct-term.sh"
    "$term" backend >/dev/null 2>&1 \
        || { echo "error: pane/window mode requires a Rex terminal (use -P for in-band)" >&2; exit 1; }
    pi_cmd="${counsel_env:+$counsel_env }${inbox_env:+$inbox_env }${board_env:+$board_env }$role_env ${parent_env:+$parent_env }${report_env:+$report_env }pi --name $session_name --provider \"$PROVIDER\" --model \"$model\" \"$prompt\""
    if [[ $dry_run -eq 1 ]]; then
        if [[ -n "$window_name" ]]; then
            echo "dry-run (window mode, Rex): new window $window_name${stream:+ in session $stream}, then type:"
        else
            echo "dry-run (pane mode, Rex): split beside this pane, then type:"
        fi
        echo "  $pi_cmd"
        exit 0
    fi
    if [[ -n "$window_name" ]]; then
        pane_id="$("$term" open-window "$window_name" "$work_dir" ${stream:+"$stream"})"
    else
        pane_id="$("$term" open-split "$work_dir")"
    fi
    sleep 1
    printf '%s' "$pi_cmd" | "$term" send "$pane_id"
    if [[ -n "$window_name" ]]; then
        log_summon "mode=window window=$window_name${stream:+ stream=$stream} pane=$pane_id brief=$brief_abs${worktree_name:+ worktree=$worktree_name}${board:+ board=$board}${inbox_env:+ inbox=1}"
        echo "summoned: window $window_name${stream:+ in session $stream} (pane $pane_id), vessel $vessel ($model)"
    else
        log_summon "mode=pane pane=$pane_id brief=$brief_abs${worktree_name:+ worktree=$worktree_name}${board:+ board=$board}${inbox_env:+ inbox=1}"
        echo "summoned: pane $pane_id, vessel $vessel ($model)"
    fi
    sleep 15
    # A pi killed at exec leaves only "Killed: 9" and a shell prompt, which the
    # error grep alone reported as clean (fam-35, 2026-10-12). pi runs as node:
    # a pane back at its shell means pi is not running.
    pane_cmd="$("$term" command "$pane_id")"
    if [[ "$pane_cmd" =~ ^-?(bash|zsh|sh|fish|gone)$ ]] \
        || "$term" capture "$pane_id" 2>/dev/null | grep -qE "No API key found|Error:|Killed"; then
        echo "error: familiar is not running (pane command: $pane_cmd) -- pane $pane_id tail:" >&2
        "$term" capture "$pane_id" 2>/dev/null | grep -vE '^\s*$' | tail -5 >&2
        exit 1
    fi
    echo "verified: pane $pane_id clean after 15s (steer with pi-post once registered, or: echo text | construct-term.sh send $pane_id)"
fi
