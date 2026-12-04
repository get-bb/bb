# What the platform needs

A running list of what building on bb box has shown the platform to lack. Each line says what
needed it, so that nothing is added on a guess. Add to it whenever an app meets something the
platform cannot carry; move a line when its state changes.

So far every entry comes from porting Do Code ([do-code-port.md](do-code-port.md)) and building
Machines.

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
these; Do Code and Machines are on them.

- a backend's life told to frames, `onBackend` (page 3, "A backend's state"): Do Code's page
  waits on it, and its backend no longer says it is there;
- one backend calling another, as itself or for a member it names, and following its topics,
  told when that backend starts again (page 2, "One backend calling another"; page 3,
  "Following a topic from a backend"): Do Code calls Machines for a thread's creator and follows
  its `jobs`;
- a page following another app's topic (page 3): Do Code's page follows Machines' `computers`;
- the members for a page, and removals and joins told to a backend from a cursor (page 4, "The
  members"; page 2);
- an app's secret, kept apart from its data (page 2, "An app's secret");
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
- enrolling a machine is the Machines app's, not the platform's
  ([platform-vs-apps.md](platform-vs-apps.md)).

## Later

| Addition | What needs it | Until then |
|---|---|---|
| An origin of its own for each app's frontend (a name under the platform's, or a port), with `allow-same-origin` on that | Everything a flag cannot give: localStorage and IndexedDB (24 files of Do Code's web app use them), workers loaded by address (its diff worker), a service worker, real history in WebKit | Drafts and preferences in the app's backend, the rest in memory; a memory router; a main-thread or blob worker. Costs the platform its one address and one port, so it waits until the port shows what living without it costs |
| Who is subscribed to a key | Presence, typing, and pacing work by whether a thread is being watched; Do Code's tab told its backend which thread it had open | Nothing: presence only as events |
| Previews at a host of their own | A dev server on a machine: its absolute paths, cookies and storage need their own origin | No previews |
| Notifications and install, owned by the shell | Push when a thread ends or waits; a sandboxed frame cannot register a service worker, nor be granted `Notification` for a system notice when a thread finishes in a background tab | Notices, toasts and sounds in the app; Do Code's system notice never fires |
| Short-lived signed links the platform issues for one resource | Documents that must be a URL and are too large or too linked to fetch and hand over as a blob (seekable video, a page with relative files) | The app signs its own links on an open route |
| A shareable address for a place in an app, from app-kit | Copy link, open in a new tab | The app builds it from its path |
| Roles beyond owner and member | Do Code's admins | Admins are the owner |
| Callers that are not a browser | A command line, API tokens, webhooks in, an MCP server | None |
| Secrets and settings per app, set somewhere other than the command line | Model keys and provider settings: a backend gets the variables its manifest names (`backend.env`), set where the platform starts | The environment |
| A light or dark choice, and themes, owned by the shell | Do Code's own light or dark choice and custom themes, which the rail must follow | The shell follows the system and tells the frame (page 4, `theme`) |
| One hand-off between the shell's phone row and an app's phone drawer | On a phone Do Code puts its entries in a drawer; the shell's row is always at the foot | The shell's row is always shown |
| Data migrations for the platform's own store and a rule for apps' | Any change of schema after people have data | An app refuses a store it cannot read |
| Backends, and what they run, as a user other than the platform's | Anything a backend runs (an agent's shell) runs as the platform's user, so it can read the app token (`/proc/<pid>/environ` of the backend, its `sh -c` wrapper and the supervisor) and the platform's `auth-secret` in the data folder, which signs sign-in cookies. Found by the run review of the additions | Backends are trusted code; an app that runs what a person or a model asks runs it as another user itself |
| A verified email address for a member | Do Code grants models a deployment names by email (`DOCODE_EXTRA_MODELS_FOR`); an invitation is a link not tied to an address, so an email is whatever the person typed | Left out: Do Code does not read that setting |
| Backends reached only by the platform, not on a loopback port anyone on the machine may call | Anything an agent runs on the machine (a `curl` to a name that resolves to 127.0.0.1) reaches a backend's port; only the caller token stands in the way, and it does not cover the body it came with | The caller token, good for 60 s |
| A setting for a proxy whose header is not `X-Forwarded-For` | `BB_BOX_TRUST_PROXY` believes the last `X-Forwarded-For` entry, which `tailscale serve`, Caddy and nginx give; a proxy that says it otherwise (`Forwarded`, `CF-Connecting-IP`) is counted as itself | All callers behind such a proxy share one allowance |
| An app's own settings reached from the shell's Settings (a manifest entry, `settings: { path }`, listed there) | Only the shell's rail has Settings, so Do Code's own settings pages (`/a/do-code/settings/...`) are reached from its palette alone | The palette's "Open settings" |
| The members as a topic, for frames and backends | Machines and Do Code hold a long wait on `/bb/members/removed` (Machines on `joined` too), and Machines asks `members` again for each change it tells; a page is not told when the list changes | Held waits; a page asks when it shows them |
| A frame's call that can be called off (`signal` on app-kit's `call`) | Do Code's hover prefetch of a thread, overtaken by that thread's delete, is answered `NotFound` in the console | The answer is let be; nothing shows |
| A page's last calls as it is left (`keepalive` on app-kit's `call`, or a write the shell holds) | Do Code's drafts: nothing a page sent on `pagehide` reached a backend in any probe run | A draft is written at once when a send empties it or a file is taken out; words typed in the last moment before a reload can be lost |
| What a frame may load and connect to, declared in the manifest and sent as the frame's policy header (default: itself) | A writer's message makes every reader's browser fetch an address of the writer's choosing (pictures, video, a site's icon); the sandbox does not limit what a frame loads | Nothing |
| An event's position given to a frame's handler (`handler(event, { position })`), and a topic's position read with a call | Do Code's page reads a thread and then applies its events, dropping what the read already holds | Do Code numbers each item it publishes (`at: { generation, seq }`), and the page reads again on a gap |
| `init`'s list of APIs kept up to date (an `apis` message when the workspace's apps change) | An app installed while a frame is open is seen only after a reload of the frame | A reload |

## Looked at and not needed

| Idea | Why not |
|---|---|
| Browser storage for frames, provided by the platform | A frame has no localStorage. What must survive a reload (drafts, preferences) belongs in the app's own backend, per member; the rest lives in memory |
| `allow-same-origin` on a frame served from the platform's own origin | It would make the app the main origin: it could read the shell's data and act as the signed-in person. This is the one loosening the rule above forbids |
| Rail entries of an app's own (anywhere in the rail), named actions from the shell to a frame (a rail entry that opens search or toggles a sidebar), counts on rail entries | The owner decided (2026-12-02) that the rail holds only the apps, each by its icon, and bb box's own settings; an app reaches its own places from inside its frame |
| A wider schema subset for the catalog | Do Code's operations lower to the present subset mechanically, and the backend still checks its own full schemas |
| An open route for model sign-ins to return to | Every sign-in Do Code offers ends with something the person pastes back, or the backend polling (a device code); the providers' return addresses are fixed by their registrations |
| Timers and wake-ups from the platform | A backend is a long-lived process and is started again if it exits |
