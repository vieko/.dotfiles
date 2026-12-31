#!/usr/bin/env bash

# Check bash version (require 4.0+)
if ((BASH_VERSINFO[0] < 4)); then
    echo "Warning: Bash 4.0+ required for full functionality. Current version: $BASH_VERSION" >&2
    echo "On macOS: brew install bash && chsh -s /opt/homebrew/bin/bash" >&2
fi

# source additional configuration files
for file in ~/.bash_{aliases,functions,exports,ai,prompt}; do
    [[ -r "$file" ]] && [[ -f "$file" ]] && source "$file"
done


# enable bash completion
if [[ $- == *i* ]]; then
    if [ -f /opt/homebrew/etc/profile.d/bash_completion.sh ]; then
        source /opt/homebrew/etc/profile.d/bash_completion.sh
    elif [ -f /usr/share/bash-completion/bash_completion ]; then
        source /usr/share/bash-completion/bash_completion
    fi
fi

# shell options
shopt -s nocaseglob # Case-insensitive globbing
shopt -s histappend # Append to the history file instead of overwriting it
shopt -s cdspell    # Autocorrect typos in path names when using `cd`

# bash 4.0+ shell options
if ((BASH_VERSINFO[0] >= 4)); then
    shopt -s autocd     # Enhanced directory navigation
    shopt -s dirspell   # Autocorrect typos in path names during tab completion
    shopt -s globstar   # Enable ** recursive globbing
fi

# history settings
export HISTSIZE=10000
export HISTFILESIZE=20000
export HISTCONTROL=ignoreboth:erasedups


# Optimized history handling - only append, don't reload every prompt
export PROMPT_COMMAND='history -a'

# prevents ctrl+d from exiting the shell
IGNOREEOF=10

# enhanced history search
if [[ $- == *i* ]]; then
  bind '"\e[A": history-search-backward'
  bind '"\e[B": history-search-forward'
fi

# Load fzf keybindings and the prompt (interactive shells only). The prompt is
# in .bash_prompt; DOTFILES_PROMPT=starship selects starship instead.
if [[ $- == *i* ]]; then
    command -v fzf &>/dev/null && eval "$(fzf --bash)"
    if [[ "$DOTFILES_PROMPT" == starship ]] && command -v starship &>/dev/null; then
        eval "$(starship init bash)"
    else
        __prompt_init
    fi
fi

# Conditionally load jj completion if jj is available
if command -v jj &>/dev/null; then
    source <(jj util completion bash)
fi

# 1Password env injection lives in .bash_profile (login shells only) so
# subshells inherit the resolved env from the login
# shell instead of re-running `op inject` and re-prompting for auth.

# Load fnm if available (skip if already loaded in .bash_profile)
if command -v fnm &>/dev/null && [[ -z "$FNM_MULTISHELL_PATH" ]]; then
    eval "$(fnm env --use-on-cd)"
fi

# Generated for envman. Do not edit. (Linux only)
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    [ -s "$HOME/.config/envman/load.sh" ] && source "$HOME/.config/envman/load.sh"
fi


# Load zoxide at the very end to avoid configuration issues
eval "$(zoxide init bash)"
. "$HOME/.cargo/env"

# (Hades PATH entry lives in .bash_profile, guarded, to avoid duplicate
#  prepends when this file is re-sourced by subshells.)

# Socket Firewall registry credentials -- ~/.npmrc references
# ${SOCKET_PASSWORD_B64}, hydrated from this local file (written by
# socket-firewall-init, 0600). The init script only hooked .bash_profile
# (login shells); source here too so non-login shells whose parent env
# predates the rollout don't WARN on every pnpm invocation.
# Idempotent plain-file source: no 1Password prompt involved.
[ -f "$HOME/.config/socket-firewall/env.sh" ] && source "$HOME/.config/socket-firewall/env.sh"

# Rex shell integration. Ghostty and kitty inject their own for bash; Rex
# does not, so without this Rex never learns a pane's directory (layout
# restore, new-pane cwd, Go to Directory) or where prompts are (prompt
# jumps, OSC 7501 lifetime). OSC 7 reports the cwd; OSC 133 marks prompt
# start (A), input start (B), command start (C) and end (D). It runs last in
# PROMPT_COMMAND so the prompt and zoxide keep their own order; the exit code
# comes from the prompt's capture because $? is gone by then.
if [[ $- == *i* && "$TERM_PROGRAM" == rex ]]; then
    __rex_precmd() {
        local LC_ALL=C path=$PWD enc='' c i
        for ((i = 0; i < ${#path}; i++)); do
            c=${path:i:1}
            case $c in
                [a-zA-Z0-9/._~-]) enc+=$c ;;
                *) printf -v c '%%%02X' "'$c"; enc+=$c ;;
            esac
        done
        local status=${__prompt_exit:-$STARSHIP_CMD_STATUS}
        printf '\e]133;D%s\a' "${status:+;$status}"
        printf '\e]7;file://%s%s\e\\' "$HOSTNAME" "$enc"
        printf '\e]133;A\a'
        [[ $PS1 == *'133;B'* ]] || PS1+='\[\e]133;B\a\]'
    }
    PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND;}__rex_precmd"
    PS0+=$'\e]133;C\a'
fi

# BEGIN: socket firewall aliases (managed by Iru)
#alias npm="sfw npm"
#alias pnpm="sfw pnpm"
#alias bun="sfw bun"
# END: socket firewall aliases (managed by Iru)
