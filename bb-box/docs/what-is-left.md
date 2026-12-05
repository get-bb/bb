# What is left

What bb box does not do yet, set against the plan it was built from
([design.md](design.md), [layers.md](layers.md),
[platform-vs-apps.md](platform-vs-apps.md)). Written 2026-12-04, when the first
pass ended: the platform, Do Code and Machines run from one command and one
person has used them end to end.

## What is built

- **The platform:** sign-in and invitations, running apps, the API router over
  each app's declared API, sandboxed frontends, the shell, pub/sub.
- **Do Code** as an app: durable agents and its page, without its plugin system
  and Channels.
- **Machines** as an app: the computers a thread runs on, each with a daemon.
- **One command** to install and start all of it (`package/`).

## The large pieces

In a suggested order. Each is a piece of work of its own, with a design to
settle first.

1. **Installing apps.** Step 1 is built: the set of apps changes while the
   platform runs. Do Code and Machines come installed, as ordinary apps; the
   owner installs a `.tgz`, replaces an app, goes back to an older version and
   removes an app with its dependents, through the shell's routes, and open
   pages follow. Apps in Settings is built (step 2, piece 10): the owner sees
   the apps and their versions, uploads, goes back, removes, installs again
   and deletes a removed app's data. Push to publish is built (step 2, piece
   11): each app's git repository on the box, a push to `main` installed and
   accepted only if it went live, a clone giving the source back. An agent in Do Code
   that deploys is built (step 2, pieces 6, 7 and 9): a thread's commands are
   given the box's address and a token for the thread's person, a thread
   pushes an app with plain git, and every thread has the box's MCP tools to
   find the app's API and call it. Builds on the server are built (step 3):
   an app's `app.json` says how it is built, and a push, an upload or the raw
   route builds it in the new version's folder before it is checked and
   started, with the output shown to whoever waits and kept with the version.
   Not built: a command on the server's machine (step 3), previews, a
   repository for an uploaded app, and who but the owner may clone (step 4);
   a sandbox for builds, and pruning npm's cache. This is what
   makes it a platform and not one product. The plan, and what of it is built,
   is in [installing-apps.md](installing-apps.md).
2. **Callers that are not a browser.** No command line and no webhooks in. A
   token that acts as a person, which an app's backend asks for, reaches the
   public APIs over HTTP and over the box's MCP server (`/mcp`, three tools
   made from the catalog, step 2 of installing apps), and so does a token a
   person makes for themselves in Settings, Tokens, for git, an MCP client or a
   script. An MCP client outside the box (Claude, Claude Code, Cursor, ChatGPT)
   signs in with OAuth on `/mcp` alone, and the person approves it on a page of
   the shell. Not built: a narrower reach a person chooses, for a token or for a
   client they approve (both reach every public API as the person; a choice
   would go on the approval page and in the grant's row, `oauth_grants`).
3. **Agents beyond a coding thread.** The platform has no idea of an agent: Do
   Code's lives inside Do Code. Not built: agent kinds as configuration,
   standing agents that outlive a thread, triggers (schedules, Slack, webhooks),
   and browser or screen use on a computer.
4. **CLI agents on a computer.** Running Claude Code or Codex there, as bb does
   today, has no place yet. Every loop runs on the server.
5. **More than one workspace.** One server is one workspace. Not built: a
   gateway that spans servers, a person's identity across them, connections a
   workspace can revoke, and a relay for a server that is not reachable.
6. **Desktop and phone.** The shell is a web page. No push notifications, and a
   sandboxed frame cannot raise a system notice by itself.
7. **Moving over.** Nothing imports threads or settings from bb or from Do Code.

## Smaller, known gaps

**Access**

- Roles are owner and member. No admins, no grants per app, no groups.
- Email and password, and GitHub when its OAuth app is set: no other sign-in
  providers, no password reset, no verified email. GitHub's verified email is
  used only to make an account; who a person is, there, is their GitHub user id.
- A person who signed up with GitHub has no password and cannot set one, so
  GitHub stays their only way in. GitHub works only from the public address
  (`BB_BOX_URL`), the one its OAuth app sends people back to; a name in
  `BB_BOX_HOSTS` gets a sentence pointing there.
- Organisations and teams on GitHub decide nothing: an account still needs the
  setup link or an invitation.
- An MCP client signs in on the public address (`BB_BOX_URL`) only, and only
  when the box is reachable from the internet for clients that call from their
  own servers (Claude on the web and desktop, ChatGPT): a box on a home network
  or a tailnet works with Claude Code, Cursor and other clients that run on the
  person's computer. A question the person has not answered, and a code not yet
  turned in, are kept in memory: a restart loses them, and the client asks again.
- A client's name and where it sends the person back to are its own word,
  shown as that. The box does not check a client known by registration against
  anything, and a client known by its document is only as trusted as the site
  that serves it. Only public clients (no secret, no signed assertion): ChatGPT
  offers one and is taken without it.
- The MCP server speaks the protocol up to revision 2025-11-25, which clients
  use; 2026-07-28 is not offered yet.
- A workspace's owner cannot see a member's private threads.

**Isolation**

- Only frontends are sandboxed. A backend runs as the platform's user, can read
  its data folder and its signing key, and listens on a loopback port anyone on
  the machine may call (a short-lived caller token stands in the way).
- A backend is ready when its port answers `GET /bb/health`, and nothing in
  the answer says it is the backend's. A program that takes the port in the
  moment between the platform finding it free and the backend listening there
  is sent the app's calls, caller tokens with them, until the backend gives up
  and exits (the platform then starts it on another port). Closing it means
  the answer must prove who gives it: a change to the protocol, and to every
  backend already installed.
- A frontend has no origin of its own, so no `localStorage`, service worker or
  worker loaded by address. Do Code keeps what a page stores through the
  platform.
- Cloud sandboxes (Daytona, Modal) and port previews are not carried over from
  Do Code.
- Nothing confines a thread's commands on a computer: they run as the user its
  daemon runs as. On the server's own computer that is the platform's user,
  unless bb box is started with `BB_MACHINES_SERVER_COMPUTER=0`, which leaves
  that computer out ([do-code-port.md](do-code-port.md), "Whoever hosts a
  server").

**Upkeep**

- No data migrations: an app refuses a store it cannot read.
- An app's secrets and settings come from the environment the platform starts
  in.
- The column `docode_threads.interaction_mode` is left in Do Code's database,
  unread, since plan mode was cut.

**Do Code, left out of the port**

- Do Code's own MCP server, API tokens and webhooks.
- A connector's MCP App (a page of the service's own for a tool's result): the backend keeps
  it, no page shows it.
- Profile pictures. Push notifications.
- The credentials pages wait on a decision: they matter mostly for sandboxes.

**The page**

- A draft over the browsers' 64 KB keepalive limit, typed just before leaving
  the page, can be lost. So can words typed after five idle minutes and
  followed by a reload within half a second.

## What the platform still needs for its apps

Kept in [platform-needs.md](platform-needs.md) under "Later", each with what
needs it and what stands in today. The ones Do Code and Machines feel most:

- an app's own settings listed in the shell's Settings;
- the members as a topic, in place of a held wait;
- what a frame may load and connect to, declared in its manifest;
- an event's position handed to a frame's handler;
- notifications owned by the shell.

## Not proven yet

- Signing in to a real model provider and to GitHub. Everything was built and
  checked against an echo model and fakes.
- Safari on a Mac or a phone. The checks run Chromium, Firefox and Playwright's
  WebKit on Linux.
- A workspace with more than a handful of members, or with months of threads.

## Checks

- The repository's CI runs bb box's checks in Chromium on Linux only
  ([checks.md](checks.md), "In CI"). Firefox, WebKit and the long-running
  tests are still run by hand on one machine.
- The repository's rule that tests observe processes by handle, not by PID
  (`scripts/check-test-process-identity.mjs`), skips this folder. Its tests
  signal by PID in 64 places across 23 files, and the helpers the rule points
  to (`@bb/test-helpers`) are in the other workspace.

## Decisions waiting

- "Machines" or "Computers" for the app's name. Both words are in use.
- Whether a member's agent may change what the whole server shares (skills,
  memory, places, connectors). Today only the owner's may.
- Who pays for a shared thread's model use, and who can see the spending.
- What removing a member removes: their threads, their computers, or neither.
- Whether the owner may delete a thread a member shared.
- Link icons through an outside favicon service, or none.
