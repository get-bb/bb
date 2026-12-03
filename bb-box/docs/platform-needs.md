# What the platform needs

A running list of what building on bb box has shown the platform to lack. Each line says what
needed it, so that nothing is added on a guess. Add to it whenever an app meets something the
platform cannot carry; move a line when its state changes.

So far every entry comes from porting Do Code ([do-code-port.md](do-code-port.md)).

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

## Done in round 3

Round 3 of the platform (`platform-round-3.md` in the port's notes) is done, and Do Code's
backend is on it: it publishes at once, says nothing of its own about being there, follows
removals from a cursor, seals and signs under a key from its app's secret, and declares both open routes
`crossOrigin`, `/uploads` with a 25 MB body. Not yet used: one backend calling another, which is
for Machines.

- a backend's life told to frames (page 3, "A backend's state");
- one backend calling another and following its topics (page 2, "One backend calling another";
  page 3, "Following a topic from a backend");
- the members for a page, and removals told to a backend (page 4, "The members"; Do Code
  stopped following joins once nobody was invited into a thread);
- an app's secret, kept apart from its data (page 2, "An app's secret");
- a larger request body on a declared open route, up to 64 MB, streamed (page 1,
  `backend.open`; page 3, "Open routes").

## Later

| Addition | What needs it | Until then |
|---|---|---|
| An origin of its own for each app's frontend (a name under the platform's, or a port), with `allow-same-origin` on that | Everything a flag cannot give: localStorage and IndexedDB (24 files of Do Code's web app use them), workers loaded by address (its diff worker), a service worker, real history in WebKit | Drafts and preferences in the app's backend, the rest in memory; a memory router; a main-thread or blob worker. Costs the platform its one address and one port, so it waits until the port shows what living without it costs |
| Who is subscribed to a key | Presence, typing, and pacing work by whether a thread is being watched | A mutation the page repeats, with a time limit |
| Previews at a host of their own | A dev server on a machine: its absolute paths, cookies and storage need their own origin | No previews |
| Notifications and install, owned by the shell | Push when a thread ends or waits; a sandboxed frame cannot register a service worker | Notices in the app |
| Short-lived signed links the platform issues for one resource | Documents that must be a URL and are too large or too linked to fetch and hand over as a blob (seekable video, a page with relative files) | The app signs its own links on an open route |
| A shareable address for a place in an app, from app-kit | Copy link, open in a new tab | The app builds it from its path |
| Roles beyond owner and member | Do Code's admins | Admins are the owner |
| Callers that are not a browser | A command line, API tokens, webhooks in, an MCP server | None |
| Secrets and settings per app, set somewhere other than the command line | Model keys and provider settings: a backend gets the variables its manifest names (`backend.env`), set where the platform starts | The environment |
| The appearance owned by the shell and told to the frame | Do Code's own light or dark choice and custom themes, which the rail must follow | Both follow the system |
| One hand-off between the shell's phone row and an app's phone drawer | On a phone Do Code puts its entries in a drawer; the shell's row is always at the foot | The shell's row is always shown |
| Data migrations for the platform's own store and a rule for apps' | Any change of schema after people have data | An app refuses a store it cannot read |
| Backends, and what they run, as a user other than the platform's | Anything a backend runs (an agent's shell) runs as the platform's user, so it can read the app token (`/proc/<pid>/environ` of the backend, its `sh -c` wrapper and the supervisor) and the platform's `auth-secret` in the data folder, which signs sign-in cookies. Found by the run review of the additions | Backends are trusted code; an app that runs what a person or a model asks runs it as another user itself |
| A verified email address for a member | Do Code grants models a deployment names by email (`DOCODE_EXTRA_MODELS_FOR`); an invitation is a link not tied to an address, so an email is whatever the person typed | Left out: Do Code does not read that setting |
| A `revoke` that is a barrier: it answers only once no stream will be sent another item of that key | Do Code holds a thread's topic from before a change of its readers until each revoke is taken, and relies on that answer meaning what is published after reaches none of them | Do Code holds and retries; the platform's answer is taken at its word |
| Backends reached only by the platform, not on a loopback port anyone on the machine may call | Anything an agent runs on the machine (a `curl` to a name that resolves to 127.0.0.1) reaches a backend's port; only the caller token stands in the way, and it does not cover the body it came with | The caller token, good for 60 s |
| A setting for a proxy whose header is not `X-Forwarded-For` | `BB_BOX_TRUST_PROXY` believes the last `X-Forwarded-For` entry, which `tailscale serve`, Caddy and nginx give; a proxy that says it otherwise (`Forwarded`, `CF-Connecting-IP`) is counted as itself | All callers behind such a proxy share one allowance |

## Looked at and not needed

| Idea | Why not |
|---|---|
| Browser storage for frames, provided by the platform | A frame has no localStorage. What must survive a reload (drafts, preferences) belongs in the app's own backend, per member; the rest lives in memory |
| `allow-same-origin` on a frame served from the platform's own origin | It would make the app the main origin: it could read the shell's data and act as the signed-in person. This is the one loosening the rule below forbids |
| Named actions from the shell to a frame (a rail entry that opens search or toggles a sidebar) | The owner decided (2026-12-02) that the rail holds only the apps, each by its icon, and bb box's own settings; an app reaches its own places from inside its frame |
| Counts on rail entries | The owner decided (2026-12-02) that the rail holds only the apps, each by its icon, and bb box's own settings; an app reaches its own places from inside its frame |
| Rail entries of an app's own, at the top of the rail or anywhere in it | The owner decided (2026-12-02) that the rail holds only the apps, each by its icon, and bb box's own settings; an app reaches its own places from inside its frame |
| A wider schema subset for the catalog | Do Code's operations lower to the present subset mechanically, and the backend still checks its own full schemas |
| An open route for model sign-ins to return to | Every sign-in Do Code offers ends with something the person pastes back, or the backend polling (a device code); the providers' return addresses are fixed by their registrations |
| Timers and wake-ups from the platform | A backend is a long-lived process and is started again if it exits |
