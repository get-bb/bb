# bb SDK: experimental_connections

14 methods of `experimental_connections`: experimental_connections.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_connections.approveDeviceSignIn

`args`:

```ts
{
  approve: boolean;
  userCode: string;
}
```

Returns: `{ approved: boolean; clientName: string; scopes: string[]; }`

## experimental_connections.consentRequest

`args`:

```ts
{
  oauthQuery: string;
}
```

Returns: `{ clientName: string; scopes: string[]; redirectHost: string | null; }`

## experimental_connections.decideConsent

`args`:

```ts
{
  approve: boolean;
  oauthQuery: string;
}
```

Returns: `{ redirectUrl: string; }`

## experimental_connections.deviceSignIn

`args`:

```ts
{
  userCode: string;
}
```

Returns: `{ clientName: string; scopes: string[]; redirectHost: string | null; }`

## experimental_connections.get

`args`:

```ts
{
  id: string;
}
```

Returns: `{ id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; createdAt: number; revokedAt: number | null; revokedReason: str…`

## experimental_connections.list

Takes no arguments.

Returns: `{ connections: { id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; createdAt: number; revokedAt: number | null; rev…`

## experimental_connections.listIncoming

Takes no arguments.

Returns: `{ connections: { id: string; clientId: string; label: string; userId: string; scopes: string[]; remoteServerId: string | null; remoteLabel: string | null; remoteVersion: string | null; connected: boolean; createdAt: number; lastUsedAt: number; }[]; }`

## experimental_connections.locateThread

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ connection: { id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; createdAt: number; revokedAt: number | null; revo…`

## experimental_connections.reconnect

`args`:

```ts
{
  id: string;
}
```

Returns: `{ id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; createdAt: number; revokedAt: number | null; revokedReason: str…`

## experimental_connections.remove

`args`:

```ts
{
  id: string;
}
```

Returns: `{ removed: true; remoteRevoked: boolean; }`

## experimental_connections.resume

Takes no arguments.

Returns: `{ connections: { id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; createdAt: number; revokedAt: number | null; rev…`

## experimental_connections.revokeIncoming

`args`:

```ts
{
  id: string;
}
```

Returns: `{ revoked: true; }`

## experimental_connections.signInState

`args`:

```ts
{
  flowId: string;
}
```

Returns: `{ status: "pending"; } | { status: "connected"; connection: { id: string; name: string; url: string; scopes: string[]; status: "revoked" | "connecting" | "connected" | "offline" | "held"; lastError: string | null; remoteServerId: string; remoteLabel: string | null; remoteVersion: string | null; cre…`

## experimental_connections.startSignIn

`args`:

```ts
{
  method: "browser" | "device";
  name: string | null;
  scopes: ("threads:read" | "threads:tell")[];
  url: string;
}
```

Returns: `{ method: "browser"; flowId: string; authorizationUrl: string; } | { method: "device"; flowId: string; userCode: string; verificationUri: string; verificationUriComplete: string; expiresAt: number; }`
