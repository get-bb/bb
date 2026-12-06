# What the platform needs

A running list of what building on bb box has shown the platform to lack. Each line says what
needed it, so that nothing is added on a guess. Add to it whenever an app meets something the
platform cannot carry; move a line when its state changes.

The list comes from building Machines and checking what sandboxed apps can do.

## The rule for the sandbox

Decided 2026-12-02: the sandbox may be loosened a good deal where an app needs it, as long as
an app can never read data of the main origin (the shell's cookies, storage, pages and what
its routes answer) or reach into it freely (script the shell, act as the signed-in person,
navigate it away). Anything inside that rule is allowed; the frame's flags and its permissions
are a list to grow, not a wall.

What follows from it: popups that leave the sandbox, modals, the clipboard, full screen and
the like can be granted on the frame. Storage, workers loaded by address, service workers and
real history cannot be had by a flag, because on one origin the flag that gives them is
`allow-same-origin`. They need an app's files to come from an origin that is not the main one
(see "Later").

## Answered

Round 3 of the platform (`platform-round-3.md` in the port's notes) and the work since answered
these.

- a backend's life told to frames, through `onBackend` (page 3, "A backend's state");
- calls and subscriptions from one backend to another, as the member the caller serves
  (pages 2 and 3);
- a page following another app's topic (page 3);
- the members for a page, and removals and joins told to a backend from a cursor (page 4, "The
  members"; page 2);
- an app's secret, kept apart from its data (page 2, "An app's secret");
- `init`'s list of APIs kept up to date: an `apis` message to every open frame when the
  workspace's apps change (page 4, "Messages"; app-kit's `bb.workspaces` and `bb.onApis`), built
  with installing apps ([installing-apps.md](installing-apps.md), step 1);
- a larger request body on a declared open route, up to 64 MB, streamed, and a deadline for a
  body on any open route (30 s, or `BB_BOX_LARGE_BODY_SECONDS` on a large one; then 408)
  (page 1, `backend.open`; page 3, "Open routes");
- open routes for computers: Machines serves its program, its install script and its API on
  them, and the page shows the command the backend gives;
- how many connections one address may hold on open routes is a setting
  (`BB_BOX_OPEN_PER_ADDRESS`, 1 to 256, 50 unless set), for daemons that all dial from the
  loopback;
- a `revoke` answers once every matching subscription has ended, and nothing published after it
  reaches them (page 3, "Ending a subscription");
- a link opened in a new tab from a frame: the frame may open an ordinary tab, without an
  `opener` (page 4, `allow-popups-to-escape-sandbox`; only where the shell is a secure context);
- the order of a stop: until its backends have ended, the platform answers what they ask "The
  platform is stopping." and app-kit says nothing of it (page 1, `stopSeconds`);
- a frame's call that can be called off, and one that leaves as the page goes: `signal` and
  `keepalive` on app-kit's `call` (page 4, "A frame's call"; app-page.md), for a write on the way out of a page.
- enrolling a machine is the Machines app's, not the platform's
  ([platform-vs-apps.md](platform-vs-apps.md)).

## Later

| Addition                                                                                                                 | What needs it                                                                                                                                                                                                                                                                                                  | Until then                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| An origin of its own for each app's frontend (a name under the platform's, or a port), with `allow-same-origin` on that  | Needed for browser storage, workers by address, service workers and real history in WebKit                                                                                                                                                                                                                     | Keep state in the backend or in memory; use a memory router                                              |
| Who is subscribed to a key                                                                                               | Presence, typing, and pacing work by whether a shared item is being watched                                                                                                                                                                                                                                    | Apps can publish their own presence events                                                               |
| Previews at a host of their own                                                                                          | A dev server on a machine: its absolute paths, cookies and storage need their own origin                                                                                                                                                                                                                       | No previews                                                                                              |
| Notifications and install, owned by the shell                                                                            | A sandboxed frame cannot register a service worker or send a system notice                                                                                                                                                                                                                                     | Notices and sounds inside the app                                                                        |
| Short-lived signed links the platform issues for one resource                                                            | Documents that must be a URL and are too large or too linked to fetch and hand over as a blob (seekable video, a page with relative files)                                                                                                                                                                     | The app signs its own links on an open route                                                             |
| A shareable address for a place in an app, from app-kit                                                                  | Copy link, open in a new tab                                                                                                                                                                                                                                                                                   | The app builds it from its path                                                                          |
| Roles beyond owner and member                                                                                            | More control over who may do what                                                                                                                                                                                                                                                                              | Owner and member                                                                                         |
| Callers that are not a browser                                                                                           | A command line and webhooks in                                                                                                                                                                                                                                                                                 | None                                                                                                     |
| Secrets and settings per app, set somewhere other than the command line                                                  | Model keys and provider settings: a backend gets the variables its manifest names (`backend.env`), set where the platform starts                                                                                                                                                                               | The environment                                                                                          |
| Themes owned by the shell                                                                                                | Matching app and shell colors                                                                                                                                                                                                                                                                                  | The shell shares light or dark with each frame                                                           |
| One hand-off between the shell's phone row and an app's phone drawer                                                     | A phone drawer and the shell's row compete for space                                                                                                                                                                                                                                                           | The shell's row is always shown                                                                          |
| Data migrations for the platform's own store and a rule for apps'                                                        | Any change of schema after people have data                                                                                                                                                                                                                                                                    | An app refuses a store it cannot read                                                                    |
| Backends, and what they run, as a user other than the platform's                                                         | Anything a backend runs (an agent's shell) runs as the platform's user, so it can read the app token (`/proc/<pid>/environ` of the backend, its `sh -c` wrapper and the supervisor) and the platform's `auth-secret` in the data folder, which signs sign-in cookies. Found by the run review of the additions | Backends are trusted code; an app that runs what a person or a model asks runs it as another user itself |
| A verified email address for a member                                                                                    | An invitation is not tied to a verified address                                                                                                                                                                                                                                                                | GitHub supplies a verified email at sign-up, if configured                                               |
| Backends reached only by the platform, not on a loopback port anyone on the machine may call                             | Anything an agent runs on the machine (a `curl` to a name that resolves to 127.0.0.1) reaches a backend's port; only the caller token stands in the way, and it does not cover the body it came with                                                                                                           | The caller token, good for 60 s                                                                          |
| A setting for a proxy whose header is not `X-Forwarded-For`                                                              | `BB_BOX_TRUST_PROXY` believes the last `X-Forwarded-For` entry, which `tailscale serve`, Caddy and nginx give; a proxy that says it otherwise (`Forwarded`, `CF-Connecting-IP`) is counted as itself                                                                                                           | All callers behind such a proxy share one allowance                                                      |
| An app's own settings reached from the shell's Settings (a manifest entry, `settings: { path }`, listed there)           | Make app settings easy to find                                                                                                                                                                                                                                                                                 | Apps link to their own settings                                                                          |
| The members as a topic, for frames and backends                                                                          | Machines waits for member joins and removals                                                                                                                                                                                                                                                                   | Held waits; a page asks again when it opens                                                              |
| What a frame may load and connect to, declared in the manifest and sent as the frame's policy header (default: itself)   | A writer's message makes every reader's browser fetch an address of the writer's choosing (pictures, video, a site's icon); the sandbox does not limit what a frame loads                                                                                                                                      | Nothing                                                                                                  |
| An event's position given to a frame's handler (`handler(event, { position })`), and a topic's position read with a call | A page that reads and then subscribes may get an event its read already included                                                                                                                                                                                                                               | Apps can number their updates and read again on a gap                                                    |

## Looked at and not needed

| Idea                                                                                                                                                                       | Why not                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser storage for frames, provided by the platform                                                                                                                       | A frame has no localStorage. What must survive a reload (drafts, preferences) belongs in the app's own backend, per member; the rest lives in memory               |
| `allow-same-origin` on a frame served from the platform's own origin                                                                                                       | It would make the app the main origin: it could read the shell's data and act as the signed-in person. This is the one loosening the rule above forbids            |
| Rail entries of an app's own (anywhere in the rail), named actions from the shell to a frame (a rail entry that opens search or toggles a sidebar), counts on rail entries | The owner decided (2026-12-02) that the rail holds only the apps, each by its icon, and bb box's own settings; an app reaches its own places from inside its frame |
| Timers and wake-ups from the platform                                                                                                                                      | A backend is a long-lived process and is started again if it exits                                                                                                 |
