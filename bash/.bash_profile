#!/usr/bin/env bash

# Login-shell entrypoint. Env / PATH / one-time auth lives here.
#
# Rule of thumb (established sessions 12 & 14):
#   - .bash_profile  -> runs once per login shell. Env vars, PATH mutations,
#                       1Password secret hydration, version-manager init.
#                       Inherited by every child shell (tmux panes, subshells,
#                       Pi's `bash -c` invocations).
#   - .bashrc        -> runs per interactive shell. Aliases, prompt, completion,
#                       anything that must re-apply in every pane.
#
# Putting env/PATH here (not in .bashrc) means tmux panes inherit the resolved
# environment instead of re-running expensive bootstrap (op inject, fnm env,
# brew shellenv) on every new pane.

# source global definitions (Linux only - macOS doesn't need this)
if [[ "$OSTYPE" == "linux-gnu"* ]] && [ -f /etc/bashrc ]; then
    . /etc/bashrc
fi

# Homebrew environment (macOS only - must be early so brew-installed tools are in PATH)
if [[ "$OSTYPE" == "darwin"* ]] && [[ -x /opt/homebrew/bin/brew ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
fi

# Load fnm early for all shell types (interactive and non-interactive)
# Runs after brew shellenv so fnm is found, but prepends PATH so Node takes priority
if command -v fnm &>/dev/null; then
    eval "$(fnm env --use-on-cd)"

    # fnm never removes its per-shell symlinks; unpruned they slow cold node
    # lookups past starship's command_timeout. Daily, in background.
    [[ -x "$HOME/.scripts/fnm-prune.sh" ]] &&
        { "$HOME/.scripts/fnm-prune.sh" --daily &>/dev/null & disown; }
fi

# Pre-load 1Password-managed secrets into the shell env.
# Source of truth: ~/.dotfiles/bash/env.op (op:// refs only, safe to commit).
#
# This lives in .bash_profile (login shells only), not .bashrc, so it runs
# once per terminal session — not per pane. tmux/subshells inherit the
# resolved env from the login shell instead of re-running `op inject`,
# which avoids re-prompting for 1Password authorization on every pane.
#
# Sentinel guard (OP_ENV_HYDRATED): inject once, then export the marker so
# every child shell inherits it and skips re-injection. This makes the
# "inherit, don't re-run" contract robust regardless of how the child was
# spawned -- a login subshell (tmux stock `default-command`, or a coding
# agent whose Bash tool spawns `bash -l` per command) no longer re-runs
# this block, so the 1Password app stops re-prompting on every command.
# (The tmux non-login `default-command` is still the right config, but the
# sentinel is the belt-and-suspenders that survives a missing one.)
#
# Second guard (resolved-secret presence): skip injection whenever the env
# is already hydrated -- detected via a representative key (AI_GATEWAY_API_KEY).
# The sentinel can fail to propagate (e.g. a tmux server seeded before the
# marker existed carries the resolved secrets but not OP_ENV_HYDRATED), which
# defeats the sentinel-only check and reopens the per-command modal storm.
# Guarding on the actual inherited secret is robust to that: any child that
# already has the key skips `op inject` regardless of the sentinel. A truly
# fresh login (no key in env) still injects.
#
# Rex (macOS): every Rex pane and `rex run` command is a login shell started
# by a server that holds no secrets, so the inject below would prompt once
# per pane (3+ prompts seen 2026-10-31). The first Rex shell after a server
# start injects and leaves the result in a 0600 file named after the server
# socket's inode and birth time; later Rex shells source it. Any login shell
# deletes files whose server is gone or restarted, so the secrets live about
# as long as that server, like a tmux server's env. Shells outside Rex never
# read the file. A lock makes the panes that layout restore opens at once
# wait for the first inject instead of prompting each. They wait while the
# lock's shell lives (up to 5 minutes): after a reboot 1Password wants the
# typed password, and a 20s wait gave one prompt per tab (2026-11 trial).
# A pane that waited and still has no file skips the inject; the notice
# below points to op-hydrate.
_opRexCache="" _opRexOwner="" _opRexWaited=""
if [[ "$OSTYPE" == darwin* ]]; then
    _opRexDir="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)op-env-rex"
    _opRexId=$(stat -f '%i-%B' "$HOME/Library/Application Support/rex/server.sock" 2>/dev/null)
    for _opRexFile in "$_opRexDir"/*.env; do
        [[ -e "$_opRexFile" && "${_opRexFile##*/}" != "$_opRexId.env" ]] && rm -f "$_opRexFile"
    done
    # REX_BLOCK, not REX_SESSION: Rex server preview.23 (2026-11-23) stopped
    # setting REX_SESSION, which turned this cache off and brought back one
    # prompt per tab.
    if [[ -n "${REX_BLOCK:-}${REX_SESSION:-}" && "$REX_SERVER" == *"/rex/server.sock" && -n "$_opRexId" ]]; then
        _opRexCache="$_opRexDir/$_opRexId.env"
    fi
fi
if [[ -n "$_opRexCache" && -z "$AI_GATEWAY_API_KEY" ]]; then
    mkdir -p -m 700 "$_opRexDir"
    for _ in {1..1500}; do
        [[ -s "$_opRexCache" ]] && break
        # The shell we waited for is done and wrote nothing: do not prompt again.
        [[ -n "$_opRexWaited" && ! -d "$_opRexDir/lock" ]] && break
        if mkdir "$_opRexDir/lock" 2>/dev/null; then
            echo $$ > "$_opRexDir/lock/pid"
            _opRexOwner=1
            break
        fi
        _opRexPid=$(cat "$_opRexDir/lock/pid" 2>/dev/null)
        if [[ -n "$_opRexPid" ]] && kill -0 "$_opRexPid" 2>/dev/null; then
            _opRexWaited=1
        elif [[ -n "$_opRexPid" ]]; then
            rm -rf "$_opRexDir/lock"   # its shell died mid-inject
            _opRexWaited=""
            continue
        else
            # No pid yet (just created) or a lock from an older version.
            find "$_opRexDir/lock" -maxdepth 0 -mmin +1 -exec rm -rf {} + 2>/dev/null
        fi
        sleep 0.2
    done
    if [[ -s "$_opRexCache" ]]; then
        set -a
        . "$_opRexCache"
        set +a
        [[ -n "$AI_GATEWAY_API_KEY" ]] && export OP_ENV_HYDRATED=1
    fi
fi

if [[ -z "$OP_ENV_HYDRATED" ]] \
        && [[ -z "$AI_GATEWAY_API_KEY" ]] \
        && [[ -z "$_opRexWaited" || -n "$_opRexOwner" ]] \
        && command -v op &>/dev/null \
        && [[ -r "$HOME/.dotfiles/bash/env.op" ]] \
        && op account list &>/dev/null 2>&1; then
    _opEnv="$(op inject -i "$HOME/.dotfiles/bash/env.op" 2>/dev/null)"
    set -a
    eval "$_opEnv"
    set +a
    # Only mark hydrated on success, so a failed inject retries next login.
    [[ -n "$AI_GATEWAY_API_KEY" ]] && export OP_ENV_HYDRATED=1
    if [[ -n "$_opRexCache" && -n "$AI_GATEWAY_API_KEY" ]]; then
        (umask 077 && printf '%s\n' "$_opEnv" > "$_opRexCache.$$") \
            && mv -f "$_opRexCache.$$" "$_opRexCache"
    fi
    unset _opEnv
fi
[[ -n "$_opRexOwner" ]] && rm -rf "$_opRexDir/lock"
unset _opRexCache _opRexDir _opRexId _opRexFile _opRexOwner _opRexPid _opRexWaited

# A login shell racing 1Password at boot (app not yet unlocked) skips the
# block above silently, and a tmux server started from it seeds every pane
# without secrets (2026-10-01). Say so; `op-hydrate` (.bash_ai) repairs it.
if [[ -z "$AI_GATEWAY_API_KEY" ]] && command -v op &>/dev/null; then
    echo "[op] 1Password secrets not loaded (app locked or not ready). Run: op-hydrate" >&2
fi

# Daily Linear cycle sweep: put my started and finished GTMENG issues in the
# active cycle (linear-cycle-sync.sh). It runs here because a login shell is
# the one place that has the Linear key without a stored copy: a launchd job
# could not answer the 1Password prompt. At most once a day, in the
# background, from the first login shell that has the key; a failed run says
# so at the next login. Agent shells have no key and skip it.
_lcsState="$HOME/.local/state/linear-cycle-sync"
if [[ -n "${LINEAR_API_KEY:-${LINEAR_API_TOKEN:-}}" ]] && command -v linear-cycle-sync.sh &>/dev/null; then
    _lcsToday=$(date +%F)
    if [[ -f "$_lcsState/failed" ]]; then
        echo "[linear] the last daily cycle sweep failed; see $_lcsState/last.log" >&2
    fi
    if [[ "$(cat "$_lcsState/day" 2>/dev/null)" != "$_lcsToday" ]] && mkdir -p "$_lcsState" \
            && mkdir "$_lcsState/lock" 2>/dev/null; then
        echo "$_lcsToday" > "$_lcsState/day"
        ( { linear-cycle-sync.sh --apply --quiet > "$_lcsState/last.log" 2>&1 \
              && rm -f "$_lcsState/failed" || touch "$_lcsState/failed"; } ; rmdir "$_lcsState/lock" ) &>/dev/null &
        disown
    fi
    # A lock left by a shell that died mid-run would block every later day.
    find "$_lcsState/lock" -maxdepth 0 -mmin +30 -exec rmdir {} + 2>/dev/null
    unset _lcsToday
fi
unset _lcsState

# op-less hosts (e.g. chaos): hydrate the gateway key from Pi's auth.json,
# where /login stores a literal key. On op-enabled hosts this is skipped --
# op inject above already provided it (and Pi's auth.json holds an env-ref
# back to it, so pi auth would be circular there). Consumers: anvil,
# agent-browser, pi-gateway-doctor. Export only on non-empty output so a
# failed lookup leaves the var unset for later shells to retry.
if [[ -z "$AI_GATEWAY_API_KEY" ]] \
        && ! command -v op &>/dev/null \
        && command -v pi &>/dev/null; then
    _piGatewayKey="$(pi auth print-api-key --provider vercel-ai-gateway --model anthropic/claude-fable-5 2>/dev/null)"
    [[ -n "$_piGatewayKey" ]] && export AI_GATEWAY_API_KEY="$_piGatewayKey"
    unset _piGatewayKey
fi

# Self-heal the vercel-plugin skills `current` symlink. Pi's settings point
# at .../vercel/current/skills; a plugin update replaces the version dir and
# leaves `current` dangling, which silently shrinks the Pi skill set (no
# error). Only acts when `current` is missing or dangling. See
# ~/.dotfiles/docs/agent-maintenance.md.
_vercelPluginDir="$HOME/.claude/plugins/cache/claude-plugins-official/vercel"
if [[ -d "$_vercelPluginDir" && ! -e "$_vercelPluginDir/current" ]]; then
    _newestVersion="$(command ls -d "$_vercelPluginDir"/[0-9]* 2>/dev/null | sort -V | tail -1)"
    [[ -n "$_newestVersion" ]] && ln -sfn "${_newestVersion##*/}" "$_vercelPluginDir/current"
    unset _newestVersion
fi
unset _vercelPluginDir

# source the user's bashrc if it exists
if [ -f "$HOME/.bashrc" ]; then
    . "$HOME/.bashrc"
fi
. "$HOME/.cargo/env"

# Added by Hades
case ":$PATH:" in
  *":$HOME/.hades/bin:"*) ;;
  *) export PATH="$PATH:$HOME/.hades/bin" ;;
esac

. "$HOME/.local/share/../bin/env"

# BEGIN: socket firewall aliases (managed by Iru)
#alias npm="sfw npm"
#alias pnpm="sfw pnpm"
#alias bun="sfw bun"
# END: socket firewall aliases (managed by Iru)

# Keep the socket-firewall-init line below byte-exact (absolute path and
# all): the installer's idempotency check matches the literal text and
# re-appends on every login shell if it's missing (it un-symlinked this
# file once doing exactly that). Harmless no-op on other hosts -- .bashrc
# sources the same env.sh portably via $HOME.
[ -f "/Users/vieko/.config/socket-firewall/env.sh" ] && source "/Users/vieko/.config/socket-firewall/env.sh"  # added by socket-firewall-init
