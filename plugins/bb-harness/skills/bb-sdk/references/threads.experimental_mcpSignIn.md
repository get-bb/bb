# bb SDK: threads.experimental_mcpSignIn

2 methods of `threads.experimental_mcpSignIn`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.experimental_mcpSignIn.complete

With `callbackUrl` (the address the browser ended on after approving), finish the sign-in. Without it, report whether a sign-in finished on its own, as when the browser runs on the thread's machine.

`args`:

```ts
{
  callbackUrl?: string;
  scope?: string | null;
  server: string;
  threadId: string;
}
```

Returns: `{ signedIn: boolean; }`

## threads.experimental_mcpSignIn.start

Start the provider's sign-in. Returns the page to open in a browser, or `authorizationUrl: null` when the server is already signed in.

`args`:

```ts
{
  scope?: string | null;
  server: string;
  threadId: string;
}
```

Returns: `{ authorizationUrl: string | null; }`

The types named above are in `references/threads.types.md`.
