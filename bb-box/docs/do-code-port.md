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
| Replaced by the platform | Accounts, sign-in, sessions, workspaces, teams, invitations and roles. One bb box server is one workspace, and it is the platform's: Do Code has none of its own (decision 7) |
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
   the server's, every member sees it and every member writes in it (sends, steers, stops,
   resumes, answers an approval, uses its queue). Each message still names who wrote it. A
   private thread is its owner's and the people they invite (its collaborators): only they see
   it and write in it. So collaborators matter only for a private thread; inviting someone to a
   shared one is refused. Making a thread private, and deleting it, stay its owner's (deleting
   the server owner's too). A person's memory, credentials, model sign-ins and skills stay their
   own. A person's own model sign-in, stored credentials and GitHub connection serve only what
   they ask: what another member asks in their shared thread runs on the server's sign-in and
   the server's credentials, with none of the owner's (a file of theirs is taken off the
   sandbox first), and is not pushed, opened or tracked on GitHub as them. Their memory and
   skills are read in the threads they start, whoever writes there, as Do Code always did. A
   schedule's runs are its maker's: any member who may read its thread pauses, resumes, runs or
   removes it, and only its maker changes what it does (its prompt and its check). Nothing
   new runs as a member the platform removed: a schedule of theirs fails to start, and says so.
5. **Do Code stands beside Agents until it runs**, then replaces Agents and its UI in the
   package. Done: Agents and its UI were deleted on 2026-12-03.
6. Do Code's admins become the owner. The ported backend stays without Effect. It starts with
   no data from a running Do Code. pi is 1.7.0, with Do Code's patch to pi-ai carried.
7. **No workspace of its own** (the owner, 2026-12-03). Do Code keeps no workspace concept: no
   operation takes or answers a workspace id, there is no list of workspaces, and a person has
   no workspace of their own. Several workspaces will be the shell connecting to several
   servers, and no app will know of it. What Do Code kept for a workspace is kept for the
   server (its store, `stores/server.sqlite`): settings, tool rules, skills, memory, schedules,
   connectors, usage and the spend limits, tokens and webhooks, its model sign-ins. What a
   person keeps is in their own store: their memory, skills, credentials and model sign-ins,
   their defaults (whether a new thread is private, its machine). A person's own space is their
   private threads. Members and roles are the platform's: Do Code keeps no teams, and asks who
   is a member and who the owner is; what only an admin of a workspace could change is the
   owner's. Until this, the port kept Do Code's personal workspace beside the platform's.
8. **What a page keeps is the backend's.** A frame has no storage of its own, so what Do Code's
   page kept in the browser (drafts, the prompt stash, its own settings and layout) is kept by
   the backend for each member (`users.kept`, `users.keep`), and a page keeps nothing of its own
   across a reload.
9. **Links are Do Code's own, on its open routes.** A picture, a file, a visual, a panel and a
   place to upload to are links Do Code signs for one person and one thing (HMAC with the
   backend's secret), served on the app's open routes `/pages` and `/uploads` with no session.
   What a link names is read as the person each time, so it stops when their access does.
   Without a good signature every answer is the same 404.

## Left out of the first pass

Deferred, not deleted: the code comes over and waits.

| Left out | Until then |
|---|---|
| Daytona and Modal sandboxes | A thread works in the built-in shell, a local process sandbox, or a paired computer |
| Previews of a machine's ports | None; they need a host of their own per preview |
| Push notifications | Notices in the app only |
| Remote MCP connectors | None; their OAuth return needs the platform's open routes |
| Uploads over 1 MB | Refused in words at `uploads.place`; the platform's open routes take a body of 1 MB for now |
| Do Code's own MCP server, API tokens, webhooks | No calls from outside a browser |
| Profile pictures | Initials |

## Order of work

| # | Slice | Ends with |
|---|---|---|
| 0 | Carry the backend in and cut Cloudflare, Channels and the plugin system | Do Code's own server starts from this repository and its kept tests pass |
| 1 | A thread through the platform; the web app's first cut in the frame | Create a thread, run a tool with the echo model, see it live; the Inbox and one thread drawn in the sandbox |
| 2 | Threads as Do Code has them: rename, title, pin, archive, settle, snooze, unread, watch, delete, private and shared, the queue, older messages, drafts and the page's own settings kept by the backend; uploads once the platform signs links | Two members, one private thread, a removal |
| 3 | Links and pages: pictures, files, visuals, panels | A signed link that works with no token and stops when access does |
| 4 | Machines: terminal, files, diff, git, paired computers | A thread works in a sandbox; a second computer pairs |
| 5 | The rest of the agent: credentials, GitHub, memory, skills, schedules (model sign-ins came early, after slice 1) | Their tests pass through the platform |
