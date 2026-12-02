# What the platform needs

A running list of what building on bb next has shown the platform to lack. Each line says what
needed it, so that nothing is added on a guess. Add to it whenever an app meets something the
platform cannot carry; move a line when its state changes.

So far every entry comes from porting Do Code ([do-code-port.md](do-code-port.md)).

## Being built

| Addition | What needed it |
|---|---|
| The app token out of a backend's environment, and a rule for what of the platform's environment a backend is given | Do Code's agent runs shell commands with the backend's environment, so the token (and anything else there) would reach the agent |
| Routes open to callers who are not a member, and the platform's public address for backends | A paired computer's daemon (installer, pairing, a WebSocket with its own token); pictures, files and nested frames loaded by `<img>`, `<video>` and `<iframe>`, which cannot carry a frame's token; the return from another site's OAuth |
| A check per key on subscribing, and a way for a backend to end one member's subscription | Private threads: today anyone with a topic's permission may subscribe to any key |
| The members list for a backend, and word when a member is removed | Names of people who are not the caller; ending a removed person's machines, credentials and threads |
| A stop grace an app can ask for | Do Code drains for up to 25 seconds so a reply or a tool call is not cut; the platform gives 3 |
| A larger input limit one operation can declare | A message of up to 200,000 characters, against 256 KB for every call |
| Addresses keep their query and fragment | Links into an app that carry `?…` or `#…` lose them on load and on Back |
| An icon and a few rail entries in an app's manifest | The shell's rail takes over from Do Code's own, which has Search and Settings in it |

## Later

| Addition | What needs it | Until then |
|---|---|---|
| Who is subscribed to a key | Presence, typing, and pacing work by whether a thread is being watched | A mutation the page repeats, with a time limit |
| Previews at a host of their own | A dev server on a machine: its absolute paths, cookies and storage need their own origin | No previews |
| Notifications and install, owned by the shell | Push when a thread ends or waits; a sandboxed frame cannot register a service worker | Notices in the app |
| Short-lived signed links the platform issues for one resource | Documents that must be a URL and are too large or too linked to fetch and hand over as a blob (seekable video, a page with relative files) | The app signs its own links on an open route |
| Named actions from the shell to a frame | A rail entry or a shortcut that does something in the app rather than go somewhere (open search, toggle a sidebar) | Rail entries are places only |
| A shareable address for a place in an app, from app-kit | Copy link, open in a new tab | The app builds it from its path |
| Roles beyond owner and member | Do Code's admins | Admins are the owner |
| Callers that are not a browser | A command line, API tokens, webhooks in, an MCP server | None |
| One backend calling another, and following another's topics | Splitting machines or credentials out of Do Code into apps of their own | One backend app |
| Secrets and settings per app, set somewhere other than the command line | Model keys and provider settings: every backend sees the platform's environment today | The environment |
| Counts on rail entries | An inbox count | None, by choice |
| Data migrations for the platform's own store and a rule for apps' | Any change of schema after people have data | An app refuses a store it cannot read |

## Looked at and not needed

| Idea | Why not |
|---|---|
| Browser storage for frames, provided by the platform | A frame has no localStorage. What must survive a reload (drafts, preferences) belongs in the app's own backend, per member; the rest lives in memory |
| Loosening the sandbox (`allow-same-origin`) for workers or storage | A worker loaded by address does not start in a sandboxed frame, but a main-thread fallback or a blob worker does; the sandbox is what keeps an app from the shell's origin |
| A wider schema subset for the catalog | Do Code's operations lower to the present subset mechanically, and the backend still checks its own full schemas |
| Timers and wake-ups from the platform | A backend is a long-lived process and is started again if it exits |
