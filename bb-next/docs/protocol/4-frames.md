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
| `/api/...` | Calls (pages 2 and 3). |

## How an app's files are served

- Every HTML answer under `/apps/<app-id>/` carries
  `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads`.
  The browser then gives the document an opaque origin: it cannot read the shell, the platform's
  cookie, browser storage, or another app. `spikes/sandboxed-frame` has the test.
- Every file under `/apps/` is answered with `Access-Control-Allow-Origin: *`, which module
  scripts and fonts need when the page's origin is opaque. So are answers under `/api/`, which
  also allow the `Authorization` and `Content-Type` headers. Nothing under `/api/` trusts a
  cookie, so this opens nothing.
- A path that is not a file answers with the app's `index.html`, so client-side routes work.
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

All messages are `postMessage` with a plain object that has `bb: 1` and a `type`. The shell
accepts a message only if `event.source` is the frame it made; the frame accepts one only if
`event.source` is `window.parent`. Neither checks `event.origin`: the frame's is always `null`.

| From | `type` | Other fields | When |
|---|---|---|---|
| frame | `ready` | | Once, when the app's code has loaded |
| shell | `init` | see below | In answer to `ready` |
| frame | `token` | | When its token is within a minute of expiring, or a call answered `Unauthenticated` |
| shell | `token` | `token`, `expiresAt` | In answer |
| frame | `navigate` | `path`, `replace` (boolean) | When the app's own route changes, so the shell can put `/a/<app-id><path>` in the address bar |
| shell | `navigate` | `path` | When the person goes back or forward |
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

If the session ends, the shell answers a `token` request with `{ "bb": 1, "type": "signed-out" }`
and shows sign-in.

## The shell and the platform

The shell is signed in by the platform's session cookie and gets frame tokens from
`POST /shell/token` with `{ "app": "<app-id>" }`. That route answers only to the shell's own
origin and only for an app that is installed. The cookie never reaches a frame: a sandboxed
document's requests do not carry it.
