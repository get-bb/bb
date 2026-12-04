# bb SDK: status

1 methods of `status`: status items shown in the app.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## status.get

`args` (optional):

```ts
{
  projectId?: string;
  threadId?: string;
}
```

Returns: `StatusResult`

## Types named above

### StatusGetArgs

```ts
{
  projectId?: string;
  threadId?: string;
}
```
