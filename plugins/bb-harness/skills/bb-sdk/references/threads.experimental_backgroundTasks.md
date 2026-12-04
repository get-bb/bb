# bb SDK: threads.experimental_backgroundTasks

2 methods of `threads.experimental_backgroundTasks`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.experimental_backgroundTasks.list

Running background tasks, with the timeline item id of each.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ backgroundTasks: { itemId: string; taskType: string; description: string; taskStatus: "completed" | "failed" | "pending" | "running" | "stopped" | "paused" | "killed"; stoppable: boolean; }[]; }`

## threads.experimental_backgroundTasks.stop

Stop one running background task without stopping the thread or its other tasks. Only tasks listed with `stoppable: true` can be stopped; the task settles as stopped once the provider reports it, which may follow an `in-progress` result.

`args`:

```ts
{
  itemId: string;
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

The types named above are in `references/threads.types.md`.
