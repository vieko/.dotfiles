#!/usr/bin/env bash
# One-time (idempotent) fx setup after `stow fx`. fx writes settings.json and
# mcp.json at runtime, so they are not tracked; this script sets the parts we
# need with fx's own commands. See docs/agent-packages.md, "fx/".
set -euo pipefail

if ! command -v fx >/dev/null 2>&1; then
	echo "fx is not installed: curl -fsSL https://fx.sh/setup.sh | bash" >&2
	exit 1
fi

# Hooks are experimental in fx; the destructive guard needs them on.
fx config set experimental.hooks true >/dev/null
echo "experimental.hooks: $(fx config get experimental.hooks)"

# Trust our own hook file (~/.fx/hooks.json). fx also trusts the folder the
# command runs in (and refuses ~/.fx), so run it from an empty temp folder.
tmp=$(mktemp -d)
(cd "$tmp" && fx hook trust </dev/null >/dev/null)
rmdir "$tmp"
fx hook list | tail -1

# MCP servers. Logins stay interactive: run `fx mcp login linear` once.
have() { fx mcp list --json | jq -e --arg n "$1" '.servers[] | select(.name == $n)' >/dev/null; }
have linear || fx mcp add --no-login linear https://mcp.linear.app/mcp
have superlogical || fx mcp add --no-login superlogical https://www.superlogical.com/rex/community-mcp
if [ -d "$HOME/dev/sigil" ]; then
	have sigil || fx mcp add sigil -- pnpm --dir "$HOME/dev/sigil" -s mcp
fi
fx mcp list | tail -n +1
