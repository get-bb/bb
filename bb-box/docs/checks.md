# Checking a change

Work in `bb-box/` with Node 24 and pnpm 11. Install and build once (`pnpm install
--frozen-lockfile && pnpm build`). Rebuild when the shell, either app's bundled page, a catalog,
wasm or daemon changes. These loops use that build; the remote gate **always builds from clean**.
Export `BB_BOX_TEST_PORT` to the start of your assigned 100-port range first. Never reuse
another engineer's block. In the page loop the frame lanes use +60/+66/+72/+78 and the Inbox +90.

| Working on                           | Engineer's loop                                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Platform                             | `pnpm loop platform` (or `pnpm loop platform test/shell-guard.test.ts` for that boundary) |
| Machines                             | `pnpm loop machines`                                                                      |
| Do Code platform app                 | `pnpm loop app`                                                                           |
| Do Code server and plugins           | `pnpm loop server` (includes types, and gives tests private homes)                        |
| Page across the shell/frame boundary | `pnpm loop page` (or `pnpm loop page blocking-files` for uploads)                         |

`pnpm check:do-code-web` also checks the web, client and shared types and unit/component tests.
`pnpm check:all` runs the four suites from one build. These use Chromium unless explicitly told
otherwise. No permissions, privacy, pairing, masking or sandbox assertion is optional in the
blocking Chromium suite for its area.

## In CI

`.github/workflows/bb-box.yml` runs on a pull request, and on a push to `main`, only when
something under `bb-box/` changed. A change to this folder alone runs none of the rest of the
repository's CI (`scripts/plan-ci.mjs`), and a change elsewhere runs none of this.

Eight jobs run side by side on Linux, each from a clean install: format, lint and types; the
platform's and app-kit's tests; Machines' tests; the Do Code app's tests; Do Code's backend
(`do-code/check.ts`); the web app's unit and component tests; the page in the frame; and the
package check. The whole workflow takes about two minutes. Keep it there: split a job that
grows past two minutes rather than letting it lengthen.

A push to `main` that passes all eight then publishes the package it built, on the moving
pre-release `bb-box-main`: `bb-box.tgz`, and `bb-box.json`, which names the commit, the tree of
`bb-box/`, the version and the package's SHA-256. A server that follows `main` reads the small
file every so often and takes the package when the commit is new to it and the checksum
matches; between the two uploads the checksum does not match, and it looks again later. A run
that finishes after a newer one has published leaves the newer package in place. Nothing in
the repository names a server: whoever runs one pulls.

    https://github.com/get-bb/bb/releases/download/bb-box-main/bb-box.json
    npm install https://github.com/get-bb/bb/releases/download/bb-box-main/bb-box.tgz

What CI leaves out, for time: Firefox and WebKit, and what `BB_BOX_EXTENDED=1` adds (the
after-merge run below covers both). Two tests skip themselves there: the one that needs
`ffmpeg`, and the one that starts the package with an older Node from `~/.nvm`.

## When changing words a person reads

Before handing over your hash, search for the **old** words in the frame and package tests.
From `bb-box/`:

```sh
git grep -n -F -- 'old words' do-code/apps/web/test/frame/join-suite.ts package/test
```

Do this for headings, menu items, navigation labels, empty states and errors. Update a
matching text expectation if only the wording changed; if the behaviour changed, flag it to
the lead instead of dropping the assertion. Rebuild the changed page and run `pnpm loop page`
for a match in the frame suite. If it is in the exhaustive Settings walk, use
`BB_BOX_EXTENDED=1 pnpm loop page` to include that walk in Chromium. List package matches
for the lead's packaged check. A string edit does not need a suite restructure.

## Remote gates

Install `tools/gate.sh` alongside (not over) the original `check-on-omarchy.sh` on bee. Use
`gate.sh <worktree> <rev> <tag> [check package docode web]`. Explicit suites override mapping.
Default selection reads `tools/gate-map.sh` at the **candidate hash** and diffs both sides of
renames and deletions against the local `origin/bb-box` ref. The lead updates that ref before
gating. A missing base, non-ancestor, empty diff, or unknown path runs all four suites.

| Changed path                                                                 | Suites              |
| ---------------------------------------------------------------------------- | ------------------- |
| `apps/machines/`, `apps/hello/`, `package/`                                  | check, package      |
| `apps/do-code/`, `do-code/apps/web/`, `do-code/check-web.ts`                 | check, package, web |
| `do-code/check.ts`, `do-code/plugins/test/`, `do-code/packages/server/test/` | check, docode       |
| Shared code, platform, dependencies, config, runner, anything unclassified   | all four            |

Use the union for mixed changes. The tradeoff for Machines-only changes is that a change in a
Machines UI assumed by the Do Code frame might not be seen before merge; the packaged two-user
journey and the app tests still block. Explicitly request `web` for cross-app UI changes. Treat
code used outside its classified directory as shared when editing this map.

After merge run `BBX_POST_MERGE=1 gate.sh <worktree> <merged-hash> <tag>`. This bypasses the
map and runs all four suites, all three engines, the full-length upload/request deadlines,
long command, timing probes, settings-page sweep and draft/settings cross-tab journey. Run it
as **non-blocking**: a failing assertion opens work, not a hold on the next merge. Locally:
`BB_BOX_EXTENDED=1 BB_BOX_ENGINES=chromium,firefox,webkit pnpm check:all`.

For a reliability measurement `BBX_GATE_PAIR=1 gate.sh ...` runs two full clean gates on that
hash with separate source trees, ports, temp files and logs, inside _one_ nice-10, weight-25,
800%-quota scope. Both must succeed. A peer's logs are suffixed `-peer-<step>.log`, its status
`-peer-status.log`. The normal gate still queues fairly with users of the old runner. Queue time
is an explicit field, not an improvement in suite execution time.

On omarchy, each clean copy reserves 300 ports: platform +0, package +60, web fixtures +96..133, Machines +160 and Do Code app +230. The latter two no longer queue for the platform suite's eight random blocks. Remote test workers are bounded (platform 4, Machines 2, app 3); local per-area loops still use only their assigned 100 ports.

**Paired gates are not cleared for merges.** The first paired round on `6d51297811` failed in
`platform/test/publish.test.ts`: three body-deadline tests got their expected timeout response,
but measured 3302, 3326, and 3314 ms against a strict 3300 ms upper bound. The other copy
passed. Keep blocking gates one at a time; don't retry a red round or raise its timeout to
make the pair pass.
