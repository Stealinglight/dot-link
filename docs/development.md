# Development

## Tests

The Mac app requires macOS 13.5 or later, matching the official Node 26 arm64
binary. The native build target and generated Sparkle feed use the app plist
minimum; the installer also checks the signed downloaded app before installing.
Older installed apps remain in place on earlier macOS versions.

Use a supported Node.js release with current security fixes. The packaged runtime
and CI use 26.15.0, pinned in `scripts/mac-runtime-manifest.json`. The
`engines.node` value `>=22.18.0` is the native TypeScript execution compatibility
floor, not a security guarantee. A higher lower bound alone would still admit
vulnerable versions on other major lines. For the October 21, 2026 security
release, the patched versions are 22.23.4, 24.22.1 and 26.12.1; use those or later
patched releases on a supported line. See the [official advisory](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases).

```sh
npm ci
npm test
npm run test:http
npm run build
sh scripts/test-notification-native.sh
sh scripts/test-setup-native.sh
```

These are the full product checks. Main pushes and PRs use the
[shared impact policy](#verification-by-change-impact) to select them or the
bounded non-runtime checks. A work branch is validated through its PR; open a
draft PR when CI feedback is needed before review. Passing checks do not publish
an application automatically. Only a tested release updates installed clients.

The required PR `test` check must explicitly fail after a lint failure rather
than skip.

MCP `serverInfo.version` reports the root `package.json` version, shared with the
Even app. It is not the Mac app release/build number. For Mac update or support
identification, use the Mac app's version and build; a Mac-only release can retain
the same MCP package version.

### Verify tool-definition updates in the active consumer

For a tool-schema change, compare the running relay's authenticated `tools/list`,
ChatGPT's registered app details, and the definitions available to the existing
Dot that actually answers device events. A successful refresh or a new test chat
does not prove that an already-running Dot has adopted the new schema.

During conversation-ordering acceptance, the relay and registered app exposed
`utterance_id` on both `send_message_to_g2` and `respond_to_location`, while the
existing Dot retained the old definitions even after an explicit plugin mention.
After the maintainer restarted that Dot, it exposed the new fields and a new
location answer was stored with its question. Treat this as an observed update
requirement, not a guarantee about every host version. Follow the user guide's
update steps before repeating affected physical acceptance.

Verify actual stored question references as well as the rendered pages. Keep
first answers, linked follow-ups and independent proactive messages distinct.
Do not infer an association from timing, rewrite old history, or count a
per-user instruction to the AI as product acceptance. Keep private conversation
text, locations, credentials and identifiers out of public evidence.

### Location response errors

See the [location response contract](tool-response-errors.md#location-response-contract)
for the complete `respond_to_location` reason list, argument constraints,
validation order, consent/freshness guards, retry semantics and privacy boundary.
Maintain those details there rather than duplicating an error table in this guide.

For the standalone introduction page, see [page maintenance and deployment](introduction-page.md).

### Tool and subscription response errors

Conversation/notification mutations, all four read tools and event subscription
operations return fixed `error.data.reason` values. Routing distinguishes unknown
operations from known but unavailable features. Expected rejections use `-32602`;
unexpected failures use `-32603` with `internal_error`. Callback verification
retains `-32015` with `challenge_failed`. These are ordinary English protocol responses,
not application UI or opt-in diagnostic collection. See
[tool response reasons](tool-response-errors.md) for the vocabulary, module
ownership, persistence/retry semantics and compatibility boundaries.

For Even application state ownership and diagnosis, see [Even runtime ownership](even-runtime.md).

For translation resources, locale selection and adding a language, see
[Application localization](localization.md).

## Build the Mac app

Apple Silicon macOS, Xcode Command Line Tools, Python 3 and CMake are required.
Commit the intended source first: the builder requires a clean checkout and a
matching web build. On a work branch, build the web app in Beta mode:

```sh
python3 scripts/prepare-mac-runtime.py
node scripts/prepare-sparkle.mjs
node scripts/test-mac-update-driver.mjs
npm run build
node scripts/build-mac-app.mjs
```

Output: `.runtime/mac-app/Dot Link.app`. Runtime downloads and Sparkle are pinned by version and SHA-256. No speech model, account credential, pairing, or conversation data is included. The speech model downloads during initial setup.

On clean merged `main`, use `npm run build:release` in place of `npm run build`.
A Beta previews the next Mac version. When `CFBundleShortVersionString` in
`native/DotLinkSetup/Info.plist` is already in the signed feed
(`updates/mac/appcast.xml`), the Beta shows the next patch (0.6.0 released:
0.6.1 Beta). A version raised ahead of release is shown as is. `CFBundleVersion`
is unchanged, so the following formal release still updates a Beta.
The native Beta label follows that validated build channel. Rebuild after any
source change; stale or dirty web artifacts are rejected. Both app packagers
reject fictional-history test controls and fixture assets.

### Developer ID signing and notarization

Without signing settings, the builder signs ad hoc, as a local test build.
Official releases are signed with the maintainer's Developer ID (team
`developerTeamID` in `config/mac-update.json`) and notarized. A stable Developer
ID signature lets macOS keep Accessibility access across updates; ad-hoc
signatures change with every build.

```sh
export DOTLINK_SIGNING_IDENTITY='Developer ID Application: <name> (<team>)'
export DOTLINK_SIGNING_KEYCHAIN=/path/to/signing.keychain-db  # optional
node scripts/build-mac-app.mjs
DOTLINK_NOTARY_PROFILE=<notarytool profile> node scripts/notarize-mac-app.mjs
```

The keychain must be unlocked first. Use a keychain that does not require an
interactive password prompt: tools started from a terminal cannot show macOS
keychain dialogs. The builder re-signs the bundled `node`, `tunnel-client`,
`whisper-cli` and Sparkle components inside-out, then the app, all with hardened
runtime and a secure timestamp. `node` receives only
`native/DotLinkSetup/node-runtime.entitlements` (`allow-jit` for V8); the
debugging entitlement in the upstream binary is dropped because notarization
rejects it. The build fails if the bundle contains a Mach-O file outside the
signing plan, or if any signed file lacks the Developer ID team, hardened runtime
or timestamp.

`notarize-mac-app.mjs` submits a temporary ZIP with a `notarytool` keychain
profile (`DOTLINK_SIGNING_KEYCHAIN` is passed as its keychain), waits for the
result, prints Apple's log on rejection, staples the ticket and requires
Gatekeeper to report `Notarized Developer ID`. Signing certificates and Apple
credentials stay on the maintainer's Mac. They are never committed or placed in
GitHub Actions.

Sparkle 2.10.1 accepts the move from an ad-hoc release to a Developer ID release
because the archive carries a valid EdDSA signature and the new app's code
signature is valid. macOS treats the first Developer ID build as a new identity:
Accessibility access and items saved with the legacy keychain API need one
re-authorization after that update.

### Validation builds and conversation-state rollback

Before running a validation relay against an existing installation, stop its owned services and make an owner-only local backup of the installed app plus `.runtime/bridge-state.json` and its `.runtime/bridge-state.json.photos` directory. Use the configured installation directory (normally `~/Library/Application Support/Dot Link`), not an unrelated checkout. Verify the backup against the originals before starting the test. These files contain private conversations and may contain credentials; never upload them or include them in a build.

Question-linked outbound records add `utterance_id` and `initial_reply` fields. Older relay versions reject these fields, so replacing only the app is not a supported downgrade after linked messages have been stored. To return to the previous version, stop the relay, preserve the post-test state separately, and restore the verified app and matching pre-test state/photo backup together before restarting. The restored history ends at the backup time; messages accepted during testing are retained only in the separate post-test copy. Do not delete the state file to force startup, and do not replay pending messages to recover history. If the backup is absent, retain the newer compatible relay until a reviewed migration is available.

The app uses one public update feed at `https://raw.githubusercontent.com/YusukeIt0/dot-link/main/updates/mac/appcast.xml`. Release ZIPs are downloaded from the public GitHub Releases repository configured by `downloadRepository` in `config/mac-update.json`. Users need no GitHub account, token, or development-channel setting.

The app requires a signed feed (`SURequireSignedFeed`), verifies each update before extraction (`SUVerifyUpdateBeforeExtraction`) and refuses package (`.pkg`) updates (`SUAllowsPackageUpdates` set to NO), because Dot Link ships only app ZIP updates. Sparkle's optional `sparkle:bundleIdentifier` feed binding (`SURequireFeedBundleIdentifier`) is not enabled: it only protects products that share one update signing key, and Dot Link's key signs only this feed. Sparkle logs a warning about it at startup; the warning does not affect updates.

### Manual update behavior

Startup resolves the running bundle's real filesystem path before configuring the
updater or recovering/resuming services. An external copy verifies itself and the
canonical `~/Applications/Dot Link.app`; if the latter is missing, a verified staged
copy is installed. Existing bundles are never replaced by this path. An older or
unverifiable canonical copy produces localized replacement guidance; an equal or
newer verified copy is opened after the original GUI exits. The detached handoff
pins the source PID/owner/start time/executable, waits at most 20 seconds, rechecks
the target and never signals the GUI or changes launchd. Background launches stay
background launches. A post-acknowledgment handoff failure writes a path-free,
five-minute, single-use receipt in the app's user cache and attempts to reopen the
verified source once with localized guidance, without another automatic handoff.
If that opening also fails, the next manual external launch consumes the receipt;
a canonical launch clears it and proceeds normally. Settings, journal and pause/quit intent are untouched by
location handling; the canonical app then follows ordinary startup recovery.
Missing managed bundles also produce a specific error in recovery and resume
instead of enabling jobs with absent executables. Ownership checks still recognize
those jobs so that restoration is possible. Run `node --test
tests/app-location.test.mjs tests/menu-install.test.mjs tests/app-lifecycle.test.mjs
tests/app-update.test.mjs` for the location and data-preservation boundaries.

Choosing **Update** explicitly permits interrupting the connection and conversation in progress. Before downloading a newly approved manual update, the UI cancels its old Sparkle session and hands off to a fresh host process. A detached helper verifies the installed bundle, captures the host PID, owner, start time and executable, and acknowledges readiness before the UI exits without stopping the relay. It waits for actual exit; after 10 seconds it sends TERM to the matching original host, then KILL after 15 seconds, and stops after 20 seconds if exit still cannot be established. It never signals by app name or restarts a launchd job. Before opening the installed app it verifies the bundle again. A short-lived, single-use token resumes only the approved build and download URL after startup recovery. A different target requires fresh approval; starts without an active approved handoff and expired markers do not resume an update. If the existing launchd job reopens a terminated host before the helper does, that fresh UI can consume the same approval only after the old PID has disappeared. The helper avoids reopening an already-running replacement. No launchd settings are changed. A configured relay that is temporarily offline, with no pending recovery journal, can still update; target completion continues to require verified recovery. A target already running after this handoff completes without another confirmation. Paused services remain paused. Handoff verification/arming failure leaves the current app available for retry; uncertain process state or relaunch failure does not trigger an unbounded retry.

After Sparkle verifies the download, the Mac app uses `update-prepare-manual` to journal the prior running/paused state, back up the app, and stop its owned services through the normal lifecycle. It does not wait for a device long-poll, transcription, or pending reply to become idle. Pairing, credentials, and persisted messages are retained; unsent speech may need to be repeated. A stopped relay remains stopped after relaunch, while a running relay is restored and health-checked.

The automatic path retains its idle checks; automatic updates remain disabled. Manual approval does not bypass app verification, service ownership checks, service termination, or recovery.

Update storage is serialized across setup helpers by an owner-only file and an OS advisory lock. Preparation verifies the installed app, prunes obsolete backups, creates a monotonically named backup with an ownership receipt, and verifies the copied app before writing the recovery journal. Recovery keeps its journal until the intended running/paused state is restored. A one-shot child performs startup cleanup after recovery returns, keeping signature checks and pruning off the GUI startup path. It never recovers an active journal and shares the same storage lock. Cleanup retains the newest verified rollback generation and removes superseded recognized generations. Startup without a journal retries cleanup only when the relay is healthy or intentionally stopped; the installed app is verified before deletion. Legacy timestamp directories are eligible only when they contain the recognized app (or are empty interrupted deletions). New ownership receipts allow incomplete copies to be reclaimed. Unknown contents, unsafe paths, and backup executables still in use are preserved. Eligible deletions are atomically renamed to reserved `<generation>.removing` directories before recursive removal, so interrupted removal remains retryable even after its app or receipt is partially deleted. The updater leaves Sparkle's own downloads/staging under Sparkle's ownership.

Cleanup failures do not fail an otherwise healthy update. A bounded diagnostic line reports deferred/incomplete cleanup without paths or private content; a later start or update retries it. Active recovery may temporarily require an extra generation. This retention is for app bundles, not conversation-state rollback or arbitrary development backups. Changes to persisted state still require a compatible migration/rollback plan.

Run `node --test tests/update-storage.test.mjs tests/app-update.test.mjs tests/update-exit-recovery.test.mjs` for repeated-update and cleanup failure coverage. These include 365 storage cycles, legacy accumulation, failed first copies, deletion retry, active recovery protection, unsafe paths, concurrent helpers, crashed lock owners and repeated prepare/finish cycles.

If preparation fails, **Retry update** reuses the verified installer while Dot Link stays open. A failed rollback exposes **Retry recovery** before another installation attempt. Quitting with a retained installer requires explicit confirmation that the download will be discarded. Sparkle's ready-to-install `dismiss` choice is not a safe cache operation: it can install on application exit before service preparation. See the [Sparkle user driver contract](https://sparkle-project.org/documentation/api-reference/Protocols/SPUUserDriver.html).

GUI preparation also arms a detached recovery process from the verified app backup before handing installation to Sparkle. It watches the original host process and the pinned Sparkle installer's `app.tripsurf.dotlink.mac-sparkle-updater` and `-sparkle-progress` launch jobs. Only after the host exits and both jobs disappear does it allow a short relaunch grace period, then reopen the verified installed app once if that same recovery journal remains and no app is running. Startup performs the existing recovery and preserves the previous running/paused state. Successful recovery or a changed journal ends the watcher. A live host, uncertain process state, or an installer still running never triggers fallback; observation expires after 15 minutes without changing the journal. Failure to arm the watcher rolls preparation back and retains the downloaded update for retry. This is an update-scoped process, not a persistent login service.

When the live host takes over rollback, it cancels the watcher before recovery checks. Even if that recovery fails, a subsequent explicit Quit is respected. The job names and failure ordering come from the pinned [Sparkle 2.11.0 installer launcher](https://github.com/sparkle-project/Sparkle/blob/2.11.0/InstallerLauncher/SUInstallerLauncher.m) and [installer](https://github.com/sparkle-project/Sparkle/blob/2.11.0/Autoupdate/AppInstaller.m). Revalidate this integration when upgrading Sparkle. The watcher does not replace an absent or unverifiable installed app with its backup, and it does not race a stuck installer; the journal remains available for explicit recovery.

For changes to this path, run `node --test tests/app-update.test.mjs tests/app-lifecycle.test.mjs tests/update-exit-recovery.test.mjs tests/update-host-restart.test.mjs` and `node scripts/test-mac-update-driver.mjs` (requires macOS AppKit access). These fixture checks do not establish physical update success. Before merge, test a configured Mac using a PR-commit build as the **starting updater** and a known signed target. An existing official release can be reused by giving the starting Beta a lower test-only build number; record this metadata override and leave the signed target/feed unchanged. Updating an old production app to the PR build still runs the old updater and does not validate this change.

Record the source commit, starting/target build identities, pairing/settings comparison, and outcomes for: connected idle, interrupted speech/transcription/reply, initially paused, preparation failure and retained-download retry, install failure and recovery, and quit while a verified installer is retained. Keep physical observations separate from injected failures and fixture results.

### Installing a PR Beta on the configured Mac

Use this for acceptance of a PR that changes the Mac app without testing the updater itself. For example, a runtime update. Installing on the configured Mac needs the maintainer's authorization.

1. Build the Beta from the clean PR head with Developer ID signing ([Developer ID signing and notarization](#developer-id-signing-and-notarization)). macOS keys Accessibility and notification access to the app and team identity, so an ad-hoc build drops them. Notarization is optional for a test build.
2. Copy the ZIP to a staging folder outside `~/Applications` on the configured Mac. Verify its SHA-256, run `codesign --verify --deep --strict` and check `DotLinkBeta`. Run the bundled `node -v` and `tunnel-client --version` from `Contents/Resources/payload/.runtime/bin`.
3. Keep an independent owner-only copy of the installed `~/Applications/Dot Link.app` and of `~/Library/Application Support/Dot Link/.runtime/bridge-state.json` (with its `.photos` folder). Compare the copies' manifests with the originals.
4. Prepare with a Node outside the bundle being replaced. Use the staged app's Node with the installed app's helper:
   `echo '{}' | <staged app>/Contents/Resources/payload/.runtime/bin/node "<installed app>/Contents/Resources/payload/scripts/mac-setup.mjs" update-prepare-manual`.
   Expect `{"prepared":true}`. The services stop, the managed backup is created, and `.runtime/app-update.json` holds the recovery journal.
5. Stop the host app. A Quit Apple Event sent over SSH may not reach it. Send TERM to the verified host PID (`Contents/MacOS/DotLink` of the installed app), as the update helper does. The `setup-ui` login item may relaunch an abnormally exited host, so move the old bundle aside and the staged bundle into place right after the host exits.
6. Start the new app with `launchctl kickstart gui/$(id -u)/local.even-g2-dot.setup-ui` if launchd has not already relaunched it. Startup recovery removes the journal and restores the prior running or paused state.
7. Verify:
   - `scripts/setup-status.mjs` reports bridge, device, tunnel and the subscription
   - `/readyz` on 127.0.0.1:3461 returns 200
   - the service processes run from the new bundle
   - `pause` and `resume` stop and restore all services
   Then have the maintainer check a G2 conversation and the notification and health links.
8. To roll back, repeat steps 4–6 with the retained copy of the previous app. Keep the copy until a formal release replaces the Beta.

## Required documentation check for every change and distribution

Every implementation PR must check whether its changes affect user-facing release
notes, `docs/privacy.md`, setup guidance, dependency/version descriptions, or
permissions. Update affected documents in the same change. Record the documents
checked and the result in the PR; if no update is needed, state the reason.

Repeat this check against the exact source and artifact before **every** Mac or
Even distribution, including validation builds and private uploads. Compare with
the previous distributed version on that channel, not just the last commit:

- Verify release notes cover the cumulative user-visible changes. Even changes
  belong in `docs/even-release-notes.md`; Mac release notes must match the archive
  and update feed. Keep issue numbers, commits, test results and internal status
  out of user-facing notes.
- Check the privacy baseline and actual behavior: microphone/wake input,
  location, notifications, storage/retention, diagnostics, external services,
  consent, stopping and deletion. A version bump alone is not a privacy audit.
- Verify dependency versions, setup/update instructions and permission text
  against the built artifact. Inspect the privacy document copied into the Mac
  bundle. On Even Hub, check and save permissions and English change notes on
  the actual selected build, then read them back.
- Record source/build identity, comparison version, reviewed documents and
  corrections (or why none were needed) in the existing PR/issue/release record.
  Resolve discrepancies before distribution. Do not create a release-tracking
  issue solely for this check.

This is a required implementation and distribution gate, not optional cleanup.
Mac release, Even upload, maintainer review submission and general publication
remain separate stages. The maintainer presses the Even review-submission button.

## Maintainer release

The maintainer needs authenticated `gh`, write access to this repository, and the existing Ed25519 signing key at `.runtime/update-signing/ed25519.key` with mode 600. This key is never included in a build, commit, or workflow. Contributors can build and test without the release key; only the maintainer signs official updates.

1. Complete the [required documentation check](#required-documentation-check-for-every-change-and-distribution), then update `CFBundleShortVersionString` and increase `CFBundleVersion` in `native/DotLinkSetup/Info.plist`.
2. Run tests, the native driver test, and the Mac build above with [Developer ID signing and notarization](#developer-id-signing-and-notarization). Inspect the app and changes. Push the matching source to `main`.
3. Write release notes to a local text file and run:

```sh
node scripts/release-mac-update.mjs '.runtime/mac-app/Dot Link.app' /path/to/release-notes.txt
```

4. Commit the generated `updates/mac/appcast.xml` on a release branch, open a pull request, and complete the required CI/review checks before merging it. Do not bypass main branch protection. Merging the signed feed enables client discovery of the release.
5. Fetch the public feed and ZIP without authentication, verify signatures, and check the update in the app. A failed network request must never be reported as “up to date.”

The release helper requires a Developer ID signature for the configured team, a stapled ticket and Gatekeeper acceptance as notarized. It packages the app, signs and verifies the ZIP, then checks the Unix permissions stored in that exact ZIP before creating a draft release. It uploads the archive and signs the feed only after the check passes. The release points to the current public `main` commit. Do not publish mismatched source and binaries. Keep release signing local and credentials out of GitHub Actions.

Keep private signing material restricted to its owner (`0600` for the key). Build and staple the distributable app with a file creation mask such as `022`. Everyone must be able to read regular files, including the stapled `Contents/CodeResources` ticket, list and enter directories, and run the signed executables. Checking the bundle before stapling misses the ticket. To repeat the check offline on a finished or downloaded update without extracting it or using a signing key, run:

```sh
node scripts/check-mac-archive.mjs /path/to/update.zip
```

If the check fails, inspect the reported entry and the build and stapling environment. Correct the source of the restriction and rebuild with a new build number. Never edit a signed ZIP or relax key permissions.

## Even companion

```sh
npm run package:beta
```

Work-branch validation builds show `Beta` beside the upcoming app version. The upcoming version is the next patch when the branch still has the `package.json` version of `main` where it branched (0.5.3 on main: 0.5.4 Beta), and the branch's own version when it was raised (0.5.4: 0.5.4 Beta). Release-notes headings are not used, because a raised version needs its heading before release. Without Git history, the version is shown as is. Only the displayed label changes. The numeric package version Even Hub receives is the `app.json` version. Use `npm run build` and `node scripts/package-beta.mjs` for those builds; the packager requires clean matching source and records its commit. Keep package ID and pairing identity stable, and increment the numeric version when a new upload requires it.

Complete the [required documentation check](#required-documentation-check-for-every-change-and-distribution) before distributing either build type. Package code merged into main with `npm run package:release` (which runs `build:release` and the shared asset/secret/SDK checks), without the Beta marker and without opt-in diagnostics. The version update must also be merged before packaging the main release. Private storage in Even Hub before review does not make a main release a Beta. Upload authorization does not authorize review submission or publication.

Independent defects discovered during the refactor may use a child fix branch and PR targeting the parent branch. Verify the fix before integrating it and preserve the parent acceptance criteria. Keep one overall outcome until automated checks, review and affected physical verification are complete. Main merge requires explicit maintainer instruction.

Reuse an uploaded build when it can answer the verification question; upload a new build when changed code requires it, within the authorized scope.

Even Hub publication is separate from Mac Releases. The internal package IDs remain stable for compatibility. Do not rename an installed data directory or recreate pairing when changing a display name.

## Repository rename compatibility

The repository is `YusukeIt0/dot-link` (formerly `dot-link-app`). The signed feed and future release enclosures intentionally use the `dot-link-app` download alias, which GitHub redirects to `dot-link`. Installed 0.2.21 clients restrict downloads to that original path. `downloadRepository` keeps publisher and client URL validation consistent; do not reuse the old name or remove this compatibility without a client migration. New builds use the canonical `dot-link` feed URL. Existing signed releases are unchanged.

## Operations and diagnostics

Use the Mac app's pause, resume, quit and update controls for normal operation; see the [user guide](setup.md#pause-quit-and-uninstall). Dot Link owns its launchd jobs and must not change unrelated jobs or network settings. Data, credentials, models, history and pairing live outside the app bundle.

Updates retain the data directory and paused state. Before installation, the app records a recovery journal and backs up the app and service configuration. Manual updates explicitly permit interruption; the currently disabled automatic path retains its idle checks. Backups are retained; automatic rollback of an app that cannot launch is not implemented.

Recovery verifies the installed app and completes any interrupted service-path
rebinding before starting the relay. Changed definitions are unloaded before
replacement so launchd cannot keep running the old definition. Rollback likewise
reloads changed originals. Startup and Retry recovery also restart pending active
jobs, including stale loaded jobs whose on-disk definitions already match. A
journal-free startup does not restart services, and an intentional pause stays
paused. Neither path resets credentials or history; a failed
health check retains the journal. Both unfinished-preparation and failed-recovery
errors offer the existing Retry recovery action. Signature verification failures
use the app-only replacement guidance instead of a generic command failure.

For source-based diagnostics, run `node scripts/setup.mjs status --voice-only` from the installation directory. Do not start another relay on the same ports. Runtime files may contain credentials: never attach the whole `.runtime` directory to an issue. For iPhone layout investigation, see [viewport diagnostics](viewport-diagnostics.md).


## Parent and child PR review

For a cohesive change split into substantial dependent steps, track the outcome in a parent issue and integration branch, with native sub-issues and child PRs targeting that branch. Define the ownership and dependency order first. Update each dependent child from the integrated parent before starting its work; small fixes do not need this hierarchy. Keep acceptance evidence in the issues/PRs, not a duplicate backlog.

Automated review executes helpers from trusted main. A child review pins its target branch and commit and supplies the exact main-to-base delta as read-only context before the PR diff. No reviewed base/head code is checked out or executed by the review job. Large base deltas stop preparation with a Needs a smaller scope result rather than silently omitting context. Moving the base or retargeting the PR invalidates the receipt. The child gate also verifies that the exact tested head contains the current parent commit (ahead or identical, with that parent as merge base). If the parent has advanced or a new target is not contained in the child, update the child and rerun CI/review. CI v2 must test the exact child head and freshly prove that it includes the current parent; its original dispatch base may differ. Legacy v1 CI must record the current parent ref/SHA. Branch push CI is pre-PR feedback and cannot certify integration. Neither version qualifies without its corresponding current-target proof.

The normal gate remains `node scripts/check-review-before-merge.mjs <PR>` for main; after a merge into main, `node scripts/check-main-after-merge.mjs <PR>` confirms the main CI result ([check after merging](ai-review.md#check-after-merging)). For child integration, explicitly name the intended parent:

```sh
node scripts/check-review-before-merge.mjs <PR> --base refactor/even-state-coordination
```

Both paths require completed intake/review/report jobs, current review inputs, clean mergeability and passing branch-required CI. The child CI lookup supports in-repository heads and PR runs whose API metadata identifies the PR; fork child PRs with missing run association remain NOT READY. A child target may have no branch-protection requirements; the child gate additionally requires the completed product CI workflow and its test job for the exact head, even in that case. Read the findings; READY is not merge authorization. Integrate children in dependency order, then verify the combined parent with automated checks, review and the affected physical flows. Give device testers the exact build, starting state, numbered actions, expected results and requested observations. Main merge, upload/distribution, review submission and publication retain separate authorization stages.

When automation or repository settings conflict with this workflow, record the mismatch and agree on a meaningful workflow change before proceeding. A skipped review is not a completed review. For existing parent branches that predate a workflow update, dispatch the review from main (`gh workflow run claude-review.yml --ref main -f item_number=<PR>`) so the updated workflow runs.

## Notification migration proof

Both Mac notification diagnostic producers write schema version 3 with a stable
`forwardingResult` for each synthetic probe. Only `relay_accepted` can authorize
retiring the owned legacy notification helper; the human-readable `forwarding`
field is informational. Trust, installed-process identity, proof/probe freshness,
OS registration, body match and selection at detection remain required.
Text-only diagnostics from older builds cannot authorize migration: rerun the
notification test in the current installed app. A migration probe uses its direct
receipt path even if notification sharing was already enabled, and is excluded
from the general delivery ledger to prevent duplicate forwarding. The Mac checks
the synthetic text locally. Its body-free local probe requires a matching ID and
a `local_probe` result from the authenticated relay. It never wakes Dot. A shared
test outside migration goes through the ordinary per-item checks.

## Mac notification reception

With conversation delivery, the Mac keeps the current sharing state separate
from the latest decision. A reserved chat handoff still needs a claim. Even a
claim does not prove the chat displayed a message. On startup the same saved
sharing choice starts a new interval. A previous decision cannot confirm the
next item. Test a clean first enable and a restart through the native controls
as well as the relay. The MCP discovery instructions describe the call order
for supported receivers. They cannot replace a host's stored task instructions.

Check the original speech procedure separately for regressions. It must still
read and answer real questions. Do not require it to read notifications or
insert a fake question to make it run.

For the notification test, start with a verified conversation, sharing on,
zero dedicated notification registration history and no pending speech.
Keep the same Dot, pairing, health data and other settings. Do not create,
restore or extend a notification registration. Never insert recipient evidence.

Send one synthetic item while the owner is silent. Verify that the signed
signal wakes that Dot, the decision-factor reader returns just that item
with its decision guidance and the same Dot records a decision. Do not read on
its behalf or add a test-specific branch. Record the signal, single-item read,
decision and actual delivery separately.

For Mac acceptance, repeat with routine and time-sensitive items across a
normal signed update and a restart without changing any tasks or settings.
Check that the useful announcement appears once and the quiet item stays
silent. A new notification must leave all ten question slots available.
Stop sharing and confirm that no pending item can be read or delivered and
ordinary conversation still works. Reject a different recipient.

Record a blocked signal separately from an accepted signal with no read.
Neither passes, even if the Mac shows the right warning. A hosted QA result
covers the tested route. It does not establish a normal signed app update.

### Review input bounds

Automated review accepts up to 500,000 bytes for a PR diff and separately for
the main-to-parent context of a child PR. These bounds allow complete shared
translation catalogs to be reviewed. Larger inputs stop without an assessment;
no files are silently omitted. Discussion, file-count, verification-context,
authorization and result-validation bounds remain separate.

### Acceptance effort and deterministic boundary tests

Use automated tests, simulation or a controlled test environment for races, narrow timing windows, delayed replies, expiry and fault timing. Do not ask the maintainer to race an incoming response or repeat timing-sensitive actions. Physical acceptance covers ordinary use and observations unavailable to automation, such as the actual glasses display and speech. Read machine-visible state directly and reuse applicable evidence when the tested runtime is unchanged. Record automated boundary coverage separately from physical observations; absence of a manual race reproduction alone is not a release blocker.

The maintainer defines UX and reports the experience. The implementer owns implementation choices, dependency order, test design and issue/PR integration. Complete child work in order, integrate it into the parent and close the child PR before advancing the overall outcome. Preserve separate main-merge and distribution authorization boundaries without asking the maintainer to manage internal task sequencing.

## Speech-presence check

The Mac transcription boundary checks every completed recording with the bundled
Silero VAD before selecting or contacting a provider. Manual, wake and manual
takeover recordings use the same check. No language detection, transcript
blacklist, interface locale or speaker profile influences this decision.

A per-recording Node worker loads the existing local WASM and Silero assets from
`dist/wake-assets` (or `public/wake-assets` in a source checkout). It keeps audio
in memory, has a 15-second deadline, and is terminated after completion or
cancellation. An unavailable detector fails the request without falling through
to a provider. A no-speech result returns an empty transcript, which the existing
Even flow treats as idle without sending text or draft photos.

The detector first scans a peak-normalized copy of the recording (target 0.9,
gain capped at 128×). If this finds no speech and the recording contains a
nonzero sample and at least three 32 ms frames, the worker resets the detector
and feeds it 64 ms of silence followed by up to the first 320 ms of the recording.
This second pass accepts the recording only if Silero detects speech and three
consecutive voiced frames show changes in both pitch and timbre. The selected
transcriber receives the entire original WAV at its original volume and timing.

Presence detection uses the same 0.5 probability threshold as wake detection but
a 64 ms minimum speech interval to accommodate short acknowledgements. Wake
endpointing retains its existing 300 ms minimum and 1.2-second silence interval.
These serve different purposes: preserving a brief completed answer versus
ending an automatically captured utterance. The old whole-recording RMS cutoff
is removed because silence surrounding a quiet phrase can lower its average.

Run `node --test tests/speech-presence.test.ts tests/display-lifecycle.test.mjs`
and the HTTP suite. The offline corpus covers 38 recordings from two synthetic
voices in each of nine languages, tested at original, 10% and 1% amplitude.
It includes two “No.” recordings in Italian and Spanish that the detector in
Mac 0.5.18 could miss when speech began immediately. Both original WAVs must
reach the selected transcriber unchanged. The corpus also checks both words
with a 250 ms initial pause. See [#527](https://github.com/YusukeIt0/dot-link/issues/527).
Noise fixtures contain no microphone recordings. These checks do not establish
accuracy across all voices, accents, background sounds or G2 microphone levels.
Speech detection also cannot distinguish the wearer from another speaker or
media. Keep that separate from speaker-role work.

### CI ownership and recovery

`Tests` is canonical for main pushes and PRs (including drafts and child PRs).
The separate pre-PR Branch validation workflow was retired in #370. In a measured
week, PRs opened a median of 18 seconds after the first push, every pre-PR test
run was repeated by the PR's `Tests` on the same head, and no failure was caught
only by branch validation. Pushes without a PR start no CI.

Review evidence and the pre-merge check share `scripts/ci-evidence.mjs`: select the
latest matching complete PR workflow and its latest attempt for the exact head,
verify current-base inclusion for v2 (exact dispatch base for v1), and require all
jobs to succeed. Never search backward for a passing run. Cancelled,
skipped, missing and stale evidence holds integration. Update a child after its parent
advances and rerun CI/review.

When Actions returns an explicitly empty PR list for a fork targeting `main`,
the check also reads GitHub's checks on the PR's latest commit. Both required
jobs must match the same workflow run, check suite and attempt by ID. The v2
receipt must match the PR and both current revisions. The check compares the
two Git trees and holds changes under `.github/`, `scripts/` or `config/` on
this path. A title alone cannot identify the run. Missing, conflicting or
incomplete evidence keeps the merge on hold. Same-repository PRs still need
the original Actions association.

Tests use separate cancellation groups by PR/ref. Manual
retries are isolated from ordinary runs so an old retry cannot cancel current
validation. GitHub does not guarantee dispatch order: inspect the latest head and
run after cancellation. A supersession failure requires updating the PR head from
the current base when it is not already included. A retry cannot change the tested
head; never use one to certify a different revision. Rerun current-context infrastructure failures only when needed.
Do not repeatedly restart healthy queued runs or describe runner-capacity recovery
as a permanent capacity fix. Preserve independent review queues and Pages deploy
serialization. Record run/attempt, head/base, execution and queue durations,
conclusions, selected evidence and any recovery in the existing PR.

See [technical ownership](development-assurance.md#technical-ownership-across-agent-sessions)
for the division between UX decisions and agent-owned implementation/verification.

Tests v2 checks out the exact PR head for both workflow lint and impact-selected
validation. Before testing and before merging, GitHub's comparison must prove the
current target base is an ancestor of that head (`ahead` or `identical`, with the
base as merge base). Therefore the tested tree is the tree that will be integrated.
If the target advances with new code, update the PR branch first; that new head
triggers fresh validation. Main already requires an up-to-date branch, and child
integration enforces the same rule. The runtime guard also verifies local HEAD.

Title/body edits and retargeting do not start product CI. Retargeting to a base
already included in the same tested head does not change the tested tree; the
shared selector may reuse that full v2 run only after checking current ancestry.
Retargeting to a base not included in the head holds integration until the branch
is updated and tested. Independent review still pins the current target base,
main, head, agreed scope and PR text; retargeting invalidates that review receipt.
This separates code validation from review-context changes without a metadata
workflow, result cache, polling loop or synthetic success check.

### Verification by change impact

`scripts/ci-plan.mjs` is the single impact policy used by local validation, branch
validation and required PR/main Tests. It compares immutable Git trees, checks
every changed path/mode, and explains the selected checks. Narrow validation
inherits unchanged product coverage only from a baseline already integrated into
`origin/main`. A child based on unmerged product work gets the full suite. A branch
comparison covers its entire difference from main, not just the last push.

| Change impact | Required validation |
| --- | --- |
| README, ordinary Markdown documentation and single-level Markdown notes beside README/film assets | Changed local links/conflict markers, recommended installer command, dependency documentation consistency |
| Website source and website-only README/film assets | Complete localized static build/link checks and analytics consent/privacy tests |
| Only the two Mac version values | Parse plist, require increasing build/nondecreasing version, preserve every other byte including identity, minimum OS and permissions |
| Only the shared Even/package version | Parse `app.json`, `package.json` and `package-lock.json` at both revisions; require one increasing version, identical in the app manifest, package and both lockfile roots; preserve every other field including dependencies, scripts, identity, permissions and minimum SDK |
| Signed Mac update feed | XML schema, app version/OS, public release status/notes, archive length/hash and both Ed25519 signatures using only the public key |
| Product, native, permissions, dependencies, tests, automation, protected assurance docs or unknown/unsafe changes | Existing full macOS suite; a changed feed also receives direct release validation when a safe comparison identifies it |

Combinations of recognized non-runtime changes run the union of their checks.
Deleted/renamed files, symlinks, executable files, invalid/missing comparisons and
unmerged baselines retain full scope. A selected check failing does **not** fall
back to a broader suite and call that success. The direct plist/feed checks are
new CI coverage, not assertions that the old product suite verified release files.
Feed network failure fails validation; it is not evidence of an invalid signature.
The release-metadata lookup on `api.github.com` uses the workflow's read-only
`GH_TOKEN` when it is set and refuses redirects (#641). CI sets it only in the
bounded validation step, which runs the feed check for a feed-only release PR.
The full product validation step runs every test and dependency, so it gets no
token: a PR that changes the feed together with runtime or protected files, and
local runs, look up release metadata anonymously and share GitHub's
unauthenticated rate limit. The
public archive download is always anonymous, so it proves what an installed app
can fetch. A failure message says whether the request was authenticated and shows
the remaining rate limit when GitHub reports it. A rate limit or transient network
failure can hold a valid release PR; inspect the failure and retry the same-head
run after service recovery. Do not waive signature or artifact failures. The
archive request is size/time bounded and receives no credential. When comparison is unavailable or the baseline is unmerged, the
planner cannot safely identify changed files and runs only the full product suite;
that fallback does not claim the additional direct feed check was performed.

The `workflow-lint` job emits the runner and compared revisions. The single
required `test` job recomputes the plan from Git and explicitly passes or fails;
it runs on Ubuntu for bounded non-runtime checks and macOS for full product work.
No required jobs are skipped or renamed. Baseline inclusion and exact-head/retry
selection in review and the pre-merge check remain unchanged. A retarget can reuse
the same validated head only under their existing ancestry rules: narrowed runs
already established that its unchanged product code came from integrated main.
Changes to the planner/workflows themselves use full scope and remain protected
paths. Review still decides whether prose, rendered UI or device
observations need additional evidence; a classifier is not a semantic review.

CI may reuse **full product execution** for an identical repository tree, including
a revert or child-to-parent integration. `scripts/ci-reuse.mjs` requires a successful
Tests run started within the last 24 hours, from the trusted maintainer in this
repository, with an ancestor source commit and the same complete Git tree. That
includes the workflows, pinned actions/Node, dependencies and every test input in
Git. The source attempt must contain both successful required jobs and an actually
executed `Run full product validation` step on `macos-15`. Narrowed, skipped or reused
runs cannot supply coverage; reuse chains are prohibited. No run artifacts or logs
are downloaded or executed. Branch CI may consume this evidence but cannot supply
it or replace the current PR's required CI.

A root README follow-up can also use a previous full run on the same trusted PR.
Both GitHub run receipts must identify the same target commit on `main`, the
same head branch and the same workflow. CI checks the live PR and target ref.
Git must show that the previous head contains that base, the new head descends
from it, and the entire difference is a content edit to the regular root
`README.md`. The workflow file must match the integrated base. The new job checks
the current README for broken local links and conflict markers and runs the
installer-command assertion. Its summary names these checks and the earlier
macOS execution. A new base, another changed path or missing proof requires
full validation.

Preflight searches at most 100 recent Tests runs and verifies at most five matching
candidates. It also checks that the source has no newer run/attempt, and the consuming
job verifies the source again. Missing evidence or API failure during planning keeps
full macOS execution. Lost/changed evidence after allocation fails the current job;
choose GitHub **Re-run all jobs** to force full macOS validation. **Re-run failed
jobs** inherits the earlier Ubuntu reuse plan and cannot recover it. Manual reruns and local
commands do not reuse execution. The 24-hour bound limits, but cannot eliminate,
hosted-runner/environment drift; rerun fully when an external assumption changes.

Reused product work runs on Ubuntu while any other selected checks still execute.
Required job names, current-head/target-base checks and review/merge gates are
unchanged. Workflow summaries identify the source run/attempt, commit/tree and
avoided product-step seconds separately from queue time. Initial rollout has no
eligible historical step receipt, so its first identical-tree source runs fully.

For a clean checkout at the target commit, run:

```sh
node scripts/ci-plan.mjs <base-sha> <head-sha>
node scripts/run-ci-plan.mjs <base-sha> <head-sha>
```

Without a usable comparison, the runner chooses full product validation. It
refuses a different checked-out head or tracked working changes. Summaries record
base/head, selection/reason and execution seconds. Compare avoided installs,
builds and native tests as well as elapsed time; runner queues and model review
are separate costs. Native coverage stays on macOS, and website publishing and
normal configured-Mac release acceptance remain separate authorized stages.

The fixed `CI v2` title records dispatch provenance. Mutable associated PR base
metadata is never used as proof of the tested tree. Historical `CI v1` runs retain
the stricter exact-dispatch-base rule; they are not upgraded to v2 evidence.
The run title is also a machine-readable receipt, not cosmetic display text.
`tests/ci-evidence.test.mjs` checks the actual workflow expression, field ordering
and rendered main/parent examples against the selector. Change the workflow and
receipt contract together; a format mismatch fails tests before integration.
A newer unknown, failed, skipped, cancelled or incomplete source holds integration
instead of reviving an older success. Use a full workflow rerun for a transient
infrastructure failure; all required jobs must exist in the selected attempt.

Action runtimes are separate from the Node version used by project commands.
Keep project Node pinned unless a separate compatibility change is justified.
Action upgrades use reviewed immutable SHAs and preserve credential handling and
permissions. Disable implicit package-manager caching; test workflows explicitly
retain `cache: npm`, while Pages has no package-manager cache. Check composite
Actions' nested runtimes as well as direct uses, and inspect fresh logs for removed
runtime warnings rather than treating a green result alone as proof.
