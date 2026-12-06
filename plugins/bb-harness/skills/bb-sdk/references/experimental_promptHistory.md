# bb SDK: experimental_promptHistory

1 methods of `experimental_promptHistory`: the prompts a person sent before.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_promptHistory.list

`args` (optional):

```ts
{
  cursor?: string;
  limit?: string | number;
}
```

Returns: `{ entries: { id: string; createdAt: number; input: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId: string; label: string; projectId?: string | undefined; } | { kind: "project"; projectId: string; label: string; } | { kind: "section"; sect…`

## Types named above

### ExperimentalPromptHistoryListArgs

```ts
{
  cursor?: string;
  limit?: string | number;
}
```
