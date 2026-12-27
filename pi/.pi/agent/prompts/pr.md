---
description: Review a GitHub PR end-to-end
argument-hint: "<PR-URL or #N>"
---
Review GitHub PR $1.

Use `gh pr view $1 --json title,body,author,state,mergedAt,reviewDecision,baseRefName,headRefName,additions,deletions,changedFiles,files,reviews,statusCheckRollup` and `gh pr diff $1` to gather context. Lead the report with the PR state; if it is already merged or closed, say so in the first line, then continue the review.

Report:

1. **Scope** — one sentence: what does this change do, and for whom?
2. **Worth it** — one sentence: does the value justify the change and its
   maintenance cost, or does the base already solve this? Say "yes" plainly
   when it does.
3. **Risk** — low / medium / high, with justification
4. **CI status** — passing? if not, which checks are broken?
5. **Code review** — apply the criteria from `/review`:
   - correctness, type safety, side effects, security, API design
   - missing tests
   - scope: code, tests, or guards the stated intent does not need
   - give each finding a severity (`blocker` / `should` / `nit`, as defined in
     `/review`) and the format `<severity> <file>:<line> <claim>. Fix: <suggestion>`
6. **Approval recommendation** — `Approve` (nits at most), `Request changes`
   (any blocker or should), or `Needs discussion`

If the PR touches infra/auth/billing/migrations, flag that prominently as a separate
"High-risk surface" callout regardless of code quality.

**Next step.** End with lettered options, the recommended one marked, for what
to post. My usual answer is "approve (or request changes), inline the
findings for <author>'s agent to pick up, and draft me a Slack one-liner", so
make that option concrete:

- the review verdict to submit;
- each inline comment as it would be posted: one short sentence per
  finding, at its `file:line`, written so the author's coding agent can act
  on it without the rest of this report (no severity essay, no restating
  the diff);
- a Slack one-liner to the author in my voice (`~/private/profile/slack-voice.md`):
  the verdict and the one thing they need to do, by name.

**Factory PRs.** When the PR has the `software-factory` label, nobody reads
the review on the author's side: a GitHub review blocks the merge but starts
no work. If the verdict is request changes, replace the Slack one-liner with
a revision request to Index, as a reply under the PR's run post in
#gtm-eng-factory (`C0CEVFP9L91`; find the post by PR number):

- one message that starts with `<@U0B9ZCF232S>`, names the PR number, and
  states every change in full; the factory builds from that message and does
  not see the GitHub comments;
- if someone other than the factory has pushed to the branch, the factory
  refuses revisions: offer to push the fixes instead.

Post it with the review when I pick the option. Once the revision is good, I
click Merge on the factory's newest post: that withdraws my change request, so
no GitHub approval is needed.

Do not submit the review, post comments, or merge until I pick an option.
