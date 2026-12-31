# Releasing bb-app

This runbook is for agents preparing and publishing the `bb-app` npm package.
Official plugins bundle into the app during packaging and ship with this same
release; see
[official-plugin-release-process.md](official-plugin-release-process.md).
It assumes the manual GitHub Actions publish workflow and npm Trusted
Publishing are configured. Until then, local `npm publish` is an emergency
fallback only.

A full release has **two** outputs that ship from the same release commit: the
`bb-app` npm package and the desktop app. One `publish-bb-app.yml` run publishes
both. It builds the desktop app at the same version while the npm job runs, and
its `stable-desktop` job publishes that build once npm accepts the package (see
"Publish The Desktop App"), so a desktop release never ships without its npm
publish.

The automated nightly channel is the exception to the manual stable flow. The
scheduled path in `publish-bb-app.yml` derives a unique next-patch prerelease,
publishes it under npm's `nightly` dist-tag, then builds the separately
installable `bb Nightly` app for macOS, Linux, and Windows and publishes all
three at `desktop-nightly` through the same `build-desktop.yml` and
`publish-desktop.yml`. It does not commit the generated version or move either
stable `latest` pointer. The `plan` job settles the version once and every other
job uses it, so npm and the platforms agree even when only one job is re-run. If the
`npm-release` GitHub environment requires approval, scheduled runs will wait
for that approval; remove the reviewer gate only if fully unattended nightly
publishing is intended.

The same channel can be exercised manually:

```bash
gh workflow run publish-bb-app.yml \
  --ref main \
  -f npm_tag=nightly \
  -f allow_prerelease_latest=false \
  -f dry_run=true
```

Set `dry_run=false` to publish both npm and the signed desktop nightly.

A stable release refreshes the nightly channel too. A nightly version is the
next patch above the version on `main`, so a new `latest` release moves ahead of
the newest nightly. To prevent a nightly channel that is older than `latest`, a
non-dry `npm_tag=latest` run also publishes the release commit as
`<next patch>-nightly.<run id>.<attempt>`. The `pack-nightly` job builds and
smokes that package while the stable one is on its way, the `publish-nightly` job
uploads it under the `nightly` dist-tag, and the `nightly-desktop` job then moves the
`desktop-nightly` release. The nightly npm publish runs after npm accepts the
stable version, so a nightly failure cannot affect the stable release. It does
not wait for npm to serve the stable version, so both versions can be in npm's
scan at once.

npm scans every new version for malware before serving it, which has taken 9 to
25 minutes for `bb-app`. The `verify-publish` and `verify-publish-nightly` jobs
wait up to about 40 minutes for that. No other job waits for them, because the
desktop and mobile apps build from source and never read npm.

The Android APK also builds from the start of the run
(`nightly-mobile-android-build`), and `publish-android.yml` publishes it after the
nightly npm publish. The iOS build starts only after that publish, because its
EAS build submits itself to TestFlight.

The publish job does not run the test suites. CI runs them on every push to
`main`, so the job builds and smokes the package, then waits for the CI run of
the same commit to pass. If CI fails, nothing is published. A commit that a
workflow pushed, such as an "Add @user to allow list" commit, has no CI run; the
job then runs the typechecks and tests itself, which takes about 20 minutes.

## Release Policy

- Publish only from `main`.
- Publish only a version that exists in `packages/bb-app/package.json`.
- Keep `packages/bb-app/package.json` and `apps/desktop/package.json` versions
  locked together. The desktop app displays the same release version and CI
  rejects mismatches.
- Do not ask for an npm OTP during the normal release path.
- Do not run `npm publish` locally unless the user explicitly asks for the
  emergency fallback.
- Do not move the `latest` npm dist-tag unless the release request or current
  release policy explicitly says to.
- Always report the exact Git commit, npm version, dist-tags, validation, and
  workflow run status.

## Inputs

Before changing files, resolve these inputs from the user request:

| Input                   | Default  | Notes                                                             |
| ----------------------- | -------- | ----------------------------------------------------------------- |
| Package                 | `bb-app` | This runbook does not publish other packages.                     |
| Version bump            | `minor`  | Example: `0.46.0` to `0.47.0`. Use `patch` only when asked.       |
| npm dist-tag            | `latest` | This is the tag plain `npx bb-app` uses.                          |
| Allow prerelease latest | `false`  | Set to `true` only for an explicit prerelease-on-latest decision. |
| Publish dry run         | `false`  | Use `true` only when testing the workflow itself.                 |
| Source branch           | `main`   | Release commit must land on `main` before publishing.             |

If any input is unclear, ask before bumping the version.

## Prepare The Release Commit

1. Refresh the release worktree onto the canonical `main` branch.

   ```bash
   git fetch origin main
   git rebase origin/main
   ```

2. Check the current npm state.

   ```bash
   npm view bb-app version dist-tags versions --json
   ```

3. Bump the lockstep release versions.

   Prefer a minor release for the normal stable loop:

   ```bash
   node scripts/bump-version.mjs --minor
   ```

   Use `--patch` only when the user asks for a patch release.

   When promoting from a prerelease to the first stable version, set the exact
   version instead:

   ```bash
   node scripts/bump-version.mjs 0.0.1
   ```

   This updates `packages/bb-app/package.json` and
   `apps/desktop/package.json`. Do not run `npm version` directly in
   `packages/bb-app`; CI enforces these versions in lockstep.

4. Update the release notes. Add the new version's section to the repo-root
   `CHANGELOG.md`, and add its entry (ship date and headline) to
   `RELEASE_META` in the repo-root `changelog-metadata.ts`. The marketing site's
   `/changelog` page and the optional in-app Updates preview consume these
   shared files, so both changes must land before the release is published —
   redeploy `@bb/web` after the release commit lands so the site shows the new
   version. Once a month, these notes also feed the "What's new in bb" email;
   the `monthly-release-email` skill in `.bb/skills/` builds it from
   `scripts/monthly-email/`.

5. Make any release documentation updates requested by the user.

6. Run validation.

   ```bash
   node .github/workflows/check-version-lockstep.mjs
   pnpm exec turbo run typecheck test --filter=@bb/app --filter=@bb/config --filter=@bb/server --filter=bb-app
   pnpm exec turbo run smoke:tarball --filter=bb-app --force
   git diff --check
   ```

7. Commit the release change.

   ```bash
   git add README.md docs packages/bb-app/package.json packages/bb-app/README.md apps/desktop/package.json
   git commit -m "Prepare bb-app <version>"
   ```

   Adjust the `git add` paths to exactly the files changed.

## Land On Main

The publish workflow must run from `main`, so the release commit must be on
`main` before publishing.

Preferred paths:

- If the agent has permission to update local `main`, fast-forward or merge the
  release commit into local `main`, then push if the user has authorized pushes.
- If the agent cannot update/push `main`, stop and report the release commit SHA
  and validation. Ask the user to merge it before publishing.

Do not publish from a feature branch just because validation passed.

## Trigger The Publish Workflow

After the release commit is on pushed `main`, trigger the workflow:

```bash
gh workflow run publish-bb-app.yml \
  --ref main \
  -f npm_tag=latest \
  -f allow_prerelease_latest=false \
  -f dry_run=false
```

This run publishes the npm release and the stable desktop app, then republishes
the nightly channel from the same commit, so it also builds the `bb Nightly`
desktop app. You can trigger it right after the push: it waits for CI by itself.
Expect the stable desktop in roughly the first 10 minutes and the whole run to
take about 25 minutes, or longer when npm's scan is slow.

Use prerelease dist-tags such as `alpha` only when the user explicitly asks for
a separate prerelease channel. npm Trusted Publishing authenticates
`npm publish`, not post-publish tag edits, so the OIDC-only workflow can set one
tag per release.

If the `npm-release` GitHub environment requires approval, tell the user the
workflow is waiting for approval. The agent may monitor the run, but the human
approval is the release control point.

## Verify The Release

After the workflow succeeds, verify the chosen dist-tag and the registry tag
map:

```bash
npm_tag=latest
npm view "bb-app@$npm_tag" version
npm view bb-app version dist-tags versions --json
npx --yes "bb-app@$npm_tag" --help
```

Report:

- version published
- Git commit published
- npm `latest` and any non-latest dist-tags
- workflow run URL
- validation commands and result
- any follow-up risks

## Publish The Desktop App

The publish run also ships the desktop app; there is no separate trigger. Its
`stable-desktop-build` job starts with the run and calls `build-desktop.yml`,
which builds the signed and notarized macOS app, the Linux x64 AppImage, and the
Windows x64 installer in parallel jobs. Once those are done and npm has accepted
the `bb-app` upload, the `stable-desktop` job calls `publish-desktop.yml`. It
creates the immutable `desktop-v<version>` GitHub release and moves the
`desktop-latest` release with every auto-update feed: `desktop-version.json` for
macOS, `desktop-version-linux.json` for Linux, and
`desktop-version-windows.json` for Windows. The nightly channel calls the same
two workflows with `release_channel: nightly` and moves `desktop-nightly`
instead.

A failure in any platform job stops the publish job, so no release can ship
one platform's binaries against another platform's stale feed. If a platform
fails, re-run the failed jobs of the same publish run.

To build desktop artifacts without publishing anything, for example to QA a
change, dispatch the workflow directly:

```bash
gh workflow run build-desktop.yml --ref <branch>
```

- Only a non-prerelease version is published to `desktop-latest`. A prerelease
  (`X.Y.Z-...`) on `latest` builds the desktop app but publishes nothing.
- macOS signing/notarization secrets must be configured, or the workflow
  withholds the unsigned `.dmg`/`.zip` and publishes every version feed plus the
  Linux AppImage and the Windows installer. Linux has no notarization
  equivalent, so it never waits on the Apple secrets.
- The Windows installer is signed when the `WINDOWS_CERTIFICATE_PFX` and
  `WINDOWS_CERTIFICATE_PASSWORD` secrets are both set. Without them it publishes
  unsigned and Windows SmartScreen warns before running it. Setting only one of
  the two fails the Windows job.
- The `desktop-v<version>` release is immutable: if it already exists the
  workflow fails. Bump to a new version rather than re-running the same one.
- The immutable `desktop-v<version>` release owns GitHub's repository-wide
  **Latest** designation. The moving `desktop-latest` release remains opted out;
  it exists only to provide stable download and auto-update URLs.

If the `npm-release`-style environment or branch protection gates the run, tell
the user and let the human approval be the release control point.

## Verify The Desktop Release

After the desktop publish succeeds, confirm the published version and feed:

```bash
gh release view desktop-latest --json tagName,assets \
  -q '{tag:.tagName,assets:[.assets[].name]}'
gh release list --limit 10 --json tagName,isLatest \
  -q '.[] | select(.isLatest) | .tagName'
curl -fsSL https://github.com/get-bb/bb/releases/download/desktop-latest/desktop-version.json
curl -fsSL https://github.com/get-bb/bb/releases/download/desktop-latest/desktop-version-linux.json
curl -fsSL https://github.com/get-bb/bb/releases/download/desktop-latest/desktop-version-windows.json
```

Confirm each feed reports the released version and that the
`desktop-v<version>` release exists with the expected `.dmg`/`.zip`,
`.AppImage`, and `.exe` assets and is the release reported as GitHub's
**Latest**.

Add to the report from "Verify The Release":

- desktop version published and whether signed binaries were uploaded
- the `stable-desktop` job URL in the publish run

## Publishing The Plugin SDK

`@get-bb/plugin-sdk` rides the same release train as `bb-app`. The
`publish-plugin-sdk` job in `publish-bb-app.yml` runs on the same nightly cron
and `workflow_dispatch` triggers, but depends on nothing and is depended on by
nothing: a failure there cannot hold back the npm or desktop release.

The SDK version is **settled in the repo before any build**, never computed at
publish time. It lives in `packages/domain/src/plugin-sdk-version.ts`
(`PLUGIN_SDK_VERSION`) and is mirrored in `packages/plugin-sdk/package.json`.
Both must be bumped together, so move them with the script rather than by hand:

```bash
node scripts/bump-plugin-sdk.mjs --patch   # or --minor, --major, or an explicit version
```

The script writes both files atomically and refuses to run when they already
disagree. The job is publish-if-missing: it reads the local
version, asks npm whether that exact version exists, and either logs
"already published, skipping" or publishes. Every run is therefore idempotent —
most runs publish nothing.

The same job publishes `@get-bb/plugin`, the package that plugins are written
with. Its version is `PLUGIN_API_VERSION` in the same file:

```bash
node scripts/bump-plugin-sdk.mjs --api --minor
node packages/plugin/scripts/contracts.mjs --archive   # needs a build first
```

While the version is a prerelease, `--patch`, `--minor` and `--major` all go to the
next prerelease. To release `1.0.0`, write that version out.

The second command keeps a copy of the released types. A test compares every
copy of the same major version with the current types, and fails when a plugin
written for an older release would no longer compile: a removed service member,
event or export, a new required argument, or a narrower result. Keep the old
call next to the new one instead. Parts in `@get-bb/plugin/bb-only` are not
compared: only plugins that ship with bb may use them.

It also publishes `@get-bb/plugins`, the services of bb's own plugins. Each file
in `packages/plugins/src` lists what one plugin offers to others. When one of
them changes, raise the version in `packages/plugins/package.json`, and keep a
copy of the types with `contracts.mjs --plugins --archive`. The same test runs
for them.

Because a published version is never republished, an already-released version's
published content must never change underneath it. `check-npm-version-guard.mjs`
enforces that on every PR from the `checks` job in `ci.yml`:

| Registry state                              | Result                                                               |
| ------------------------------------------- | -------------------------------------------------------------------- |
| Package or version absent (404)             | Pass — the publish job will ship this version.                       |
| Version published, packed package identical | Pass.                                                                |
| Version published, packed package differs   | Fail — run `node scripts/bump-plugin-sdk.mjs --patch`.               |
| Registry unreachable, or local pack failed  | Exit 2; CI logs a warning and continues (infrastructure, not a bug). |

The guard packs the SDK exactly as publish would and compares every packed
file and the consumer-facing manifest fields with the published tarball, so a
runtime-only change also needs a version bump. Run it locally the same way CI
does:

```bash
node packages/plugin-sdk/scripts/check-npm-version-guard.mjs
node packages/plugin-sdk/scripts/check-npm-version-guard.mjs --api
node packages/plugin-sdk/scripts/check-npm-version-guard.mjs --contracts
```

### Trusted publishing configuration

The `npm-release` GitHub environment is restricted to `main`; that branch
policy, not the workflow's "Require main branch" step, is what stops other
branches from obtaining the publishing OIDC identity. Each package's npm
trusted publisher points at this repository,
`.github/workflows/publish-bb-app.yml`, and the `npm-release` environment.

## Failure Handling

- If "Wait for CI on this commit" fails, nothing was published. Re-run the failed
  jobs of the CI run it links until CI passes, then re-run the failed jobs of the
  publish run. If the commit is broken, land a fix and start a new publish run.
- If the version already exists on npm, stop. Bump to the next version in a new
  commit and rerun validation.
- If validation fails, stop. Fix the issue before triggering the workflow.
- If Trusted Publishing fails, check the npm trusted publisher config: owner,
  repo, workflow filename, and environment must exactly match the workflow.
- If the workflow succeeds but tags are stale, wait and re-query before changing
  anything manually.
- If local emergency publish is unavoidable, use `npm publish --tag <tag>` from
  `packages/bb-app` only after explicit user approval and record the OTP-based
  path as a deviation.
- If a legacy prerelease tag should stop resolving to an old build, remove it
  with `npm dist-tag rm bb-app <tag>` using explicit user approval and normal
  npm authentication.
- If the desktop publish fails because `desktop-v<version>` already exists, do
  not delete the immutable release. Bump to the next version and run the
  publish workflow again.
- If the desktop publish withholds the macOS binaries (feeds, the Linux
  AppImage, and the Windows installer still publish), the macOS signing secrets
  are missing or incomplete.
  Fix the secrets and re-run; do not hand-upload unsigned macOS binaries to
  `desktop-latest`.
