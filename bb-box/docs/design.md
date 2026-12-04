# bb box: the design

A workspace is a server with a set of apps. An app is a backend with a declared API and an
optional frontend. Apps use each other's public APIs, and agents are one more caller of them.
`layers.md` has the pictures and `platform-vs-apps.md` says what the platform owns. Nothing here
is built yet; `slice-1.md` is the first thing to build.

This page is the reasoning. `protocol/` is the contract: where the two differ, the protocol pages
are right. Followed queries are described here and are not in the first slice.

## The rule

**Every app has a backend with a public API and a private API. A frontend is optional.**

- The **backend** is installed in a workspace by its admin. It runs there and keeps its data there.
- The **public API** is declared, named and permissioned, and it only grows. Other apps, agents, the CLI and
  frontends from anywhere call it, as the person they act for.
- The **private API** is for the app's own frontend from the same install, and nobody else. It
  can change freely, because that frontend and backend are always deployed together.
- A **frontend** that comes from the same install may use both. A frontend from anywhere else
  (your own server, another app) uses public APIs only.

So crossing a workspace or an app boundary always goes through a public API. A radically
different UI is an app that declares which other apps' public APIs it uses and reads from them.
It may have a backend of its own, for its own settings or to combine what it reads.

Agents should keep almost nothing private. The one client over several workspaces is built on
the public agents API, so whatever is missing from it is missing from that client.

## The API format

A catalog of named operations and topics, each described in JSON Schema:

| Kind       | What it is                                                                                                                                                                         | Realtime                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `query`    | Reads. No side effects.                                                                                                                                                            | A query with a small, bounded answer can be followed: the caller gets the answer, then the new answer each time it changes. Anything that grows is read as pages plus a topic. |
| `mutation` | Writes. Carries a request id so a retry lands once.                                                                                                                                |                                                                                                                                                                                |
| topic      | Not an operation: something the backend publishes and others subscribe to, through the platform. For anything that grows or changes: a reply being written, which threads changed. | The platform delivers events and replays recent ones after a reconnect.                                                                                                        |

Each operation also says which permission it needs and whether it is public or private.

```ts
export default defineApi({
  name: "app.bb.agents",
  public: {
    "threads.list": query({ input, output, permission: "read" }),
    "threads.send": mutation({ input, output, permission: "write" }),
  },
  topics: {
    thread: topic({ keyed: true, event, permission: "read" }),
  },
  private: {
    "panels.layout": query({ input, output }),
  },
  uses: ["app.bb.docs"],
});
```

It is written in TypeScript and emitted as a JSON catalog at build time, so the server can check
it on install and serve it to callers.

Why this and not a standard picked whole:

- **It is what both projects already do.** Box's `actions` in `box.json` are named operations
  with a JSON Schema input, a permission and `readOnly`. agent-server has an operation catalog at
  `/api/v1/catalog` with a client and a CLI generated from it, and its clients already follow by
  "snapshot, then events as hints, list again after a reconnect". The new parts are public and
  private, and realtime in the declaration.
- **JSON Schema is what every other format is made of**, so the catalog is turned into the
  others by a program: an MCP server for agents (queries and mutations as tools; changes over
  MCP's `subscriptions/listen` stream), a typed TypeScript client for frontends, CLI commands,
  and OpenAPI if anyone wants it.
- **MCP as the only format** would serve agents and shortchange frontends: it has no notion of a
  query a UI follows. Note that the MCP Apps extension (stable since 2026-01-26, per secondary
  sources) is this same shape, tools plus an optional UI in a sandboxed frame.
- **GraphQL** has subscriptions, but one request can touch many fields, so the server cannot
  check one named permission before the app sees the call, and it does not map onto tools.
- **gRPC or Connect** means a second schema language and a build step for every app author.
- **tRPC** keeps the types in TypeScript only, so the server has nothing to check or publish.

### Raw routes

Declared operations are the part of an app that agents and other apps can understand. An app
does not have to fit all of itself into them. It can also declare **raw routes**: a path prefix
the platform passes straight through, as plain HTTP, server-sent events or a WebSocket, untyped.

|                                      | Declared operation                                    | Raw route                                                                                                      |
| ------------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The platform checks                  | Who is calling, the operation's permission, the input | Who is calling and the route's permission. It does not look inside.                                            |
| Agents and other apps can use it     | Yes, as a tool or a typed call                        | No: there is no description to go on                                                                           |
| The "only grows" rule can be checked | Yes                                                   | No                                                                                                             |
| Closed when access is taken away     | Yes                                                   | Yes                                                                                                            |
| Good for                             | Anything another caller should be able to use         | An app's own live protocol: an editor's shared cursor channel, a terminal, an existing app brought in as it is |

A raw route is public or private like an operation, and names a permission. This is what lets
most existing web apps become apps here by adding a manifest: their own API and their own socket
keep working, and they declare operations only for what they want agents and other apps to use.

Lessons taken from AT Protocol's Lexicon, which has the same three kinds:

- **An API has a name of its own, apart from the app that serves it.** A frontend depends on an
  API, not on an app, so a second backend can serve the same API and every frontend written for
  it still works. Names are written owner first (`app.bb.agents`), so two authors cannot collide.
- **An API only grows.** New operations and new optional fields are allowed. Removing, renaming
  or changing a type is not; a breaking change is a new name. A caller finds out what a
  workspace has by asking which operations exist, with no version numbers to compare.
- **Readers ignore what they do not know.** An unknown field or an unknown event type is skipped,
  not an error, so an older frontend keeps working against a newer backend.
- **Errors are declared.** Each operation names the errors it can return, so callers in any
  language handle them by name.
- **Permissions are declared in named bundles.** An API publishes "read notes" and "write notes"
  and says which operations each covers. A grant, and the screen where a person approves one,
  names a bundle and never a list of operations.
- **A small schema language.** A fixed subset of JSON Schema that every language can turn into
  types, not all of it.

Not taken: records and repositories, names proven through DNS, content hashes as a type.

On the wire: one HTTP POST per operation, one connection per frame for every topic it is
subscribed to, and raw routes passed straight through. `docs/protocol/` has the exact shapes.

## The shape

```mermaid
flowchart TB
  subgraph GW["Your server, as gateway: shell and frontends"]
    SHELL["Shell<br/>your connected workspaces, rail of apps"]
    FC["Code frontend"]
    FD["Docs frontend"]
  end

  subgraph WSP["Personal workspace"]
    BAP["Agents backend<br/>built in"]
    BDP["Docs backend"]
  end

  subgraph WSA["Team A workspace"]
    BAA["Agents backend<br/>built in"]
    BDA["Docs backend"]
    BGA["GitHub backend<br/>no frontend"]
    BAA -->|"other apps' APIs as tools"| BDA
    BAA --> BGA
  end

  RP["Runner in Personal"]
  RA["Runners in Team A"]

  FC -->|"agents API"| BAP
  FC -->|"agents API"| BAA
  FD -->|"docs API"| BDP
  FD -->|"docs API"| BDA
  BAP --- RP
  BAA --- RA
```

## What each thing becomes

| Thing                     | Backend API                                                         | Frontend                             |
| ------------------------- | ------------------------------------------------------------------- | ------------------------------------ |
| Agents (the agent server) | Kinds, threads, standing agents, asks. Built in to every workspace. | None of its own                      |
| Code (bb, Do Code)        | Uses the agents API; adds its coding kinds                          | Thread list, diff, terminal          |
| Assistant (Do Computer)   | Uses the agents API; adds its kinds and a process for triggers      | One main chat                        |
| Docs                      | Its own: documents and their revisions                              | The editor                           |
| GitHub, Slack             | Its own: the integration                                            | None. Agents and other apps call it. |
| A team's notes app        | Its own                                                             | Its own                              |

## What the one API buys

The public API has three kinds of caller: frontends, other apps, and agents. So every
app is usable by agents the day it is installed, with the caller's permissions, and no app needs
a separate "tool" definition.

The platform underneath shrinks to four jobs: who you are and what you may do (Access), running
backends and serving frontends (app host), checking and routing every API call (API router), and
the shell with your connections to other workspaces. Runners belong to Agents; the platform only
gives a runner its identity. `platform-vs-apps.md` has the full split.

## What has to be true

1. **A frontend asks each workspace what it has.** The backend may be missing in one workspace
   and older in another; the frontend shows that workspace as unavailable, or leaves out what
   needs an operation that workspace does not have yet.
2. **Agents is an app with more reach than others.** It uses runners and credentials and calls
   other apps as the member steering the thread. Box already has apps as principals and calls on
   someone's behalf; Agents needs those grants by default.
3. **A call across apps carries two identities:** the app making it and the person it acts for,
   and it is limited by both grants, as in box today.

## What it gives up

- **Nothing spans a workspace without an install there.** You cannot bring an app to a team's
  workspace by yourself; its admin installs the backend. In your personal workspace you are the
  admin. Agents is the exception because it is built in.
- **Apps do not share data except through each other's APIs.** Docs' documents belong to Docs.
  An agent or another app reads them by calling Docs.
- **One backend process per app per workspace.** Box sleeps idle previews and wakes them on a
  request; the same would be needed for rarely used apps on a personal server.

## Prior art

Other systems where a server has a set of apps, apps use other apps' APIs, and apps declare
dependencies on each other. Checked by web search on 2026-12-02; rows marked (memory) were not
re-checked.

| System                      | A server with apps                                                      | Apps call apps' APIs                                                            | Declared dependencies                                                                 | Where it stops short                                                                    |
| --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Nextcloud, with ExApps      | Yes. ExApps are containers in any language, signed in to through AppAPI | Yes, over HTTP                                                                  | No hard ones between apps, on purpose; the advice is to treat another app as optional | PHP core built around files; no declared realtime; agents are not a caller of every API |
| Home Assistant              | Yes: integrations                                                       | Yes: every integration's actions, plus an event bus                             | Yes: `dependencies` (required) and `after_dependencies` (used if present)             | Python, in one process; one household, so permissions are thin                          |
| Sandstorm                   | Yes; the platform owns identity and sharing                             | By design: an app exports an API and another asks for it through the "powerbox" | No                                                                                    | Status of the project and of the powerbox unclear                                       |
| Umbrel                      | Yes: containers in any language                                         | Informally: connection details arrive as environment variables                  | Yes: a list of app ids in the manifest                                                | No declared API, no permission check on calls between apps                              |
| VS Code extensions (memory) | A host with extensions, not a server                                    | Yes: an extension exports an API object                                         | Yes: `extensionDependencies`                                                          | In one process, one user                                                                |
| Odoo (memory)               | Yes: modules                                                            | Yes, in process                                                                 | Yes: `depends`                                                                        | One language, one database, apps not isolated                                           |

Nothing found does all of it together: any language, a declared public and private API with
realtime, the platform checking every call between apps as the person, agents as a caller of
every API, and one client over several workspaces.

Worth borrowing:

- **AT Protocol's Lexicon** for the API format. Its primary types are `query` (HTTP GET),
  `procedure` (HTTP POST) and `subscription` (an event stream over WebSocket): the same three
  kinds as above, already specified and language-neutral. It has no query you can follow.
- **Home Assistant's two kinds of dependency.** Required, and "use it if it is there". Dashboard
  should still load when Notes is not installed.
- **Nextcloud's AppAPI** for how a container in any language proves who it is and learns who the
  user is.

## Could this be built on AT Protocol?

Not the whole thing. Three of its parts, yes, and those map closely. Checked by web search on
2026-12-02, mostly from secondary sources.

| Here                                            | AT Protocol                                                                                                                                                           | Fit                                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The API format: query, mutation, stream         | Lexicon: `query`, `procedure`, `subscription`, over XRPC                                                                                                              | Direct. It has no query you can follow.                                             |
| Who you are                                     | A DID and a handle; sign-in by OAuth                                                                                                                                  | Direct, and one identity across every workspace. Assumes the public internet.       |
| Your server forwards a call to an app, as you   | Service proxying: the `atproto-proxy` header names the service, and the PDS forwards with a short-lived token signed by the user's key                                | The same mechanism                                                                  |
| An app's reach is a grant                       | OAuth permissions of the form `rpc:<method>` for a named service, grouped into permission sets                                                                        | Close                                                                               |
| An app's backend                                | A service with its own DID and Lexicon methods                                                                                                                        | Direct                                                                              |
| A workspace, its members and roles              | Nothing                                                                                                                                                               | Ours to build                                                                       |
| Threads, agent state, code                      | Repositories of records, owned by one person, public by default. "Spaces" add permissioned repositories; public beta since 2026-12-01; access control, not encryption | Poor: this data belongs to a workspace, is private, and changes many times a second |
| Runners                                         | Nothing                                                                                                                                                               | Ours to build                                                                       |
| One command on a laptop, reached over Tailscale | A PDS expects a public name and ports 80 and 443; `did:plc` resolves through plc.directory; OAuth on localhost is a development exception                             | Conflict                                                                            |

Tangled, a code forge on AT Protocol, is the precedent for the mix: identity from the protocol,
and its own servers ("knots") holding the repositories and, since a 2026 release, their own
member lists, with its own runners ("spindles") for CI. It has moved data off people's
repositories and onto the knot over time, and it has no private repositories yet.

What to take:

- **Now: lessons for our own API format**, listed under "The API format" above. The format
  itself is ours (decided 2026-12-02).
- **Leave room for, do not build: identity.** Keep our own sign-in, which works offline. Give a
  member an optional DID, and shape the signed identity the router hands a backend like
  AT Protocol's token between services (who, for which service, for which method), so "sign in
  with your handle" can be added as one more provider.
- **Skip: the PDS, repositories, the relay and spaces.**
