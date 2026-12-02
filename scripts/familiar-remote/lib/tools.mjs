// Host tools of a remote familiar. They run in the driver on this Mac, not in
// the VM: `report` sends the final report to the summoner over pi-post, and
// `request_publish` takes the sandbox's changes through review and the
// approval inbox to a signed commit and a PR.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deterministicChecks, modelReview } from './review.mjs';
import { BRANCH_PREFIX, branchAllowed, publishSnapshot, readBaseFiles, restorePaths, slackLine, summarize, takeSnapshot, updateChanges, updatePublished } from './publish.mjs';

import { cutNotice, cutReport, PUBLISH_SPEC, REPORT_SPEC, REPO_DIR } from './toolspec.mjs';

export { REPO_DIR };

// Familiars with a request_publish call in flight, before it reaches the approval. A model can call report in the
// same turn, in parallel, and then reports "no PR" before the publish returns (seen with haiku), so report waits
// its turn. After the request, `lastPublish.status === 'pending'` keeps report waiting until the result arrives.
const publishing = new Set();

// The approval wait does not run inside the tool call: a durable-harness drive ends after a few minutes, and a
// call still open then is cut off as "interrupted" (GTMENG-5140's first publish). request_publish returns once the
// user is asked; the driver waits, publishes, and hands the familiar the result as a new message (`deps.notify`).
const settling = new Map();
/** The background publish of a familiar, for tests and the driver's shutdown. */
export const settlingOf = (name) => settling.get(name);

/**
 * @typedef {{ name: string, address: string, repo: string, brief: string, summoner?: string }} Familiar
 * @typedef {{
 *   familiarOf: (runId: string) => Familiar | undefined,
 *   vmFor: (runId: string) => Promise<{ run: Function, readFile: Function }>,
 *   approvals: { request: Function, waitFor: Function },
 *   ask: (prompt: string) => Promise<string>,
 *   github: object,
 *   send: (to: string, from: string, body: string) => Promise<void>,
 *   update: (name: string, patch: object) => void,
 *   alert?: (id: string) => void,
 *   logDir: (name: string) => string,
 *   secrets?: () => string[],
 *   waitMs?: number,
 *   notify: (name: string, text: string) => Promise<void>,
 * }} Deps
 */

function familiarFor(deps, io) {
  const runId = io?.ctx?.runId;
  const familiar = runId ? deps.familiarOf(runId) : undefined;
  if (!familiar) throw new Error(`no familiar is registered for session ${runId}`);
  return { runId, familiar };
}

/** @param {Deps} deps */
export function reportTool(deps) {
  return {
    ...REPORT_SPEC,
    async execute(input, io) {
      const { familiar } = familiarFor(deps, io);
      const { body, cut } = cutReport(input?.body);
      if (!body.trim()) return 'error: the report is empty';
      if (publishing.has(familiar.name)) return 'error: not sent. Your request_publish call has not returned yet, so this report cannot know its result. Wait for request_publish to return, then call report again with its result.';
      if (familiar.lastPublish?.status === 'pending') return 'error: not sent. Your publish waits for the user\'s approval, so this report cannot know its result. End your turn now; the driver sends you the result as a message, and you report then.';
      if (!familiar.summoner) {
        deps.update(familiar.name, { reported: true, report: body });
        return `no summoner to report to; the report is saved with the familiar.${cut ? cutNotice(cut) : ''}`;
      }
      await deps.send(familiar.summoner, `rfam:${familiar.name}`, `Remote familiar ${familiar.name} (${familiar.repo}) reports:\n\n${body}`);
      deps.update(familiar.name, { reported: true, report: body });
      return `report sent to ${familiar.summoner}${cut ? `.${cutNotice(cut)}` : ''}`;
    },
  };
}

/** @param {Deps} deps */
export function requestPublishTool(deps) {
  return {
    ...PUBLISH_SPEC,
    async execute(input, io) {
      const { familiar } = familiarFor(deps, io);
      publishing.add(familiar.name);
      try { return await publish(input, io); } finally { publishing.delete(familiar.name); }
    },
  };
  async function publish(input, io) {
      const { runId, familiar } = familiarFor(deps, io);
      const title = String(input?.title ?? '').trim().slice(0, 200);
      const body = String(input?.body ?? '').slice(0, 20_000);
      if (!title) return 'error: give a title';
      const previous = familiar.published;
      // Only an update can retitle: a first publish sets the PR text anyway.
      const retitle = Boolean(previous && input?.retitle === true);
      if (previous && !previous.base) return `already published: ${previous.pr} (this PR predates updates; it cannot take more commits)`;
      const branch = previous?.branch ?? familiar.branch ?? `${BRANCH_PREFIX}${familiar.name}`;
      if (!branchAllowed(branch)) return `error: the branch ${branch} is not one the driver publishes on`;
      let snapshot;
      let baseContent;
      try {
        const vm = await deps.vmFor(runId);
        snapshot = await takeSnapshot(vm, REPO_DIR);
        if (previous) {
          baseContent = await readBaseFiles(vm, REPO_DIR, snapshot.base, restorePaths(previous, snapshot));
          updateChanges(previous, snapshot, baseContent); // refuses a moved base or no change, before anyone is asked
          const pr = await deps.github.pr(familiar.repo, previous.number);
          if (pr.state !== 'open') return `error: PR #${previous.number} is ${pr.merged_at ? 'merged' : pr.state}; it cannot take more commits. Report instead.`;
        }
      } catch (e) {
        return `error: could not take the changes from the sandbox: ${e.message}`;
      }
      const dir = deps.logDir(familiar.name);
      mkdirSync(dir, { recursive: true });
      const patchPath = join(dir, `publish-${snapshot.digest.slice(0, 12)}.patch`);
      writeFileSync(patchPath, snapshot.patch);

      const findings = deterministicChecks(snapshot, deps.secrets?.() ?? []);
      if (findings.length) {
        deps.update(familiar.name, { lastPublish: { status: 'refused', findings, patch: patchPath } });
        return `refused before review, nothing was sent to the user:\n- ${findings.join('\n- ')}\nFix these and call request_publish again.`;
      }
      // The summoner's and the user's steers and follow-ups change the scope, so the review reads them with the brief; anyone else's do not.
      const scope = [familiar.brief, ...(familiar.messages ?? []).filter((m) => m.summoner || m.user).map((m, i) => `Later message ${i + 1} from the ${m.user ? 'user' : 'summoner'}:\n${m.body}`)].join('\n\n');
      const review = await modelReview({ brief: scope, patch: snapshot.patch, ask: deps.ask });
      if (review.verdict === 'deny') {
        deps.update(familiar.name, { lastPublish: { status: 'denied-by-review', notes: review.notes, patch: patchPath } });
        return `the review denied this publish, nothing was sent to the user:\n- ${review.notes.join('\n- ')}`;
      }

      // `command` is what the overview and `approvals list` show; the hash covers the whole call, digest included.
      const command = previous
        ? `push commit "${title}" to PR #${previous.number} on ${familiar.repo} (${branch})${retitle ? ', and set the PR title and description to this commit\'s' : ''}`
        : `open PR "${title}" on ${familiar.repo} from ${branch}`;
      const call = { command, ...(previous ? { pr: previous.number, after: previous.commit } : {}), ...(retitle ? { retitle } : {}), repo: familiar.repo, branch, base: snapshot.base, digest: snapshot.digest, title, body: createHash('sha256').update(body).digest('hex') };
      const reason = [
        previous
          ? `remote familiar ${familiar.name}: one more commit on ${previous.pr}; the branch becomes ${summarize(snapshot)} against the base (the diff is the whole PR)`
          : `remote familiar ${familiar.name}: PR on ${familiar.repo} from ${branch}, ${summarize(snapshot)}`,
        `diff: ${patchPath}`,
        ...(review.verdict === 'hold' ? [`review held it: ${review.notes.join('; ')}`] : []),
        ...snapshot.notes,
      ].join('\n');
      const req = deps.approvals.request({
        tool: 'request_publish',
        input: call,
        rule: 'remote-publish',
        reason,
        address: familiar.address,
        cwd: `github.com/${familiar.repo}`,
        head: snapshot.digest,
        waitMs: deps.waitMs,
      });
      // Enough to settle it again from the sandbox after a driver restart (`resumePublish`), or to ask again after
      // the request expires (`rerequestPublish`): the same call and reason give the same hash.
      deps.update(familiar.name, { lastPublish: { status: 'pending', approval: req.id, hash: req.hash, patch: patchPath, review: review.verdict, title, body, branch, digest: snapshot.digest, call, reason, ...(retitle ? { retitle } : {}) } });
      deps.alert?.(req.id);
      startSettle(deps, familiar, { req, patchPath, previous, snapshot, baseContent, title, body, branch, call, reason, retitle });
      return `sent for the user's approval (request ${req.id}). End your turn now and do not call report yet: the driver sends you the result as a message, then you report it.`;
  }
}

/** `tell` gets the result; by default it wakes the familiar with it. */
function startSettle(deps, familiar, job, tell = (text) => deps.notify(familiar.name, `Result of your request_publish: ${text}`)) {
  const p = settle(deps, familiar, job)
    .then((text) => tell(text))
    .catch((e) => Promise.resolve(tell(`the driver failed while it waited (${e.message}). Nothing was pushed; call request_publish again.`)).catch(() => {}))
    .finally(() => { if (settling.get(familiar.name) === p) settling.delete(familiar.name); });
  settling.set(familiar.name, p);
  return p;
}

async function settle(deps, familiar, { req, patchPath, previous, snapshot, baseContent, title, body, branch, call, reason, retitle }) {
  const answer = await deps.approvals.waitFor(req.id, req.hash, {});
  if (answer !== 'approved') {
    // An expired request keeps what `rerequestPublish` needs to ask the user again; a denial does not.
    const keep = answer === 'expired' && call ? { hash: req.hash, title, body, branch, digest: snapshot.digest, call, reason, ...(retitle ? { retitle } : {}) } : {};
    deps.update(familiar.name, { lastPublish: { status: answer, approval: req.id, patch: patchPath, ...keep } });
    return `the user did not approve the publish (${answer}). Nothing was pushed.`;
  }
  let note = '';
  try {
    const published = previous
      ? await updatePublished({ github: deps.github, repo: familiar.repo, previous, snapshot, title, body, baseContent })
      : await publishSnapshot({ github: deps.github, repo: familiar.repo, branch, snapshot, title, body });
    // The commit is in; a failed retitle only leaves the old PR text.
    if (retitle) await deps.github.updatePr(familiar.repo, published.number, { title, body }).catch((e) => { note = `; the PR title and description were not changed (${e.message})`; });
    // The counts come from GitHub after the push; without them the line still names the PR.
    const counts = await Promise.resolve().then(() => deps.github.pr(familiar.repo, published.number)).catch(() => ({}));
    const slack = slackLine({ repo: familiar.repo, title: counts.title ?? title, url: published.pr, additions: counts.additions, deletions: counts.deletions, project: familiar.project, branch: published.branch });
    deps.update(familiar.name, { published: { ...published, ...(slack ? { slack } : {}) }, lastPublish: { status: 'published', approval: req.id, patch: patchPath } });
    return `published: ${published.pr} (commit ${published.commit.slice(0, 9)} on ${branch}${published.verified ? ', signed' : ', NOT verified'}${retitle && !note ? ', PR title and description set' : ''})${note}`;
  } catch (e) {
    deps.update(familiar.name, { lastPublish: { status: 'failed', error: e.message, approval: req.id, patch: patchPath } });
    return `approved, but publishing failed: ${e.message}`;
  }
}

/**
 * After a driver restart: take up a publish that still waits for approval. The approval binds the tree's digest, so
 * the sandbox's tree must still match it; a changed tree drops the request and asks the familiar to call again.
 * @param {Deps} deps
 */
export async function resumePublish(deps, familiar) {
  const lp = familiar.lastPublish;
  if (lp?.status !== 'pending' || settling.has(familiar.name)) return;
  const drop = (why) => {
    deps.update(familiar.name, { lastPublish: { status: 'aborted', approval: lp.approval, patch: lp.patch, error: why } });
    if (lp.askedAgain) return toSummoner(deps, familiar)(`${why} Nothing was pushed.`);
    return deps.notify(familiar.name, `Result of your request_publish: ${why} Nothing was pushed; call request_publish again.`);
  };
  if (!lp.hash || !lp.digest) return drop('the driver restarted and this request predates resuming.');
  let snapshot;
  let baseContent;
  const previous = familiar.published;
  try {
    const vm = await deps.vmFor(familiar.sessionId);
    snapshot = await takeSnapshot(vm, REPO_DIR);
    if (snapshot.digest !== lp.digest) return drop('your working tree changed after you asked, so the approval no longer fits it.');
    if (previous) baseContent = await readBaseFiles(vm, REPO_DIR, snapshot.base, restorePaths(previous, snapshot));
  } catch (e) {
    return drop(`the driver restarted and could not read the sandbox again (${e.message}).`);
  }
  return startSettle(deps, familiar, { req: { id: lp.approval, hash: lp.hash }, patchPath: lp.patch, previous, snapshot, baseContent, title: lp.title, body: lp.body, branch: lp.branch, call: lp.call, reason: lp.reason, retitle: lp.retitle },
    ...(lp.askedAgain ? [settledTell(deps, familiar)] : []));
}

/** Messages about a re-request go to the summoner, not the familiar (`rerequestPublish`). */
function toSummoner(deps, familiar) {
  return async (text) => {
    const msg = `Re-requested publish of remote familiar ${familiar.name} (${familiar.repo}): ${text}`;
    if (familiar.summoner) await deps.send(familiar.summoner, `rfam:${familiar.name}`, msg);
    return msg;
  };
}
const settledTell = (deps, familiar) => (text) => toSummoner(deps, familiar)(`${text}. The familiar was not told; tell it if you give it more work.`);

const BUSY = new Set(['starting', 'running', 'waiting-approval']);

/**
 * The summoner's `remote-familiar republish`: ask the user again for a publish whose request expired, with no new
 * turn for the familiar. The sandbox's tree must still be the one asked about, so the new request has the same
 * hash. The result and every refusal go to the summoner; the familiar is not woken, since a familiar made before
 * a driver restart can fail on replay. Returns what it told the summoner.
 * @param {Deps} deps
 */
export async function rerequestPublish(deps, familiar) {
  const lp = familiar.lastPublish;
  const tell = toSummoner(deps, familiar);
  const refuse = (why) => tell(`not asked again: ${why}`);
  if (lp?.status !== 'expired') return refuse(`its last publish is ${lp?.status ?? 'none'}, not expired.`);
  if (!lp.call || !lp.reason || !lp.hash || !lp.digest || !lp.title || !lp.branch) return refuse('the expired request predates re-requests; send the familiar a message to call request_publish again.');
  if (familiar.cleaned || !familiar.sessionId) return refuse('the familiar has no sandbox.');
  if (familiar.host === 'hosted') return refuse('re-requests are local only; send the familiar a message to call request_publish again.');
  if (BUSY.has(familiar.status)) return refuse(`the familiar is ${familiar.status}; wait until it is done.`);
  if (publishing.has(familiar.name) || settling.has(familiar.name)) return refuse('another publish of this familiar is in progress.');
  const previous = familiar.published;
  let snapshot;
  let baseContent;
  try {
    const vm = await deps.vmFor(familiar.sessionId);
    snapshot = await takeSnapshot(vm, REPO_DIR);
    if (snapshot.digest !== lp.digest) return refuse('the working tree changed after the first request, so the familiar must ask again.');
    if (previous) {
      const pr = await deps.github.pr(familiar.repo, previous.number);
      if (pr.state !== 'open') return refuse(`PR #${previous.number} is ${pr.merged_at ? 'merged' : pr.state}.`);
      // Someone pushed to the branch since (a merge of main): the commit would not apply on it.
      if (pr.head?.sha && pr.head.sha !== previous.commit) return refuse(`the head of PR #${previous.number} moved since the familiar's last commit.`);
      baseContent = await readBaseFiles(vm, REPO_DIR, snapshot.base, restorePaths(previous, snapshot));
    } else if (await deps.github.branchExists(familiar.repo, lp.branch)) {
      return refuse(`the branch ${lp.branch} exists already.`);
    }
  } catch (e) {
    return refuse(`the driver could not read the sandbox or GitHub (${e.message}).`);
  }
  const req = deps.approvals.request({
    tool: 'request_publish',
    input: lp.call,
    rule: 'remote-publish',
    reason: `${lp.reason}\nasked again by the summoner after request ${lp.approval} expired`,
    address: familiar.address,
    cwd: `github.com/${familiar.repo}`,
    head: snapshot.digest,
    waitMs: deps.waitMs,
  });
  if (req.hash !== lp.hash) return refuse('the new request did not match the expired one.');
  deps.update(familiar.name, { lastPublish: { ...lp, status: 'pending', approval: req.id, askedAgain: true } });
  deps.alert?.(req.id);
  startSettle(deps, familiar, { req, patchPath: lp.patch, previous, snapshot, baseContent, title: lp.title, body: lp.body, branch: lp.branch, call: lp.call, reason: lp.reason, retitle: lp.retitle },
    settledTell(deps, familiar));
  return `asked the user again (request ${req.id}, after ${lp.approval} expired)`;
}
