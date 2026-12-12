# threads.interactions.resolve

Answers a user question or decides an approval. A thread paused on one cannot take a message until it is answered. Answer a question with `{ kind: "user_answer", answers: { [questionId]: { selected: [optionValue], freeText?: string } } }`: `selected` takes option values, not labels, and may be empty when `freeText` answers. Decide an approval with `{ decision: "deny" }` or `{ decision: "allow_once" | "allow_for_session", grantedPermissions }`.

The whole shape of its arguments.

`args`:

```ts
{
  interactionId: string;
  resolution: {
    decision: "allow_once";
    grantedPermissions: {
      fileSystem: {
        read: string[];
        write: string[];
      } | null;
      network: {
        enabled: boolean | null;
      } | null;
    } | null;
  } | {
    decision: "allow_for_session";
    grantedPermissions: {
      fileSystem: {
        read: string[];
        write: string[];
      } | null;
      network: {
        enabled: boolean | null;
      } | null;
    } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: {
      freeText?: string;
      selected: string[];
    } };
    kind: "user_answer";
  } | {
    description?: {
      detail?: string;
      payload?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
      title?: string;
    };
    kind: "plugin_submitted";
  } | {
    kind: "request_answer";
    value: unknown;
  };
  threadId: string;
}
```

## Types named above

### ThreadInteractionResolveArgs

```ts
{
  interactionId: string;
  resolution: {
    decision: "allow_once";
    grantedPermissions: {
      fileSystem: {
        read: string[];
        write: string[];
      } | null;
      network: {
        enabled: boolean | null;
      } | null;
    } | null;
  } | {
    decision: "allow_for_session";
    grantedPermissions: {
      fileSystem: {
        read: string[];
        write: string[];
      } | null;
      network: {
        enabled: boolean | null;
      } | null;
    } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: {
      freeText?: string;
      selected: string[];
    } };
    kind: "user_answer";
  } | {
    description?: {
      detail?: string;
      payload?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
      title?: string;
    };
    kind: "plugin_submitted";
  } | {
    kind: "request_answer";
    value: unknown;
  };
  threadId: string;
}
```

Returns: `{ id: string; threadId: string; status: "pending" | "resolved" | "interrupted" | "resolving"; statusReason: string | null; createdAt: number; resolvedAt: number | null; turnId: string; providerId: string; providerThreadId: string; providerRequestId: string; payload: { kind: "approval"; subject: { k…`
