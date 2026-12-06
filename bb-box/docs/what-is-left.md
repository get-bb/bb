# What is left

What bb box does not do yet, set against the plan it was built from
([design.md](design.md), [layers.md](layers.md),
[platform-vs-apps.md](platform-vs-apps.md)).

## What is built

- **The platform:** sign-in and invitations, running apps, the API router over
  each app's declared API, sandboxed frontends, the shell, pub/sub.
- **Machines:** connect and share computers.
- **One command** to install and start all of it (`package/`).

## The large pieces

In a suggested order. Each is a piece of work of its own, with a design to
settle first.

1. **Installing apps.** Step 1 is built: the set of apps changes while the
   platform runs. Machines comes installed as an ordinary app; the
   owner installs a `.tgz`, replaces an app, goes back to an older version and
   removes an app with its dependents, through the shell's routes, and open
   pages follow. Apps in Settings is built (step 2, piece 10): the owner sees
   the apps and their versions, uploads, goes back, removes, installs again
   and deletes a removed app's data. Push to publish is built (step 2, piece
   11): each app's git repository on the box, a push to `main` installed and
   accepted only if it went live, a clone giving the source back. Builds on the server are built (step 3):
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
3. **More than one workspace.** One server is one workspace. Not built: a
   gateway that spans servers, a person's identity across them, connections a
   workspace can revoke, and a relay for a server that is not reachable.
4. **Desktop and phone.** The shell is a web page. No push notifications, and a
   sandboxed frame cannot raise a system notice by itself.
5. **Moving over.** There is no import from main bb.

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
  worker loaded by address.
- Commands on a computer run as the user who started its daemon, without a sandbox.
  On the server this is the platform's user. Set `BB_MACHINES_SERVER_COMPUTER=0`
  to leave the server's computer out.

**Upkeep**

- No data migrations: an app refuses a store it cannot read.
- An app's secrets and settings come from the environment the platform starts
  in.

## What the platform still needs for its apps

Kept in [platform-needs.md](platform-needs.md) under "Later", each with what
needs it and what stands in today. The ones apps are most likely to need:

- an app's own settings listed in the shell's Settings;
- the members as a topic, in place of a held wait;
- what a frame may load and connect to, declared in its manifest;
- an event's position handed to a frame's handler;
- notifications owned by the shell.

## Not proven yet

- GitHub sign-in against the live provider. The tests use a stand-in.
- Safari on a Mac or a phone. The checks run Chromium, Firefox and Playwright's
  WebKit on Linux.
- A workspace with more than a handful of members.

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
- Link icons through an outside favicon service, or none.
