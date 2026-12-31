#!/usr/bin/env bash
# tmux-start.sh: attach to this machine's standing tmux session, creating
# it first if needed. The `summon` alias (chaos only, bash/.bash_aliases).

# Default session name based on hostname
HOSTNAME=$(hostname -s)
if [[ "$HOSTNAME" == "chaos" ]]; then
    DEFAULT_SESSION="CHAOS"
elif [[ "$HOSTNAME" == "scourge" ]]; then
    DEFAULT_SESSION="SCOURGE"
else
    DEFAULT_SESSION="PHYREXIA"
fi
TERMINAL_WINDOW="void"

# Create the session with a single named window if it doesn't exist.
# Later windows keep the placeholder name until renamed (prefix + ,).
if ! tmux has-session -t "$DEFAULT_SESSION" 2>/dev/null; then
    tmux new-session -d -s "$DEFAULT_SESSION" -n "$TERMINAL_WINDOW"
fi

# Attach to the existing session
tmux attach-session -t "$DEFAULT_SESSION"
