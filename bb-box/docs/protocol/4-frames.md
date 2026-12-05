# Protocol 4: the shell and an app's frame

The shell is the platform's own page. It shows the apps and puts one app's frontend in a frame.
The frame is isolated from the shell and from every other app, and gets everything it needs from
the shell by messages.

## Addresses

| Address                 | What it is                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `/`                     | The shell. Sign-in if nobody is signed in.                                                              |
| `/a/<app-id>/<path>`    | The shell, showing that app at that path. This is the address people see and share.                     |
| `/apps/<app-id>/<path>` | The app's own files, loaded only inside the shell's frame, with `?bb-theme=` (below, "Light and dark"). |
| `/icons/<app-id>`       | The app's icon (page 1), a file of the app's served as the others are, drawn by the shell as an image.  |
| `/api/...`              | Calls (pages 2 and 3).                                                                                  |

## How an app's files are served

- Every answer under `/apps/<app-id>/`, whatever its type, carries
  `Content-Security-Policy: sandbox <the flags below>; frame-ancestors 'self'`. The browser then
  gives anything it renders (an HTML page, an SVG with a script) an opaque origin: it cannot
  read the shell, the platform's cookie, browser storage, or another app.
  `spikes/sandboxed-frame` has the test.
- The shell's `<iframe>` carries `sandbox="<the same flags>"` too (never `allow-same-origin`),
  so even a document the frame navigates to itself has an opaque origin, and
  `allow="<the permissions below>"`. Both come from one place in the code
  (`platform/src/frame.ts`), and so does the sandbox of an open route's answers (page 3).
- The shell's own page carries `Content-Security-Policy: frame-src 'self'; frame-ancestors
  'none'`: a frame cannot be taken to another site, and the shell is not framed. And
  `Cross-Origin-Opener-Policy: same-origin`: a tab a frame opens is opened with no `opener`
  (below).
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

## What a frame may do

**The rule.** An app may be given whatever it needs, as long as it can never read data of the
platform's own origin (the shell's cookie, storage, pages, or what its routes answer) or reach
into it freely (script the shell, act as the signed-in person, navigate the shell away).

The sandbox flags, each against the rule:

| Flag                                              | Given | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow-scripts`, `allow-forms`, `allow-downloads` | yes   | An app is a page that runs, posts forms and saves files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `allow-modals`                                    | yes   | `alert`, `confirm`, `prompt`, `print`: they show a dialog, and read nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `allow-pointer-lock`                              | yes   | A terminal or a remote screen; the person leaves it with Escape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `allow-popups`                                    | yes   | Links that open a new tab.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `allow-popups-to-escape-sandbox`                  | yes   | A tab the frame opens is an ordinary tab: another site works there as it does anywhere (its own sign-in, its cookies). On the platform's own address it can only show what the platform serves: the shell (the person's own, signed in), or an app's file or an open route's answer, which are sandboxed by their own header whatever opened them. Because the shell's page has `Cross-Origin-Opener-Policy: same-origin` and the frame is not of its origin, the browser opens every such tab without an `opener`: `window.open` gives the frame `null`, and the page in the tab cannot reach back to navigate the shell's tab. Without that header, a page the frame opened could do `opener.top.location = ...`, outside the sandbox. A browser heeds that header only in a secure context (https, or http on a loopback name such as `127.0.0.1` or `localhost`): elsewhere (plain http on a tailnet or LAN name) Firefox let such a page move the shell's tab. So where the shell's page is not a secure context, its `<iframe>` leaves this flag out, and a tab the frame opens stays in the sandbox (an opaque origin, no sign-in of its own); the platform says so in a line at start when `BB_BOX_URL` is such an address. |
| `allow-orientation-lock`, `allow-presentation`    | no    | Inside the rule, and nothing has needed them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `allow-top-navigation-to-custom-protocols`        | no    | Inside the rule (it opens another program, not another page), but not needed: a `vscode:` or `mailto:` link opened in a new tab works. Firefox does not know it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `allow-storage-access-by-user-activation`         | no    | Storage access is for a document of its own origin; an opaque one has nothing to get.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `allow-same-origin`                               | never | The frame would be the platform's origin: the shell's cookie, its storage, its pages and every route as the person.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `allow-top-navigation`                            | never | The app could send the shell's tab anywhere: away from the platform, or to a page that looks like it. A link with `target="_top"` does nothing in Chromium and Firefox; WebKit opens it in a new tab instead, which leaves the shell's tab where it is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `allow-top-navigation-by-user-activation`         | never | The same, after any click in the app, which an app can always get; a link that needs a whole tab opens a new one instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

The permissions the frame is granted (`allow`), each for the frame only:

| Permission                                                                                                                                                                                      | Given | Why                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clipboard-write`                                                                                                                                                                               | yes   | Copy, on a click. The person's clipboard is not the platform's data. Chromium needs this grant; Firefox and WebKit let a click copy without it.                                                                                                                                     |
| `clipboard-read`                                                                                                                                                                                | no    | A browser keeps the person's "Allow" for the platform's address, not for the app: once given to one app's frame, Chromium lets every app's frame read the clipboard, at any time and with no click. A paste reaches the frame through the `paste` event, which needs no permission. |
| `fullscreen`                                                                                                                                                                                    | yes   | A video, a terminal or a document full screen; Escape leaves it.                                                                                                                                                                                                                    |
| `camera`, `microphone`, `display-capture`, `geolocation`, `midi`, `usb`, `serial`, `hid`, `bluetooth`, `screen-wake-lock`, `idle-detection`, `local-fonts`, `window-management` and the sensors | no    | A browser asks the person once for the platform's address, not for the app: granted to one app's frame, the person's yes would hold for every app. They wait for the shell to ask for each app itself.                                                                              |
| `publickey-credentials-get`, `publickey-credentials-create`, `identity-credentials-get`, `otp-credentials`, `payment`, `storage-access`                                                         | no    | They act for an origin; a frame's opaque origin has none, and the platform's must not be lent.                                                                                                                                                                                      |
| `autoplay`, `picture-in-picture`, `encrypted-media`, `web-share`, `gamepad`                                                                                                                     | no    | Inside the rule; not needed yet (a muted video plays without `autoplay`).                                                                                                                                                                                                           |

**What no flag can give.** Storage (`localStorage`, IndexedDB, cookies), a service worker, a
worker or shared worker loaded by address, `BroadcastChannel`, and real history in WebKit all
belong to an origin, and the only flag that gives the frame one gives it the platform's
(`allow-same-origin`). They need an app's files served from an origin that is not the
platform's: another host name or port for each app (later). Until then a worker starts from a
`Blob`, and anything worth keeping goes to the backend.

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

| From  | `type`              | Other fields                                             | When                                                                                                                                                             |
| ----- | ------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| frame | `ready`             | a `MessagePort` (transferred)                            | Once, when the app's code has loaded                                                                                                                             |
| shell | `init`              | see below                                                | In answer to `ready`, on the port                                                                                                                                |
| frame | `token`             |                                                          | When its token is within a minute of expiring, or a call answered `Unauthenticated`                                                                              |
| shell | `token`             | `token`, `expiresAt`                                     | In answer                                                                                                                                                        |
| shell | `signed-out`        |                                                          | In answer when the session has ended, and before the shell replaces the frame with its sign-in page for any reason (signing out included)                        |
| frame | `signed-out-seen`   |                                                          | In answer to `signed-out`: the shell waits for it, a second at most, before replacing the frame                                                                  |
| shell | `token-unavailable` |                                                          | In answer, when the platform could not be reached (it is restarting, say): ask again later                                                                       |
| frame | `navigate`          | `path`, `replace` (boolean)                              | When the app's own route changes, so the shell can put `/a/<app-id><path>` in the address bar (in its one navigation state, so back and forward reach the frame) |
| shell | `navigate`          | `path`                                                   | When the person goes back or forward                                                                                                                             |
| frame | `title`             | `title`                                                  | When the app wants the tab's title changed                                                                                                                       |
| frame | `open`              | `app`, `path`, `ask` (a number)                          | When the app wants the shell to show an app, another or itself, at an address of that app's (below)                                                              |
| shell | `open`              | `ask`, and `refusal` (`{ name, message }`) if it did not | In answer to each `open`                                                                                                                                         |
| shell | `theme`             | `theme` (`"light"` or `"dark"`)                          | When the shell changes between light and dark (below)                                                                                                            |
| shell | `apis`              | `workspaces`, as in `init`                               | When the workspace's apps change (one installed, replaced or removed) and the frame's own app is still the same version (below)                                  |

A frame forwards Ctrl K or Cmd K as `{ "bb": 1, "type": "search" }` over its port,
after preventing the browser shortcut. The shell opens workspace search; the frame
receives neither search terms nor results. app-kit's `connect()` handles the key.

`init` carries:

```json
{
  "bb": 1,
  "type": "init",
  "token": "<frame token>",
  "expiresAt": 1796176200,
  "me": {
    "id": "mem_...",
    "name": "Ada",
    "email": "ada@example.com",
    "role": "owner"
  },
  "app": { "id": "agents", "name": "Agents" },
  "home": "ws_...",
  "workspaces": [
    {
      "id": "ws_...",
      "name": "Ada's workspace",
      "apis": {
        "app.bb.agents": {
          "operations": ["threads.state", "threads.send"],
          "topics": ["thread", "member"]
        }
      }
    }
  ],
  "path": "/thread/th_123?tab=files#m_9",
  "theme": "dark"
}
```

- `workspaces` is every workspace this person has on this server, with, for each API the app may
  use there, the operations and topics that workspace has. That is how a frontend learns what is available
  without version numbers. In this slice the list has one entry.
- `path` is where the app should start, taken from the shell's address: everything after
  `/a/<app-id>`, its query and fragment included (`/thread/th_123?tab=files#m_9`).
- `theme` is how the shell draws itself now, `light` or `dark`.

The workspace's apps can change while a frame is open ([installing-apps.md](../installing-apps.md)).
The shell follows the list and then, for each open frame:

- **its own app has another live version:** the frame is loaded again, at the address it was at.
  Its frontend and its backend are deployed together, so an old page does not go on calling a
  new backend;
- **its own app was removed:** the frame is closed and the shell shows the workspace's first page;
- **anything else:** the frame is sent `apis`, with `workspaces` as `init` would have it now, so
  that a frontend learns of an API that came or went without a reload. app-kit: `bb.workspaces`
  is kept current, and `bb.onApis(listener)` follows it.

An app's address, in `init`, in `navigate` either way, is `/<path>`, with a `?query` and a
`#fragment` if it has them, which the shell keeps as they are: in the address bar, in the
history Back and Forward walk (a change of the fragment alone is a step too), and on a reload.
The shell takes a `navigate` from the frame only if its `path` starts with one `/`, has no `\`
or control character, and is at most 2,048 characters; it keeps it in plain form, as the browser
reads it, so `/../x` is `/x` and the address always stays under `/a/<app-id>`. The path must
then follow the rule every request's does (page 2: no `;`, no `//`, no escape of a character
that needs none), or the `navigate` is ignored, so that every address the shell shows loads
again as it is. A bare `?` or `#` is kept.

### Light and dark

Light or dark is the person's Appearance, one choice for all of bb box: `light`, `dark` or
`system` (as their device is), chosen in Settings, Appearance, and kept by the platform for
them, the same on every device they sign in from (`GET /shell/me`'s `appearance`, `POST
/shell/appearance`; platform/src/appearance.ts). The shell is served drawn as they chose:
`data-theme` on its `<html>` and the page's `color-scheme`, so its first paint, before its
script runs, is already light or dark as it will stay.

A page in a frame draws itself as the shell does, which the shell tells it three ways, each time
as `light` or `dark` (`system` made one or the other by the shell):

- **on the frame's address**, for the page's first paint: the shell loads the frame at
  `/apps/<app-id>/<path>?bb-theme=dark` (or `light`), as it draws itself when it loads it. A
  page reads it in a script in its `<head>`, before anything is drawn: it sets `data-theme` on
  `<html>`, which bb box's styles follow (Machines' `index.html`, the starter's, Agents' boot
  script). The query is the shell's alone: the files are found by path, and the app's own
  address, query and fragment included, is `init`'s `path`. app-kit: `addressTheme()`, and
  `bb.theme` starts as it says;
- **in `init`** (`theme`);
- **with a `theme` message** each time it changes (the person chose another, or, as the system
  is, the device changed): the page is not loaded again.

A frame does not go by its own `prefers-color-scheme`, which differs from the shell's whenever the
person chose light or dark. app-kit: `bb.theme` and `bb.onTheme(listener)`; @bb-box/ui's
provider takes it (docs/app-page.md). An app keeps no light or dark of its own: Agents'
Appearance picks the colour themes it draws in each, not which is drawn.

### Opening another app

A frame can move within its own app (`navigate`), and ask the shell to show an app at an
address of that app's: `{ "bb": 1, "type": "open", "app": "machines", "path": "/pair?code=K7Q",
"ask": 3 }`. The shell does it as a click on that app's rail entry would, with the address: a
step in its history (Back returns to the app that asked), the frame replaced by that app's (or,
for the same app, told `navigate`). It answers every `open` on the port, with the same `ask`:
with no `refusal` once done; with `NotFound` for an app the workspace does not run (or that has
no frontend), and with `InvalidInput` for an address the shell would not keep (the rule for
`navigate`'s, below). A link from one app to another (a thread's card to Machines' page, say) is
this. app-kit: `bb.open(appId, path)`, which rejects with the refusal as a `BbError`.

Going from one app to another (by `open`, the rail, Back), the shell keeps the frame of the app
shown before beneath the new one until the new one's page has loaded, at most 3 seconds, so
that the sheet does not go blank between them: that frame cannot be seen once the new page
paints, cannot be used (`inert`), and is answered nothing (no token, no `navigate`, no
`open`) from the moment it starts to leave. A frame loaded again for another version of its
own app is not kept so (below, "its own app has another live version").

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

### A frame's call

A frame's call is a fetch the frame makes itself, with its token in `Authorization`; from the
frame's opaque origin that is a CORS request, preflighted. app-kit's `call` takes a `signal`,
passed to the fetch: a call called off rejects with the signal's reason (an `AbortError`), not
`Unavailable`, and is not asked again (no new token after a 401). It takes `keepalive` too, so a
call made as the page goes (`pagehide`, or the frame removed) still leaves: the browser keeps
the preflight and the request going without the page (Chromium, Firefox and WebKit alike). A
browser takes about 64 KB of keepalive bodies in flight at once, and refuses one past that with
the `TypeError` of a network failure; app-kit then sends it once more without keepalive. A
keepalive call takes the token the frame has until that token has expired, rather than asking the
shell for a new one a minute before: an answer from the shell would come after the page has
gone. One whose token has expired (the frame has asked nothing for longer than a token lasts,
5 minutes unless `BB_BOX_FRAME_TOKEN_SECONDS` says otherwise) asks the shell first, and is lost
if the page goes before the answer.

## The members

A frame asks the platform who is in the workspace, with its frame token:

```
GET /api/w/<workspace>/members
Authorization: Bearer <frame token>
```

It answers
`{ "members": [{ "id": "mem_...", "name": "Ada", "email": "ada@example.com", "role": "owner" }] }`,
everyone in the workspace now, in the order they joined: for a picker of whom to share with, and
names of people who are not the caller. Any member's frame of any app may ask; the token is
checked as for a call (page 2, checks 1 and 2). app-kit: `bb.members()`. A frame is not told when
the list changes: it asks again when it shows it.

## The shell and the platform

The shell is signed in by the platform's session cookie and gets frame tokens from
`POST /shell/token` with `{ "app": "<app-id>" }`. That route answers only to the shell's own
origin and only for an app that is installed. The cookie never reaches a frame: a sandboxed
document's requests do not carry it.

The shell follows two lists with a held wait: the apps (`GET /shell/apps?after=&wait=25`, for the
rail, the open frames and Settings' Apps) and, while Settings is open, the members
(`GET /shell/members?after=&wait=25`). Each is answered once its list is another than the
version `after` names, or after 25 seconds, and asked again at once. A browser keeps about six
connections to one host over plain HTTP/1.1, shared by all its tabs, and bb box's own address is
plain `http://`; each tab already holds a frame's event stream. So **a tab holds its waits only
while it is shown** (the Page Visibility API): the wait on its way is called off when the tab is
hidden, and asked again at once when it is shown, with the version last seen, so a change made
meanwhile is answered at once. A tab in the background holds no wait of the shell's.
