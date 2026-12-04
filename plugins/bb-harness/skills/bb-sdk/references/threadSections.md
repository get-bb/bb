# bb SDK: threadSections

4 methods of `threadSections`: the sections threads are filed under.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threadSections.create

`args`:

```ts
{
  name: string;
}
```

Returns: `{ id: string; name: string; createdAt: number; updatedAt: number; }`

## threadSections.delete

`args`:

```ts
{
  id: string;
}
```

Returns: `{ id: string; name: string; updatedThreadCount: number; }`

## threadSections.list

`args` (optional):

```ts
{
}
```

Returns: `{ id: string; name: string; createdAt: number; updatedAt: number; }[]`

## threadSections.update

`args`:

```ts
{
  id: string;
  name: string;
}
```

Returns: `{ id: string; name: string; updatedThreadCount: number; }`

## Types named above

### ThreadSectionListArgs

```ts
{
}
```
