# Installing apps

How a workspace's set of apps changes while the platform runs: installing an
app, replacing it with a new version, going back to an older one, and removing
it. This is the first of the large pieces in [what-is-left.md](what-is-left.md).
Written 2026-12-04. Steps 1 and 2 and the builds of step 3 are built (below,
with what was decided as they were built); the rest is the plan.

The earlier box prototype (`~/projects/box`, `docs/shape.md` there, idea 5) is
the reference: every app a git repository on the server, a push built before
it is accepted, numbered versions, rollback, previews. This page says what is
taken from it, what is not, and in which order.

## Decided

Decided with the owner of the project on 2026-12-04.

- **Do Code and Machines are ordinary apps that come installed.** Nothing in
  the platform names them. They can be replaced, rolled back and removed like
  any other app.
- **Removing an app removes every app that depends on it**, after a warning
  that names them. It is transitive.
- **The server builds from source.** An app may arrive as source with build
  commands in its manifest; the server runs them before the version can go
  live (step 3).
- **An agent in Do Code can deploy an app to the bb box it runs on.** That is
  the goal of steps 1 and 2.
- **A public API reached with a token, and an MCP server made from the
  catalog.** Both, with discovery. Installing is one API among the others.
- **No size limit on an install.** Only the owner installs, and is trusted.
- **Only the owner installs.** A backend runs as the platform's user and can
  read its data folder and signing key ([slice-1.md](slice-1.md), "left
  out"), so installing an app means trusting its code.

## Words

- **An app** is known by its `id`. It has versions, one of which may be live.
- **A version** is one folder that follows
  [protocol/1-manifest.md](protocol/1-manifest.md), numbered from 1 for each
  app. Its number never changes and is never reused.
- **Live** is the version the platform runs and serves. An app with no live
  version is **removed**.
- **An app that comes with bb box** is a folder in the package (or in the
  folder `BB_BOX_APPS` names). Every other app was **installed by the owner**.

## Where things are

```
<package>/apps/<id>/              an app that comes with bb box, run in place
<data>/versions/<id>/<n>/         version n of an app the owner installed
<data>/apps/<id>/                 the app's own data, as today
<data>/platform.sqlite            which apps there are, their versions, which is live
<data>/git/<id>.git/              an app's git repository, once something was pushed to it
<data>/git-hooks/                 the hook every push runs, written by the platform at start
```

An app that comes with bb box is **run in place**, not copied. It has one
version whose files are the package's, and updating bb box updates it. In a
checkout its folder holds source and links to the workspace's packages, which
a copy would break; in the package, Do Code is about 40 MB, which a copy per
start of a fresh data folder would make slow.

What the owner installs is copied into the data folder, one folder per
version, so that going back is possible and the platform never runs files
somebody else can change under it.

## At start

For each folder of apps that come with bb box:

| What the platform knows of the id                    | What happens                                                                                               |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Nothing                                              | It is installed: one version, "came with bb box", live.                                                    |
| Its live version is the one that came with bb box    | Nothing to do: the files are the package's, so an update of bb box is already in place.                    |
| The owner put a version of their own live            | Left alone. The version that came with bb box stays in the list, and the owner can go back to it.          |
| Removed                                              | Left removed. The owner can install it again from the list.                                                |
| A folder that is gone (an id the package had before) | The version that came with bb box is marked gone. If it was live, the app is removed, with its dependents. |

`BB_BOX_APPS` keeps its meaning under a new name: the folder of apps that
come with this bb box. The platform's tests use it as before.

A fresh data folder therefore starts with Do Code and Machines installed, by
the same code that installs anything else.

## Installing and replacing

One operation takes a folder (packed as a `.tgz`) and makes it a version:

1. **Unpack** into a folder of its own under `<data>/versions/<id>/`. Refused:
   a link of any kind, an absolute path, a path with `..`, anything that is
   not a file or a folder. **There is no limit of size**, of the archive, of
   what it unpacks to, or of how many files it holds: only the owner installs,
   and the owner is trusted; a mistaken upload costs disk, which removing the
   version gives back. So the archive is unpacked as it arrives, never held in
   memory: a large app costs disk, not memory. A disk that fills, or an upload
   that stops arriving (nothing for 30 seconds; there is no limit on how long
   the whole takes), is one sentence, and the half-written folder is removed.
2. **Build**, if the manifest has build commands (step 3, "Builds", built):
   in the version's own folder, before anything the build may make is
   looked at.
3. **Check** the manifest and the catalog, by the rules of protocol page 1.
4. **Check it against the workspace:**
   - its API's name is not served by another app;
   - every API it `uses` is served by an installed app, or by itself;
   - when it replaces a version: it still serves every API another installed
     app uses, under the same name, with every public operation and topic the
     old catalog had (an API only grows, page 1). The schemas themselves are
     not compared.
5. **Go live**, below.

The same files as the live version (by a digest of the unpacked folder) are
not a new version: the answer says it is already live.

A version that fails any of 1 to 4 is refused with one sentence that names
the file and the problem, and nothing changes. Its folder is removed.

### Going live

Box started the new process beside the old one and switched over, so no
request was dropped. bb box does not, because both would hold the same data
folder at once: Do Code's durable agents and its database have one owner
(the platform itself refuses a second copy on its own data folder for the
same reason).

So, for an app with a backend:

1. The old backend is stopped, given its `stopSeconds`.
2. The new one is started, with the app's data folder and secret unchanged.
3. Calls in between are answered as they are whenever a backend is starting
   (protocol page 3, "A backend's state").
4. If the new backend does not answer `GET /bb/health` in time, it is
   stopped, the old version is started again, and the new one is refused with
   what its process printed.

An app with only a frontend goes live at once.

Going back to an older version is the same operation with a version that is
already there. There are no data migrations
([what-is-left.md](what-is-left.md), "Upkeep"): an older version that cannot
read what a newer one wrote refuses to start, the platform puts the newer one
back, and says so.

### What open pages see

- **The rail** gains, loses or renames the app without a reload. The shell
  waits on the list of apps as it waits on the members today.
- **A frame of an app whose live version changed** is loaded again. Its
  frontend and private API are deployed together (design.md, "The rule"), so
  an old page must not go on calling a new backend.
- **A frame of a removed app** is closed, and the shell shows the workspace's
  first page.
- **Every other frame** is told the workspace's APIs changed (`apis`, in
  [platform-needs.md](platform-needs.md) under "Later", now built).
- **Event connections and held calls** of a version that is no longer live
  end as they do when a backend stops.

## Removing

Removing an app stops its backend, takes it out of the rail and the router,
and deletes its versions' files. **Its data folder is kept**, and so is its
git repository: installing the app again, or a push to it, finds them. Deleting
the data is a separate act, named as such, and deletes the repository too.

**Dependents go with it.** An app depends on another when it `uses` an API
the other serves. Removing Machines removes Do Code, and whatever uses Do
Code's API. The page warns with the full list before it asks.

A caller that is not the page must name the list: the request carries the ids
it expects to be removed with the app. If that is not exactly the current
list, it is refused and answered with the current one. Nothing cascades by
accident from a script or an agent.

An app that comes with bb box can be installed again from the list after it
is removed.

## What the platform keeps

Two tables in `platform.sqlite`:

- **apps:** the id, the live version (none when removed), when it changed and
  who changed it.
- **versions:** the app, the number, where it came from ("came with bb box",
  uploaded, the command, a push), who installed it and when, a digest of its
  files, whether it is ready, refused or gone, and the build's output.

Old versions of an app the owner installed are pruned: the live one and the
four newest others are kept (newest, not the four numbered below the live
one: after going back to version 2 of 7, versions 3 to 7 are still there to
go forward to).

## Steps

### Step 1: the set of apps changes while the platform runs

- The registry of apps, in the database, with the rules "At start" above.
- Install, replace, go back, remove (with dependents), owner only, as routes
  the shell calls: a `.tgz` in, a sentence out.
- Backends started, swapped and stopped at runtime.
- The rail and open frames kept current.
- Tests: an app installed into a running platform is called and shown; a
  replacement serves the new files and the new backend; a version that does
  not start leaves the old one serving; removal takes dependents and keeps
  data; a restart finds the same set; a removed app that comes with bb box
  stays removed.

No page in Settings in step 1 (step 2 added it, piece 10), and no build. Installing is written as the
platform's own service with thin routes over it, so that step 2 can offer the
same operations as an API.

**Built.** `platform/src/installs.ts` is the service (list, dependents,
install, make live, remove, install again); `platform/src/unpack.ts` reads the
archive; `platform/src/http/shell.ts` has the routes:

| Route                                         | What it does                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /shell/apps?after=&wait=`                | Every member: the rail's apps, each with its live `version`; waits up to 25 s for the list to change |
| `GET /shell/apps/installed`                   | Every app, its versions (newest first) and its dependents                                            |
| `POST /shell/apps` with a `.tgz`              | Installs it: a new app, or a new version of the app its `app.json` names, live                       |
| `POST /shell/apps/<id>/live` `{ "version" }`  | Makes a version that is there live                                                                   |
| `POST /shell/apps/<id>/again`                 | Makes the version that came with bb box live again                                                   |
| `DELETE /shell/apps/<id>` `{ "with": [ids] }` | Removes it and exactly the dependents named; `409 Conflict` with `removes` (the list) if not         |
| `DELETE /shell/apps/<id>/data`                | Deletes a removed app's own data folder, for good; `409 Conflict` while it is installed (step 2)     |

All but the first are the owner's, with the shell's cookie and origin. Each
answers `{ app, version, message }`, or a refusal of one sentence:
`InvalidInput` (400) for the archive, the manifest and the checks against the
workspace, `NotLive` (422) for a version whose backend did not answer, with
what it printed after "It printed:", `TimedOut` (408) for an upload that
stopped arriving, `Conflict` (409) for a removal that named another list.

Decided as it was built:

- **No limit of size** (the owner's decision, after the brief asked for one):
  see "Installing and replacing", step 1. The upload is read as it arrives and
  unpacked into a folder of its own before the operation waits its turn, so a
  second upload never stalls behind a first that is going live.
- **The apps of the apps folder are taken as they are at start.** A fresh app
  there is installed without the checks against the workspace, only refused
  if an app the owner installed already serves its API. Apps there may use an
  API nothing serves, or each other's (the platform's tests do both), as they
  could before installs. Installed by upload, two apps that use each other
  cannot both go in: the first is refused for using an API nothing serves.
- **"Gone" waits for a readable apps folder.** If a folder of the apps folder
  is refused at start, no app is marked gone that start: the refused folder
  may be the one.
- **A version that does not go live** is recorded as refused, with the
  sentence and what its backend printed, and its files are deleted; its number
  is used. Going back to a version that then does not start leaves that
  version as it was (ready), since it may start another time. The answer waits
  until the version before is routed again (or has had the 30 s any start has),
  so "is live again" is true when it is said.
- **A version being tried can call.** Its backend may call other apps while it
  starts, before it is live; those calls are checked against its own manifest
  (`uses`), not the live version's.
- **One operation at a time**, and once begun it runs to its end even if the
  person who asked has gone, so there is never half a change.
- **A removed app's frames** are closed by the shell; their event connections
  are also ended by the platform, with `NotFound`, and no new token is given
  for it.
- **A digest for uploads only.** A version that came with bb box has none (its
  files are the package's and change with it), so uploading the same files as
  it makes a new version.
- **A removed app the owner installed leaves the list** (nothing of it is
  left to make live) once its data is deleted (step 2: until then it is
  listed, for Delete data), but its record stays, so installing it again
  numbers its version after the last.
- **The archive** holds the app's folder at its top, or inside one folder
  (`package/`, as `npm pack` makes it).

### Step 2: the public API, tokens and MCP, and an agent that deploys

The goal: in a Do Code thread, the owner asks the agent to build an app and
deploy it to the bb box the thread runs on. It appears in the rail, and the
agent calls it to see that it works.

Decided with the owner of the project on 2026-12-04: a public API reached
with a token and an MCP server made from the catalog are both needed, and are
the point of bb box. So there is one identity, two ways in, and one catalog.
The survey behind this is kept outside the repository
(`step-2-survey.md`, with file and line for each finding).

**Built already, beside step 1:**

- **A starter app, app-kit as two single files, and the guide**
  (`packages/starter/`): what an agent with only Node starts from. The guide
  has marked gaps for what the pieces below add.
  Since made an example worth copying: a finished small Notes (several
  lines, edit and delete your own, the owner deletes any after a dialog,
  times in words, live through a topic `changes`, every state drawn), its
  data in `node:sqlite` with a list of changes counted by the file, so an
  older version refuses newer data and stops at start. The kit for a page
  grew `bb-box.js` (small helpers) and Inter beside `bb-box.css`, which now
  draws as Settings does, on a phone too. The guide has how a page looks,
  how its code is laid out, and what a thread can check. Departures from the
  first starter: a note's `by` became `author` (`id`, `name`) with
  `createdAt` and `editedAt`; the list is newest first; an empty note is
  refused by the backend (`Blank`) rather than by the schema's `minLength`,
  so that one sentence says it for "" and for spaces alike.
- **Remote MCP connectors back in Do Code:** tools from outside MCP servers,
  added in Do Code's settings.

**The pieces, in order:**

1. **Descriptions in the catalog.** An API, an operation, a topic, a raw
   route and a schema may carry a `description`, so that discovery has words
   to show.
2. **The platform's own API, `app.bb.box`,** served by the platform itself
   (the app id `box` is already its own, page 1): the list of apps and
   versions, make a version live, remove (naming the dependents), install
   again, the guide, and a raw route that takes the `.tgz`, with no size
   limit and a deadline only for a body that stopped arriving. One
   permission, `install`, granted to the owner; the guide is any member's.
3. **A token that acts as a person.** A backend asks the platform for one
   for a member it serves. It lasts an hour, ends when the member is removed,
   is told to apps as a call made by an agent, and never works on the
   shell's own routes. A person also makes one in Settings for tools outside
   the box (piece 12).
4. **Reach.** A token reaches the public operations of the APIs its app
   `uses`. An app may ask to use every public API in the workspace
   (`"uses": ["*"]`), which is never counted as a dependency and is shown to
   the owner when the app is installed. Do Code asks for it, so that an agent
   can call an app it has just deployed. Do Code's own operations are
   private and stay out of reach.
5. **Discovery over HTTP:** a route that lists the APIs a caller may use,
   with their descriptions and, for each operation, whether the caller holds
   its permission.
6. **In a thread:** every command the agent runs is given the box's address,
   the workspace and a token as variables, only on a computer the thread's
   person owns. A built-in skill says how to discover, call and deploy with
   `curl`. Deploying is the packed folder sent to the raw route from the
   computer.
7. **The end-to-end test,** with the echo model: a thread fetches the
   starter, renames it, packs it and deploys it; it is listed, called and
   served. A member's thread is refused with the owner sentence. This is the
   goal.
8. **The box's MCP server** at `/mcp`, made from the catalog, taking the same
   tokens: three fixed tools that list the APIs, describe one, and call an
   operation. **Built** (`platform/src/mcp.ts`, `platform/src/http/mcp.ts`;
   page 2, "Over MCP"): `list_apis`, `describe_api` and `call_operation`, in
   the platform's process, made from `apis`, the catalog route and the
   router's own call (now `platform/src/calls.ts`, shared by both). Decided
   as it was built: the protocol part is written in the platform (five
   methods of stateless JSON-RPC), not taken from the official SDK, whose
   server would bring a web framework and a schema library; the SDK's client
   and pi-mcp's test it. Stateless: one message a request, answered as JSON,
   no session, no stream (`GET` and `DELETE` are `405`). Only a token that
   acts as a person is taken: a frame's token and a backend's own are `401`.
   Any `Origin`, as on `/api`: the `Host` guard keeps out another name's
   page, and a browser never sends the token by itself. A refusal is a tool
   result marked as an error, with HTTP's body and a text that names it,
   never a protocol error. Describing an API the token's app does not use is
   allowed, as reading its catalog is, and says it is not held and why.
9. **Every Do Code thread connected to it,** with the thread's token.
10. **Apps in Settings:** the list, versions, go back, remove with the
    warning, install again, delete data. The owner sees and undoes what an
    agent did. **Built** (`platform/shell/src/Apps.tsx`): a section of
    Settings only the owner sees. Installed apps, each with its icon, its
    live version and where that came from (with bb box, or installed by whom
    and when), a mark on one that may use every public API when the list
    says so, and Versions and Remove. Versions, newest first, each with where
    it came from, Live, Refused (the platform's sentence, and what was
    printed behind a disclosure) or Files deleted, and Make live on one that
    is ready. **Upload on the page** (a `.tgz`, sent as it is read from the
    disk), with the answer as the platform gives it; it was step 3's. Remove
    asks first and names every app removed with it; if that list changed
    before the click, the route's `409` is shown as the question again with
    the new list. Removed apps are listed apart: Install for one that came
    with bb box, Delete data for one whose data is kept (a dialog that says
    it cannot be undone). The section is read again whenever the shell's
    list of apps changes, and after each change made in it; while a change
    of an app made here is under way its row says so and its buttons wait.
    On a phone a row's actions are its menu. The platform gained one route
    and the list one field: `DELETE /shell/apps/<id>/data` (table above),
    and `dataKept` on each app of `GET /shell/apps/installed`, which now also
    lists a removed app the owner installed while its data is kept.

11. **Push to publish.** Decided with the owner of the project on
    2026-12-04, and moved here from step 4: every app may have a git
    repository on the box, at `<box>/git/<app id>.git`, taking the same
    tokens. A push to `main` installs the pushed commit as an upload of the
    same files would, and is accepted only if that version goes live: the
    platform's sentence comes back in the push's own output, and a refusal
    rejects the push with what the app printed. A first push to a name makes
    the repository. A clone gives the source back, so a later thread, on
    another computer, can change an app it did not write. Only the owner
    pushes and clones, for now. What is pushed is what runs: nothing is built
    on the server until step 3, so an app with dependencies carries them or
    has none, as the starter has none. (Step 3's builds are now built: an
    app whose `app.json` has `build` is built on the server.) This is the way the skill teaches an
    agent to deploy; the raw route that takes a `.tgz` stays, under the Apps
    page's upload and for a computer without git.

12. **A person's own token, made in Settings.** Moved here from step 4: so
    that the owner can `git push` from their own laptop, point an MCP client
    at the box and call the API from a script, a member makes a token for
    themselves in Settings, Tokens. It acts as them, with their permissions,
    on the API, `/mcp` and `/git`, through the same checks as a thread's
    token, reaching every public API; it is listed, shown once and ended.

**Built: pieces 1 to 5** (the platform's half; protocol pages 1 and 2 have
the contract):

- **Descriptions** on an API, a permission, an operation, a topic, a raw
  route and any schema (`description`, never checked against a value), in
  app-kit's `s.*` and `defineApi` too.
- **`app.bb.box`** (`platform/src/box/`): an app with id `box` in the live set
  from the start, with no folder and no backend, answered in the platform's
  process. Operations `apps.list`, `apps.makeLive`, `apps.remove`,
  `apps.installAgain`, `guide`; raw routes `/install` (POST a `.tgz`),
  `/starter.tgz` and `/guide.md`. Permissions `read` (members) and `install`
  (the owner). The guide is served with this box's addresses filled in.
- **A token that acts as a person** (`platform/src/tokens.ts`): a backend asks
  with `POST /bb/token` `{ member, label }` and ends them with
  `POST /bb/token/revoke` `{ label }`; a row each in `agent_tokens`.
- **Reach and `"uses": ["*"]`** (`mayUseApi` in `platform/src/apps.ts`, one
  rule for the router, raw routes, frames and tokens).
- **Discovery:** `GET /api/w/<workspace>/apis` (`platform/src/discovery.ts`).

Decided as they were built:

- **The platform's API is an app in the set,** not a set of routes beside it:
  the same seven checks, the same catalog route, the same discovery, and
  `uses` can name it. It cannot be removed.
- **A token is a signed token and a row.** The row makes revoking by label,
  ending with the app and ending with the member exact, and lets an end hold
  across a restart. An app that is removed ends its tokens for good: the same
  app installed again does not bring them back.
- **A token reaches more than the API and raw routes:** also the event
  connection and its subscriptions, the members route and raw WebSockets, all
  with the same checks (public items only). Never the shell's routes or the
  backends'.
- **Calls in flight are capped per token** (2,000, as for one start of a
  backend), and its raw and event connections count as a sign-in's do.
- **Private items are never a token's,** not even its own app's: an agent
  reaches what any app could, as the person. Do Code's own operations stay
  out of reach of its threads.
- **The catalog route leaves out what a caller could never call:** private
  items, for anyone but the serving app's own frame and backend. Any caller
  may still read any API's catalog.
- **`apis` says why** a caller does not hold an item (`refusal`, the sentence
  the call would get), not only that it does not.
- **The list of apps says `usesEveryApi`**, for the Apps page to show.
- **The guide as served drops a line that is only a `{{TODO: ...}}`,** so the
  gap Do Code still has to fill (a thread's variables) is never shown.

**Accepted knowingly:**

- An owner's thread can install code that runs as the platform's user, and
  nothing asks the owner first. The Apps page is how it is undone. Over
  plain HTTP, Do Code's tool rules see a shell command, not "install".
- The token works from any address until it ends.
- The token is in the environment of commands on the person's own computer.
  It is masked in what commands print, but a command that encodes it gets
  past the mask.

**Built: pieces 6 and 7** (Do Code's half; `apps/do-code/src/box.ts`, its
README's "The bb box from a thread"):

- **Do Code's manifest** has `"uses": ["*", "app.bb.docode", "app.bb.machines"]`:
  the two it named stay dependencies. A thread's token reaches every public
  API, never Do Code's own operations, which are all private.
- **Every command the agent runs on a computer** (the bash tool, a command
  left running, whatever another plugin runs there) is given `BB_BOX_URL`
  (the box's public address) and `BB_BOX_WORKSPACE`; on a computer of the
  thread's person's own (the server's computer is the owner's), also
  `BB_BOX_TOKEN`, a token that acts as that person, and git's configuration
  from the environment (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`,
  `GIT_CONFIG_VALUE_<n>`) with `http.<BB_BOX_URL>/git/.extraHeader` set to
  `Authorization: Bearer <token>`, so a plain `git clone` or `git push` there
  carries it and nothing else does. A command's own git entries are kept as
  they are and these are added after them. Through the credentials plugin's
  `credentials.source`, so the token is masked in what commands print and in
  every tool result, as `‹BB_BOX_TOKEN›`.
- **The person is the thread's creator,** the one it acts as, never whoever
  looks at it. On a computer someone else shared with them there is no token.
- **One token per thread,** labelled `thread <id>`, asked for at the first
  command that needs it and given again while more than half its hour is
  left, then a new one. Every token of a thread is revoked by its label when
  the thread is deleted or archived; one brought back from the archive asks
  anew. A thread never changes hands in Do Code, so nothing is revoked for
  that.
- **The skill `bb-box`,** shipped with Do Code through `skills.source`,
  offered in every thread whose computer runs real programs: the three
  variables, the list of what may be called, calling an operation, and that
  the guide says how to write and deploy an app (git push, or the raw route
  on a computer without git) and must be read first. What a thread without
  the token tells its person. It never asks for a token.
- **The guide's last gap** says which commands are given the variables.
- **The end-to-end test** is `apps/do-code/test/deploy.test.ts`.

**Built: piece 9** (`apps/do-code/src/box-tools.ts`, owned by the plugin in
`box.ts`; its README's "The box's own tools"; the test
`apps/do-code/test/connect.test.ts`). Every thread has the MCP server's three
tools from its first turn, as the thread's person, with the same token as its
commands. Decided as it was built:

- **Named `box_list_apis`, `box_describe_api`, `box_call_operation`**, which
  no connector's tool can be (theirs are `<connector>__<tool>`) and no tool of
  Do Code's is. Their descriptions and the server's instructions (the prompt
  section `bb-box`) are the server's, with the names changed to these.
- **On every computer or none,** a member's thread on a shared computer
  included: the token stays in Do Code's process, in no tool's arguments and
  no result.
- **Reached on the loopback address** (`BB_PLATFORM_URL + "/mcp"`) with
  pi-mcp's client, not through the connectors' guarded fetch. The token is
  asked for at each request; a `401` forgets it and the request goes once more
  with a new one.
- **Asked once per process:** the instructions and the tools, by the first
  thread that has a message. Once per thread: a client, at its first call.
  Each call: one `tools/call`.
- **Rules as for a connector's tools:** allowed unless a rule in Tools
  settings says otherwise, a rule per tool. Listing and describing are not
  made easier than calling, nor calling harder: the owner can make
  `box_call_operation` ask first alone.
- **The work log names a call by app and operation** ("Call Jot: add"), from the
  app's name a listing gave, kept in the call's details.

**Built: piece 11** (`platform/src/git.ts` the door and the hook,
`platform/src/repos.ts` the repositories; protocol page 2, "An app's git
repository", has the contract). `<box>/git/<id>.git`, git's smart HTTP
protocol served by the machine's own `git http-backend`, taking a token that
acts as a person as a bearer token or as the password. A push to `main` is
installed through the installer as an upload of the commit's files, as the
pusher, from its pre-receive hook, and is accepted only if that version went
live; the sentence comes back as `remote:` lines. The version's record says
`source` `git` and the commit. The guide teaches it first, the `.tgz` raw route
second. The Apps page says "Version 3, pushed by you on ..., commit abc1234",
lists a removed app's kept repository, installs it again from it, and its
Delete data dialog says the repository goes too.

Decided as it was built:

- **The door is also `app.bb.box`'s raw route `/git`**
  (`/api/w/<ws>/raw/box/git/<id>.git`), served by the same code with the same
  checks, so that discovery (`apis`) names a path that works. Its permission
  is `install`, so `holds` says who may push.
- **The pre-receive hook calls the platform back** on the loopback address
  (`POST /bb/git/hook`) with a secret made for that push, which only the git
  process it started has. The hook is plain JavaScript run by the platform's
  own Node, written into the data folder at every start rather than shipped,
  so that no executable bit can be lost in a package.
- **A push's objects arrive at once; its install waits its turn.** Two
  pushes to one repository: the second's hook waits until the first's git has
  ended, then sees `main` where the first left it, and is refused ("main moved
  since you fetched it") if it was based on the old `main`, as git would.
  This is checked before installing, not left to git's own check after it.
- **Dependencies with no `node_modules`** are refused before anything is
  started, for a push and an upload alike (the same files get the same
  answer): a version with a backend whose `package.json` names
  `dependencies` and has no `node_modules`. What only a page's build needs
  belongs in `devDependencies`. (Since step 3's builds, the sentence says to
  add `"build": ["npm install"]`, and a version with `build` is checked after
  it.)
- **Install again** of a removed app with no version that came with bb box
  installs the tip of `main` of its repository, as a push of it would (a new
  version, `source` `git`).
- **The least git is 2.11** (a pre-receive hook is given where the pushed
  objects wait). Tested with 2.53 and 2.56 only. Without a usable git, the
  door answers 503 with a sentence and everything else is as before.
- **Removing records the app removed before it leaves the rail,** so a page
  that reads the list of apps as soon as the rail changes finds it removed.
  It found it still live before (found by the Apps page test of a removal
  made elsewhere).

**Accepted knowingly:**

- If git fails to move `main` after the version went live (a full disk, say),
  the version stays live and `main` stays where it was.
- A git request is checked when it begins; revoking the token does not cut a
  clone in flight. A push is checked again just before it installs.

**Built: piece 12** (`platform/src/personal-tokens.ts`, the routes in
`platform/src/http/shell.ts`, the caller in `platform/src/callers.ts`, the
section in `platform/shell/src/Tokens.tsx`; protocol page 2, "A person's own
token", has the contract). `GET`, `POST` and `DELETE /shell/tokens`, with the
cookie and the shell's origin only (reading included): a token never makes a
token. A token has a name and a life of 7, 30, 90 (the default) or 365 days.
It ends at its time, when ended in Settings (what it holds open closes at
once) and when its member is removed. The owner sees and ends every member's;
a member, their own. A backend serving a call made with it gets `via:
"personal"` and `app: "box"`; app-kit's `Caller` carries it. Tokens in
Settings lists them (name, whose, made, last used, ends), makes one and shows
it once with the three ways to use it on this box's address (`curl` on the
APIs, `git push`, the MCP address and header), and ends one after a question.

Decided as it was built:

- **A random secret kept as a hash,** not a signed token and a row as a
  thread's: `bbx_` and 40 letters and digits, of which `platform.sqlite`
  keeps only the SHA-256. A copy of the database gives no token, a token
  never expires by a key changing, and a leaked one is found by its prefix
  (a secret scanner) and then its row by its hash. A thread's token stays a
  JWT: it lives an hour, and a backend could check it offline.
- **Its reach is every public API,** the app it is told as is the
  platform's own (`box`): no app asked for it. It goes through `callers.ts`
  as a `PersonalCaller` beside the `AgentCaller`, with the same `mayUse`,
  `stillAllowed` and tracking under `token:<id>`, so HTTP, raw routes, the
  event connection, `/mcp` and `/git` needed nothing of their own.
- **The list is the tokens that hold now.** An ended or expired token
  leaves it; its row stays 30 days so that a use of it is told it ended,
  then goes. `lastUsedAt` is written at most once an hour per token.
- **The list does not wait** for changes: it is read when Settings opens,
  after each change made there, and when the tab is shown again.

**Accepted knowingly:**

- A token reaches everything its person may do, on every API, for up to a
  year. Choosing a narrower reach (some APIs, reading only) is the next thing
  a person's token wants, and is not built.
- Removing a member ends their tokens; the owner cannot be removed, so the
  owner's tokens end only at their time or in Settings.

### Step 3: source in, and a command

- **Builds:** what a push to the box's repository needs next, since a
  repository does not carry `node_modules` (today such a push is refused,
  with a sentence, before anything starts). The manifest gains build commands. A folder that has them is
  built on the server before it is checked, with the output kept and shown.
  The server then needs Node and a package manager, as box did. **Built**,
  below.
- **A command on the server's own machine:** `bb-box install <folder>` (and
  `apps`, `remove`). It reaches the running platform through a door in the
  data folder, so it needs no token: whoever can read that folder can already
  read the signing key.
- (Upload on the Apps page moved to step 2, piece 10, and is built.)

**Built: builds** (`platform/src/builds.ts` runs one, `platform/src/installs.ts`
says when, `buildEnvironment` in `platform/src/environment.ts` is what it is
given; protocol page 1, "Building on the box", has the contract, and page 2
the refusal `BuildFailed` and what a push says). `app.json`'s `build` is a
list of command lines, run in turn in the version's own folder, each by the
shell under supervise.ts as a backend is. Every way an app arrives goes
through it: a push, an upload on the Apps page, the raw route `/install`, and
install again from the repository. An install now goes: unpack; read
`app.json` (every rule but those that look at what a build may make: the
frontend's `index.html`, the icon, the catalog's file); for a push, the id
against the repository; a digest of what was sent; the app's turn; the same
files as the live version are "already live" and nothing is built; a new
number, the files moved to `<data>/versions/<id>/<n>/` and the version
recorded `building`; the build; the folder read whole and
`dependenciesMissing`; the workspace's turn; the checks against the
workspace; going live. An app with no `build` installs as before.

Decided as it was built:

- **Built where it runs, recorded as it begins.** A build may write its
  folder's path into what it makes, so it runs in the version's own folder
  and that folder never moves. The version takes its number when its build
  begins and is listed `building` (a new state in the list of apps): a build
  that fails, runs out of time or is stopped, and a version its build left
  unfit (no `index.html`, no `node_modules`), is recorded refused as a
  version that did not start is, its number used and its files deleted. What
  it printed is kept with it (`build` in the list: the last 64 KB), and its
  record says only why, since `build` has the rest; the refusal sent carries
  the last 40 lines.
- **The digest is of what was sent,** before the build: the same commit
  pushed again is already live, and nothing is built.
- **Turns.** One install of an app at a time, from its build to its going
  live: a second install of the same app (an upload while a push builds,
  say) waits, and is told "Another install of Jot is under way: this one
  waits its turn." Builds of different apps run together; only going live
  takes the workspace's one turn, as every change does, so a build of ten
  minutes never holds up a removal or going back. Two pushes to one
  repository already took their turn (piece 11).
- **A build whose asker goes away is called off:** the pusher's Ctrl-C, a
  dropped connection, a page closed during its upload. It is stopped with
  every process it started, and the version is recorded refused ("whoever
  sent it went away first"). Once its going live has begun it runs to its end,
  as any change does. A push whose pusher went away is not accepted by git,
  so a version made live anyway would leave `main` behind what is live.
- **The platform stopping** stops every build as its front door begins to
  close (before the drain, which would wait for the build's answer): the
  install is refused "bb box was stopping." A platform that died is found out
  at its next start: a version still `building` is recorded refused ("bb box
  stopped while it was being built.") and its folder deleted. Its supervisor
  ends the build's processes when the platform dies, `kill -9` included.
- **The time:** ten minutes for every command of a build together
  (`BB_BOX_BUILD_SECONDS`), then it is stopped (`SIGTERM` to its process
  group, `SIGKILL` two seconds later) and refused.
- **What it prints** is passed on line by line as it comes, after a line
  `$ <command>` for each command, with colours and a progress bar's redraws
  taken out, blank lines left out, and a line longer than 2,000 characters
  cut. The platform's own output has each line too, as `[<id> build] ...`.
- **To a push,** as `remote:` lines as it prints them, framed by `Building
Jot version 3.` and `Jot version 3 is built.`, before the sentence a push
  ended with before. While a build prints nothing, git's own keepalive
  (`receive.keepAlive`, set to 5 seconds) goes out on the push's answer, and
  no deadline of the platform's applies to that answer: tested through a
  proxy that cuts a connection silent for 7 seconds, which a build silent for
  15 seconds gets through only with the keepalive.
- **To an upload on the Apps page:** the shell's route answers as lines when
  asked (`Accept: application/x-ndjson`): `{ "say" }` for each line, then
  `{ "done" }` or `{ "status", "error" }`. The page says "Building Jot version
  3 from jot.tgz. It goes live once it is built and starts.", with the last
  eight lines under it as they come; a build that failed shows its sentence
  with the end of what it printed opened. Under Versions, a version that was
  built has "What its build printed", and one being built the mark Building.
- **Over the raw route and `app.bb.box`'s operations** (so over MCP), the
  answer comes once the version is live, and a refusal (`BuildFailed`, 422)
  carries the end of what was printed. Nothing is sent while it builds, so a
  proxy with little patience for a silent connection may cut such a call,
  which calls the build off: git is the way that keeps talking.
- **npm is the one beside the Node the platform runs on,** first on `PATH`.
  If there is none, a build that calls `npm` or `npx` is refused with one
  sentence before anything runs. The package's run (`npx bb-box`) has the npm
  of the Node that runs it (`package/test`).
- **An app that comes with bb box is never built:** it runs in place, and is
  built when the package is.

**Accepted knowingly:**

- **A build is not a sandbox.** It runs as the platform's user, and can read
  whatever the app's backend could: the data folder, the platform's signing
  key, every app's data. Its environment holds none of the platform's
  variables and no token, but the files are there. Only the owner installs,
  and installing was already trusting the app's code; a build adds that the
  install scripts of the app's dependencies run too.
- **Disk.** Each version keeps its own `node_modules` (often tens to hundreds
  of MB), and nothing is shared between versions. The live version and the
  four newest others are kept, as before, so an app may hold five copies;
  removing it deletes them all. npm's cache (`<data>/builds/cache`) grows
  with every package installed and is never pruned; deleting it is safe.
- **The network.** A build reaches whatever the registry and the machine's
  proxies allow it to.
- **Removing an app while it builds** leaves the build alone: once built, it
  goes live as an install of a removed app does. Not tested.

**What the server now needs:** Node with its npm beside it, as Node is
installed; the network to the registry the builds use (another is set in
`<data>/builds/home/.npmrc`); and git 2.11 or later for pushes, as before.

### Step 4: box's way, and callers outside the box

- **More of git:** (push to publish moved to step 2, piece 11.) A
  repository for an app that was uploaded or came with bb box, and who but
  the owner may clone.
- **Previews:** a branch other than `main` runs beside the live version with
  its own data.
- **Sign-in for outside MCP clients:** built. OAuth on `/mcp` only, approved
  on a page of the shell, ended in Settings, MCP clients ([protocol
  2](protocol/2-calls.md), "Signing in an MCP client"). A grant acts as the
  person, as a personal token does. (Personal tokens made in Settings moved to
  step 2, piece 12, and are built.) Next for both: a reach the person chooses.
- **One-time upload links,** for an agent with a shell and no token in it.
- **Topics for agents:** following a topic from a tool.

## Open

- Whether the frame in view is reloaded at once when its app's version
  changes, or the shell asks first. Step 1 reloads at once; Do Code keeps
  drafts in its backend.
- Required and optional dependencies (design.md, "Worth borrowing"). Today
  every API in `uses` is required.
- An app's variables are named `BB_<APP>_...`, and a longer id of another
  installed app takes its own (`environment.ts`). Installing `notes-ui`
  changes what `notes` is given at its next start. Left as it is.
