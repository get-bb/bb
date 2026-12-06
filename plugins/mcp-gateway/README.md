# MCP connections (`bb--mcp-gateway`)

bb connects to MCP servers once and serves them to agents. This file explains the code; `PLUGIN_OVERVIEW.md` is the user-facing description and `skills/mcp-gateway/SKILL.md` is what agents read.

The plugin registers nothing unless the `mcpGateway` experiment is on.

## Layout

| File                          | What it holds                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/server.ts`               | The plugin factory: store, engine, the `/mcp` route, RPC, CLI.                                                                                                    |
| `src/connections.ts`          | The connection table and its validation. Header values are sealed.                                                                                                |
| `src/secrets.ts`              | AES-256-GCM sealing with a key kept in the plugin's own directory (mode 0600). Sealed text is bound to a purpose, so one row's secret does not open as another's. |
| `src/tokens.ts`               | Session tokens (`bbgw_s_…`): signed, expiring, naming a thread or none.                                                                                           |
| `src/service.ts`              | The operations on connections. CLI and RPC both call it.                                                                                                          |
| `src/cli.ts`                  | `bb mcp-gateway`.                                                                                                                                                 |
| `src/engine/gateway.ts`       | Serves MCP clients in both eras and reaches servers in both eras.                                                                                                 |
| `src/engine/upstream.ts`      | One connection to one server.                                                                                                                                     |
| `src/engine/interact.ts`      | The bridge between the two ways a server asks for input.                                                                                                          |
| `src/engine/request-state.ts` | The sealed state between an `input_required` result and its retry.                                                                                                |
| `src/engine/names.ts`         | Tool names in the aggregate view.                                                                                                                                 |
| `src/testing/`                | An in-memory MCP server and a rig that puts the gateway in front of it.                                                                                           |

## The two views

- **Aggregate** (`…/http/mcp`): every enabled connection's tools, each named `<short name>__<tool>`. A name that would exceed 64 characters or carries characters some model API refuses is shortened and given a hash of the original. `x-mcp-header` annotations are removed from the schemas, because the gateway builds those headers itself.
- **One connection** (`…/http/mcp?connection=<short name>`): the server as it is, with its tools, resources, prompts and completion. Plugin routes match exact paths only, so the connection is a query parameter.

## Two eras on both sides

"Modern" is protocol 2026-07-28: no session, capabilities on every request, and a server asks for input by answering `input_required`. "Legacy" is 2025-11-25 and older: a session opened by `initialize`, and a server asks for input by sending a request while the call runs.

Toward clients, `isLegacyRequest` decides per request. Legacy requests go to a transport per session; a session answers only to the token and the view that opened it, and is closed after 30 idle minutes. Everything else goes to the SDK's stateless handler. A modern request that is answered within a second gets a plain JSON response, so an error keeps its HTTP status (400 for a missing capability, 404 for an unknown method). One that takes longer gets the head of an event stream at once and a keep-alive comment every 20 seconds, so a call that waits for a person is not cut off by a proxy's wait for the first byte.

Toward servers, the SDK client probes with `server/discover` and falls back to `initialize`. The stream for list changes (`subscriptions/listen`) opens in the background: a server that answers it slowly or wrongly must not hold up the first call.

A server is told only what the caller of a call can really do. Each connection has one client that declares nothing (it lists the catalog and serves callers who cannot be asked), and further clients are opened as needed, one per set of capabilities (elicitation, sampling, roots) for a modern server, and one per caller and set of capabilities for a legacy server, because of the next section.

## Who a legacy server's question belongs to

A legacy server's request carries nothing that says which call caused it. `Upstream` runs every call inside an `AsyncLocalStorage` scope and wraps `fetch`: when a server request appears on the response stream of a call, it is tagged with that call. A server may instead send it on the session's separate stream; then it goes to the oldest call still running on that session. Since a legacy session serves one caller, the question always reaches the right caller. A request that arrives while no call is running is refused.

## Who answers a question

In order (`Interactor`):

1. The caller's thread is known and bb can ask (`askUser`): bb asks the person. Not wired yet; it arrives with the agent tools.
2. A legacy client that declared elicitation: the question is sent on the stream of its call.
3. A modern client that declared elicitation: the call returns `input_required`. If the server is modern too, its requests (also sampling and roots, when the client declared them) are passed on and its `requestState` travels inside the gateway's own. If the server is legacy, the call to it stays open ("parked") until the client retries with the answer, for at most 10 minutes.
4. Otherwise the call fails and says why: error `-32021` to a modern client, an error result to anyone else. The gateway never answers "decline" on a person's behalf.

The gateway's `requestState` is sealed and names the token and a digest of the request, so it cannot be read, replayed onto another call, or used by another caller.

## Not here yet

OAuth sign-in, servers started as a local command, per-project scoping, the Settings page, handing the address to each harness automatically, bb's own question card, logging, resource subscriptions, sampling and roots through a legacy hop, Tasks and MCP Apps. Resources and prompts are served in the one-connection view only.

## Tests

`pnpm exec turbo run test --filter=bb-plugin-bb--mcp-gateway`. `src/engine/gateway.test.ts` runs every combination of client era, server era and view.

## The official conformance suite

`@modelcontextprotocol/conformance` tests a server by URL and calls fixed tool names, so it runs against the one-connection view with the suite's own reference server behind it. The suite cannot send the token header; a few lines of proxy in front of the gateway add it.

```
bb mcp-gateway add http://127.0.0.1:<port>/mcp --slug everything --era modern
bb mcp-gateway token --ttl 24h
conformance server --url <proxy>/mcp --requirements 2026-07-28
```

Measured with suite 0.2.0-alpha.12:

| Suite      | Server behind the gateway | Scored scenarios passing |
| ---------- | ------------------------- | ------------------------ |
| 2026-07-28 | pinned to 2026-07-28      | 36 of 37                 |
| 2025-11-25 | pinned to legacy          | 25 of 30                 |

The one modern failure is two checks the suite reports as not testable: the reference server answers two diagnostic tools with replies the SDK client refuses (two JSON documents in one JSON body; a result without `resultType`). The five legacy failures are logging, sampling and resource subscriptions, which are not built yet.
