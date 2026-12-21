# Slack in Pi

Pi can use [Slack's MCP server](https://docs.slack.dev/ai/slack-mcp-server)
as you, through the shared "Pi" Slack app in the Vercel workspace. Your
messages show as "<you> via Pi". The app has the same shape as fx's
(`vercel-labs/fx`, `src/core/mcp_host/slack.zig`): user tokens only, no bot,
PKCE sign-in on your machine with no client secret.

## Set up

Add this to `~/.pi/agent/mcp.json` under `mcpServers`:

```json
"slack": {
  "description": "Slack as me through the shared Pi Slack app (user token).",
  "url": "https://mcp.slack.com/mcp",
  "oauth": {
    "clientId": "12364000946.12917726048386",
    "callbackUrl": "http://localhost:3119/callback",
    "scope": "chat:write channels:history channels:read users:read reactions:write"
  }
}
```

Then run `pi mcp login slack` and approve in the browser. The client ID is
public, like fx's; the redirect must be exactly `http://localhost:3119/callback`.

## Scopes

The `scope` above posts, reads public channels, and looks up users. Slack's
server lists every scope it knows, so `scope` must be set: without it the
sign-in asks for scopes the app does not have and Slack refuses it.

These five are all the app has, to keep Vercel's Slack security review
small. `reactions:write` is for `scripts/.scripts/slack-pr-mark.mjs`,
which reacts `:merged:` on a gtm PR one-liner; Slack's MCP server has no
reaction or edit tool, so that script calls the Slack API with the token
Pi stored at sign-in (editing your own message needs only `chat:write`). Private channels, DMs, files and the rest need the scope added to
the app and a new review; ask the app owner. `search:read.*` scopes are on
Vercel's deny list, so Slack's search tools do not work through this app;
read a channel's history instead.

After changing `scope`, run `pi mcp login slack` again.

## Model provider

Slack text that Pi reads goes into the model's context, so it goes to
your model provider. Use Vercel AI Gateway (`defaultProvider:
"vercel-ai-gateway"`) with your own Vercel key, so Slack content reaches
only the providers behind the Gateway under Vercel's agreements. Do not
use Pi with Slack through a personal provider account.

## Good to know

- Sign-in lasts 30 days (PKCE refresh tokens expire), then Pi says Slack
  needs sign-in; run `pi mcp login slack` again.
- Pi posts as you. Keep your agent's instructions clear about when it may
  post. This repo's destructive guard (`slack-write` rule in
  `pi/.pi/agent/extensions/destructive-guard/match.mjs`) asks before any
  Slack write except thread replies in channels it lists.
- Revoke access any time from the Pi app's page in Slack's app directory
  (vercel.slack.com/apps).

## The app

Internal app "Pi", client ID `12364000946.12917726048386`, owner Vieko
Franetovic. Manifest: the five user scopes above,
`is_mcp_enabled: true` (Agents > Slack MCP Server),
`pkce_enabled: true`, `token_rotation_enabled: true`, redirect
`http://localhost:3119/callback`, no bot user. Workspace admins approve it
through the normal Slack app approval; `is_mcp_enabled` also needs
Security sign-off.
