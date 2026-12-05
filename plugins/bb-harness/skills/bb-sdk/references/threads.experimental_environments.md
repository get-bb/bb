# bb SDK: threads.experimental_environments

3 methods of `threads.experimental_environments`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.experimental_environments.attach

Link an environment the thread did not make, such as a worktree another thread runs in. Refused for a destroyed environment, one being removed or still being prepared, one a plugin holds, the one the thread runs in, and for an archived thread. Attaching twice changes nothing. Resolves to the thread's links.

`args`:

```ts
{
  environmentId: string;
  threadId: string;
}
```

Returns: `{ environments: { environmentId: string; origin: "made" | "attached"; linkedAt: number; }[]; }`

## threads.experimental_environments.detach

Remove the thread's link and nothing else: the environment stays, and is cleaned up by the usual rules once nothing keeps it. Detaching an environment the thread does not link changes nothing. Resolves to the thread's links.

`args`:

```ts
{
  environmentId: string;
  threadId: string;
}
```

Returns: `{ environments: { environmentId: string; origin: "made" | "attached"; linkedAt: number; }[]; }`

## threads.experimental_environments.list

The thread's links, ready environments first and the newest first within each, with `origin` `"made"` or `"attached"`. Destroyed environments and the environment the thread runs in are left out.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ environments: { environmentId: string; origin: "made" | "attached"; linkedAt: number; }[]; }`

The types named above are in `references/threads.types.md`.
