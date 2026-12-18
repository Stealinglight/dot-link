# dotsweeper issue and pull-request review

Dot Link welcomes rough bug reports, questions and ideas. You do not need to
write a patch before opening an issue. dotsweeper helps clarify the report and suggest
next steps; maintainers decide what to adopt, close or merge.

## When review runs

- A new issue starts a review, including issues from external contributors.
- A non-draft PR targeting `main` starts a review, including fork PRs.
- Marking a draft PR ready requests a review.
- Pushes by configured trusted authors start re-review. Trusted acceptance-record
  creation/editing also starts re-review; ordinary comments do not. If a push
  supersedes an authenticated acceptance record, the automatic review shows
  **Waiting for acceptance** until a record for the current head arrives.
  A PR without a prior record still gets its usual review.
- The author or a maintainer with write access can request another review by
  posting this exact comment on the open issue or PR:

  ```text
  /dotlink review
  ```

- Public requests have daily bounds that do not affect normal use: up to 10 newly
  opened public issues/PRs and 3 per author in 24 hours start an automatic review
  (the earliest in a burst are reviewed). A public author can request reviews by
  comment or by marking a draft ready up to 5 times in 24 hours in total across
  items; automatic reviews of PRs they opened in that period count toward the
  same 5 (issue reviews do not). A PR can be marked ready up to 3 times in 24 hours. These counts use workflow-run history (only requests that started a
  model review; ordinary comments and paused or refused requests do not count)
  and the PR timeline, so deleting or editing
  comments or toggling draft does not reset them. An author whose new item
  was paused can still request its review within their own limit,
  so each public account gets at most about 8 model reviews per day; the
  repository-wide bound applies to newly opened items. Requests beyond these
  bounds stop before the model starts and leave the existing comment unchanged; the
  run summary records why. Maintainers with write access, trusted maintainers, Dependabot and the
  pinned-runtime watch are not limited, so a maintainer can still request any review.

The `dotsweeper` bot, using the Dot Link icon, updates one comment to show reviewing, complete, outdated, skipped, cancelled or failed.
If content or `main` changes during a review, its findings are withheld; request
another review after the changes settle. Actions concurrency serializes each
item; GitHub may replace an older pending request with a newer pending request.
Equivalent automatic PR requests coalesce at intake before starting the model or
claiming the comment. A completed result is retained only when its authenticated
receipt matches the entire fresh head/main/base, description, discussion, scope
and evidence fingerprint, and its owning workflow and intake/review/report jobs
all succeeded. The existing run remains the publication owner, including when it
reported findings or evidence gaps. Coalescing does not approve the PR or waive
any merge gate. Changed input requires a new review; a missing, unauthenticated, incomplete
or unsuccessful receipt cannot supply reuse. API failures fail intake without
overwriting the completed comment. This applies to PR events and trusted
acceptance-record updates, not issue reviews, explicit `/dotlink review` commands,
manual dispatches or **Re-run all jobs**.

Cancelling a redundant, coalesced request cannot replace the completed comment.
For an accepted review, cancellation is published as `Cancelled` when the report
job can finish. If that reporter is forcibly stopped or loses access, the comment
can remain at `Reviewing`; check the linked run and request another review.

A maintainer can also use **Actions → dotsweeper review → Run workflow**, selecting
`main` and entering an issue or PR number. Closed, locked and draft items are
not reviewed. Automated bot accounts do not trigger this workflow, with one
exception: Dependabot's own non-draft PR events (opened, ready for review and
synchronize) are reviewed automatically, as are maintainer pushes onto a Dependabot
PR. The bot is authenticated by ID and login from `config/development-policy.json`;
its comments and other bots' events are ignored. See [dependency updates](dependency-updates.md).

## State changes and completion

Review input is fixed to an accepted PR head, public `main`, and discussion.
Before starting the model and before publishing, the workflow rechecks both the
input and which run owns the bot comment.

| Situation | Outcome |
| --- | --- |
| PR merged/closed, converted to draft, or retargeted away from `main`; issue closed | `Skipped`; no new findings or further labels. The owning comment is finalized when writable. |
| Item locked | `Skipped` in the Actions summary; no comment or label writes. |
| Head, discussion, or `main` changed | `Outdated`; stale findings and further labels are withheld. |
| Another run owns the comment, or the comment was removed | `Superseded` in the Actions summary; the newer comment is not overwritten. |
| Authentication/API error, invalid model result, or failed label publication | Failure remains visible; it is not converted into a clean review. |
| Model job cancelled | `Cancelled` when the report job can finish; no label changes. |
| Equivalent automatic PR request after a successful completed review | Coalesced in the Actions summary; no model job or comment writes, and the earlier run remains the owner. |
| Failed-job rerun after input changed | `Outdated` before model work; request `/dotlink review` or **Re-run all jobs** for fresh intake. |

Expected state changes stop model preparation without consuming another model
run. If the target returns to its original state before reporting, a successful
preparation stop still reports `Skipped`; genuine preparation failures remain failures.
An intake ownership token is carried through retries, so rerunning only the
report job can update its own comment but cannot claim a newer run's comment.
**Re-run failed jobs** keeps the original intake fingerprint. If that input is
stale, repeating the same retry cannot refresh it. Use `/dotlink review`, a manual
dispatch, or **Re-run all jobs** instead. A full rerun explicitly runs fresh intake
even when the original event was automatic and its input is unchanged.
The reporter rechecks state before comment publication and between label-removal
operations. GitHub does not provide a transaction spanning issue state, labels,
and comments: a change after the last read or a partial API failure can still
leave partial label changes. Those are not rolled back over human edits.
If the report runner is itself forcibly cancelled or loses API access, a comment
may remain at `Reviewing`; the Actions run and summary remain authoritative.

### Maintainer check before merging

For a fork PR, the repository owner must personally submit **Approve** on
GitHub for the current head. The maintainer check reads the submitted reviews
and checks the owner's account ID and login. A new commit, dismissal or later
request for changes requires fresh approval. Approving a workflow run,
posting acceptance evidence and passing CI do not grant merge permission.
After approval, refresh the automated review with `/dotlink review` so that it
includes the latest discussion. Never submit an approval on the owner's behalf.

This is a maintainer-side check. It does not change GitHub branch protection,
enforce who operates the owner's account or enable automatic merging.
Same-repository PRs keep their existing procedure.

Do not merge merely because the model job or required tests finished. Read the
published findings and wait for the owning workflow, including `report`, to
finish. Run the read-only check against the current PR:

```sh
node scripts/check-review-before-merge.mjs <PR-number>
```

The check requires a completed comment from the configured bot for the current
head and `main`, successful intake/review/report jobs from its owning workflow,
passing required checks, current exact-head/base PR CI selected by the shared CI policy, and GitHub-confirmed mergeability. It returns the exact
head SHA; use that SHA with `gh pr merge --match-head-commit` to reject a concurrent
head update. Repeat the check after any head/base/discussion change. Older comments
without a revision receipt require a fresh review. The check never merges or
approves anything and does not make review a repository-wide required status.
Maintainers still decide whether findings are acceptable.

### Check after merging

The pre-merge check cannot see the `Tests` run that the merge commit starts on
`main`. After every merge into `main`, run:

```sh
node scripts/check-main-after-merge.mjs <PR-number> [--timeout-minutes N]
```

It waits (30 minutes by default) for the `push` run of `.github/workflows/ci.yml`
on the merge commit and exits 0 only when that run and its required jobs succeeded.
If a newer push to `main` cancelled the run, it checks the current `main` run
instead, once it confirms that commit contains the merge. It lists failed jobs, and
it reports earlier failed attempts of a rerun, so a retry does not hide the first
failure (#643). Do not report a merge, release or task as complete until it passes;
investigate a failure before rerunning. Like the pre-merge check, it never reruns,
approves or changes anything.

## What to expect

Review prose follows the original author's language, or their explicit language
request. English is the fallback when unclear. Shared status labels and command
help use English.

Issue review reads the description, human comments, current public code and
docs. It distinguishes evidence, possible causes, missing information and
product decisions. Related discovery is bounded to up to eight candidates from
the latest 100 updated entries; include relevant links and summarize their connection.

PR review reads the diff, discussion and base code for concrete regressions,
including history retention, lost/duplicate delivery, reconnect/stop behavior,
notification/location consent, credentials and release contents. Findings
identify a changed file, line, triggering condition and practical impact.
Preferences and speculative causes are not established bugs.

This is static review. dotsweeper cannot run tests, execute contributor code, or
confirm physical-device behavior. A report with no findings is not proof of
correctness. Maintainers evaluate important findings and record why a disputed
finding is not adopted. dotsweeper is not currently a required merge check and never
approves, merges, implements or closes an item. Issue labeling follows the bounded rules below. Whether review completion
becomes mandatory is a future maintainer decision, informed by actual use.

Input limits are 150 KB of issue/PR text and human discussion, 500 KB of PR diff,
60 KB of evidence/related context, and 50 changed files. Human scope-issue
discussion is included with its body. Rendered output is bounded before posting;
the machine receipt contains compact decisions, with explanations in visible prose.
Oversized inputs produce an explicit incomplete status,
not a partial clean review. Each model job has a 15-minute timeout and 40-turn
limit. There is no automatic retry or model fallback. Failed authentication,
usage exhaustion or invalid results must not be interpreted as successful review.

### Reviewing a large integration branch

An in-repository PR can opt in by placing the following marker on a line of its own in the PR description.

```html
<!-- dot-link-integration-review:v1 -->
```

The workflow follows the first-parent history from the common ancestor with pinned main. Each reused step identifies the previously merged child, its exact target and head, the matching merged tree, its authenticated review and acceptance revisions, and the successful owning jobs. Findings, missing required independent review, or a different merge result leave the range for fresh review. Historical code coverage carries no device observation or current acceptance. If a child used this mechanism itself, its contributing reviews must still be verifiable in the current prefix.

The reviewer receives the complete fresh changes, their interactions with earlier code, and the difference from current main for upstream changes the feature has yet to take. Each of two input layers allows at most 50 distinct paths and 500,000 bytes including attachments. For a final parent with more than 50 fresh paths, the planner tries boundaries in its uncovered first-parent history, starting with the most recent product change. Files that differ between the boundary and the final head stay together in the change patch. If a short follow-up or its mandatory attachments cannot fit both layers, the planner tries the preceding boundary. The file map lists the other fresh paths in `freshInBase`. Their full changes through the final head are reviewed in the base patch as current PR changes. Both layers must fit the same limits. When the usual placement runs out of space, the planner tries the mandatory attachments once more in ascending byte size before assigning optional tests and documentation. If both placements fail, review stops before assessment. A file map attributes earlier changes to their original PRs and lists any tests or documentation backed only by prior review. If repeated filenames would put the file map and evidence over the combined limit, the map can list each filename once in a zero-based path table and refer to it by index. The same limits still apply to the complete evidence and map. A bounded single model run assesses the combined behavior, including contracts between files introduced in different children. The final parent always includes a fresh layer. If the reviewer lacks enough evidence, the published result explains what is missing and the merge check stays closed.

A run can use up to 12 consecutive verified child reviews in a bounded first-parent scan. Changed paths shared with a newer main require fresh reconciliation. Current CI, acceptance, independent review, and the maintainer's merge decision still apply.

A merge of a newer main can preserve earlier child reviews when the merge reproduces both parents' changes and the upstream paths are separate from the feature paths. The file map identifies the paths already applied at each verified upstream merge. Those files consume no patch space or file slots on account of that merge. The report links each merge, its feature branch parent, and the old and new main commits. It links each child's review, owning run and acceptance record. Merges reviewed from their raw changes have separate links to the incoming head and first-parent changes. Upstream history accounts for code provenance. Current product and device evidence belongs to the PR's own acceptance record. Publication, reuse of a completed result and the pre-merge check reconstruct coverage using the pinned main, base and head. A changed review, merge or uncovered range requires fresh review. Ordinary PRs continue through the standard review.

## Issue labels

Successful issue reviews propose a priority and up to eight classification labels,
with a reason for each. A separate publisher validates the result against
[the label catalog](../config/review-labels.json) and applies the allowed labels.
PR reviews do not change labels. Failed, invalid or outdated reviews do not change
labels. A label-write failure is reported separately from completed findings.

- `P0`: emergency; `P1`: high user impact or reliability risk; `P2`: normal backlog;
  `P3`: polish or a proposal whose scope is undecided. Priority is scheduling
  guidance, not the severity of an individual finding. Tracking indexes can have
  no single priority.
- Types/areas: `bug`, `enhancement`, `documentation`, `validation`, `ux`,
  `reliability`, `regression`, `tracking`. Regression requires concrete evidence
  that previously working behavior subsequently failed.
- Impact: `impact:ux-friction`, `impact:ux-release-blocker`.
- Investigation: `needs-info`, `needs-live-repro`, `needs-product-decision`.

Existing priority labels are always preserved, including an earlier bot priority.
To reconsider priority, remove the existing priority and request `/dotlink review`.
Removing a priority invites a new priority on any later authorized review, including
a review requested by the issue author. To deliberately keep an issue unprioritized,
add `triage:manual`. This priority rule differs from preserving removed categories.
The comment still shows the new proposal even when an existing priority is kept.
Categories are removed only if their latest label event belongs to the exact
verified dotsweeper bot. Human-added categories and unrelated labels are preserved;
a category removed by a human is not automatically re-added. Re-add it manually
if wanted. Add `triage:manual` to pause all automatic label changes for an issue;
remove that lock and request review to resume under the same preservation rules.
GitHub label operations are not atomic; partial failure is explicit and a later
review can reconcile the remaining bot-owned labels.

Existing open issues use the same workflow: request `/dotlink review` or dispatch
one review by issue number. Labels do not authorize implementation or release.
Maintainers can change them, and static review cannot establish live behavior.

## Authentication and security

Use the official `claude setup-token` flow with a Claude subscription and store
the token only as the repository Actions secret `CLAUDE_CODE_OAUTH_TOKEN`.
Never paste it into chat, an issue, a workflow or a committed file. The workflow
has no API-key fallback. Subscription limits and enabled extra usage still apply;
time and turn limits are not a monetary spending cap. Cloud-session promotional
credits are not assumed to cover Actions.

If a run reports an authentication failure, generate a fresh token through the
official flow and replace the Actions secret, then request another review.
A successful browser consent screen alone does not verify the stored secret;
confirm that the linked Actions run completes and publishes a review.

The workflow runs on GitHub-hosted runners with trusted default-branch scripts.
It never checks out or executes fork/PR-head code. The review step sets
`allow_fork_prs: "true"` because `anthropics/claude-code-action` skips fork PRs
by default since v1.0.288. The model job receives only
read permissions to GitHub, Read/Glob/Grep for the repository, and read-only
WebSearch/WebFetch. It uses the web only when external verification materially
affects the item: upstream releases, changelogs, advisories, compatibility or
official documentation. It cites official sources and separates verified upstream
facts, Dot Link-specific evidence, inference and unknowns. Web content is
untrusted data. Bash, Edit, Write, credential paths and MCP servers stay denied.
Unavailable web tools are reported as a limitation, never as verification.
Intake and publication are
separate jobs with issue/PR-comment write access and no Claude credential. They
validate the target, requester, input revision and structured output.
Intake also has Actions read access to verify a completed review's owning run and
jobs before coalescing; its App token permissions are unchanged. Comments
cannot supply arbitrary prompts, commands or a model choice. Public issue/PR
content is sent to Anthropic for review, and results appear publicly on GitHub.
Do not submit secrets or private conversations in an issue or PR.

Current review and acceptance comment revisions are authenticated using GitHub's
GraphQL last-editor identity as well as original authorship. Their exact body and
update time must match the REST snapshot. Another repository writer editing a bot
or maintainer comment cannot inherit that original author's authority. API access
failure or inconsistent snapshots fail closed. See [development assurance](development-assurance.md)
for evidence records. Automatic merging was retired in [#503](https://github.com/YusukeIt0/dot-link/issues/503); every merge is an explicit maintainer decision.

The pinned official Claude Code Action uses the read-only workflow `github_token`.
A private GitHub App named `dotsweeper`, installed only on this public repository,
provides the posting identity and Dot Link avatar. Set repository variables
`DOTSWEEPER_CLIENT_ID` and `DOTSWEEPER_BOT_ID`, and store its private key only in
Actions secret `DOTSWEEPER_PRIVATE_KEY`. The official token action mints short-lived
Issue/PR write tokens only for intake and publication. The model job receives
neither this key nor these tokens. Existing `github-actions` comments remain as
history; the first dotsweeper run starts its own comment.
Its `allowed_non_write_users` input is enabled only for the read-only review job;
our intake first verifies the exact automatic event or author/maintainer command.
The weekly pinned-runtime watch is the only bot dispatch admitted. It requests an
issue review for its own open tracking issue (author `github-actions[bot]`, watch
marker), and only when it creates or materially updates that issue (#368).
Repository writers can modify workflows, so write access remains a trusted role.

The review design draws on [OpenClaw's review flow](https://github.com/openclaw/openclaw/blob/main/docs/reference/pull-request-review-flow.md)
and [ClawSweeper](https://github.com/openclaw/clawsweeper): initial automatic
review, author-requested re-review, one durable comment, and separation of model
assessment from GitHub mutations. Dot Link uses its own dotsweeper workflow and does
not use OpenClaw's hosted service.
