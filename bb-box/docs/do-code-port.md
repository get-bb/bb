# Porting Do Code into bb box

Do Code is a coding agent that lives on a server: a thread is an agent whose loop runs in the
server on pi-durable, working on machines, with a web app around it. It is being ported into bb
next as a test of whether the platform is powerful enough. This page records what was decided.
What the platform turned out to lack is in [platform-needs.md](platform-needs.md).

Read from Do Code at `f3861796` (2026-12-02). Two surveys were made before any code moved, of
the backend and of the web app; their numbers are the ones below.

## What comes over, and what does not

|                          |                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Comes over               | The durable agents (the thread actor on pi-durable, its queue, tools and history), the 28 built-in features (machines, approvals, git, GitHub, credentials, model sign-ins, skills, memory, schedules, sub-threads and the rest), and the web app                                                                     |
| Removed                  | The plugin system as a way to extend Do Code: the sandboxed runner, installed and repository plugins, extensions, on/off choices (about 8,700 lines). Channels (people and the agent talking in channels and direct messages). Cloudflare support, Litestream and cold eviction. The desktop app and the command line |
| Replaced by the platform | Accounts, sign-in, sessions, workspaces, teams, invitations and roles. One bb box server is one workspace, and it is the platform's: Do Code has none of its own (decision 7)                                                                                                                                         |
| Moves to the shell       | Do Code's outer rail. The shell's rail is modelled on it, built with Astryx like the app, and holds the apps and bb box's settings; an app reaches its own places (Do Code's Search and Settings) from inside its own frame. No counts                                                                                |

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
4. **Threads are single player** (the owner, 2026-12-04). Only a thread's creator acts in it:
   sends, steers, queues, stops, retries, answers, changes its resources, schedules and panels,
   renames, archives, and makes it private or shared. A tree of threads (a thread and the
   sub-threads under it) has one audience, its top thread's: a sub-thread is made in the same
   step as the check that its parent is there, takes its parent's creator and audience, and is
   made private or shared only by changing the top one. A shared thread is one every member reads
   live and changes nothing in; a private one is its creator's alone, and nobody else knows it
   is there. Nobody is invited into a thread. A reader keeps their own marks on it (read or
   unread, pinned, settled, snoozed, watched), and never reaches its machine: a picture a reply
   shows from the machine is only the picture's name to them. A thread is deleted by its
   creator, or a shared one by the server owner too. A thread always acts as its creator: their
   model sign-in, stored credentials, GitHub connection, memory and skills, in its schedules'
   runs, its sub-threads and the app's own work in it alike, and the check of whether to keep
   going (its creator's OpenRouter sign-in, or no check). Before work starts, the creator is
   asked to be still a member, at every point where work is taken up: a send, a queued
   message, a retry or a wake, a word coming back from a plugin, and opening the thread. A
   thread whose creator was removed does not run, and says why; its schedules pause with the
   reason, and removal stops it and the commands it left running. A person has at most 20
   active tasks of their own, and a thread's tasks are deleted with it. A member sees the usage
   of their own threads and the server's limits; the owner sees everyone's. What is told to
   members' pages as it happens follows the same lines: a thread's changes, its tasks and its
   sub-threads only to those who may read it, and a person's use to them and the owner. The
   refusal is "Only <name>, who created this thread, can write in it."
   The worktrees a person's threads make are that
   person's: listed and removed on their own Worktrees page (`git.listWorktrees`,
   `git.removeWorktrees`), never shown to anyone else, the server's owner and a thread's reader
   included. The rules by which the server sweeps them every hour are the owner's to set, and
   the owner's alone to read, with how they last ran: anyone else's list has neither. A
   worktree is only reached through a thread of whoever made it, as them (its own, or another
   of theirs where it was deleted), so the machines they may use decide; nothing is run on a
   computer with no thread behind it. The index keeps a worktree by its computer's id, which a
   rename leaves alone; the name is for showing. A computer that whoever made the worktree can
   no longer use (removed, no longer shared, read-only) leaves it listed as last known, with
   why.
   What is saved about a computer, anywhere, is its id, with its name for showing: a thread's
   worktrees and repositories, a scheduled check's computer, a background command, a secret
   request's file, an access request, a memory place. It is found by the id when it is used,
   through one helper (`machines.find`, `machines.target`, `plugins/machines/saved.ts`), as the
   person it is for; one saved before ids were kept is found by its name once and saved again.
5. **Do Code stands beside Agents until it runs**, then replaces Agents and its UI in the
   package. Done: Agents and its UI were deleted on 2026-12-03.
6. Do Code's admins become the owner. The ported backend stays without Effect. It starts with
   no data from a running Do Code. pi is 1.8.0, with Do Code's patch to pi-ai carried.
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
   owner's. A member changes none of what the server keeps for everyone by hand (its skills,
   memory, connectors, model sign-ins, credentials, tool rules, settings, spend limits, worktree
   rules) and all of her own (`apps/do-code/test/owner-only.test.ts`). Her agent is held to the
   same: in a thread she started it does not change the server's memory or connectors, and says
   so (keep it as hers, or ask the owner), and it asks the owner for a skill. The owner's
   threads, and one no person started, still change them. Until this, the port kept Do Code's personal workspace beside the platform's.
8. **What a page keeps is the backend's.** A frame has no storage of its own, so what Do Code's
   page kept in the browser (drafts, the prompt stash, its own settings and layout) is kept by
   the backend for each member (`users.kept`, `users.keep`), and a page keeps nothing of its own
   across a reload. A draft is written a moment after typing stops, and at once when a send or
   a discard empties it or a file is taken out; a file the backend refused is not kept with it.
   Words typed in the last moment before a reload can be lost: what a page sends as it is left
   does not reach the backend ([platform-needs.md](platform-needs.md)).
9. **Links are Do Code's own, on its open routes.** A picture, a file, a visual, a panel and a
   place to upload to are links Do Code signs for one person and one thing (HMAC with a key
   from the app's secret), served on the app's open routes `/pages` and `/uploads` with no
   session, both read across origins, `/uploads` taking a message's file of up to 25 MB. What a
   link names is read as the person each time, so it stops when their access does. Without a
   good signature every answer is the same 404. A message's picture or an upload can be linked
   as a file to save (`pages.link` with `download`), which is signed into the link. A place to upload to takes one file, of the size
   and type signed into it (a place asked for with no type keeps plain bytes), within ten
   minutes, last byte included, from a person who is still a member when it arrives; a second post to it
   is refused (409), even after the first was deleted. Its bytes are written as they arrive,
   never held whole. A person sends at most 4 uploads at once (a fifth is refused, 429), and has
   at most 200 uploads, and 1 GB of them, that no message took yet: asked when a place is
   given and again when the upload is kept, refused in words (409). An upload no message took
   is kept seven days, as a draft may wait that long with it, and one made only to be saved by
   its link (`uploads.place` with `brief`) an hour; the server's store lets go of what is older
   as it opens and every hour after. From the moment its time is up it is there for nobody,
   swept or not: not read back, not given or served under a link (a link to an upload lasts no
   longer than it does, and a browser keeps it no longer), not sent with a message. One a
   message takes in time is that thread's file from then, kept as any other. What a link names is written in its path base64url, as a picture's path
   holds a `/`, which the platform's open routes refuse escaped. A file is saved under the
   name it was uploaded or sent with (`uploads.place` takes it and signs it into the place),
   cleaned of folders and control characters and at most 200 characters, or under one made up
   from what it is (`picture.png`, `file.pdf`), in `Content-Disposition` (`filename` and
   `filename*`), never in a link's path. What a page keeps is at most 256 KiB a value, and
   4 MiB and 500 values a person, and is checked in the same statement that writes it, as is
   that they are still a member.
   Accepted limits of losing access (the read review's finding 7):
   a removal reaches Do Code from the platform's journal, a moment after it is made, and until
   then a link of the removed member's still opens; a visual, a message's picture and a sent
   file may be kept by the browser that read them for as long as their link lasts, and a
   picture on the creator's machine for a minute (a panel and every refusal are `no-store`);
   and a file already being sent is not cut off in the middle.
   Accepted limits of single player (the single-player read review, findings 3, 4, 5, 6 and 10):
   - A link is a bearer for its minutes, at most fifteen: whoever holds it reads what it names,
     as the person it was signed for, until it runs out. Nothing in a message carries a link;
     the page asks for one when it shows the thing.
   - A picture a reply shows from the creator's machine is kept by its path, so a reader sees
     the latest capture of that path, not the one the reply was made with.
   - `threads.create` with the id of a private thread that exists is refused as taken, which
     says that a thread of that id exists. An id is `thr_` and 12 random characters of 36,
     about 62 bits, so none is guessed over the network.
   - A place to upload to is a bearer too, for its ten minutes: whoever holds it posts the one
     upload it takes, which is kept as the upload of the person it was given to.
   - A removal reaches Do Code within moments (above); a transfer under way finishes, and a
     browser keeps what it read for as long as its link lasts.
   - The server's spending is the server's: every member sees what is left of a shared budget,
     which other members' private threads spend too, and the owner sees the totals by member
     and model, the cost of private threads included, never their titles or content. This is
     the one exception to a private thread being its creator's alone.
   - Two tabs of one person can bring back a draft one of them deleted: what a page keeps is
     the last value written.

## Whoever hosts a server

The owner's threads run real commands on the server's own computer, which Machines enrolls as
soon as she has signed up (a thread sent in the moment it takes to come online waits for it, at
most 20 s): as the user the server runs as, with that user's home, so they can read and
change whatever that user can, bb box's own data folder included. Start bb box as a user of its
own where that is too much, or, where no agent's command should run on the server at all (one
that also runs something else), with `BB_MACHINES_SERVER_COMPUTER=0`: Machines then enrolls
nothing for it and starts no daemon there, and the owner has no computer until she pairs one,
like any member. On a server that had its computer, the record is kept, listed as turned off and
saying why, and nothing runs there: what a start before left running there (its daemon, its
jobs) is stopped as Machines starts, and every call about it is refused in those words. Started
again without the setting, it is the same computer, back where it was. The setting reaches
Machines as any of its own does (`BB_MACHINES_...`, docs/protocol/2-calls.md), in the packaged
install too, and a value other than 1 or 0 keeps Machines from starting, with a sentence that
says so. A member has no computer until one is shared with her (by its owner,
in Machines) or she pairs one of her own; until then her threads have no machine, and the agent
answers in words: a command asked for anyway does not run, and says to pair a computer in the
Machines app, as the thread's card and the new thread's "where" control (No computer, Connect a
computer) do. Once she has one, the same thread works on it. The server's computer turned off is
never the one a new thread is given; a thread that worked there says why nothing runs. Do Code has no shell and no sandboxes of its own. A new thread is given one
of the person's computers by its id, and a folder on it, with its first message
(`threads.send`'s `where.machineId` and `where.path`): it starts there. Otherwise the agent
decides. The computer is bound only by the first message that is taken (one refused, or sent
again, binds nothing), and a later message naming a computer is refused; from then on only the
agent changes it. A thread never moves to another computer by itself: when its computer is
removed, or no longer shared with its creator, a command answers "Nothing ran." with which
computer and why, and the thread's card says the same; shared again, it is the thread's again.
A command for a computer that is offline is not tried: "Nothing ran: <name> is offline.
Nothing runs there until its program is running again." The new thread's picker and the card
say which computers are offline, and whose.

Signing in: an email and a password, and GitHub when the server is started with a GitHub OAuth
app's `BB_BOX_GITHUB_CLIENT_ID` and `BB_BOX_GITHUB_CLIENT_SECRET`. Make the app on GitHub
(Settings, Developer settings, OAuth Apps) with the callback address
`<BB_BOX_URL>/shell/auth/callback/github`, which the server prints as it starts. An OAuth app has
one callback address, so each server needs its own. GitHub does not change who gets in: the
setup link makes the owner, an invitation a member, and nobody else. Neither setting reaches an
app's backend or a build.

## Left out of the first pass

Deferred, not deleted: the code comes over and waits.

| Left out                                       | Until then                      |
| ---------------------------------------------- | ------------------------------- |
| Push notifications                             | Notices in the app only         |
| Do Code's own MCP server, API tokens, webhooks | No calls from outside a browser |
| Profile pictures                               | Initials                        |

Remote MCP connectors came back on Dec 4, once the platform had open routes. They are the
server's, as decision 7 says: every thread uses them, and only the owner changes them. A service
sends a person back from its sign-in to Do Code's open route `/connectors/callback`, which
identifies nobody and so finishes nothing: it sends the browser on to Settings, Skills and
connectors, and the page finishes the sign-in as the person who started it
(`apps/do-code/README.md`, "Connectors"). Before the port the return itself finished it, since
the browser came back with its session. An MCP App's page and its calls
(`connectors.appResource`, `connectors.appCallTool`) are not served: no page here shows one.

Deleted (the cut): what Do Code had of its own for reaching computers, now that Machines holds
them. Its sandboxes (Daytona, Modal, a process on the server), its own pairing and enrolling of
computers, the daemon's link and the routes the daemon called, a thread starting, stopping and
deleting a sandbox of its own, and the previews of a machine's ports, which went through that
link. A kind of computer that comes back comes back as one in Machines. The stand-in computer
the tests work on (`do-code/plugins/test/stand-in-computer.ts`) stays.

Plan mode is cut too (K27, Dec 4): the composer's Build/Plan choice, the mode behind it, the
proposed plan and "Implement plan". Every thread does the work; the agent's to-do list stays.
A thread saved in plan mode opens as any other. A proposed plan it holds is not listed (the
`plans` plugin keeps its id and its document `plans.list`, and lists to-do lists only); the call
that wrote it reads as an ordinary tool call, "Plan", in the work log. The column
`docode_threads.interaction_mode` stays in the database, read and written by nothing.

## Order of work

| #   | Slice                                                                                                                                                                                                                                         | Ends with                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 0   | Carry the backend in and cut Cloudflare, Channels and the plugin system                                                                                                                                                                       | Do Code's own server starts from this repository and its kept tests pass                                    |
| 1   | A thread through the platform; the web app's first cut in the frame                                                                                                                                                                           | Create a thread, run a tool with the echo model, see it live; the Inbox and one thread drawn in the sandbox |
| 2   | Threads as Do Code has them: rename, title, pin, archive, settle, snooze, unread, watch, delete, private and shared, the queue, older messages, drafts and the page's own settings kept by the backend; uploads once the platform signs links | Two members, one private thread, a removal                                                                  |
| 3   | Links and pages: pictures, files, visuals, panels                                                                                                                                                                                             | A signed link that works with no token and stops when access does                                           |
| 4   | Machines: terminal, files, diff, git, paired computers                                                                                                                                                                                        | A thread works in a sandbox; a second computer pairs                                                        |
| 5   | The rest of the agent: credentials, GitHub, memory, skills, schedules (model sign-ins came early, after slice 1)                                                                                                                              | Their tests pass through the platform                                                                       |
