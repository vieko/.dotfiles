# PRs in `~/dev/gtm`

Personal rules for `vercel/gtm`, read on demand. The merge sequence and the
rules for other repos are in `~/.pi/agent/AGENTS.md` ("When a merge needs its
own word"). These rules stay out of the team repo.

The user has a standing instruction (2026-11-29): merge
when the required checks are green and the review is approved, without
waiting for a reply. When you open the PR, post its Slack one-liner
yourself (2026-12-18) as a reply in the current PR thread in
`#team-gtm-engineering`, through the Slack MCP server (posts show "via
Pi"). Read the channel before you decide. On a working day the current
thread is today's daily thread. On a weekend or holiday, a team member
often posts one thread for the whole stretch, on its first day (e.g.
`:gtm-eng: Weekend PR thread` on Saturday 2026-12-19, used on Sunday;
a `Holiday PR thread` the same way): it stays current until the next
daily thread appears, so post there even when it is days old. Never
start a thread or post a top-level message: if the newest PR thread is
a daily thread from an earlier working day, or there is none, tell the
user and do not post. A draft PR
posts `:pr-draft:`. When the PR is ready, run
`~/.scripts/slack-pr-mark.mjs <n> --ready` to edit it to `:pr:` (the
Slack MCP server cannot edit). `pr-merge.sh` reacts `:merged:` on the
one-liner after the merge; for a PR merged another way, run
`slack-pr-mark.mjs <n> --merged`. If it exits 4 with an expired token,
make any Slack MCP call (for example, read the thread) and run it again.
The merge waits for the post (gtm's "do not merge until it is posted"
rule). Put the one-liner and its permalink in your announcement. When you
announce, start `pr-wait --for checks,review --detach --notify` and run
the merge sequence in `AGENTS.md` when it reports ok. A failed check, a request for
changes, or a comment or question from the user still stops the merge.
