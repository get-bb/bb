# bb SDK: hosts

26 methods of `hosts`: machines: list them, read their directories, manage them.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## hosts.cloneDefaultPath

`args`:

```ts
{
  hostId: string;
  projectId: string;
}
```

Returns: `{ path: string; }`

## hosts.createJoinCode

Takes no arguments.

Returns: `{ joinCode: string; hostId: string; expiresAt: number; }`

## hosts.delete

`args`:

```ts
{
  force?: boolean;
  hostId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; warnings: string[]; }`

## hosts.directory

`args`:

```ts
{
  hostId: string;
  path?: string;
}
```

Returns: `{ directory: string; parent: string | null; entries: { kind: "file" | "directory"; name: string; path: string; }[]; roots: string[]; }`

## hosts.experimental_create

`args`:

```ts
{
  inputs: unknown;
  key?: string;
  machineProviderId: string;
  ownerThreadId?: string | null;
  wait?: boolean;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.experimental_deleteOldServerCopy

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ deleted: boolean; }`

## hosts.experimental_discoverRepos

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ repos: { path: string; name: string; lastActivityAt: string; originUrl: string | null; projectId: string | null; }[]; truncated: boolean; unreadableCount: number; }`

## hosts.experimental_getEnrollmentCommand

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ command: string; windowsCommand: string; expiresAt: number; } | null`

## hosts.experimental_listProviders

`args` (optional):

```ts
{
}
```

Returns: `{ id: string; displayName: string; description: string; icon: string; logoUrl: string | null; pluginId: string; inputs: JsonValue; acceptsEmptyInputs: boolean; supportsSuspend: boolean; }[]`

## hosts.experimental_providerCliInstallJobs.get

`args`:

```ts
{
  hostId: string;
  jobId: string;
}
```

Returns: `{ state: "running"; id: string; hostId: string; provider: string; actionKind: "install" | "update"; startedAt: number; } | { state: "completed"; finishedAt: number; events: ({ type: "started"; provider: string; command: string; } | { type: "output"; provider: string; stream: "stdout" | "stderr"; te…`

## hosts.experimental_providerCliInstallJobs.list

`args`:

```ts
{
  hostId: string;
}
```

Returns: `({ state: "running"; id: string; hostId: string; provider: string; actionKind: "install" | "update"; startedAt: number; } | { state: "completed"; finishedAt: number; events: ({ type: "started"; provider: string; command: string; } | { type: "output"; provider: string; stream: "stdout" | "stderr"; t…`

## hosts.experimental_providerCliInstallJobs.wait

`args`:

```ts
{
  hostId: string;
  jobId: string;
}
```

Returns: `{ state: "running"; id: string; hostId: string; provider: string; actionKind: "install" | "update"; startedAt: number; } | { state: "completed"; finishedAt: number; events: ({ type: "started"; provider: string; command: string; } | { type: "output"; provider: string; stream: "stdout" | "stderr"; te…`

## hosts.experimental_reconcile

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.experimental_reconnect

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ command: string; windowsCommand: string; expiresAt: number; hostId: string; }`

## hosts.experimental_resume

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.experimental_retryCleanup

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; warnings: string[]; }`

## hosts.experimental_startProviderCliInstall

`args`:

```ts
{
  actionKind: "install" | "update";
  hostId: string;
  provider: string;
}
```

Returns: `{ state: "running"; id: string; hostId: string; provider: string; actionKind: "install" | "update"; startedAt: number; } | { state: "completed"; finishedAt: number; events: ({ type: "started"; provider: string; command: string; } | { type: "output"; provider: string; stream: "stdout" | "stderr"; te…`

## hosts.experimental_suspend

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.get

`args`:

```ts
{
  hostId: string;
  includeRemoved?: boolean;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.installProviderCli

`args`:

```ts
{
  actionKind: "install" | "update";
  hostId: string;
  provider: string;
}
```

Returns: `({ type: "started"; provider: string; command: string; } | { type: "output"; provider: string; stream: "stdout" | "stderr"; text: string; } | { type: "completed"; provider: string; exitCode: number | null; signal: string | null; success: boolean; } | { type: "error"; provider: string; message: stri…`

## hosts.list

`args` (optional):

```ts
{
  includeCreating?: boolean;
  ownerThreadId?: string;
  type?: "ephemeral" | "persistent";
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## hosts.pathsExist

`args`:

```ts
{
  hostId: string;
  paths: string[];
}
```

Returns: `{ existence: Record<string, boolean>; }`

## hosts.pickFolder

`args`:

```ts
{
  clientHostId: string;
  hostId: string;
}
```

Returns: `{ path: string | null; }`

## hosts.providerCliStatus

`args`:

```ts
{
  hostId: string;
  refresh?: boolean;
}
```

Returns: `{ [x: string]: { displayName: string; executableName: string; executablePath: string | null; installed: boolean; installSource: "notInstalled" | "external" | "npmGlobal"; currentVersion: string | null; latestVersion: string | null; minimumSupportedVersion: string | null; npmPackageName: string | nu…`

## hosts.retryUpdate

`args`:

```ts
{
  hostId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## hosts.update

`args`:

```ts
{
  hostId: string;
  kindOverride?: "cloud" | "desktop" | "laptop" | null | "server";
  name?: string;
  notifyWhenOffline?: false | null | true;
}
```

Returns: `{ id: string; name: string; type: "persistent" | "ephemeral"; status: "connected" | "disconnected"; machineProviderId: string | null; ownerThreadId: string | null; kind: "laptop" | "desktop" | "server" | "cloud" | null; detectedKind: "laptop" | "desktop" | "server" | "cloud" | null; kindOverride: "…`

## Types named above

### HostActionArgs

```ts
{
  hostId: string;
}
```

### HostCloneDefaultPathArgs

```ts
{
  hostId: string;
  projectId: string;
}
```

### HostDeleteArgs

```ts
{
  force?: boolean;
  hostId: string;
}
```

### HostDirectoryArgs

```ts
{
  hostId: string;
  path?: string;
}
```

### HostDiscoverReposArgs

```ts
{
  hostId: string;
}
```

### HostGetArgs

```ts
{
  hostId: string;
}
```

### HostListArgs

```ts
{
  includeCreating?: boolean;
  ownerThreadId?: string;
  type?: "ephemeral" | "persistent";
}
```

### HostPathsExistArgs

```ts
{
  hostId: string;
  paths: string[];
}
```

### HostPickFolderArgs

```ts
{
  clientHostId: string;
  hostId: string;
}
```

### HostProviderCliInstallArgs

```ts
{
  actionKind: "install" | "update";
  hostId: string;
  provider: string;
}
```

### HostProviderCliInstallJobArgs

```ts
{
  hostId: string;
  jobId: string;
}
```

### HostProviderCliInstallJobWaitArgs

```ts
{
  hostId: string;
  jobId: string;
}
```

### HostProviderCliStatusArgs

```ts
{
  hostId: string;
  refresh?: boolean;
}
```

### HostReadArgs

```ts
{
  hostId: string;
  includeRemoved?: boolean;
}
```

### HostReconnectArgs

```ts
{
  hostId: string;
}
```

### HostRetryUpdateArgs

```ts
{
  hostId: string;
}
```

### HostUpdateArgs

```ts
{
  hostId: string;
  kindOverride?: "cloud" | "desktop" | "laptop" | null | "server";
  name?: string;
  notifyWhenOffline?: false | null | true;
}
```

### MachineCreateArgs

```ts
{
  inputs: unknown;
  key?: string;
  machineProviderId: string;
  ownerThreadId?: string | null;
  wait?: boolean;
}
```

### MachineProviderListArgs

```ts
{
}
```
