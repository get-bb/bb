# Protocol 4: the shell and an app's frame

The shell is the platform's own page. It shows the apps and puts one app's frontend in a frame.
The frame is isolated from the shell and from every other app, and gets everything it needs from
the shell by messages.

## Addresses

| Address | What it is |
|---|---|
| `/` | The shell. Sign-in if nobody is signed in. |
| `/a/<app-id>/<path>` | The shell, showing that app at that path. This is the address people see and share. |
| `/apps/<app-id>/<path>` | The app's own files, loaded only inside the shell's frame. |
| `/icons/<app-id>`, `/icons/<app-id>/<n>` | The app's icon and its rail entries' icons (page 1), files of the app's served as the others are, drawn by the shell as images. |
| `/api/...` | Calls (pages 2 and 3). |

## How an app's files are served

- Every answer under `/apps/<app-id>/`, whatever its type, carries
  `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads;
  frame-ancestors 'self'`. The browser then gives anything it renders (an HTML page, an SVG with
  a script) an opaque origin: it cannot read the shell, the platform's cookie, browser storage,
  or another app. `spikes/sandboxed-frame` has the test.
- The shell's `<iframe>` carries `sandbox="allow-scripts allow-forms allow-popups
  allow-downloads"` too (never `allow-same-origin`), so even a document the frame navigates to
  itself has an opaque origin.
- The shell's own page carries `Content-Security-Policy: frame-src 'self'; frame-ancestors
  'none'`: a frame cannot be taken to another site, and the shell is not framed.
- A file is served only if it is inside the app's folder once links are resolved.
- Every file under `/apps/` is answered with `Access-Control-Allow-Origin: *`, which module
  scripts and fonts need when the page's origin is opaque. So are answers under `/api/`, which
  also allow the `Authorization` and `Content-Type` headers. Nothing under `/api/` trusts a
  cookie, so this opens nothing.
- A path that is not a file answers with the app's `index.html`, so client-side routes work.
  Every `/a/<app-id>/<path>` answers with the shell's page, whatever the path looks like.
  An app is built to load its files from `/apps/<app-id>/`.
- A request for an app's HTML that is not coming from a frame (`Sec-Fetch-Dest: document`) is
  redirected to `/a/<app-id>/<path>`, because outside the shell nobody can hand the app a token.

## What a frontend may not do

It keeps nothing in the browser: no cookies, no `localStorage`, no IndexedDB, no service worker.
These throw in a sandboxed document. Anything worth keeping goes to a backend. An app written to
this rule also works unchanged if a server later gives each app a hostname of its own.

It does not change its own address either: WebKit refuses `history.pushState` in a sandboxed
document (Chromium and Firefox allow it). A frontend keeps its route in memory, tells the shell
with `navigate`, and follows the shell's `navigate` for back and forward.

## Messages

All messages are plain objects with `bb: 1` and a `type`. Only `ready` goes through
`window.postMessage`: the frame posts it to `window.parent` with a `MessagePort` it made, and
every later message, `init` included, travels over that port, both ways. The port belongs to the
document that sent `ready` and dies with it, and nothing is ever posted to `"*"` with a token in
it. So once a document has said `ready`, its tokens reach only it: a document that replaces it
gets nothing and makes the shell rebuild the frame.

What is not guaranteed: the shell takes the first document to say `ready` for the app. If an
app's own first document sends the frame elsewhere before it says `ready`, and what it loads
there (only another page of this server can load) says `ready` first, that page gets the app's
token. Only the app itself can start that navigation, and an app that sends its frame away gives
its access away whatever the shell does, so the platform does not try to prove which document
is the app's.

The shell accepts `ready` only from the frame it made (`event.source`, never `event.origin`, which
is `null`), and only once per frame. A second `ready`, or the frame loading a second document,
means something else is in the frame (an app's page that navigated itself, say): the shell
rebuilds the frame at the app's own address, `/apps/<app-id>/`, and starts over. Until the new
frame is in place, nothing the old one says or loads counts.

| From | `type` | Other fields | When |
|---|---|---|---|
| frame | `ready` | a `MessagePort` (transferred) | Once, when the app's code has loaded |
| shell | `init` | see below | In answer to `ready`, on the port |
| frame | `token` | | When its token is within a minute of expiring, or a call answered `Unauthenticated` |
| shell | `token` | `token`, `expiresAt` | In answer |
| shell | `signed-out` | | In answer when the session has ended, and before the shell replaces the frame with its sign-in page for any reason (signing out included) |
| frame | `signed-out-seen` | | In answer to `signed-out`: the shell waits for it, a second at most, before replacing the frame |
| shell | `token-unavailable` | | In answer, when the platform could not be reached (it is restarting, say): ask again later |
| frame | `navigate` | `path`, `replace` (boolean) | When the app's own route changes, so the shell can put `/a/<app-id><path>` in the address bar (in its one navigation state, so back and forward reach the frame) |
| shell | `navigate` | `path` | When the person goes back or forward, or chooses one of the app's own entries in the rail (page 1) |
| frame | `title` | `title` | When the app wants the tab's title changed |

`init` carries:

```json
{
  "bb": 1,
  "type": "init",
  "token": "<frame token>",
  "expiresAt": 1796176200,
  "me": { "id": "mem_...", "name": "Ada", "email": "ada@example.com", "role": "owner" },
  "app": { "id": "agents-ui", "name": "Agents" },
  "home": "ws_...",
  "workspaces": [
    {
      "id": "ws_...",
      "name": "Ada's workspace",
      "apis": {
        "app.bb.agents": { "operations": ["threads.list", "threads.send"], "topics": ["thread", "threads"] }
      }
    }
  ],
  "path": "/thread/th_123"
}
```

- `workspaces` is every workspace this person has on this server, with, for each API the app may
  use there, the operations and topics that workspace has. That is how a frontend learns what is available
  without version numbers. In this slice the list has one entry.
- `path` is where the app should start, taken from the shell's address.

The shell asks for a frame's first token as it loads the frame, and gives it in `init` (a new one
if that one has less than a minute left). If the platform cannot give one (it is down or
restarting), the shell asks again after a second, then twice as long each time up to 30 seconds,
until it can or the frame is replaced; then the frame gets `init`. If no `ready` came meanwhile,
the frame's page could not load either, and the shell loads it again. So an app opened while the
platform is down appears once it is back, without a reload. Signed out, it shows sign-in.

The shell answers every `token` request, so a frame never waits for good: with a token, with
`{ "bb": 1, "type": "signed-out" }` (and it shows sign-in), or with `token-unavailable`. app-kit
lets one request serve every call waiting for a token, asks again after five seconds without an
answer, and after three asks fails the waiting calls with `Unavailable`, as it does on
`token-unavailable`; the next call asks again.

## The shell and the platform

The shell is signed in by the platform's session cookie and gets frame tokens from
`POST /shell/token` with `{ "app": "<app-id>" }`. That route answers only to the shell's own
origin and only for an app that is installed. The cookie never reaches a frame: a sandboxed
document's requests do not carry it.
