# bb SDK: guide

1 methods of `guide`: bb's own guide text.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## guide.render

`args` (optional):

```ts
{
  chapter?: string;
}
```

Returns: `GuideRenderResult`

## Types named above

### GuideRenderArgs

```ts
{
  chapter?: string;
}
```
