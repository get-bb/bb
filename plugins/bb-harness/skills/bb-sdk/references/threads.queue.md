# bb SDK: threads.queue

1 methods of `threads.queue`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.queue.list

`args` (optional):

```ts
{
  threadId?: string;
  waitHolder?: string;
}
```

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; presentation: "message" | "notification"; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: nu…`

The types named above are in `references/threads.types.md`.
