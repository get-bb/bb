# bb SDK: threads.events

2 methods of `threads.events`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.events.list

A page of the thread's stored events, oldest first unless `order` is `"desc"`. A page holds at most 100 events: `limit` is a number or a decimal string from 1 to 100 (the default), and a larger value is refused. For more, call again with `afterSeq` set to the `seq` of the last event read, or `beforeSeq` when reading `"desc"`. `types` keeps only those event types.

`args`:

```ts
{
  afterSeq?: string | number;
  beforeSeq?: string | number;
  limit?: string | number;
  order?: "asc" | "desc";
  threadId: string;
  types?: ("client/thread/start" | "client/turn/rejected" | "client/turn/requested" | "client/turn/start" | "item/agentMessage/delta" | "item/backgroundTask/completed" | "item/backgroundTask/progress" | "item/commandExecution/outputDelta" | "item/completed" | "item/delegation/completed" | "item/delegation/progress" | "item/fileChange/outputDelta" | "item/mcpToolCall/progress" | "item/plan/delta" | "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" | "item/started" | "item/toolCall/progress" | "provider.env-resolved" | "provider/error" | "provider/modelFallback" | "provider/rateLimits/updated" | "provider/unhandled" | "provider/warning" | "system/error" | "system/interaction/lifecycle" | "system/manager/user_message" | "system/operation" | "system/permissionGrant/lifecycle" | "system/provider-turn-watchdog" | "system/thread-provisioning" | "system/thread/interrupted" | "system/userQuestion/lifecycle" | "thread/compacted" | "thread/context/cleared" | "thread/contextWindowUsage/updated" | "thread/extensionState/updated" | "thread/goal/cleared" | "thread/goal/updated" | "thread/identity" | "thread/name/updated" | "thread/started" | "thread/tokenUsage/updated" | "turn/completed" | "turn/diff/updated" | "turn/input/accepted" | "turn/mainRun/updated" | "turn/plan/updated" | "turn/started")[];
}
```

Returns: `ThreadEventRow[]`

## threads.events.wait

`args`:

```ts
{
  afterSeq?: string | number;
  threadId: string;
  type: string;
  waitMs: string | number;
}
```

Returns: `ThreadEventRow | null`

The types named above are in `references/threads.types.md`.
