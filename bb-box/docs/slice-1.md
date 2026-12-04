# Slice 1: a shared thread, signed in end to end

Built. This page says what the slice is, what it proved, what it leaves out, and what is still
not checked.

**Since 2026-12-03, Agents and its UI are gone**, on the owner's word: Do Code is the app the
package holds. Read what this page says of them as the history of the slice. What they tested of
the platform is tested without them: the two-person scenario runs on Do Code in the installed
package, in three browsers (`package/test/scenario.test.ts`); the three refusals are
`platform/test/router.test.ts` on `hello`, and on Do Code in `apps/do-code/test/`.

## What it proves

That the three seams of the design hold with real sign-in on every one of them: browser to
platform, platform to an app's backend, and one app's frontend to another app's public API. And
that the whole of it is one npm package that a person with Node 24 starts with one command.

## Done when

Two people, two browsers, one workspace:

1. A signs up and becomes the owner. A makes an invitation link; B joins with it.
2. Both open the Agents UI. A starts a thread and sends a message.
3. B sees the thread appear and the agent's reply being written, without reloading.
4. B sends a follow-up in the same thread. The transcript says who wrote each message.
5. A removes B. B's open stream closes and B's next call is refused.

This is one browser test, `apps/agents-ui/test/browser.test.ts`, "invite, see a thread appear
and stream live, reply as a second member, and remove access". It runs in Chromium, Firefox and
Playwright's WebKit on every `pnpm check`, against the workspace. `pnpm check:package` runs the
same test against the packed package, installed with npm in an empty folder outside the
repository and started with `npx bb-box`.

And three refusals, each a test in `apps/agents/test/refusals.test.ts`, against the real Agents
backend and the Agents UI's frame token:

- **Refusal 1.** A request sent straight to the Agents backend, without the platform's signed
  identity, is refused by the backend.
- **Refusal 2.** A call to an operation whose permission the caller lacks is refused by the
  platform, and the backend never sees it.
- **Refusal 3.** The Agents UI cannot call an Agents operation that is not in the public API.

Agents grants both its permissions to every member and has no private operation, so for the
second and third the test gives the platform a copy of the Agents catalog with `write` for the
owner only and one private operation added. The same three are tested on `hello` in
`platform/test/router.test.ts`.

## What was built

Three programs, one small library, and the package that holds them.

| Part                | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/`         | Sign-up, sign-in, sessions, members, invitation links. Reads app manifests from a folder, starts each backend, serves each frontend sandboxed on the platform's own origin. The API router: checks the caller, the calling app, the operation's permission and the input's schema, then forwards with a signed identity. Publish and subscribe: a backend publishes with one request, and the platform delivers to every frame subscribed, over one connection per frame. Raw routes: streamed HTTP and WebSockets passed straight through. A shell page that lists the apps and frames one. |
| `apps/agents/`      | Backend only. One pi-durable harness for the workspace, one kind (a plain chat agent, with an echo model unless `ANTHROPIC_API_KEY` is set). Public API: a page of the thread list, a thread's header, a page of a thread's messages, create a thread, send a message, and two topics: one thread's events, and which threads changed.                                                                                                                                                                                                                                                       |
| `apps/agents-ui/`   | Frontend only. It declares that it uses the Agents API and has no backend. Thread list, thread view, composer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/app-kit/` | What an app written in TypeScript uses so it does not hand-write the protocol: declare the API and write the catalog from it, verify the identity header, publish, and in a frame calls and subscriptions typed from the API declaration. An app in another language does without it; the tests run a Python backend that uses only Python's standard library.                                                                                                                                                                                                                               |
| `package/`          | The npm package `bb-box`: the platform, the shell, Agents and the Agents UI, each program one JavaScript file with its dependencies inside. No dependencies to install, no install scripts, no native modules.                                                                                                                                                                                                                                                                                                                                                                               |

Agents and its UI are two apps on purpose. A frontend that ships with its backend will reach for
private operations, and we would not learn that the public API is too thin until the first
outside client. Two apps also put "one app uses another's API" into the first slice with a real
case.

## What is left out, and what stands in for it

| Left out                                                                                            | Stand-in                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runners, commands, files, terminals                                                                 | None. The agent only talks.                                                                                                                                                                                                 |
| Other workspaces, connections                                                                       | None. One workspace.                                                                                                                                                                                                        |
| Installing and deploying apps, versions, previews                                                   | Two apps are bundled in the package. `BB_BOX_APPS` points the platform at another folder of apps instead.                                                                                                                   |
| Data migrations                                                                                     | None. Agents refuses a store written by another layout, and says which folder to delete.                                                                                                                                    |
| Containers and other languages                                                                      | Backends are started with a command from the manifest. One test backend in Python keeps the protocol honest.                                                                                                                |
| Private APIs                                                                                        | The manifest field exists and the router enforces it; no app uses it yet.                                                                                                                                                   |
| Followed queries (the platform asks again for you when data changes)                                | Agents publishes "this thread changed" and its UI asks for that page again.                                                                                                                                                 |
| Asking a backend whether one person may subscribe to one key                                        | Anyone with the topic's permission may subscribe to any key.                                                                                                                                                                |
| A backend subscribing to another app's topic                                                        | None. Only frames subscribe.                                                                                                                                                                                                |
| Hooks from outside, secrets per app                                                                 | None.                                                                                                                                                                                                                       |
| Separating backends from the platform and each other                                                | None. A backend is trusted local code: it runs as the platform's user, with its environment, and can read the platform's key and data (page 2). Installing an app means trusting its backend; only frontends are sandboxed. |
| Git hosting (pushing an app to install it; a thread's changes kept where any runner can fetch them) | None. Both uses arrive with what they serve: app installs, and runners.                                                                                                                                                     |
| MCP and CLI made from the catalog                                                                   | None. The catalog is served as JSON.                                                                                                                                                                                        |
| Kinds beyond one, standing agents, sub-agents                                                       | None.                                                                                                                                                                                                                       |
| Roles beyond owner and member, groups, grants per app                                               | Every member may use every app. Operations name a permission; Agents has two, `read` and `write`.                                                                                                                           |
| Sign-in providers, password reset, email                                                            | Email and password only.                                                                                                                                                                                                    |
| Phone and desktop shells                                                                            | The shell is a web page; below 768 px wide its rail is a row at the foot of the screen.                                                                                                                                     |
| Running it for others                                                                               | It listens on `127.0.0.1`. An address in front of it (a tailnet name, a tunnel) is the person's to set up, with `BB_BOX_URL` and `BB_BOX_HOSTS`.                                                                            |

## How it is built

- **TypeScript on Node 24, with Effect inside the platform and inside the Agents backend.**
  Effect's scopes fit what the platform does all day: streams that must close when a member is
  removed, and backends that must be stopped and started again.
- **Effect stops at three edges.** The protocol and the manifest are plain JSON over HTTP, and
  a catalog is JSON Schema. `app-kit` shows plain TypeScript to an app's author, and frontends
  do not use Effect. An app's author never needs to know the platform is written in Effect.
- **Written fresh.** bb box and agent-server were open beside us as references; a piece was
  copied only when it was needed and simpler than writing it again.
- **One command.** `npx bb-box` starts the platform, which starts the bundled apps' backends,
  makes its data folder, and prints one address. The first person to open the setup link is the
  owner. So: SQLite through Node's own `node:sqlite`, no native modules, no Docker, one port.
  Ctrl-C, or closing the terminal, stops every process it started.
- **One origin.** Every app's frontend is served from the platform's own address and isolated by
  a sandbox header, not by a hostname of its own, so the address works the same on localhost,
  over Tailscale and through a tunnel. An app's frontend keeps nothing in the browser and gets
  its token from the shell.
- **No address is built into a frontend.** When a frame loads it tells the shell it is ready, and
  the shell answers with a short-lived token and the workspaces this person has here, each with
  the APIs it serves. Every call goes to the server the frame was loaded from, with the
  workspace in the path (`/api/w/<workspace>/<api>/<operation>`). The slice has one workspace;
  the path shape is there so that a second is an addition, not a change.

## How a thread stays live

The platform runs publish and subscribe, so no app writes its own fan-out. A thread can hold
thousands of messages, so nothing ever reads a whole transcript.

- **The thread view subscribes, then reads.** It subscribes to the thread's topic, asks for the
  last page of messages, then applies the events that arrived, skipping any the page already
  has. Older messages are more pages, asked for as the person scrolls up. The agent's reply is
  published as it is written.
- **The thread list** subscribes to a topic that says which threads changed, and asks again for
  the page it is showing.
- **After a reconnect** it subscribes again from the last position it saw. If that is too old,
  app-kit subscribes from now and the view reads the page again.

## The steps, and how we know

| #   | Step                                                                  | How we know                                                                                                                                                            |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | A pnpm workspace of its own, Node 24, one `pnpm check`                | `pnpm check`: oxfmt, oxlint, typecheck, build, every test                                                                                                              |
| 1   | The protocol on paper: four pages in `docs/protocol/`                 | Everything after was built to them; where code had to differ, the page changed with it                                                                                 |
| 2   | Platform sign-in: the owner, invitations, members, removal            | `platform/test/signin.test.ts`, and the browser test                                                                                                                   |
| 3   | One app end to end: manifests, backends, sandboxed frames, the router | `platform/test/router.test.ts` (the seven checks and the three refusals on `hello`, and the same backend in Python); `hello` in three browsers                         |
| 4   | Events and raw routes; removal closes everything                      | `platform/test/live.test.ts`, `front.test.ts`, `hub.test.ts`, `publish.test.ts`; the counter and the echo socket in three browsers                                     |
| 5   | The Agents backend                                                    | `apps/agents/test/`: two members in one thread, a retried send lands once, two sending at once, a thread of 5,000 messages opens by its last page, a restart mid-reply |
| 6   | The Agents UI                                                         | `apps/agents-ui/test/browser.test.ts` in three browsers                                                                                                                |
| 7   | The package, started with one command                                 | `pnpm check:package`: the package's own tests (`package/test/`) and the two-person test against the installed package, in three browsers                               |

## What was new, and what we learned

1. **Events and sockets from a sandboxed frame.** One connection carries every subscription a
   frame has. A WebSocket cannot carry a header, so its token travels as a subprotocol
   (page 3). Both work in the three browsers.
2. **Sandboxed frames outside Chromium.** Firefox and Playwright's WebKit are tested on every
   check. WebKit refuses `history.pushState` in a sandboxed document, so a frame keeps its route
   in memory and tells the shell (page 4).
3. **Several people in one pi-durable conversation.** A member's message is a pi input whose data
   names its author, with a request id for retries. Two people sending at once both land, once
   each, answered in order.
4. **Packaging.** Node does not strip types under `node_modules`, so the package holds
   JavaScript. Bundled with rolldown, the tarball is about 1.2 MB and installs in well under a
   second; with its dependencies installed by npm instead, it took 22 seconds and 250 MB. What
   is inside is from public npm, under MIT but for one file in the public domain;
   `third-party-licenses.txt` in the package lists it.

## Not checked yet

- **A real model.** Every test uses the echo model. Agents with `ANTHROPIC_API_KEY` has not been
  run in a test.
- **Safari itself.** WebKit is Playwright's build on Linux, not Safari on a Mac or an iPhone.
- **More than one workspace.** The path shape allows it; nothing forwards between servers.
- **Windows.** Backends run in a process group of their own, which is POSIX; the package has
  been run on Linux only.

## Decisions

Settled: Node; Effect inside, plain at the edges; written fresh; one command; one origin with
sandboxed app frames; our own API format, with the lessons from Lexicon listed in `design.md`;
publish and subscribe run by the platform; the package is bundled JavaScript with no
dependencies.

Open:

1. **The name** of this folder, of the package and its command (one field in
   `package/package.json`), and of the two apps.
