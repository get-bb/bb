# Prompts from a plugin

```ts
bb.sdk.plugins.callRpc({ pluginId: "bb--prompt-library", method, input });
```

| Method     | Input                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`   | `{ query, scope: "thread" \| "project" \| "global", projectId, threadId, composer: "new-thread" \| "follow-up", waitForHistory, refreshHistory }` |
| `star`     | `{ prompt: { text, mentions }, title? }`                                                                                                          |
| `setTitle` | `{ id, title }`, with `null` to clear; returns the same                                                                                           |
| `unstar`   | `{ id }`                                                                                                                                          |
| `markUsed` | `{ id }`                                                                                                                                          |

`search` returns `{ prompts, loading, historyError }`. `projectId` and
`threadId` may be null. Each row has `kind: "starred" | "recent"`, and starred
rows have `title` and a highlighted `titleSnippet`.

`waitForHistory` and `refreshHistory` default to `true`. For results as they
load:

1. Call with `waitForHistory: false` to get what is there now.
2. While `loading` is true, call again with `refreshHistory: false`, which
   doesn't start another refresh.
3. If `historyError` is set, call with `refreshHistory: true` to try again.

To page through the raw history, use
`bb.sdk.experimental_promptHistory.list({ cursor, limit })`.
