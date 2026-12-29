# Questions and approvals

Find a pending request, then answer it:

```sh
bb thread interactions list <thread>
bb thread interactions respond <interactionId> <thread> --value '<json>'
```

The SDK call is `threads.interactions.respond`. An invalid answer never grants
access. Stopping the turn answers `cancel`.

Approving access is the user's decision. Answer for them only when they told you
to.

## Codex questions

```json
{ "answers": { "question-1": { "selected": ["option-2"] } } }
```

Questions and options are numbered from 1 in order. Use `"freeText"` for a typed
answer.

- `request_user_input` pauses the turn until it is answered.
- `request_user_input_async` doesn't. Its card stays open for up to an hour
  after the turn ends. Submitting sends the answer as a message, steering an
  active turn or starting a new one. Dismissing sends nothing.

## MCP requests

These arrive as a `provider-codex/mcp-elicitation` interaction, pause the turn,
and name the MCP server that asks.

| Request                 | Answer                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| Computer Use app access | `{"action":"accept","persist":"session"}`, or `"always"` when `scopes` includes it                   |
| Tool approval           | `{"action":"accept"}`, with an offered `persist` if wanted                                           |
| Form                    | `{"action":"accept","content":{...}}`                                                                |
| URL                     | `{"action":"accept"}`, after the user opened it. It means opened, not that the outside flow finished |
| Any                     | `{"action":"decline"}` or `{"action":"cancel"}`                                                      |

- **Computer Use access** comes only from Codex's `cua_repl` server, and shows
  the app's name, icon, and high-risk warnings. The same metadata from any other
  server shows as a plain tool approval. Codex stores the grant. It is separate
  from macOS Accessibility and Screen Recording permission.
- **Tool approvals** (`codex_approval_kind: "mcp_tool_call"`) show the tool and
  its arguments.
- **Forms** take text, numbers, integers, booleans, and single or multiple
  choices, and are checked again before they reach Codex. For a schema bb can't
  show, the only answer is to decline.
