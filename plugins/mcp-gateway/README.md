# MCP connections (`bb--mcp-gateway`)

bb connects to MCP servers once and serves them to agents. This file explains the code; `PLUGIN_OVERVIEW.md` is the user-facing description and `skills/mcp-gateway/SKILL.md` is what agents read.

The plugin registers nothing unless the `mcpGateway` experiment is on. The experiment is in the early adopter set (`earlyAdopterExperiments` in `packages/domain/src/experiments.ts`): on by default for early adopters, off for everyone else, and a value set by hand wins either way. `bb.name` carries the `[Early access]` tag.

## Layout

| File                                               | What it holds                                                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/server.ts`                                    | The plugin factory: store, engine, the `/mcp` route, RPC, CLI.                                                                                                      |
| `src/connections.ts`                               | The connection table and its validation. Header values are sealed.                                                                                                  |
| `src/secrets.ts`                                   | AES-256-GCM sealing with a key kept in the plugin's own directory (mode 0600). Sealed text is bound to a purpose, so one row's secret does not open as another's.   |
| `src/tokens.ts`                                    | Session tokens (`bbgw_s_…`): signed, expiring, naming a thread, its project and its machine, or none. A thread's own token is kept sealed so it survives a restart. |
| `src/access.ts`                                    | Who can use a connection: its home, its default, project and thread switches, and tool switches.                                                                    |
| `src/service.ts`                                   | The operations on connections. CLI and RPC both call it.                                                                                                            |
| `src/cli.ts`                                       | `bb mcp-gateway`.                                                                                                                                                   |
| `src/agent-tools.ts`                               | The tools every agent gets: list connections, search tools, call a tool, test a connection, list resources and prompts, read a resource, get a prompt.              |
| `src/manage.ts`                                    | What an agent may change, and the cards that ask the person first: add, import, change, sign in, remove. CLI and agent tools both call it.                          |
| `src/manage-tools.ts`                              | The five agent tools over `manage.ts`.                                                                                                                              |
| `src/proposal.ts`                                  | The digest a card is bound to, and the check for credentials in an address.                                                                                         |
| `src/key-field.tsx`                                | The masked field for a key, shared by the key card and an imported connection's "Needs a key".                                                                      |
| `src/cards.ts`, `src/approval-cards.tsx`           | The approval card and the masked key card: their payloads and answers (shared by server and app), and how `app.tsx` draws them.                                     |
| `src/ask-user.ts`, `app.tsx`                       | bb's own card for a server's question.                                                                                                                              |
| `src/native.ts`                                    | Hands the gateway to agents that have their own MCP client.                                                                                                         |
| `src/engine/gateway.ts`                            | Serves MCP clients in both eras and reaches servers in both eras.                                                                                                   |
| `src/engine/upstream.ts`                           | One connection to one server.                                                                                                                                       |
| `src/engine/interact.ts`                           | The bridge between the two ways a server asks for input.                                                                                                            |
| `src/engine/request-state.ts`                      | The sealed state between an `input_required` result and its retry.                                                                                                  |
| `src/engine/names.ts`                              | Names in the aggregate view: tools and prompts, resource addresses, extension item ids.                                                                             |
| `src/engine/extensions.ts`                         | MCP extensions: the handlers that say how the aggregate view names an extension's items, and which extensions a server is told about.                               |
| `src/engine/skills.ts`                             | The Skills extension's handler for the aggregate view.                                                                                                              |
| `src/engine/tasks.ts`                              | The Tasks extension: catching a server's task handle, task ids bound to their caller, waiting for a task for a caller that cannot, and its questions in a thread.   |
| `src/engine/pages.ts`                              | Pages of the aggregate lists and their cursors.                                                                                                                     |
| `src/engine/subscriptions.ts`                      | Resource subscriptions held upstream once per connection and address.                                                                                               |
| `src/engine/logging.ts`                            | Log messages of a call passed to its client at its level.                                                                                                           |
| `src/skill-loader.ts`                              | Skills for agents where bb is the host: listing, loading and reading a skill's files.                                                                               |
| `src/skill-tools.ts`                               | The three skill tools and the `$` mention provider.                                                                                                                 |
| `src/skills-tab.tsx`                               | A connection's Skills tab: each skill's name and description.                                                                                                       |
| `src/settings.tsx`                                 | The Settings page: the list, the add form and a connection's page (overview and tools). It talks to the server only through the RPC contract.                       |
| `src/who-can-use.tsx`                              | The "Who can use it" choice, on a connection's page and in the add form. `src/access-text.ts` turns switches into words and a choice into switches.                 |
| `src/tools-tab.tsx`                                | A connection's Tools tab: a switch per tool.                                                                                                                        |
| `src/project-access.tsx`                           | The "By project" view of the Settings page: a project's connections, each Default, On or Off there.                                                                 |
| `src/thread-connections.tsx`                       | The MCP connections section of the thread context card and of the thread Info tab: a switch per connection for that thread.                                         |
| `src/sign-in-row.tsx`                              | The Sign-in row of a connection's page.                                                                                                                             |
| `src/sign-in-card.ts`, `src/sign-in-card-view.tsx` | The sign-in card in a thread: the prompt that shows it once per thread and connection, and the card itself.                                                         |
| `src/oauth/`                                       | Signing in to a server with OAuth. See "Signing in" below.                                                                                                          |
| `host.ts`, `src/stdio/`                            | Local commands: the host entry that runs them on a machine, the launch approval and the transport over it. See "Local commands" below.                              |
| `src/command-settings.tsx`                         | The Local command tab of the add form, and a local command's rows on its page: the command, approval, environment values and output.                                |
| `src/testing/`                                     | An in-memory MCP server, a fake authorization server, rigs that put the gateway in front of them, and the driver for the conformance suite's client leg.            |

## The two views

- **Aggregate** (`…/http/mcp`): every enabled connection's tools, resources, resource templates, prompts and completion, and the extensions bb knows how to name (next section). Tools and prompts are named `<short name>__<name>`. A name that would exceed 64 characters or carries characters some model API refuses is shortened and given a hash of the original. `x-mcp-header` annotations are removed from the schemas, because the gateway builds those headers itself. A client of this view therefore has no `Mcp-Param-*` header to send, and the gateway ignores any it sends, as an intermediary that does not recognize one must; there is nothing to validate here.
- **One connection** (`…/http/mcp?connection=<short name>`): the server as it is, with its tools, resources, prompts, completion and extensions. Methods the gateway does not serve itself (an extension's) are passed to the server as they are; one the server does not know answers `-32601` with HTTP 404. Plugin routes match exact paths only, so the connection is a query parameter. A modern `tools/call` for a tool whose schema declares `x-mcp-header` parameters has its `Mcp-Param-*` headers checked against the arguments before it goes on (`src/engine/param-headers.ts`, the same rules as the SDK's server): a header that is missing while the argument is present, a broken `=?base64?…?=` value or a different value is refused with HTTP 400 and `-32020` (`HeaderMismatch`). Tools without such parameters, and calls that need no header, are passed on untouched.

## Resources, prompts and extensions in the aggregate view

Every address and name a server gives out is rewritten so that it names its connection and can be turned back exactly (`src/engine/names.ts`):

| What                                                | On the server              | In the aggregate view           |
| --------------------------------------------------- | -------------------------- | ------------------------------- |
| A resource or template address                      | `file:///README.md`        | `docs+file:///README.md`        |
| A `ui://` address (MCP Apps)                        | `ui://charts/bar`          | `ui://docs.charts/bar`          |
| A `skill://` address (Skills)                       | `skill://refunds/SKILL.md` | `skill://docs/refunds/SKILL.md` |
| A prompt                                            | `triage`                   | `docs__triage`                  |
| An extension item id (for handlers that name items) | `review`                   | `docs.review`                   |

The prefix is the short name with `_` written as `-`, so the result is still a valid URI scheme; short names never contain `-` or `+`, so the prefix cannot be confused with the rest. `ui://` and `skill://` addresses keep their scheme, because clients look for it: MCP Apps hosts require `ui://`, and skill clients conventionally browse `skill://`. A skill address gets the connection as a first path segment, which the Skills extension allows as an organizational prefix; the last segment stays the skill's name and a skill's relative references (`references/GUIDE.md`) still resolve inside the skill. An address that does not start with a connection's prefix is refused with `-32602` (as for an unknown resource). A tool result's `resource_link` and embedded resources get the same addresses, so a client can read them back through the gateway. A prompt without a title gets `<connection name>: <prompt>`. `completion/complete` takes a namespaced prompt name or template address and is sent to its connection with the original one.

A list asks every connection the caller may use and returns it in pages (see Lists, subscriptions and log messages). A connection that cannot be reached is left out of a list. A change to any connection's resources or prompts tells every connected client that the list changed, as for tools.

Capabilities: the aggregate view always advertises `tools`, `resources`, `prompts` and `completions`, each with `listChanged`, `resources.subscribe` and `logging`. A client such as a native agent reads them once, when its session starts, so a connection added or approved later must not leave `resources/*` and `prompts/*` as "Method not found" for the rest of that session. When no connection serves them, the lists are empty and a read, get or completion is invalid params; when one arrives, clients get `list_changed`. `server/discover` and a legacy `initialize` connect to the caller's connections only to learn which extensions to advertise. The one-connection view advertises exactly what its server offers.

## Lists, subscriptions and log messages

**Pages.** The aggregate view pages `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list` and `skills/list` (any `every` list of an extension handler) over the merged list, in the order the connections are listed (`src/engine/pages.ts`). A cursor is bb's own: the offset of the next page and an HMAC over the list's method and that offset, with a key derived from the plugin's master key, so it works across connections, a client cannot forge one or carry one to another list, and anything else is `-32602`. A list that changes between pages may repeat or skip an item, which the spec allows. `tools/list` has pages of 1,000 (`toolsPageSize`), the other lists 100 (`listPageSize`): Claude Code has open reports of reading only the first page of `tools/list` ([#24785](https://github.com/anthropics/claude-code/issues/24785)) or dropping later pages after `list_changed` ([#59538](https://github.com/anthropics/claude-code/issues/59538)), and a tool an agent silently loses is worse than a long page. Toward servers the SDK client follows every page of a list it builds the catalog from (64 pages at most). The one-connection view passes a client's cursor to the server as it is; without one it answers with every page at once.

**Resource subscriptions**, both eras and both views (`src/engine/subscriptions.ts`). A legacy client uses `resources/subscribe` and `resources/unsubscribe` on its session; a modern client puts `resourceSubscriptions` in its `subscriptions/listen` filter. bb resolves each address as a read would (the caller's connections only) and holds one subscription per connection and address, however many clients watch it: `resources/subscribe` on a legacy server's shared session, a `subscriptions/listen` of its own per address on a modern one. A legacy server can only send the change on its session's notification stream (the GET), so bb sends `resources/subscribe` there, and answers the client, only once that stream is open (or after 2 seconds if the server never opens one): a change right after the answer is not lost. The last client to stop (unsubscribe, a closed listen stream, an ended legacy session) ends it upstream. `notifications/resources/updated` goes to every client watching that address, with the address in the aggregate form; a legacy client also hears about addresses under the one it watches (`…/a` for `…/a/b`), a modern listen stream only about the exact address it named. bb's own `subscriptions/listen` bus records which listen stream asked for what, so an update never reaches another caller's stream. A server that offers no subscriptions answers `-32601` to a legacy subscribe; for a listen the address is left out quietly. Subscriptions do not survive a server's reconnect.

**Log messages** (deprecated; passed through, nothing more; `src/engine/logging.ts`). A legacy client's `logging/setLevel` is kept on its session; a modern client asks per request with `io.modelcontextprotocol/logLevel` and gets nothing without it. A message a server sends on the response stream of a call (`tools/call`, `resources/read`, `prompts/get`) goes to that call's client at or above its level, on the same stream; in the aggregate view `logger` gets the connection's short name in front (`docs/http`). A modern server is asked for messages with the caller's level on that request; a legacy server's shared session is never sent `logging/setLevel`, so it sends what it decides and bb filters. Messages outside a call are dropped.

### Extensions

A client declares extensions in its capabilities. bb tells a server only what the caller can do: each server is reached with the caller's extensions, through one client per set of capabilities and extensions (the sessions of the section above). In the one-connection view everything is passed on as it is: the caller's extensions to the server, the server's extensions and their methods to the caller.

The aggregate view merges servers, so an extension whose methods carry resource addresses or ids would leak un-namespaced items or reach the wrong server. It serves an extension only through an `ExtensionHandler` in `src/engine/extensions.ts`: the handler names the extension, says what to advertise, and routes each method, either to every connection (`every`: a list whose items are rewritten and merged) or to the one connection a namespaced address or id names (`uri` / `id`, with an optional rewrite of the result). An extension without a handler is neither advertised nor passed to servers in the aggregate view. An `every` list walks each server's pages (at most 100) and answers with the smallest `ttlMs` and `cacheScope: "private"`, since what a caller sees depends on its switches. The built-in handlers are Skills and Tasks (below); Tasks' methods are served by the engine itself, because they need the caller's thread. The tests also use a handler for an invented `com.example/notes` extension.

### Skills

`src/engine/skills.ts` is the handler for Skills over MCP (`io.modelcontextprotocol/skills`, SEP-2640), which Claude Code, VS Code and OpenCode use: `skills/list` from every connection, `skills/get` and `resources/directory/read` to the connection the address names. A skill entry's `uri` and every file in its `resources` get the connection's address; frontmatter, digests and sizes are left exactly as the server sent them, and the files are read through the aggregate `resources/read`, which does not change their bytes, so a client verifies them against the entry as if it talked to the server. Two connections that serve the same skill give two entries with different addresses and the same name; the client tells them apart, as the extension requires of it. `directoryRead` is advertised when any connection offers it, and a directory read on a connection without it answers `-32601`. A server signals a changed catalog with `resources/list_changed`, which already reaches every client. Toward a modern client, a legacy server's skill results get the caching fields the 2026-07-28 shapes require (`ttlMs: 0`, `cacheScope: "private"`). bb neither verifies nor approves skills it passes on: the client that loads a skill does that. Where bb itself is the host, it verifies them ("Skills for agents" below).

### Tasks

`io.modelcontextprotocol/tasks` (Beta) lets a server answer `tools/call` with a task handle (`resultType: "task"`) instead of a result; the client then polls `tasks/get`, answers the task's questions with `tasks/update` and may stop it with `tasks/cancel`. The server decides, per call, and may only do it for a caller that declared the extension on that request (`src/engine/tasks.ts`, the tool calls in `gateway.ts`).

- **bb always declares the extension to a modern server that offers it**, on every `tools/call`, because it can wait for a task itself. A server that refuses to run a tool without tasks (`-32021`) therefore works for every caller.
- **The SDK client cannot read a task handle** (it rejects any `resultType` but `complete` and `input_required`). `Upstream` catches it in its `fetch` wrapper: a `tools/call` response, JSON or event stream, whose result is a task is handed to the SDK as an error result carrying a random marker, and the task itself is kept on that `Upstream` under the marker (`takeTask`) for ten minutes at most. Nothing else is rewritten. `tasks/get` and `tasks/cancel` are sent with a result schema, which the SDK lets through on a modern connection; `tasks/update` is not a core method, so it goes as any extension method.
- **A caller that declared the extension** (a modern client, through either view) gets the handle: only the task fields (`taskId`, `status`, `statusMessage`, `createdAt`, `lastUpdatedAt`, `ttlMs`, `pollIntervalMs`; the SDK adds an empty `content`). The task id it sees is `<mac>.<server's id>`, and in the aggregate view `<short name>.<mac>.<server's id>`, where the mac is an HMAC over the caller (its thread, or its token when it has none), the connection and the server's id, with a key derived from the plugin's master key. `tasks/get`, `tasks/update` and `tasks/cancel` are served by the engine in both views: a missing extension declaration answers `-32021`, an id that does not open for this caller and connection answers `-32602` "Task not found", exactly as for an id that never existed, so one thread cannot read or stop another thread's task even on the same connection. The id survives a restart of bb, because it holds nothing bb must remember. A completed task's result gets the aggregate view's resource addresses, as a direct result does.
- **Questions during a task, for a caller in a thread**: bb's card wins here too. When `tasks/get` shows `input_required`, bb asks the person once per question key (later polls do not ask again), sends the answer with `tasks/update` itself, and shows the client `working` with "Waiting for the person to answer in bb" instead of the questions. Requests other than `elicitation/create` are passed to the client. Outside a thread the questions are passed to the client as they are.
- **A caller that did not declare it** (a legacy client, a modern client without the extension, `bb_mcp_call_tool` and so bb harness and Pi, Codex): bb holds the task. It polls `tasks/get` at the server's `pollIntervalMs` (50 ms to 30 seconds, one second when the server gives none) and answers the call with the final result, as the extension's backwards compatibility section describes. A question goes where any question goes: the thread's card, else a legacy client's own stream. When nobody can answer, bb cancels the task and says so (`-32021` naming the tasks extension to a modern client, an error result otherwise); bb never answers for the person. A `failed` task becomes the call's JSON-RPC error, `cancelled` an error result. While bb waits, an HTTP client gets the keep-alives of a slow call, and `bb_mcp_call_tool` simply runs longer.
- **Stopping**: a held task is cancelled upstream (`tasks/cancel`) when its caller goes away (a stopped thread aborts the agent tool call, a client closes its request), after six hours (`taskHoldMs`), and when bb gives up on it for any other reason. A task handed to a thread's agent belongs to that agent, which may poll it across turns; bb cancels those that are still open when the thread is archived or deleted (`gateway.threadEnded`).
- **Not done**: `notifications/tasks` through `subscriptions/listen` (clients poll), tasks over a legacy (2025-11-25) hop, whose experimental core tasks bb neither asks for nor offers, and task ids that outlive a change of a thread's id.

## Two eras on both sides

"Modern" is protocol 2026-07-28: no session, capabilities on every request, and a server asks for input by answering `input_required`. "Legacy" is 2025-11-25 and older: a session opened by `initialize`, and a server asks for input by sending a request while the call runs.

Toward clients, `isLegacyRequest` decides per request. Legacy requests go to a transport per session; a session answers only to the token and the view that opened it, and is closed after 30 idle minutes. Everything else goes to the SDK's stateless handler. A modern request that is answered within a second gets a plain JSON response, so an error keeps its HTTP status (400 for a missing capability, 404 for an unknown method). One that takes longer gets the head of an event stream at once and a keep-alive comment every 20 seconds, so a call that waits for a person is not cut off by a proxy's wait for the first byte.

Toward servers, the SDK client probes with `server/discover` and falls back to `initialize`. The stream for list changes (`subscriptions/listen`) opens in the background: a server that answers it slowly or wrongly must not hold up the first call.

A server is told only what the caller of a call can really do. Each connection has one client that declares nothing (it lists the catalog and serves callers who cannot be asked), and further clients are opened as needed, one per set of capabilities (elicitation, sampling, roots) for a modern server, and one per caller and set of capabilities for a legacy server, because of the next section.

## Who a legacy server's question belongs to

A legacy server's request carries nothing that says which call caused it. `Upstream` runs every call inside an `AsyncLocalStorage` scope and wraps `fetch`: when a server request appears on the response stream of a call, it is tagged with that call. A server may instead send it on the session's separate stream; then it goes to the oldest call still running on that session. Since a legacy session serves one caller, the question always reaches the right caller. A request that arrives while no call is running is refused.

## Who answers a question

In order (`Interactor`):

1. The caller's thread is known: bb asks the person with its own card in that thread (`src/ask-user.ts`, `bb.ui.requestInput`, rendered by `app.tsx` with the shared MCP elicitation form). The card is headed with the connection's name. This comes first because not every harness can show a question (OpenCode and Pi declare no elicitation, Codex declines when approvals are off).
2. A legacy client that declared elicitation: the question is sent on the stream of its call.
3. A modern client that declared elicitation: the call returns `input_required`. If the server is modern too, its requests (also sampling and roots, when the client declared them) are passed on and its `requestState` travels inside the gateway's own. If the server is legacy, the call to it stays open ("parked") until the client retries with the answer, for at most 10 minutes.
4. Otherwise the call fails and says why: error `-32021` to a modern client, an error result to anyone else. The gateway never answers "decline" on a person's behalf.

The gateway's `requestState` is sealed and names the token and a digest of the request, so it cannot be read, replayed onto another call, or used by another caller.

`inputResponses` that arrive on a first call, without a `requestState`, are passed to a modern server only when the order above would have sent that kind of question back to this client (step 3): an elicitation answer when it declared elicitation, a link answer (accepted, no content) only when it declared URL mode, a sampling or roots result only when it declared those. Everything else is dropped and logged as `input-responses-dropped`: when bb would ask on its card (step 1), when the client declared nothing that fits, and always for a legacy server. So answers sent ahead of time never stand in for bb's card.

`_meta` on a question and on its answer is passed on unchanged in every direction: elicitation (form and link), sampling and roots requests and their results, between any two eras the bridge joins, and on a task's questions and `tasks/update` answers. The draft spec gives `_meta` back to these messages (spec #3468); bb reads none of it. `src/engine/era-bridge.test.ts` and `src/engine/gateway-tasks.test.ts` check it with the fake server's `ask_meta` and `task_question` tools.

### The era bridge in detail

- **A link to open (URL-mode elicitation).** A modern client gets it without `elicitationId`, which 2026-07-28 does not have. A legacy client gets the legacy server's id, or one the gateway makes for a modern server's question; in the second case the gateway sends `notifications/elicitation/complete` once the retried call to the server has finished. A link question goes only to a client that declared URL mode, and a server is told a client can open links only when it can.
- **A legacy server's `-32042`** (URL elicitation required) becomes an `input_required` result with its links for a modern client, and bb's card in a thread. Once they are answered, the gateway calls again from the start, without `inputResponses`, since a legacy server knows none. A legacy client gets the error as the server sent it.
- **A retry that leaves out the answer** to a parked call's question gets the same question again (a new `input_required` for the same parked call), not a "cancel" sent to the server for it.
- **A restart of bb** loses the parked calls. The sealed state names the gateway's boot, so a retry after a restart gets a tool error that says the call was interrupted by a restart of bb, may or may not have taken effect, and was not called again: the wording bb harness uses for its own tools. A modern server's state is wrapped, not held, so its retries still work after a restart.
- **A thread that is archived or deleted** ends every call of that thread that is running or parked (`Gateway.stopThread`): its card is withdrawn, the server's call is cancelled, and the caller gets a tool error. A caller that cancels its own request withdraws its card the same way. bb does not end calls when a thread goes idle, because a bb harness call whose answer arrives later as a message is meant to outlive its turn.
- **A legacy server that withdraws its question** (`notifications/cancelled` for its `elicitation/create`) withdraws bb's card, or, for a parked call, voids the question so that the call goes on without the answer.

## Who can use a connection

A connection has a **home**: every project (`home_project_id` is null) or one project, outside of which it does not exist. Inside its home, whether a thread gets it is decided by the most specific switch that is set:

```
thread switch (on/off)  >  project switch (on/off)  >  the connection's default (enabled)
```

"All projects" is the default on; "only some projects" is the default off with the chosen projects switched on; "off until I turn it on" is the default off. The switches are rows of `connection_overrides`; a missing row means "follow the next level". Tool switches (`tool_overrides`) hold only the tools that are off, for every thread.

Membership is computed per request with one indexed query (`AccessStore.rows`: the connections joined to the project's and the thread's rows), never cached, so a switch takes effect on the next request. Every change of a switch, a default or a home tells every connected client that the tool list changed and publishes an `access` realtime event for open pages. A tool that is off, or a connection that is off for the caller, is neither listed nor callable, through the aggregate view, the one-connection view or `bb_mcp_call_tool`; calling it answers "Unknown tool". The caller comes from the token (thread and project) or, for agent tools, from the call's context. A token without a thread sees the connections that are on by default in every project.

Settings sees every connection and every tool, with the tool switches, whatever the scope (`tools.list` over RPC).

### Where a person sets them

- **Settings → MCP connections** lists where each connection is available ("All projects", "All projects but web", the projects it is on in, its project for a project-only connection, "Off until turned on"), worked out in the browser from `connections.list` (`enabled`, `homeProjectId`, the project switches, and the projects' names). A whole row is one button that opens the connection.
- **A connection's page** has "Who can use it" with Change: All projects (default on), Only some projects (default off, the picked projects switched on and any other project switched on before set back to default), Off until I turn it on (default off, every project switch that was on set back to default), and This project only for a connection whose home is a project. A choice is `connections.update` with `enabled` and `homeProjectId`, then `access.setProject` for each project whose switch changes (`planAudience` in `src/access-text.ts`). The add form asks the same before it adds. Project switches that are off are kept, since a project set them.
- **By project** (a view of the same Settings page) shows one project's connections, each Default · on, Default · off, On or Off there (`access.project`, `access.setProject`), and adds a connection that exists in that project only. bb has no app slot in a project's own settings, so this lives in the plugin's page with a project picker instead.
- **In a thread**, an "MCP connections" section shows in two places: the thread context card (the popover from the list icon at the top right of a thread's header, or the card pinned beside the transcript in a wide pane), registered with `app.slots.experimental_threadContextItem` and a `card.section`, and the thread Info tab, registered with `app.slots.experimental_threadInfoSection`. Both are in the `related` group after bb's Child threads and Forks, and share one data hook and one row component. Its count is the number of connections on for the thread. Each connection has a switch for this thread only (`access.thread`, `access.setThread`), with "Needs sign-in" or "Can't reach" from `connections.test` beside a connection that is on (probed once when the section mounts), and the heading's Manage opens the Settings page. Like Child threads, the section is hidden when the thread has no connections, and while the experiment is off. The context card never shows on a phone, but the Info tab does (the Thread details button under the composer, or the right panel button in the header), so phones get the switches there. A thread shown inside a panel, such as a side chat, has neither, so for it a person uses Settings or `bb mcp-gateway access`. bb adds nothing to the composer.

Every one of these follows the `access` and `sign-in` realtime events, so a switch flipped in one place shows in the others.

## What agents get

Fifteen tools, registered with `bb.agents.registerTool`, so they reach every harness the same way. Seven use connections: `bb_mcp_list_connections`, `bb_mcp_search_tools`, `bb_mcp_call_tool`, `bb_mcp_test_connection`, `bb_mcp_list_resources` (resources, templates and prompts, ranked by words like the tool search), `bb_mcp_read_resource` and `bb_mcp_get_prompt`; the CLI has the same as `resources`, `read` and `prompt`. Text of a resource reaches the agent as text and images as images; other binary content is named, not sent. Five change them, each behind a card the person answers (next section): `bb_mcp_add_connection`, `bb_mcp_import_connections`, `bb_mcp_update_connection`, `bb_mcp_sign_in` and `bb_mcp_remove_connection`. A connection added in the middle of a session is usable at once through them, which no harness's own MCP client manages reliably. When at least one connection is on, a line in the thread instructions names the connections. Three more load the connections' skills (next section).

### Skills for agents

Agents whose harness has no MCP skills client (bb harness, or any agent through the tools) get the connections' skills from bb, which acts as the host. `bb_mcp_list_skills` lists them, `bb_mcp_load_skill` loads one and `bb_mcp_read_skill_file` reads one of its other files. The CLI has the same as `skills` and `load-skill`. All of them go through `Gateway.listSkills`, `getSkill` and `readSkill`, which use the SDK's `SkillsClient` against the aggregate view, so a skill is checked exactly as an outside client would check it: the file list, sizes and digests, and the frontmatter. A skill over the SDK's limits (`SKILL_LIMITS`) is refused before anything is fetched.

A skill of a connection that is on for the thread loads without a card, so a person who switched a connection on has accepted its skills. A loaded skill reaches the agent with a header naming its connection and address and saying that it came over MCP, so its instructions are from that connection, not from the person or bb; the header names any `allowed-tools`, which bb never grants, and lists the skill's other files. The agent may then read only files of a skill loaded in that thread, each checked against its digest; a file that changed since the load is refused until the skill is loaded again. A connection's Skills tab in Settings lists its skills by name and description (RPC `skills.list`). There is no switch to ask before loading a skill yet.

Picking a skill in the composer's `$` menu ("MCP skills") loads it when the message is sent, and its text reaches the agent with the message, for every provider (bb harness included).

When some connection serves skills, the thread instructions get one short line naming at most 20 of them, from a listing kept for 5 minutes and refreshed in the background. With no skills there is no line.

Skills appear neither on bb's Skills page nor in bb harness's own skill tool: that would need a core change ("virtual skill sources").

### Projected tools (not switched on yet)

Pi and bb harness have no MCP client of their own, so they reach a connection's tools through `bb_mcp_search_tools` and `bb_mcp_call_tool`. Plan section 6 gives them each connection's tools directly instead: `linear__create_issue` as a Pi tool, and a code-mode namespace per connection in bb harness. That needs a seam in core: a tool source that a plugin fills per thread and turn, with a namespace on each tool. The SDK has no such seam yet; `bb.agents.registerTool` is fixed when the plugin starts. `src/projected.ts` holds the plugin's half, ready for that seam:

- `projectTools` decides what a thread is offered. In `listed` mode (Pi):
  - a connection with more than 40 tools is on demand only;
  - the rest are listed while the thread stays under 64 tools and 16 KB of descriptions and schemas;
  - everything else stays on demand, found with `bb_mcp_search_tools`.

  In `namespaced` mode (bb harness), every tool goes under its connection's namespace, because code mode already lists namespaces as far as space allows and searches the rest. In both modes, a tool switched off is left out, and a name that is not `[a-zA-Z0-9_-]{1,64}` stays on demand. Each tool's description starts with its connection's name.

- `createToolSnapshots` keeps the last tool list per thread scope, so a synchronous per-turn callback can answer without waiting on a server. A list older than a minute, or one from before a catalog change (`onCatalogChanged`, also fired by access and connection changes), is listed again in the background, and the old list is served meanwhile.
- `callThroughGateway` (in `src/agent-tools.ts`) is the call path a projected tool would share with `bb_mcp_call_tool`, including bb's card for a question and the result that arrives later as a message.

Today the snapshot only feeds the connections line of the thread instructions, which names each connection's tool count once it is known.

`bb_mcp_call_tool` calls the engine with the thread as the caller, so a question goes to that thread's person. While the card is open bb answers the tool call with a waiting notice and delivers the result as a message when the person answers.

A legacy server may send its question on its own stream instead of the call's. The SDK client opens that stream right after connecting without waiting for it, so the gateway waits for it (2 seconds at most) before the first call on a new legacy session; otherwise a question asked at once is lost.

## When an agent changes connections

`src/manage.ts` holds every change an agent can ask for. The agent tools and the CLI run from inside a thread both go through it; the Settings page, the RPC and the CLI run from a terminal do not (they are the person).

### What needs the person

| Change                                                                          | Card              |
| ------------------------------------------------------------------------------- | ----------------- |
| Switch a connection off for a thread or a project, switch a tool off, `disable` | none              |
| Add, import, remove                                                             | always            |
| Switch on for a thread or project (or back to the default), `enable`            | always            |
| Turn on a tool that is off                                                      | always            |
| A new address, name, protocol, headers (new keys or clearing them), home        | always            |
| Sign in                                                                         | bb's sign-in card |
| Add a local command, or change what it runs                                     | always            |
| Start a local command nobody has approved (on first use)                        | the launch card   |

A change with both kinds of parts applies the narrowing parts at once and puts the rest on one card. A request that would change nothing shows no card.

An agent-proposed connection (`bb_mcp_add_connection`, `bb_mcp_import_connections`, and `add` / `import --apply` from a thread) is proposed for all projects and every thread. The card lets the person narrow it on two axes before approving: **Projects** (All projects: `home_project_id` null; This project: the thread's project as home) and **Threads** (Every thread: on by default; This thread only: off by default with a thread switch on for the proposing thread, the same `connection_overrides` row the thread context section and `access.setThread` write). `home: "project"` and `thisThreadOnly: true` (`--home project`, `--this-thread-only`) only choose where the card starts; `add --off` from a thread adds a third Threads choice, Nobody until switched on, and starts there.

### Bound to the exact config

Each request becomes a proposal kept in memory: the exact configuration that will be applied (name, short name, address, protocol, the declared header names, home, default, the thread it is switched on for, who asked; for an import the host, project path and every entry's key, name, source, file, address, header names and values to enter; for a change the connection as it is now and every change; for a removal the connection as it is now). Its digest is SHA-256 over a canonical JSON form (keys sorted). The card's payload shows the configuration as rows and carries the proposal id and the digest; the answer must carry both. For an add or import, every combination of the Projects and Threads choices is its own proposal with its own digest, and the payload's `audience` lists them; the card starts on the one whose digest is `digest` and answers with the digest of the combination the person picked. bb applies the stored configuration of the proposal with that digest and nothing else from the answer, and the key card that follows is bound to the same digest.

- A digest or proposal id that does not match refuses the change.
- A new request for the same thing in the same thread (an add with the same short name or name, any change or removal of the same connection, any import) closes the earlier card and its tool call reports that it was replaced. The new card has a new digest, so an approval of the old one cannot apply to it.
- A change or removal checks, after approval, that the connection is still what the card showed. If anyone changed it meanwhile, nothing is applied.
- An import scans the machine again after approval and refuses if any approved entry changed; after the import it checks that every added connection is one of the approved entries with the approved address, and removes them all otherwise. `createImportService` reads the files again itself and its keys are bound to each definition, so a changed entry is skipped there too.

The card says what will happen: the address (in full), who gets it (for an add or import, the Projects and Threads choices, and for a change "This project (name)", "Every project", or "Nobody until switched on"), and how it signs in: "An API key, which you enter next" for declared keys, otherwise "None, or a sign-in if the server asks for one". bb does not contact an address before the person approves, so it cannot know in advance whether a server wants OAuth; after approval the first contact tells, and the sign-in card follows. A query parameter named like a key (`token`, `key`, `secret`, `auth`, `sig`, …), a value or path segment with a known key prefix (`sk_`, `ghp_`, `xoxb-`, a JWT, …) or a long random-looking value is flagged on the card without repeating the value. What the agent says as its reason is shown in quotes, attributed to it.

### Keys

A key is declared by name only: `secrets: [{ kind: "header", name, description }]`. After the approval a second card has one masked field per key (`src/approval-cards.tsx`). The values go to the connection's sealed headers and nowhere else: they are not in any card payload, in what the row keeps (`describeSubmission` returns the names only), in a tool result or CLI output (results are also scrubbed of the values before they leave), or in a log line. For `Authorization`, a value without a scheme is sent as `Bearer <value>`. Cancelling the key card adds nothing. An import whose entries reference values asks for them the same way, per connection, after the import; cancelling leaves the connection without them and says so, and its page in Settings keeps showing "Needs a key".

There is one way to enter a key, wherever it is asked for: the masked field `KeyField` (`src/key-field.tsx`), used by the key card in a thread and by "Needs a key" → Enter values on an imported connection's page, and one way to store it: `service.setHeaderValues` (RPC `connections.setHeaderValues`), which replaces only the named headers, keeps the others, and applies the `Bearer` rule. Both check a value with the same schema (`secretValueSchema`: one line, at most 8 KiB). An add stores its keys in the same step as the connection, with the same rule.

### Signing in

`bb_mcp_sign_in`, and an add whose server asks for a sign-in, show bb's sign-in card (`src/sign-in-card.ts`) in the thread, the same card a call that needs a sign-in shows, and report "signed in" or "declined". `bb_mcp_sign_in` asks for more access when the stored sign-in needs it. `setUpGateway` takes another `SignInPrompt` as an option, for tests.

### The CLI from a thread

`bb mcp-gateway add | update | enable | remove | access --set | tool` run with a thread in their context (an agent's shell has `BB_THREAD_ID`) go through the same cards in that thread and wait for the answer; the card does not depend on the command still waiting, so if the shell gives up the change still happens when the person approves. `--header` and `--bearer` are refused there: `--ask-header <name>` (or `"<name>=<what it is>"`) asks the person for the value. From a terminal without a thread the commands apply directly, as before. `bb mcp-gateway import --apply <key>… | --all` from a thread resolves the machine and project path as from a terminal, then shows one import card for exactly those entries; a listing (no `--apply`) shows no card. From a thread an import is proposed for every project and thread, narrowed on the card; from a terminal it stays every project unless `--home`.

### The management setting

The plan's per-thread setting (off / ask / allow in this project) is not built: every thread is "ask".

### Who answers a card: what bb cannot tell

This is a known limit of phase 1, to be fixed in phase 2 (the user's decision: document it now, fix it later).

The plugin receives only the submitted value (`PluginInteractionResult`); it is not told who submitted it, and plugin RPC reports every caller but another plugin as `client`. So two paths get around a card:

- **Answering the card itself.** `bb thread interactions respond <id> --self --value '<json>'` (`POST /threads/:id/interactions/:id/respond`) checks no caller beyond normal API access, and an agent's shell can reach it with its machine's credentials and `BB_THREAD_ID`. The payload, digest included, is readable the same way (`bb thread interactions show --self`).
- **Skipping the card.** `bb plugin rpc call bb--mcp-gateway connections.add …` (and the other RPC methods) applies directly, as for the person in Settings. The CLI's routing through cards depends on the thread id the CLI sends, which an agent can leave out.

The cards keep an agent that uses the tools and commands it is given from changing connections without the person; they are not a hard boundary against one that deliberately uses bb's API as the person. For scale: an agent with a shell on a machine can already edit its own agent's MCP configuration there.

Fix options for phase 2, both in core: tell plugins who answered an interaction and who called an RPC method (the person, or a thread's credential), so the gateway can refuse a card answered by the thread that proposed it and RPC changes from a thread; or refuse `respond` and plugin RPC from a thread's own credential.

## Handing the gateway to agents

`src/native.ts` registers one `bb.agents.experimental_contributeMcpServers` callback. For a thread it returns one server, named `bb`, at the plugin's own `/mcp` route (the aggregate view), with a session token for that thread in `x-bb-mcp-token`. bb turns the route into the address the agent's machine uses and gives it to the agent: Claude Code names the tools `mcp__bb__<short name>__<tool>`, Codex gets `mcp_servers.bb` with a 900 second call timeout, and an ACP agent gets HTTP if it declares HTTP MCP, or a stdio command otherwise. The command runs the bridge itself as a Streamable HTTP proxy; the URL and headers come from the child environment, not the command line. Nobody writes MCP configuration by hand.

It returns nothing while no connection is on for the thread, so a thread without servers has no empty MCP server. The plugin names no harness: bb gives the server only to an agent whose bridge says it takes HTTP MCP servers, so Pi and bb harness, which have no MCP client, never see it and use the agent tools above.

An agent session keeps the headers it started with, and Claude Code restarts a session whose servers changed. So the token lives 30 days and the callback returns the same token for a thread until half of that is gone. The token is stored sealed in `session_tokens` (one row per token, keyed by its nonce), so a restart of bb or of the plugin hands the thread the same token. A thread that moves to another machine or project, or whose token is past half its life, gets a new one; the old one is revoked after a grace of 60 seconds for calls in flight, and `verify` refuses a revoked nonce.

The route checks the token against core's HTTP caller verdict, not a header supplied by the agent:

- A machine credential needs a token bound to that exact, identified host. No host ID is not a match.
- An owner request can use a hostless token or a token bound to the server's own host. Core reads that host ID from the daemon's `host-id` file in the shared data directory. If it is missing, only a hostless token works. This exception lets a local daemon that uses the bare server URL instead of its machine-auth proxy use its own token, without letting an owner replay another machine's token.
- Other callers, including anonymous requests when sign-in is required, cannot use a gateway token. A gateway token does not sign a client in to bb.

Tokens printed by `bb mcp-gateway token` have no host and live at most 24 hours. Without a thread they are stateless. With a thread their nonce is registered too: the revocation deadline is set to the expiry so these short-lived tokens are neither reused nor rotated by native session construction. Archiving or deleting a thread deletes all its rows, including tokens still in their rotation grace. Verification requires a row for any thread token, so a thread-scoped CLI token from before this check must be reissued.

`server.ts` calls `contributeNativeMcpServer` after it registers the `/mcp` routes: bb refuses a route the plugin has not registered.

## Local commands

A connection either has an address (`transport: "http"`) or a command (`transport: "stdio"`): a program on one machine that speaks MCP over its standard input and output. bb starts it; agents never do.

### Where it runs

The plugin has a host entry (`host.ts`, `"host"` in `package.json`), which bb runs in the worker on each machine. The server reaches it through `bb.hosts.experimental_client` with the contract in `src/stdio/contract.ts`: `stdio.resolve` (find a program on the machine's PATH and check a directory), `stdio.start`, `stdio.write` (newline-delimited JSON messages, batched), `stdio.read` (a long poll after a cursor, at most 30 s, which carries messages, stderr lines and the exit in order) and `stdio.stop`. `src/stdio/transport.ts` turns those calls into an MCP `Transport`, so the engine uses a process like any upstream. No core seam was needed.

`src/stdio/host-runtime.ts` on the machine:

- recomputes the digest of what it is asked to start and refuses on any difference, checks that the environment it is handed has exactly the approved names, that the program is an executable file and the working directory exists;
- starts the program with `shell: false` (nothing in it is expanded) in its own process group on POSIX, with a minimal environment from the daemon (`HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `TZ`; the Windows equivalents) plus the approved values, and nothing else of the daemon's;
- frames stdout as one JSON message per line (other output goes to the log as a note, a message over 4 MiB is dropped), applies backpressure when nobody reads, keeps the last 200 stderr lines;
- stops a process by closing its stdin, then `SIGTERM` and `SIGKILL` to the group; stops one nobody has read for 90 s; runs at most 16 per machine; records pids in `<dataDir>/stdio/processes.json` and kills processes an earlier worker left behind.

On Windows a `.cmd` or `.bat` file (as `npx.cmd`) cannot run without a shell, so it is refused: give the program it starts (`node.exe` and the script).

### The launch approval

What runs is a launch spec (`src/stdio/spec.ts`): the machine, the program as an absolute path (a name is resolved on the machine when the command is reviewed and pinned), the arguments, the working directory (none means the home directory) and the **names** of the environment variables. Its digest (`launchDigest`) is SHA-256 over a canonical JSON form with the names sorted. An approval is a row in `launch_approvals` keyed by connection and machine, holding the digest, who approved and when. A process starts only when the stored spec's digest equals the approved one, so any change (an argument, the directory, a variable's name, another machine) needs a new approval.

Who approves:

- **Settings**: the add form's second step shows exactly what runs, and "Approve and run" sends `connections.addCommand` with the digest it showed (a different digest is refused and nothing is added). A connection's page has "Approve and run…" (`connections.approveLaunch` with the shown digest) and "Revoke".
- **An agent**: `bb_mcp_add_connection` with `command` shows one card, "Add X and run it on M?", with the machine, the command line, the directory and the variable names, and "Approve and run". It is bound to the proposal digest like every other card (the proposal includes the launch digest), and the masked card for the values follows. A connection added without an approval (an import, `add-command` from a terminal, a changed command) asks on first use: a tool call, resource read or prompt get from a thread, or `bb_mcp_test_connection`, shows "Run X on M?" (once per thread and connection while it is open), asks for missing values, and the call goes on after the approval; declined, the call fails and nothing starts. Outside a thread the call fails with "needs approval".
- **The CLI from a terminal**: `add-command` prints the facts and the digest, and `approve <connection> --digest <digest>` approves exactly that. `update <connection>` with `--program`, `--arg` (replaces every argument), `--clear-args`, `--cwd`, `--home-dir`, `--env` (replaces every name), `--clear-env` or `--machine` changes what it runs and leaves it needing approval; from a thread the same command shows the "Change what X runs?" card.

While a launch card is open in a thread, another request there for the same connection does not wait for it: it fails at once with "the person is being asked in this thread …", so a bb harness agent's second call (which the card would not detach) does not hang. A request refused this way, or because the person declined or nobody can be asked, is a tool error for `tools/call` and an `InvalidRequest` (-32600) error for `resources/read` and `prompts/get`.

The launch card has the same known limit as every card (see "Who answers a card: what bb cannot tell").

A restricted machine (its most permissive mode is not "full") refuses to run commands, as an offline or unknown machine does. bb never installs anything: a package runner (`npx`, `bunx`, `uvx`, `pipx`, `pnpm dlx`, `yarn dlx`) gets a warning on the card, a stronger one when the version is not pinned, because the approval covers the command, not the code it downloads. The probe after an approval starts the process, initializes and lists tools, and calls none.

### Environment values

Every value is treated as a secret. Values are sealed in the connection row (`env_sealed`, bound to `connection-env:<id>`), entered by the person (the add form, "Enter values" on the page, the masked card in a thread, or `set-env --value-stdin` from a terminal), and appear in no view, card, result or log: the runtime log replaces them with `[hidden]`. A new value needs no new approval; a new or renamed variable does. The value reaches the program, and what the program does with it (also in its own results) is its own business, as with a header an HTTP server echoes.

### Lifecycle

A process starts on demand, when something needs the connection, and stops after 10 minutes without use (while a request is pending it stays), when the connection is switched off, its command changes, its approval is revoked or it is removed. After a crash the next use starts it again; three exits within 30 s each make bb wait 30 s before the next start, doubling up to 5 minutes, and a process that stays up 60 s resets that. Callers that declare no input capability (elicitation, sampling, roots) and no extension share one process, whatever the server's era: catalog listings, Settings, the probe and the CLI from a terminal do. A request from a thread declares elicitation, because bb asks that thread's person with a card, and so does a client that declares a capability itself; those get the same separate sessions as with an HTTP server, and here a session is a process. Against a legacy server that is one more process per thread or caller, because a legacy server's question can only be routed to the caller of its session ("Who a legacy server's question belongs to"); against a modern server, one more per set of declared capabilities. They count toward the 16 per machine and stop after the same idle time. So a thread that calls a legacy command after its catalog was listed runs two processes: the shared one and its own. `connections.logs` (also `bb mcp-gateway logs` and "Output and exits" on the page) shows the last 300 lines: starts, exits and stderr. Settings and the thread section do not test a local command on their own, and a local command's page lists its tools only when its Tools tab is opened, so looking at it never starts it. Listing one connection's tools starts only that connection. The tool counts in an agent's instructions (the snapshot in "Projected tools") leave out a local command that is not running, so building a thread's instructions starts nothing either.

### Not done

"The thread's machine" as the place to run (a command runs on one named machine), and reaching an HTTP server through a machine.

## Importing from agents

Settings → MCP connections → Add connection → Import, the `import` CLI command and the `imports.*` RPC methods read the selected machine. Scanning never invokes an agent, runs a command, follows substitutions, contacts an MCP server or edits the source file. It is a one-time copy, not a sync. In particular, a loopback URL in the copy refers to the **bb server** when used, not to the source machine.

| Agent                                                      | Files checked on that machine                                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Claude Code](https://code.claude.com/docs/en/mcp)         | `~/.claude.json` (`mcpServers` and, for the chosen project path, `projects[path].mcpServers`); project `.mcp.json`                             |
| [Codex](https://developers.openai.com/codex/mcp/)          | `~/.codex/config.toml` (`mcp_servers` tables)                                                                                                  |
| [OpenCode](https://opencode.ai/docs/mcp-servers/)          | `~/.config/opencode/opencode.json` and `.jsonc`; the project's `opencode.json` and `.jsonc`. Reads named entries under `mcp` or `mcp.servers`. |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | User and project `.gemini/settings.json` (`mcpServers`); `httpUrl` is Streamable HTTP, `url` is SSE.                                           |

The entry point is `createImportService` in `src/import/service.ts`. Each parser returns a display definition, never raw configuration. File contents come only from `bb.sdk.files.read` with an explicit host, absolute path and root. The home is `hosts.directory({hostId}).directory`: without a path the SDK browses the **host's** home. Missing files are normal; read/parse failures are reported without the underlying exception or file contents.

`imports.machines(null)` lists the picker choices and default. `imports.scan({hostId, projectPath?})` returns definitions, selection keys and unreadable paths. `imports.apply({hostId, projectPath?, keys, homeProjectId?, enabled?})` reads those files again and copies matching keys without probing. A key is bound to the machine, source path, project and sanitized definition: a changed address cannot be substituted for the one the person checked. Existing addresses and stale choices are skipped. The result is `{added: [{connection, needsValues}], skipped: [{key, reason}]}`.

The copy keeps header **names** to re-enter, never their values, not even environment variable references. A local command is imported with its program, arguments, working directory and environment variable **names**; it runs only after the launch approval, on the machine it was found on, and its values are entered like keys. A command is not importable when its program is not a plain name or path, it uses substitutions (`${…}`, `$VAR`, `{env:…}`), its directory is relative, an argument has a line break, or an argument looks like a key (by its flag or its value); its arguments are then not shown. Explicit legacy HTTP+SSE and addresses with credentials or substitutions cannot be imported. An agent imports with `bb_mcp_import_connections` and from its shell with `import --apply`; both show the approval card first ("When an agent changes connections"). `IMPORT_MIGRATIONS` appends a table for the expected header names, separate from sealed, actually configured headers, and a URL lookup index. `imports.needsValues({connection})` compares the names with the current headers so the connection's page can ask for missing values even after a restart. Nothing re-reads agent configuration to show that page.

## Signing in

A server that wants OAuth answers 401. `src/oauth/` turns that into a sign-in a person finishes in a browser, and keeps the token so no agent and no harness ever holds it.

| File                                        | What it holds                                                                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manager.ts`                                | The flow: the wrapper around a connection's `fetch`, starting a sign-in, finishing it, renewing, signing out.                                                        |
| `store.ts`                                  | Three tables, appended to the plugin's migrations after the connection table: `oauth_clients`, `oauth_tokens`, `oauth_pending`. Everything secret in them is sealed. |
| `guard.ts`                                  | Which addresses a sign-in or a connection may make bb fetch, and the connection pinned to them.                                                                      |
| `origins.ts`                                | Where a sign-in may come back to, and the client document bb publishes about itself.                                                                                 |
| `sign-in.ts`                                | The three operations (start, finish, sign out) that RPC, CLI and the callback route share.                                                                           |
| `plugin.ts`                                 | The wiring: the two HTTP routes and the realtime event.                                                                                                              |
| `rpc.ts`, `cli.ts`, `pages.ts`, `errors.ts` | The RPC methods, the CLI commands, the page the browser ends on, and the two error types.                                                                            |

### The steps

1. **Noticing.** `UpstreamTarget.authorize` wraps the `fetch` of every client the engine opens to a connection. A 401 with no stored token becomes `NeedsSignInError` (carrying the connection's id, short name and name) when the challenge names `resource_metadata`, or else when discovery finds authorization server metadata for the server (asked once, and a "no" is remembered for five minutes). A server that only wants an API key therefore still shows "Can't reach" with its 401, and a connection that sends its own `Authorization` header is left alone. The error extends the SDK's `UnauthorizedError`, so the SDK's version probe passes it through instead of trying the other era. Its message is what a caller outside a thread sees: `<name> needs you to sign in: Settings → MCP connections`; a caller in a thread gets the sign-in card instead (below). A probe reports it as `needsSignIn`, which is what tells "Needs sign-in" apart from "Can't reach".
2. **Starting** (`connections.signIn`, `bb mcp-gateway sign-in`). The SDK's `auth()` does the work, driven through an `OAuthClientProvider` that lives for this one call: protected resource metadata (RFC 9728, from the challenge or the well-known addresses), authorization server metadata (RFC 8414, then OpenID Connect discovery) with the check that the document names the issuer it was fetched for, the choice of scope, the resource indicator (RFC 8707), registration, the PKCE pair and the authorization address. What bb adds: it refuses a server whose metadata does not list `S256`, it always sends `resource`, and it picks the client (next section). The `state` is 32 random bytes. bb stores its SHA-256 as the key of a pending row with the connection, the issuer, the redirect address and, sealed, the code verifier, the metadata and the client. A pending row lives 10 minutes and a connection has at most one.
3. **Coming back** (the callback route, or `connections.finishSignIn` / `bb mcp-gateway finish-sign-in` with the pasted address). The pending row is deleted as it is read, so a `state` works once. Then, before anything else is looked at, the `iss` parameter is checked against the recorded issuer with the SDK's `validateAuthorizationResponseIssuer` (RFC 9207): a wrong issuer, or a missing one when the metadata promised it, ends the sign-in, and an `error` parameter that came with it is neither shown nor acted on. Only then is the code exchanged, with the SDK's `exchangeAuthorization`, against the token endpoint recorded in step 2. Nothing is discovered again at this point.
4. **Using.** The wrapper adds `Authorization: Bearer` to requests for the connection's own origin and to no other. Tokens of any type other than Bearer are refused.
5. **Renewing.** A token within 60 seconds of its expiry is renewed before the request; a 401 on a stored token renews once and retries the request once. Both go through one promise per connection (`refreshing`), so calls that arrive together cause one refresh and all use its result; a call that arrives with an already replaced token just uses the new one. This matters because an authorization server that rotates refresh tokens treats a second use of the old one as theft. `invalid_grant`, `invalid_client` or `unauthorized_client` deletes the tokens and the connection needs a sign-in again; any other failure (the server is down) leaves them alone.
6. **More access.** A 403 with `insufficient_scope` that names a scope bb has not asked for yet fails the call with `<name> needs more access: sign in again in Settings → MCP connections`, and the next sign-in asks for the union of the old scopes and the new one. The same challenge a second time is a plain error.
7. **Signing out** revokes the refresh token and the access token when the server has a revocation endpoint (RFC 7009), then deletes them either way. The client registration stays, so signing in again does not register again.

The engine's own 401 handling is used instead of the SDK transport's `authProvider` for two reasons: that path refreshes without a lock, and on any 401 it would start a new interactive sign-in (registering a client and making a `state`) with no person present.

### Which client bb is

Per issuer, in this order: a client the person registered themselves (`--client-id`, or "Use my own OAuth app"); bb's client document, when the metadata says `client_id_metadata_document_supported` and the document can be fetched from outside; dynamic registration when there is a `registration_endpoint`; otherwise `connections.signIn` answers `needs_client` with the redirect address to register. Clients are stored by connection and issuer: a registration as soon as it is made, so sign-ins that are started and abandoned do not register again, and a person's own client only once a sign-in with it has worked. A client is never offered to another issuer: when a server moves to a new authorization server, a registered client is registered again there, and a person's own client makes the sign-in stop with an explanation instead of sending its secret somewhere new.

The client document is served by the plugin at `…/http/oauth/client.json` with `auth: "none"`, because an authorization server fetches it without credentials. It is public by nature (a name and a redirect address), answers only when asked at an https address bb knows as its own (anything else gets 404), and is used only after bb has fetched it through its own public https address and read its own `client_id` back. If a gate in front of bb does not let that through, bb falls back to registration. It follows draft-ietf-oauth-client-id-metadata-document-03, which the draft MCP spec requires: the address is https with a path and no query or fragment, the document has no secret, and it lists `token_endpoint_auth_methods_supported: ["none"]` next to the older `token_endpoint_auth_method: "none"`, which servers built on -00 read. Draft -03 also says the authorization server must send `iss` back; bb still checks it only when it is sent or promised in the metadata, as for any other client, because servers built on -00 do not always send it. A wrong `iss` ends the sign-in either way.

### The callback route

`GET …/http/oauth/callback` has `auth: "local"`: the browser that comes back must be signed in to bb (or bb must have sign-in turned off). That works for a redirect from another site because bb's session cookie is `SameSite=Lax` and a top-level GET sends no `Origin` header. `state` alone would be enough to make the route safe to expose, since it cannot be guessed and is single-use; requiring a bb session as well means a sign-in can only be finished in a browser of this bb's owner. When that browser cannot reach bb (bb is remote and the service only allows a loopback redirect), the address it ends on can be pasted into the dialog or given to `finish-sign-in`.

The page it answers with is static HTML with no script, `Content-Security-Policy: default-src 'none'`, `no-store` and `no-referrer`. It shows the connection's name and bb's own sentences, never a value from the query. The Settings page learns the outcome from a realtime event on the `sign-in` channel.

The redirect address is built from the origin the person is using bb from (`origin` in the RPC, `--origin` in the CLI). It must be one of bb's own addresses (the app URL, a route or server-access address from the system config) or this machine, and must be https unless it is this machine.

### What a sign-in or a connection may make bb fetch

Every address in a sign-in comes from the server or its authorization server, so `guard.ts` checks each before fetching: http or https only, no credentials in the address, never a link-local or unspecified address (the cloud metadata address among them), and a server at a public address cannot send bb to a private or loopback one, nor to plain http. A server on this machine or the local network may use its neighbours. The connection goes to the addresses that the check saw: bb does not look the name up again, so a name that changes its answer after the check (DNS rebinding) cannot move the request. Redirects are not followed, answers are cut off at 1 MB and requests at 15 seconds. The SDK adds two checks of its own: a token endpoint must be https unless it is on this machine, and a token or registration request is not followed to another origin.

Every MCP request to a connection goes through the same check and the same pinned connection (`guard.send`), also each redirect that the SDK follows (the SDK follows a redirect only in the same origin). A connection on a public address cannot reach the metadata address, this machine or the local network, also when its name changes its answer. MCP requests do not get the https rule, the 1 MB cap or the 15 second limit: a connection may use plain http, as before, and its streams stay open. The pinned request is aborted through the caller's own signal, not the signal of a `Request` copy: Node's `Request` follows a signal through a controller it holds only weakly, so once the copy was garbage collected a cancelled call would have kept the server's stream open.

### What is stored and shown

Tokens, refresh tokens, client secrets and code verifiers are sealed with `SecretBox`, bound to `oauth-<kind>:<connection id>:<issuer>`, so a row copied to another connection or issuer does not open. RPC and CLI can start a sign-in and see that one exists (issuer, scope, expiry, whether it renews); nothing returns a token. Log lines carry event names, the connection's short name, the issuer and OAuth error codes. Error text from an authorization server is clipped, stripped of control characters and scrubbed of the secrets bb sent in that request before it is shown.

### The card in the thread

When a tool call from a thread fails with `NeedsSignInError` (the connection has no sign-in, its sign-in ended, or a tool needs more access), the engine does not fail the call. `withSignIn` in `src/engine/gateway.ts` asks `askSignIn`, which shows bb's sign-in card in that thread (`createSignInPrompt`, `bb.ui.requestInput` with the `sign-in` renderer), waits, and runs the whole call again once: name resolution, the catalog and the call itself. It does this for every way a thread calls a tool: `bb_mcp_call_tool`, and an agent's own MCP client through the aggregate or one-connection view (the HTTP request stays open, with the keep-alives of a slow call, as for a server's question).

- One card per thread and connection: calls that need the same sign-in while a card is open wait on it, and all of them are retried. A call that gives up (its client disconnects) stops waiting; the card stays, because the sign-in is still useful.
- The card starts the same sign-in as Settings (`connections.signIn` with the address the person uses bb at), opens the authorization page, and answers itself when the `sign-in` realtime event says the connection is signed in, wherever that happened (in the card, in Settings, or a pasted address). bb does not take the card's word for it: the answer counts only if the connection really has a sign-in (and, for "needs more access", no longer needs more).
- "Not now", the card's timeout (15 minutes), a stopped thread or an answer without a sign-in end the call with an error that says the person did not finish signing in, so the agent does not retry in a loop.
- Callers without a thread (a token from `bb mcp-gateway token`, the CLI outside a thread) get the error as before, pointing to Settings.
- A sign-in empties the connection's sessions (`gateway.forget`), which tells every connected client that the tool list changed. Clients that reread the list then see the connection's tools; Claude Code does not act on that notification, and its retried call returns the result anyway.

### Not done

Choosing among several authorization servers (the SDK takes the first), and client credentials and the other authorization extensions (DPoP, enterprise-managed, workload identity).

## Not here yet

The per-thread management setting, sampling and roots across eras (BB-59: only a modern client and server pass them to each other today), and MCP Apps. Extension notifications are not passed on, and in the aggregate view an extension needs a handler. From the era bridge of plan 5.4: no ping to an idle legacy server (idle sessions are closed instead), no batches (2025-03-26), no `notifications/roots/list_changed`, a park deadline that is not capped by the call timeout, and the completion notice of a legacy server's own link question is not passed on to a legacy client. Resuming a legacy server's stream with `Last-Event-ID` is left to the SDK and not tested.

## Tests

`pnpm exec turbo run test --filter=bb-plugin-bb--mcp-gateway`. `src/engine/gateway.test.ts` runs every combination of client era, server era and view; `src/engine/era-bridge.test.ts` covers the era bridge across client and server eras (conformance run C covers what both ends of a scenario can see; these tests also check what each side received): link questions, `-32042`, a retry without its answer, a restart, a stopped thread, a caller's cancel, a withdrawn question, and the questions of two threads, or two clients, interleaved on one legacy server; `src/engine/gateway-resources.test.ts` does the same for resources, prompts, completion and extensions (what a server is told, what a client is offered, and the namespacing), and `src/engine/gateway-skills.test.ts` for skills, read and verified with the SDK's own `SkillsClient`. `src/skills.test.ts` covers skills for agents through the plugin: loading from a modern and a legacy server, a changed file, `allowed-tools`, the list by RPC and CLI and after removal, the instructions line and the `$` mention. `src/manage.test.ts` drives the five management tools and the CLI from a thread through the fake plugin host's pending interactions: approve, decline, a wrong digest, a replaced proposal, a connection changed before approval, keys that appear in no result, row or log, narrowing without a card, import with a fake `ImportService` and with bb's own (`import --apply` from a thread and from a terminal), and sign-in through bb's card and a fake `SignInPrompt`. `app.test.tsx` covers the two cards, the Local command tab and a local command's page. `src/engine/gateway-tasks.test.ts` runs the Tasks rows in both views: the handle and its routing, refused ids, `-32021`, cancel, questions passed on or asked with the card once, held tasks for a modern client without the extension, a legacy client, `bb_mcp_call_tool`, a stopped caller and a question nobody can answer, and a thread that ends. `src/tasks.test.ts` does the same through the plugin: `bb_mcp_call_tool` with bb's card and with a stop, and an agent's own client over the token route with the card and archiving. The fake server's tasks are in `src/testing/fake-tasks.ts`. `src/stdio/host-runtime.test.ts` runs the fake stdio server (`src/testing/fake-stdio-server.mjs`) on this machine: the digest and environment checks, the minimal environment, framing, the bounded stderr, the lease, the process limit and reaping. `src/stdio/launch.test.ts` drives the engine through the host entry harness: nothing starts before an approval, a change needs a new one, the probe, first use from a thread (tools, resources and prompts), values out of logs, a restricted or offline machine, crash backoff and idle stop. `src/stdio/manage-launch.test.ts` drives the agent card and the CLI through the fake plugin host with the real host runtime behind it. `src/engine/gateway-lists.test.ts` covers pages (every list in pages of one, followed to the end by both eras, against one page with the default sizes; forged and borrowed cursors; a server that pages its own lists; `skills/list`), resource subscriptions for every pair of client era, server era and view (one upstream subscription for many clients, a change right after subscribing while a legacy server's stream is slow to open, a listen stream closed after a garbage collection, unsubscribe, an ended session, an address bb cannot reach) and log messages at the level a client set or asked for. `src/engine/param-headers.test.ts` covers `Mcp-Param-*` checks in the one-connection view (missing, broken Base64, a different value, numbers and booleans, and tools or calls without such headers left alone); `src/engine/input-responses.test.ts` covers answers sent without a `requestState` (passed on, or dropped for an undeclared kind, a link answer to a form-only client, a legacy server, and a thread whose card still shows); `src/engine/malformed-upstream.test.ts` covers malformed replies from a modern server.

Sign-in is tested against `src/testing/fake-auth-server.ts`, an authorization server in memory: metadata, dynamic registration, fetching a client document, the PKCE check, `iss`, refresh with rotation and reuse detection, revocation and tokens bound to an audience. `protectServer` puts it in front of the fake MCP server. `src/oauth/manager.test.ts` drives the flow in memory (`src/testing/oauth-rig.ts`); `src/oauth/plugin.test.ts` drives the whole plugin over real sockets through RPC, CLI and the callback route and checks that no token, code or secret appears in any output or log line.

### Phase 1 server end-to-end test

From the repository root after `pnpm install --frozen-lockfile`:

```sh
pnpm exec turbo run test --filter=@bb/server -- test/providers/mcp-gateway.test.ts
```

The test enables the experiment in a temporary bb server, installs the builtin, adds a protected connection over RPC, starts sign-in over RPC and follows the redirect. The thread start command collects the contributed `bb` MCP server. The host's agent runtime starts the real Claude bridge and Claude Agent SDK; a fake Claude executable reads the MCP config from the SDK's initialize request. The test supplies the server URL directly to the runtime rather than starting a host daemon. No Anthropic account, model, third-party authorization server or real upstream is involved.

The fake keeps one MCP client connected. It waits for the notification stream to open before reporting ready. After each access change the test waits for a new `notifications/tools/list_changed` on that client, then asks it to list and call again. Both disabling the connection and setting the thread override to off remove the tool and refuse the call; restoring the default between them restores the tool. Only the two permitted calls reach the upstream.

## The official conformance suite

From the same checkout, run every CI leg with one command:

```sh
pnpm --filter bb-plugin-bb--mcp-gateway conformance
```

No dev server, credentials, fixed ports or external services are needed. All listeners use free loopback ports and the temporary bb data directory and suite reports are removed at the end. CI installs the workspace dependencies and runs the same command. A clean local rehearsal on Linux with Node 22 and a warm pnpm store took about 4 seconds to install and 30 seconds to run every leg.

| Leg        | Requirements | Target                                                | Scored scenarios passing | Scored checks (pass / fail) |
| ---------- | ------------ | ----------------------------------------------------- | ------------------------ | --------------------------- |
| A (server) | 2026-07-28   | bb one-connection view, modern upstream               | 37 / 37                  | 120 / 0                     |
| B (server) | 2025-11-25   | bb one-connection view, legacy upstream               | 29 / 30                  | 69 / 1                      |
| C (server) | 2026-07-28   | bb one-connection view, era twin pinned to 2025-11-25 | 31 / 37                  | 108 / 7                     |
| C (server) | 2025-11-25   | bb one-connection view, era twin pinned to 2026-07-28 | 29 / 30                  | 69 / 1                      |
| D (client) | 2026-07-28   | gateway client driver                                 | 32 / 32                  | 474 / 0                     |
| E (client) | 2025-11-25   | gateway client driver                                 | 18 / 18                  | 298 / 0                     |

The scored scenarios are the ones `conformance list --requirements <revision>` names; the checks are counted from their `checks.json`. Baselines: A, D and E are empty; B lists `tools-call-sampling` (BB-59); C has its own two, reviewed below.

**A** starts the suite's reference server, installs the gateway in an isolated bb test server and adds the reference as a connection pinned to modern. A streaming proxy adds the token header (the suite cannot set it) and targets the real route with `?connection=everything`. It maps its own Host and Origin to the target's, preserves foreign values and supplies a content type on empty DELETEs.

**B** runs right after A in the same job against a second connection to the same reference server, pinned to 2025-11-25 (`?connection=legacy`), with its own baseline, [expected-failures-2025-11-25.yaml](conformance/expected-failures-2025-11-25.yaml). The one scored failure is `tools-call-sampling`: bb does not relay sampling between a 2025-11-25 client and server (deprecated; BB-59).

**C (across eras)** runs both requirement sets again, each against an upstream of the other era, so the gateway's era bridge sits in the middle: the 2026-07-28 suite against [the era twin](conformance/upstream/era-twin.ts) pinned to 2025-11-25 (`?connection=twin_legacy`), and the 2025-11-25 suite against the twin pinned to 2026-07-28 (`?connection=twin_modern`). The reference server offers different fixtures on its two faces, so the twin serves the plain server unchanged on `/mcp` and, on `/twin/mcp`, each face's fixtures also in the other era's form, with the same names, questions and results: on its 2025-11-25 face the input-required tools and prompt ask with `elicitation/create`, `sampling/createMessage` and `roots/list`; on its 2026-07-28 face `test_elicitation`, the two SEP-1034/1330 tools and `test_sampling` run the plain server's own handlers and return each request they send as an input request, `test_tool_with_logging` logs only at a requested `logLevel`, and discovery declares `logging` and `resources.subscribe` (served by `subscriptions/listen`). Runs A and B do not use the twin. Baselines, reviewed:

- [expected-failures-run-c-2026-07-28.yaml](conformance/expected-failures-run-c-2026-07-28.yaml): `input-required-result-basic-elicitation` and `-ignore-extra-params` want the input request key `user_name`; a 2025-11-25 server's `elicitation/create` has no key, so bb names it. `-basic-sampling`, `-basic-list-roots`, `-multiple-input-requests` and `-capability-check` need sampling or roots across eras, and `server-stateless` needs `-32021` for a caller without sampling (its other checks pass): sampling and roots are deprecated and not bridged across eras yet (BB-59).
- [expected-failures-run-c-2025-11-25.yaml](conformance/expected-failures-run-c-2025-11-25.yaml): `tools-call-sampling` (BB-59).

Run C found one gateway bug, now fixed: a legacy client's answer to a modern server's form was checked against the form's schema by the SDK and the call failed with `-32602`; bb now passes the answer on, as it does between two legacy peers, and the server judges it (`src/engine/era-bridge.test.ts`).

**D** runs [the client driver](src/testing/conformance-client.ts) against the suite's mock MCP and authorization servers. The driver exercises the gateway engine in memory, including its OAuth client; it follows the redirect in place of a browser. Only the suite's client-runner process preloads [loopback.mjs](conformance/loopback.mjs): its fixtures call `listen(0)` then immediately read the port. The adapter preserves synchronous port assignment while binding specifically to IPv4 loopback instead of all interfaces.

**E** runs the same driver against the 2025-11-25 requirement set, with the `client` list of the 2025-11-25 baseline (empty).

[expected-failures.yaml](conformance/expected-failures.yaml) names individual checks, not entire scenarios. The suite fails CI on an unexpected failure or warning, **and** when a listed check starts passing. The CLI runs unscored scenarios too ("Run and reported, but never scored": Tasks, OAuth extensions, pending ones such as `http-custom-header-server-validation`); their failures appear in the raw totals but never fail the job. The CLI refuses `--scenario` together with `--requirements`, so A's output cannot leave out the `tasks-*` scenarios: they fail there, unscored, because the reference server has none of their tools, and F runs them properly.

**Patches to the reference server.** [everything-server.ts](conformance/upstream/everything-server.ts) carries three patches, each marked `bb patch (BB-63)` with the rule it restores and the SDK's error, and exports four of its functions, unchanged, for the era twin:

1. **SSE framing.** `subscriptions/listen`, `test_streaming_elicitation` and `test_logging_tool` answer with `Content-Type: application/json` and several newline-separated messages in that body. 2026-07-28 `basic/transports/streamable-http.mdx`, Sending Messages, item 6: "If the body is a JSON-RPC _request_, the server **MUST** return either `Content-Type: application/json` (a single JSON object) or `Content-Type: text/event-stream` (an SSE response stream)." The SDK client fails with "Unexpected non-whitespace character after JSON", and on the listen stream never sees the list-change notifications. The patch writes the same messages as SSE events.
2. **`resultType`.** `test_logging_tool` and `test_streaming_elicitation` leave it out. 2026-07-28 `basic/index.mdx`: "The `result` **MUST** include a `resultType` field to indicate the type of the result." (An absent one counts as `complete` only "for backward compatibility with servers implementing earlier protocol versions".) The SDK client refuses the result.
3. **A tool with an `x-mcp-header` parameter** (`test_custom_header`). Not a defect: without one, `http-custom-header-server-validation` cannot test the server in front (bb) against "Any server that processes the message body **MUST** validate that encoded header values, after decoding if Base64-encoded, match the corresponding values in the request body."

The vendored copy is not behind: 1 and 2 are still on upstream `main` (96a6f94), reported there as issue #531 and open PRs #392 and #563 (issue #562), none merged. bb keeps rejecting such replies: `src/engine/malformed-upstream.test.ts` checks that two documents in one JSON body, a missing `resultType`, a body that is not JSON, and an event stream that ends or breaks before the response each reach the client as a JSON-RPC error at once. Leaving out 1 and 2 changes only those diagnostics: `server-stateless` passes 30 of 30 checks with the patches and fails 2 (plus 2 SHOULD warnings) without them. To see A against the unpatched file, from `plugins/mcp-gateway`:

```sh
git show 3d2fd5011e:plugins/mcp-gateway/conformance/upstream/everything-server.ts > conformance/upstream/stock.ts && MCP_CONFORMANCE_FIXTURE=./upstream/stock.ts pnpm conformance; rm conformance/upstream/stock.ts
```

With the empty baseline that run stops after A and names `server-stateless`.

**F (Tasks, not scored)** runs after A in the same job: the ten `tasks-*` scenarios, one at a time, against [a tasks fixture](src/testing/tasks-fixture.ts) behind the one-connection view (`?connection=tasks`), with the fixture tools the scenarios call (`greet`, `slow_compute`, `failing_job`, `protocol_error_job`, `confirm_delete`, `multi_input`, `test_tool_with_task`). It prints a table and never fails the job. The fixture alone passes 44 of 44 checks; through bb 43 of 44 pass. The one failure is by design: `tasks-required-task-error` expects `-32021` when a client without the extension calls a tool that needs a task, and bb instead declares the extension itself and waits for the task (see Tasks). `tasks-status-notifications` has no checks yet (the suite skips it).

**Pins:** the CLI and requirement set come from the dev dependency `@modelcontextprotocol/conformance@0.2.0-alpha.12`. The npm package omits the examples. [The reference source and its license](conformance/upstream/) are copied from [modelcontextprotocol/conformance at 96a6f94](https://github.com/modelcontextprotocol/conformance/blob/96a6f9478b7f2e125cf0360a213383cf57533893/examples/servers/typescript/everything-server.ts), the revision used for the manual comparison. Besides the three patches above, only the final listen block was replaced with an app export so the runner owns the port and shutdown. When refreshing it, compare the scored checks and review each baseline entry before changing the file. C runs in the same job, after B.
