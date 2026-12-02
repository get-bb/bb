# Slice 1: a shared thread, signed in end to end

A draft to argue with. Nothing is built.

## What it proves

That the three seams of the design hold with real sign-in on every one of them: browser to
platform, platform to an app's backend, and one app's frontend to another app's public API.

## Done when

Two people, two browsers, one workspace:

1. A signs up and becomes the owner. A makes an invitation link; B joins with it.
2. Both open the Agents UI. A starts a thread and sends a message.
3. B sees the thread appear and the agent's reply being written, without reloading.
4. B sends a follow-up in the same thread. The transcript says who wrote each message.
5. A removes B. B's open stream closes and B's next call is refused.

And three refusals, checked by tests:

- A request sent straight to the Agents backend, without the platform's signed identity, is
  refused by the backend.
- A call to an operation whose permission the caller lacks is refused by the platform, and the
  backend never sees it.
- The Agents UI cannot call an Agents operation that is not in the public API.

## What gets built

Three programs and one small library.

| Part | What it is in this slice |
|---|---|
| `platform/` | Sign-up, sign-in, sessions, members, one invitation link. Reads app manifests from a folder, starts each backend, serves each frontend on its own origin. The API router: checks the caller, checks the operation's permission, validates the input against its schema, forwards with a signed identity. Publish and subscribe: a backend publishes an event with one request, and the platform delivers it to every frame subscribed. Raw routes: server-sent events and WebSockets passed straight through. A shell page that lists the apps and frames one. |
| `apps/agents/` | Backend only. One pi-durable harness for the workspace, one kind (a plain chat agent, with an echo model unless a model key is set). Public API: a page of the thread list, a thread's header, a page of a thread's messages, create a thread, send a message, and two topics it publishes to: one thread's events, and which threads changed. |
| `apps/agents-ui/` | Frontend only. It declares that it uses the Agents public API and has no backend. Thread list, thread view, composer. |
| `packages/app-kit/` | What an app written in TypeScript uses so it does not hand-write the protocol: declare the API and emit the catalog, verify the identity header, and a typed client generated from a catalog. An app in another language does without it. |

Agents and its UI are two apps on purpose. A frontend that ships with its backend will reach for
private operations, and we would not learn that the public API is too thin until the first
outside client. Two apps also puts "one app uses another's API" into the first slice with a real
case.

## What is left out, and what stands in for it

| Left out | Stand-in |
|---|---|
| Runners, commands, files, terminals | None. The agent only talks. |
| Other workspaces, connections | None. One workspace. |
| Installing and deploying apps, versions, previews | Apps are folders in this repository, started by the platform at boot. |
| Containers and other languages | Backends are started with a command from the manifest. One test backend of about 50 lines in another language, to keep the protocol honest. |
| Private APIs | The manifest field exists and the router enforces it; no app uses it yet. |
| Followed queries (the platform asks again for you when data changes) | Agents publishes "this thread changed" and its UI asks for that page again. Built on top of publish and subscribe when a second app needs it. |
| Asking a backend whether one person may subscribe to one key | Anyone with the topic's permission may subscribe to any key. |
| A backend subscribing to another app's topic | None. Only frames subscribe. |
| Hooks from outside, secrets per app | None. |
| Separating backends from the platform and each other | None. A backend is trusted local code: it runs as the platform's user, with its environment, and can read the platform's key and data (page 2). Installing an app means trusting its backend; only frontends are sandboxed. |
| Git hosting (pushing an app to install it; a thread's changes kept where any runner can fetch them) | None. Both uses arrive with what they serve: app installs, and runners. |
| MCP and CLI made from the catalog | None. The catalog is served as JSON. |
| Kinds beyond one, standing agents, sub-agents | None. |
| Roles beyond owner and member, groups, grants per app | Every member may use every app. Operations name a permission, and there are two: `read` and `write`. |
| Sign-in providers, password reset, email | Email and password only. |
| Phone and desktop shells | The shell is a web page. |

## How it is built

- **TypeScript on Node, with Effect inside the platform and inside the Agents backend.** Effect's
  HTTP API and Schema give the catalog, the validation and the types from one definition, and its
  scopes fit what the platform does all day: streams that must close when a member is removed,
  and backends that must be restarted.
- **Effect stops at three edges.** The protocol and the manifest are plain JSON over HTTP.
  `app-kit` shows plain TypeScript to an app's author. Frontends do not use it. An app's author
  never needs to know the platform is written in Effect.
- **Written fresh.** bb box (sign-in, grants, signed identity, apps on their own origins) and
  agent-server (a pi-durable harness per workspace, kinds, an operation catalog) are open beside
  us as references. A piece is copied only when it is needed by this slice and is simpler than
  writing it again.
- **One command.** `npx <name>` starts the platform, which starts the two bundled apps, makes its
  data directory, and prints one address. The first person to open it signs up as the owner. So:
  SQLite through Node's own `node:sqlite`, no native modules, no Docker, one port.
- **One origin.** Every app's frontend is served from the platform's own address and isolated by
  a sandbox header, not by a hostname of its own, so the address works the same on localhost,
  over Tailscale and through a tunnel. `spikes/sandboxed-frame` has the test. An app's frontend
  keeps nothing in the browser and gets its token from the shell.
- **No address is built into a frontend.** When a frame loads it tells the shell it is ready, and
  the shell answers with a short-lived token and the list of workspaces this person has here,
  each with the APIs it serves. Every call then goes to the server the frame was loaded from,
  with the workspace in the path (`/api/w/<workspace>/<api>/<operation>`); that server forwards
  to another workspace when the call is not for its own. So a frontend knows one address, which
  it never has to be told, and only the server knows where other workspaces live. The slice has
  one workspace, and uses the same path shape so a second is an addition, not a change.

## Order of work

Seven steps. Each ends with something that runs and a test that proves it, and is one commit on
the `bb-next` branch.

| # | Step | What exists at the end | How we know |
|---|---|---|---|
| 0 | **Scaffold** | `bb-next/` as a pnpm workspace of its own (its own lockfile, outside bb's), Node 24, one `pnpm check`: oxfmt, oxlint, tsc, tests | `pnpm check` passes on an empty project |
| 1 | **The protocol, on paper** | Four short pages in `docs/protocol/`: the manifest and API catalog; a call from platform to backend and the signed identity it carries; events and raw routes; the messages between a frame and the shell | The pages exist and every later step is built to them. No code yet. |
| 2 | **Platform: sign-in** | Sign-up (the first person is the owner), sign-in, an invitation link, the member list, removing a member, and a shell page that says who you are | Browser test: sign up, invite, join, remove |
| 3 | **Platform: one app, end to end** | The platform reads a manifest, starts the backend, serves the frontend sandboxed, gives the frame a token, and routes a call: who is calling, may they, is the input valid, then forward with a signed identity. A `hello` app whose one query answers with your name. The same backend again in a second language. | The three refusals pass. `hello` works in Chromium, Firefox and Safari. |
| 4 | **Platform: events and raw routes** | Publish and subscribe: a backend publishes with one request; a frame holds one connection for all its subscriptions and can resume from a position. A raw route passes server-sent events or a WebSocket straight through. Removing a member closes everything they have open. `hello` gets a counter topic and a raw echo socket. | Browser test: two people watch the counter; one is removed and stops receiving. The socket works from a sandboxed frame. |
| 5 | **Agents backend** | One pi-durable harness for the workspace, one chat kind (echo model unless a key is set), and the operations above. Every message records who sent it. | Tests against the API with no UI: two members, one thread, a send that is retried lands once, and a thread of 5,000 messages opens by its last page |
| 6 | **Agents UI** | A second app with no backend that uses the Agents API: thread list, thread view, composer, built on a client generated from the catalog | The "done when" list above, by hand |
| 7 | **The proof** | The two-browser test in Playwright. Then the same test against the packed package: installed in an empty directory and started with one command. | Both pass |

Steps 5 and 6 can be built at the same time once step 4 is done, because the Agents API is
written down first.

### How a thread stays live

The platform runs publish and subscribe, so no app writes its own fan-out. A thread can hold
thousands of messages, so nothing ever re-reads a transcript.

- **The thread view subscribes, then reads.** It subscribes to the thread's topic, asks for the
  last page of messages, then applies the events that arrived, skipping any the page already
  has. Older messages are more pages, asked for as the person scrolls up. The agent's reply is
  published as it is written.
- **The thread list** subscribes to a topic that says which threads changed, and asks again for
  the page it is showing.
- **After a reconnect** it subscribes again from the last position it saw. If that is too old,
  it reads the page again.

### What is new, and what is known

Most of this has been built once already in box or agent-server. Four things have not, or not
in this arrangement, and are where the slice can go wrong:

1. **Events and sockets from a sandboxed frame.** The spike proved a streamed `fetch`. One
   connection has to carry every subscription a frame has, because a browser allows only about
   six connections to a host. A WebSocket cannot carry a header, so its token travels another
   way. Step 4 tests both before Agents depends on them.
2. **Sandboxed frames outside Chromium.** Checked in step 3, before anything is built on them. If
   Safari or Firefox fails, the fallback is a port per app.
3. **Several people in one pi-durable conversation.** pi takes a message with its own entry data
   and a request id, which is where the author and the retry safety go. Step 5 tests two people
   sending at once.
4. **Packaging.** Bundled apps inside one npm package, started as child processes, with no native
   modules. Step 7 tests it; the dependencies are all on public npm under MIT (pi-durable 1.7.0,
   Effect 4.1.7, Better Auth 1.7.29, checked 2026-12-02).

## Decisions

Settled (2026-12-02): Node; Effect inside, plain at the edges; written fresh; one command; one
origin with sandboxed app frames; our own API format, with the lessons from Lexicon listed in
`design.md`; publish and subscribe run by the platform.

Open:

1. **The name** of this folder, of the command, and of the two apps.
2. **Sandboxed frames in Firefox and Safari.** The spike ran in Chromium only.
