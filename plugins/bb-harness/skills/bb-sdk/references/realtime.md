# bb SDK: realtime

1 methods of `realtime`: live events over a websocket.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## subscribe

**Cannot be called from a script (subscribe).** It subscribes a callback to live events over a websocket, and a script cannot pass a function. Read the current state with a get or list method, and call again later.

`args`:

```ts
unknown;
```

Returns: `() => void`
