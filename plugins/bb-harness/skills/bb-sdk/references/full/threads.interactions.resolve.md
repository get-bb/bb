# threads.interactions.resolve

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
        enabled: false | null | true;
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
        enabled: false | null | true;
      } | null;
    } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: unknown };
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
        enabled: false | null | true;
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
        enabled: false | null | true;
      } | null;
    } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: unknown };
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
