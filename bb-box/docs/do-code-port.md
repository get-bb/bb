# Porting Do Code into bb box

Do Code is a coding agent that lives on a server: a thread is an agent whose loop runs in the
server on pi-durable, working on machines, with a web app around it. It is being ported into bb
next as a test of whether the platform is powerful enough. This page records what was decided.
What the platform turned out to lack is in [platform-needs.md](platform-needs.md).

Read from Do Code at `f3861796` (2026-12-02). Two surveys were made before any code moved, of
the backend and of the web app; their numbers are the ones below.

## What comes over, and what does not

| | |
|---|---|
| Comes over | The durable agents (the thread actor on pi-durable, its queue, tools and history), the 28 built-in features (machines, approvals, git, GitHub, credentials, model sign-ins, skills, memory, schedules, sub-threads and the rest), and the web app |
| Removed | The plugin system as a way to extend Do Code: the sandboxed runner, installed and repository plugins, extensions, on/off choices (about 8,700 lines). Channels (people and the agent talking in channels and direct messages). Cloudflare support, Litestream and cold eviction. The desktop app and the command line |
| Replaced by the platform | Accounts, sign-in, sessions, workspaces, teams and invitations. One bb box server is one workspace |
| Moves to the shell | Do Code's outer rail. The shell's rail is modelled on it, built with Astryx like the app, and holds the apps and bb box's settings; an app reaches its own places (Do Code's Search and Settings) from inside its own frame. No counts |

## Decisions

1. **One backend app first.** Do Code's features land in one app, as parts of one backend.
   Machines and credentials may become apps of their own later.
2. **Backend and frontend become two apps eventually.** For now the web app is served from
   the same app as its backend and the operations it calls are private to it: there are 161 of
   them, shaped for this one page, and a public API only grows. Build so that the split stays
   a small step: the page reaches the backend only through the declared API and topics, never
   by anything the two share in private.
3. **The in-process kernel stays for now.** The built-in features are written against an
   internal registry (contracts, realms, hooks, slots, documents), with about 360 call sites.
   It has no sandbox in it and is kept as the backend's structure. Flattening it is a later
   step, if at all.
4. **Who sees a thread, and who writes in it.** A thread that is not private is shared: it is
   the workspace's, every member sees it and every member writes in it (sends, steers, stops,
   resumes, answers an approval, uses its queue). Each message still names who wrote it. A
   private thread is its owner's and the people they invite (its collaborators): only they see
   it and write in it. So collaborators matter only for a private thread; inviting someone to a
   shared one is refused. Making a thread private, and deleting it, stay its owner's (deleting
   an admin's too). A person's memory, credentials, model sign-ins and skills stay their own.
   A person's own model sign-in serves only what they ask: what another member asks in their
   shared thread runs on the workspace's sign-in, or not at all.
5. **Do Code stands beside Agents until it runs**, then replaces Agents and its UI in the
   package. Done: Agents and its UI were deleted on 2026-12-03.
6. Do Code's admins become the owner. The ported backend stays without Effect. It starts with
   no data from a running Do Code. pi is 1.7.0, with Do Code's patch to pi-ai carried.

## Left out of the first pass

Deferred, not deleted: the code comes over and waits.

| Left out | Until then |
|---|---|
| Daytona and Modal sandboxes | A thread works in the built-in shell, a local process sandbox, or a paired computer |
| Previews of a machine's ports | None; they need a host of their own per preview |
| Push notifications | Notices in the app only |
| Remote MCP connectors | None; their OAuth return needs the platform's open routes |
| Do Code's own MCP server, API tokens, webhooks | No calls from outside a browser |
| Profile pictures | Initials |

## Order of work

| # | Slice | Ends with |
|---|---|---|
| 0 | Carry the backend in and cut Cloudflare, Channels and the plugin system | Do Code's own server starts from this repository and its kept tests pass |
| 1 | A thread through the platform; the web app's first cut in the frame | Create a thread, run a tool with the echo model, see it live; the Inbox and one thread drawn in the sandbox |
| 2 | Threads as Do Code has them: queue, steer, stop, private threads, uploads | Two members, one private thread, a removal |
| 3 | Links and pages: pictures, files, visuals, panels | A signed link that works with no token and stops when access does |
| 4 | Machines: terminal, files, diff, git, paired computers | A thread works in a sandbox; a second computer pairs |
| 5 | The rest of the agent: credentials, GitHub, memory, skills, schedules (model sign-ins came early, after slice 1) | Their tests pass through the platform |
