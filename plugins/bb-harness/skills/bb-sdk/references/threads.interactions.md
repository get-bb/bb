# bb SDK: threads.interactions

5 methods of `threads.interactions`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.interactions.cancel

`args`:

```ts
{
  interactionId: string;
  threadId: string;
}
```

Returns: `{ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { k…`

## threads.interactions.get

One interaction, with its questions and their option values for a user question, or the request for an approval.

`args`:

```ts
{
  interactionId: string;
  threadId: string;
}
```

Returns: `{ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { k…`

## threads.interactions.list

`args`:

```ts
{
  threadId: string;
}
```

Returns: `({ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { …`

## threads.interactions.resolve

Answers a user question or decides an approval. A thread paused on one cannot take a message until it is answered. Answer a question with `{ kind: "user_answer", answers: { [questionId]: { selected: [optionValue], freeText?: string } } }`: `selected` takes option values, not labels, and may be empty when `freeText` answers. Decide an approval with `{ decision: "deny" }` or `{ decision: "allow_once" | "allow_for_session", grantedPermissions }`.

`args`:

```ts
{
  interactionId: string;
  resolution: {
    decision: "allow_once";
    grantedPermissions: { fileSystem, network } | null;
  } | {
    decision: "allow_for_session";
    grantedPermissions: { fileSystem, network } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: { freeText?, selected } };
    kind: "user_answer";
  } | {
    description?: { detail?, payload?, title? };
    kind: "plugin_submitted";
  } | {
    kind: "request_answer";
    value: unknown;
  };
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.interactions.resolve.md`.

Returns: `{ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { k…`

## threads.interactions.respond

Answers a plugin form or a request an agent raised through a provider (kind `<pluginId>/<name>`) with a JSON value in the shape it defines.

`args`:

```ts
{
  interactionId: string;
  threadId: string;
  value: unknown;
}
```

Returns: `{ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { k…`

The types named above are in `references/threads.types.md`.
