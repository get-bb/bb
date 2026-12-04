# bb SDK: experimental_server

7 methods of `experimental_server`: this server's own address, sharing and updates.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_server.cancelMove

Takes no arguments.

Returns: `{ moveId: string; state: "preparing" | "switching" | "recovery_required" | "completed" | "failed" | "cancelled"; mode: "connect" | "direct"; targetHostId: string; targetHostName: string; serverUrl: string; destinationStatusUrl: string | null; startedAt: number; finishedAt: number | null; error: { s…`

## experimental_server.checkMove

`args`:

```ts
{
  serverUrl: string | null;
  targetHostId: string;
}
```

Returns: `{ targetHostId: string; targetHostName: string; mode: "connect" | "direct"; serverUrl: string | null; requiresServerUrl: boolean; targetDataDir: string | null; existingTargetServerData: { path: string; sizeBytes: number; } | null; items: { id: string; severity: "blocker" | "warning" | "info"; title…`

## experimental_server.export

**Cannot be called from a script (binary).** It returns raw bytes (ReadableStream), which cannot cross into a script as JSON. Read the file on a machine with the read tool instead.

`args` (optional):

```ts
{
}
```

Returns: `ServerExportResult`

## experimental_server.moveStatus

`args` (optional):

```ts
{
}
```

Returns: `{ move: { moveId: string; state: "preparing" | "switching" | "recovery_required" | "completed" | "failed" | "cancelled"; mode: "connect" | "direct"; targetHostId: string; targetHostName: string; serverUrl: string; destinationStatusUrl: string | null; startedAt: number; finishedAt: number | null; er…`

## experimental_server.retrySweepFailures

Takes no arguments.

Returns: `{ retried: number; }`

## experimental_server.startMove

`args`:

```ts
{
  archiveExistingTargetServerData: boolean;
  serverUrl: string | null;
  stopRunningWork: true;
  targetHostId: string;
}
```

Returns: `{ moveId: string; state: "preparing" | "switching" | "recovery_required" | "completed" | "failed" | "cancelled"; mode: "connect" | "direct"; targetHostId: string; targetHostName: string; serverUrl: string; destinationStatusUrl: string | null; startedAt: number; finishedAt: number | null; error: { s…`

## experimental_server.sweepFailures

`args` (optional):

```ts
{
}
```

Returns: `{ failures: { sweep: string; itemKey: string; attempts: number; firstFailedAt: number; lastError: string; retryAt: number; needsRecovery: boolean; }[]; }`

## Types named above

### ServerExportArgs

```ts
{
}
```

### ServerMoveCheckArgs

```ts
{
  serverUrl: string | null;
  targetHostId: string;
}
```

### ServerMoveStatusArgs

```ts
{
}
```

### ServerSweepFailuresArgs

```ts
{
}
```
