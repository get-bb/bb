# Browser Automation for BB

Thread-owned browser scripts, desktop tabs, approved Chrome and local headless Chrome
on enrolled hosts. Reaches the desktop app through the `DesktopBrowsers` service.

Browser Automation is optional and disabled by default. Enable it in plugin
settings when you want to use it.

The plugin was scaffolded with `bb plugin new browser-automation`. It has server, host,
app, CLI, RPC, and a bundled skill. Agents use the CLI through the skill. Screenshot
commands return temporary JPEG file paths and the browser host ID. Local headless
sessions show a live preview inline in the chat that expands into a lightbox; see
[Live preview](#live-preview). Screenshot cards and a screenshot sidebar viewer are not included. Cloud provisioning and arbitrary CDP endpoints are excluded.

## Runtime installation and provenance

The DevBrowser runtime is installed automatically on the **selected browser
host** the first time a session is opened there. Nothing is installed on the
server or on the invoking agent's machine, and the user's global npm
installation is never touched. `runtime-pin.ts` pins one exact npm release:

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| package      | `dev-browser@1.0.0` from `registry.npmjs.org`                       |
| repository   | [SawyerHood/dev-browser](https://github.com/SawyerHood/dev-browser) |
| tag / commit | `v1.0.0` at `520ba5cb4fa2856a501376cd8a62fe54a6576549`              |
| linux-x64    | `564b0c85eb653d8a04fc3c2dabe1f3bbfb56c976843c5cd14102855e4ef4381f`  |
| linux-arm64  | `3b925d89fc8e4627374045c695b0bfd06a6466196e360e7770d8b55020c6aacf`  |
| darwin-x64   | `bbc851cdb31536f2245eb97a027e198b453541d50f172024d56d4d07a23832fc`  |
| darwin-arm64 | `24ba8a8841add1f15576b28c57b6ea78addc7f8828f2379db3460f7993d30d63`  |

The digests are the SHA-256 values published in that release's `SHA256SUMS`.
The pin never follows the `next` or `latest` dist-tags and never falls back to
another version. Windows has no upstream artifact and is refused.

On the browser host the installer (`installer.ts`, run inside the plugin host
worker) performs these steps under
`<plugin host dataDir>/runtime/npm/`, a directory owned by the plugin:

1. Locate `npm` on the host worker's `PATH`; a missing npm is a clear error
   naming the host requirement. npm 9.5 or newer is required for attestation
   checks.
2. `npm install --ignore-scripts` of the exact version from the pinned
   registry (passed explicitly, so a host `.npmrc` mirror cannot substitute
   it) into a private staging directory with a plugin-owned npm cache. The
   package's own postinstall is never run, and the resolved tarball URL must
   come from the pinned registry.
3. `npm audit signatures --json` must exit zero with no invalid or missing
   signatures. The SLSA provenance attestation is then fetched from the
   registry: its subject digest must equal the installed tarball integrity and
   its workflow must name the pinned repository at tag `v<version>`.
4. Download `dev-browser-<platform>` and `SHA256SUMS` from the GitHub release
   for that tag into the package's `bin/dev-browser-bin`, the location the
   package's own shim expects. The stream digest must equal the pinned
   digest, and `SHA256SUMS` must agree, before the file is used.
5. Run `dev-browser-bin --version` and require the pinned version, write
   `verified.json`, and atomically rename the staging directory to
   `runtime/npm/dev-browser@<version>/`.

Warm starts read `verified.json`, re-hash the binary, and use it without npm or
network access; a tampered or missing binary triggers a fresh install. A lock
file, created atomically with the installer's PID, serializes concurrent
installs across worker processes; in-process callers share one job. Locks
whose owner process is gone are reclaimed only after re-checking their
identity, and staging directories are scoped per package version. An interrupted or failed install removes its staging directory
and leaves no partial runtime; the next open retries. When no session is
waiting on an install for 15 seconds, the install is cancelled.

Because a first install can exceed the 30-second host RPC deadline, the server
polls the host's `prepare` RPC, which long-polls the shared install job and
reports progress, before calling `open`.

### No fallback

A platform without a recorded digest fails with an explicit error; the plugin
never falls back to another version, a `PATH` binary, or the older pre-release
integration build. The `smoke` task takes an explicitly provided binary and
labels it `developer-artifact`; that source exists only for fixtures and is
never chosen automatically. The upstream MIT license is preserved in
`DEVBROWSER-LICENSE`.

### Bumping the pin

1. Wait for the upstream tag workflow to publish both the npm version and the
   GitHub release; merging alone publishes nothing.
2. Fetch `https://github.com/SawyerHood/dev-browser/releases/download/v<version>/SHA256SUMS`
   and copy the four digests into `runtimeRelease.artifacts`.
3. Confirm `npm view dev-browser@<version> gitHead` matches the tag commit.
4. Run `pnpm exec turbo run smoke:install --filter=bb-plugin-browser-automation` on a
   Linux and a macOS host.

Headless sessions need Chrome/Chromium on that host. The plugin checks
`<plugin host dataDir>/runtime/chrome`, the standard macOS Chrome path, then
`google-chrome`, `google-chrome-stable`, `chromium`, and `chromium-browser` on
PATH. The `runtime/chrome` entry can be a symlink to an installed executable.
Plugin-owned local/headless Chrome always launches with `--no-sandbox`, disabling
Chrome's sandbox so it can run on hosts that restrict unprivileged user namespaces.
It also launches with `--enable-unsafe-swiftshader`, so WebGL falls back to software
rendering when Chrome has no usable GPU backend. Chrome calls this unsafe because page
content reaches SwiftShader.
Desktop sessions attach to an existing browser and do not change its launch flags.

## CLI and agent workflow

Choose both the backend and its host explicitly. There is no silent fallback or
profile migration. Find desktop instances through BB's core desktop-browser
CLI/SDK discovery. The selected instance's generation is resolved on opening.

```sh
bb browser-automation open --backend local --headless --machine <host-id> --json
bb browser-automation open --backend chrome --machine <host-id> --port <number> --json
bb browser-automation open --backend desktop --machine <desktop-host-id> --desktop <instance-id> --json
bb browser-automation list --json
bb browser-automation run <session-id> --script 'const p = await browser.getPage("main"); await p.goto("https://example.com"); await p.snapshot()' --json
bb browser-automation run <session-id> --script-file ./check.js --script-host <invoking-host-id> --timeout-ms 30000 --json
bb browser-automation pages <session-id> --json
bb browser-automation screenshot <session-id> --page main --json
bb browser-automation preview <session-id> [--after <sequence>] --json
bb browser-automation stop <session-id> --json
bb browser-automation close <session-id> --json
```

Outside a thread, supply `--thread <thread-id>`. Calls from an existing thread
cannot override its ownership. `--script-file` requires `--script-host <host-id>` naming the source host
explicitly and is read through the `Files` service, then transferred as script text to the
browser host. Relative paths use the invoking CLI working directory. Browser
file reads/writes still occur on the browser's host; scripts are not run in the
thread's folder.

### User-approved Chrome

Use `chrome` with explicit permission to work in a running Chrome's signed-in
profile. The user enables remote debugging in `chrome://inspect/#remote-debugging`,
confirms the machine and displayed port, and clicks **Allow** on connection.
Opening and driving these sessions requires machine admin access in addition
to thread editor access. No flags, cookie transfer or profile copy are involved.

On that host only, `chrome.ts` connects once to the approval WebSocket at
`127.0.0.1` on the specified port, path `/devtools/browser`. Chrome deliberately
returns 404 for `/json/version` in this mode. There's no port discovery, URL
input, redirect, approval-token reuse or automatic reconnect. The handshake
allows 60 seconds for approval. A refusal or timeout fails the open.

Puppeteer would normally discover and auto-attach to unrelated tabs. Instead,
the host gives DevBrowser a single-use Unix socket inside the private runtime
directory. The adapter answers discovery locally and only attaches to targets
it creates, plus their frames and dedicated workers. `pages` queries individual
owned targets, not the browser's tab list. `open` creates a fresh background
window named `main`; additional named pages work the same way. Existing tabs,
popups, browser-wide commands, `--tab` and previews are unavailable. This limits
CDP access, not the privileges of trusted scripts or of the signed-in web pages.
Stop, close, cancellation and expiry disconnect without closing windows or
Chrome. Turn off remote debugging in Chrome when done.

### Desktop and headless sessions

Desktop sessions create a tab in the BB browser's profile, so pages load with
the user's signed-in cookies, including cookies imported from another browser.
Acquiring control opens the side panel and selects its browser tab only when
the owning thread is already focused. New or activated controller pages follow
the same rule. Automation does not switch threads or bring the desktop window
forward. While controlled, a desktop tab never takes keyboard focus from the
composer or other apps; press Take over to type into it. Pass
`--tab <tab-id>` only to take over an existing tab; `close` preserves that tab.
The plugin records every tab opened under the session's control lease, and
`close` disposes the plugin-created tab and those pages. A foreground tab that a
controlled page opens itself, for example with `window.open` and no popup
features, joins the lease and keeps its opener. A controlled tab closing,
including a page closing itself, leaves control of the remaining tabs in place;
control ends when the last one closes. `stop` and Take over give the desktop
tabs to the user, including plugin-created ones. No later close, expiry, archive,
or plugin reload closes them. A session that ends another way, such as a run
timeout, keeps its tabs until close or cleanup. `open` and `stop` return the
`tabId`, which `open --tab` takes to go on in the same tab.

Local sessions own a Chrome process and a separate, empty profile. Each session owns a
fresh `DEV_BROWSER_HOME` and socket under the worker's temporary directory.
Pages and cookies persist between runs in that session. `stop`, timeout, or
cancellation terminates that local session; open another session to resume.
`close` disposes its processes and session directory. Tabs taken over with
`--tab` remain open. Sessions close after 30 minutes without `run`, `pages`, or `screenshot` activity.
Each operation renews expiry at its start and completion, up to eight hours from
creation; active scripts do not count as idle. The hard deadline also stops running
work. Desktop control leases cannot be renewed and approved Chrome access is
time-limited, so both retain their earlier deadline (at most 30 minutes from
creation). `list` and live preview do not renew expiry. Archiving, deleting, or failing a thread
closes its sessions; normal idle turns preserve them. Externally invoked CLI
runs remain subject to the same per-run timeout and absolute session expiry. Run timeouts default to 30 seconds and are
bounded to 1–120 seconds. Runs are serialized per session.

DevBrowser scripts are trusted code, not a security sandbox. Script output is
bounded to 512 KB before parsing and 160,000 text characters after parsing.
A run whose output passes 512 KB is stopped and fails with exit code 1; the
session stays open.
Up to four JPEGs fit within a combined 500 KB budget. Image file paths
must resolve inside that session's capture directory; oversized files and
escaping symlinks fail. CLI `run` and `screenshot` JSON returns `hostId` plus
`images: [{path, mimeType, width, height}]`, without inline image bytes. Paths
are in the browser session's temporary directory on the selected host. Agents
read them directly on that machine, or use `bb file read <path> --host <host-id>
--json` to fetch a remote image and decode its base64 content to a local temporary
JPEG. The bundled skill includes a copy-pasteable command. Read or copy captures
before closing the session; cleanup removes them. Endpoints and connection
credentials are removed from structured script text and never included in
session records or CLI session results.

The CLI uses the same validated operation handlers as RPC. The
RPC contract in `contracts.ts` exposes `open`, `list`, `run`, `pages`,
`screenshot`, `preview`, `stop`, and `close`.
RPC inputs include `threadId`; session operations also include `sessionId`.
`open.selection` is `{backend:"local",hostId}`, `{backend:"chrome",hostId,port}` or
`{backend:"desktop",hostId,instanceId,tabId?}`. A tab ID takes over that existing tab.
Agents discover the commands through the skill and CLI help.

The host supervises headless Chrome and the DevBrowser daemon as separate children. Each
child owns a process group. Closing the worker pipe also stops those groups, so
a worker crash does not leave browsers running. Stop sends TERM then KILL after
1.5 seconds. The plugin does not discover or kill processes from PID files.
`stop` and `close` retire the session before cleanup starts, so it accepts no
more commands and an `open` still starting is aborted. They succeed only once
the host has released the browser processes and session directory and the
desktop lease and tabs are released. Otherwise they fail with the reason,
including a host that does not answer within 10 seconds. Concurrent closes
share one outcome, and closing again retries cleanup. A host worker repeats a
session's close outcome until that worker exits, and refuses to reopen a
session it already closed.
Server metadata persists ownership and cleanup needs; restart reconciles active
sessions, retries unfinished cleanup, and revokes their desktop leases. Unreachable desktop cleanup remains
recorded for reconciliation on a later plugin load. Desktop lease loss is
observed using the public SDK subscription; core revokes the CDP endpoint
immediately, and the plugin stops its worker session when notified.

## Live preview

Opening a local headless session returns a `previewDirective` in the CLI
result, `::browser-preview{session="<session-id>"}`. The plugin's agent
instructions tell the agent to paste it once, as a standalone line, in its next
message. BB renders that line inline in the chat as a live thumbnail of the
browser with the page title, location, and a Live, Ended, or Unavailable state.
The card collapses, and its expand button opens the same live view in a
lightbox sized to the window; on compact screens the lightbox is the shared
responsive drawer. The lightbox is mounted once per window as an app overlay,
not inside the card, so it stays open and live when the timeline paginates the
card away. Desktop and approved Chrome sessions return no directive and never preview.

Frames come from a second, read-only CDP connection that the host worker opens
to the session's own Chrome (`preview.ts`). It runs `Page.startScreencast` as
JPEG at about four frames per second, at most 800 pixels on the long edge for
thumbnails. While a lightbox requests `size: "full"` it recasts the same page at
up to 1280 pixels, the headless window's width, and returns to thumbnails ten
seconds after the last full-size request. It casts only while something is
watching: the connection closes after 15 seconds
without a request and reopens on demand. It previews the page that navigated
most recently, preferring any page over `about:blank`, so it follows the named
page a script is driving. Previews never enter the per-session run queue, so
they keep updating while a script runs and never delay one.

The app long-polls the `preview` RPC with the last sequence it rendered and the
`size` it needs, `thumbnail` by default; the
server forwards to the host's `preview` RPC, which answers as soon as a newer
frame exists or after five seconds with `frame: null`. An inline card polls
only while the window is visible and it is expanded and scrolled into view, so
cards left behind in the chat history cost nothing. The lightbox opens from the
card's current frame and then runs its own poller; the card pauses its poller
while its session's lightbox is open. Preview requests are not
session activity: watching a preview does not postpone the 30-minute idle
cleanup. When the session stops, closes, or expires, the card keeps its last
frame dimmed for as long as it stays mounted; a card first viewed after that
shows only its Ended header. A card whose session it can never read, such as a
directive copied into a forked thread, gives up after five failed requests.

`bb browser-automation preview <session-id> --json` reports the same live frame
as `{session, frame}` where `frame` has `sequence`, `mimeType`, `width`,
`height`, `url`, `title`, and `bytes`, or is `null` when nothing newer than
`--after` arrived. It omits the image bytes; use `screenshot` for a file.

## Validation

From the BB checkout, use Turbo:

```sh
pnpm exec turbo run test typecheck build --filter=bb-plugin-browser-automation
DEV_BROWSER_SMOKE_BINARY=/absolute/path/to/verified/dev-browser \
DEV_BROWSER_SMOKE_CHROME=/absolute/path/to/chrome \
pnpm exec turbo run smoke --filter=bb-plugin-browser-automation
DEV_BROWSER_SMOKE_CHROME=/absolute/path/to/chrome \
pnpm exec turbo run smoke:install --filter=bb-plugin-browser-automation
```

`installer.test.ts` drives the installer against a fake `npm` and a local
release server: exact-version install, provenance rejection, digest and
`SHA256SUMS` mismatches, warm reuse without npm or network, tampered-binary
reinstall, concurrent callers, stale locks, and cancellation cleanup.

`smoke:install` performs a real cold install of the pinned release from
npm and GitHub into a disposable data directory, then a warm resolve with no
npm on `PATH`, then drives real headless Chrome through the installed binary,
including a cross-origin iframe snapshot and a JPEG screenshot. It prints the
binary path, its SHA-256, and timings.

`smoke` takes an explicit binary and creates disposable directories and runs
real Chrome, without starting a BB core or using an existing browser profile.
It verifies named pages, navigation, clicking, WebGL rendering, JPEG bytes, a live preview that
follows a second named page while its script runs and switches to full-size
frames on request, serialization,
independent session cancellation, a synchronous infinite-loop timeout,
reopening, closing a runtime session (further runs are rejected), and
preservation of an attached browser and its page state after that session
closes.
The Chrome smoke uses the disposable browser's random WebSocket path in place
of an interactive approval prompt. It checks shared test-site storage, isolation
from an existing page, clicking, capture and safe detachment. Loopback tests
exercise the approval path, rejection, cancellation and redirect handling.
Both smokes link directly to Chrome and exercise the production launch flags
without a wrapper. The attachment smoke also launches its separate browser
fixture with `--no-sandbox` so it works on hosts with restricted user namespaces.

Build with a current BB CLI: an older installed CLI can successfully bundle the
sources while stamping old SDK metadata. Inspect `dist/*.meta.json` before any
future installation or distribution. Generated bundles and declarations are
ignored. No plugin installation or live core is needed for these checks.
