# Sessions, limits, and remote captures

## Contents

- Chrome approval
- Limits and timeouts
- Expiry
- Stop, close, and failures
- Tabs and focus
- Fetch an image from another machine
- Runtime install

## Chrome approval

Use this only with the user's permission on that machine. They enable remote
debugging themselves in Chrome at `chrome://inspect/#remote-debugging`.
Ask for the displayed port, not a URL or token. Never scan ports, change flags,
copy cookies, or request another sign-in. Machine admin access is required.

```sh
bb browser-automation open --backend chrome --machine <host> --port <number> --json
```

Tell them to click **Allow** in the intended Chrome when prompted (60 seconds).
If denied, disconnected, or unavailable, stop and coordinate before retrying.
Don't try another endpoint or backend.

`browser.getPage("main")` uses a new background window in the running profile.
It shares that profile's site state. Only pages created through the session
are available, not existing tabs or popups. Stay on the requested site; don't
read unrelated tabs or profile data. There is no preview or `--tab`.
`stop`, `close` and expiry disconnect without closing Chrome or its pages.
Close the BB session promptly and remind the user they can turn debugging off.

## Limits and timeouts

- A run times out after 30 seconds by default and 120 at most. Pass
  `--timeout-ms <1000-120000>` or `--timeout <duration>` with a unit (`90s`,
  `2m`, `1500ms`). A bare number means seconds from 1 to 120, or milliseconds
  from 1000 to 120000.
- A run returns at most 4 screenshots, JPEG only, 500 KB together. A larger or
  differently encoded capture fails the run (`screenshot_limit`).
- A run that prints more than 512 KB fails with exit code 1 but keeps the
  session. Print less and run again.
- Runs in one session execute one at a time.

## Expiry

`run`, `pages`, and `screenshot` extend a session to 30 minutes after they start
and finish, up to eight hours from creation. `list` and the live preview do not
extend it. An active script counts as in use, but the eight-hour deadline still
stops it.

Desktop and approved Chrome sessions end at most 30 minutes after creation.

## Stop, close, and failures

- `stop` cancels running and queued work and releases a desktop tab. Cancelling
  a run or hitting its timeout also ends the session; open a new one to go on.
- `close` also closes headless Chrome or the desktop tabs the session opened. It leaves a
  tab you took over with `--tab`, and every tab the user got through `stop` or
  **Take over**.
- With `--json`, a failure prints
  `{"ok":false,"error":{"code","message","hint"}}` on stdout.
  `session_unavailable` means the session stopped, expired, or was cancelled or
  timed out.

## Tabs and focus

- `pages` lists the session's persistent pages. A foreground tab that a
  controlled desktop page opens joins the session and keeps `window.opener`. A
  tab that closes itself doesn't end the session.
- Starting desktop control opens the side panel and selects the tab only if its
  thread is already focused. Automation never switches threads or brings the
  window forward. A controlled tab never takes keyboard focus; the user presses
  **Take over** to type in it.
- `bb browser-automation preview <session-id> --json` reports the live frame's
  `url`, `title`, size, and `sequence` without the image. Use `screenshot` to
  see the page.

## Fetch an image from another machine

`run` and `screenshot` return `hostId` and `images`, each with `path`,
`mimeType`, `width`, and `height`. The path is in the session's temporary
directory on that host. Copy it to local temporary storage, then read the
printed path with your image-reading tool:

```sh
bb file read '<image-path>' --host '<host-id>' --json | node -e '
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const file = JSON.parse(fs.readFileSync(0, "utf8"));
if (file.contentEncoding !== "base64") throw new Error("Expected binary image");
const destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "browser-image-")), "capture.jpg");
fs.writeFileSync(destination, Buffer.from(file.content, "base64"), {mode: 0o600});
console.log(destination);
'
```

Remove local copies when you finish. Transfer any other file the page needs
explicitly too: file operations and `localhost` in a script refer to the
browser's machine.

## Runtime install

The first `open` on a machine installs the pinned `dev-browser` npm release into
the plugin's own storage there and verifies its provenance and digest. It needs
npm, network access, and Chrome, and can take a minute. Later opens work
offline. Headless Chrome runs with `--no-sandbox`; attaching to desktop or approved Chrome
doesn't change that browser's flags. The plugin README documents the pin and
Chrome setup.
