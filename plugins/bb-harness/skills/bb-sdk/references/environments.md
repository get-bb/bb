# bb SDK: environments

11 methods of `environments`: the working copies threads run in, and their git state.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## environments.archiveThreads

`args`:

```ts
{
  environmentId: string;
}
```

Returns: `{ ok: true; archivedThreadIds: string[]; }`

## environments.commit

`args`:

```ts
{
  environmentId: string;
}
```

Returns: `{ ok: true; action: "commit"; message: string; commitSha: string; commitSubject: string; }`

## environments.delete

`args`:

```ts
{
  environmentId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## environments.experimental_cleanup

`args`:

```ts
{
  environmentId: string;
  recover?: boolean;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## environments.experimental_create

Create an environment before any thread exists; setup runs as for a thread. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  hold: "user";
  hostId?: string;
  machine?: {
    hostId: string;
    type: "existing";
  } | {
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
    machineProviderId: string;
    type: "new";
  };
  name?: string;
  projectId: string;
  provider?: {
    id: string;
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  };
  wait?: boolean;
} | {
  hold: "plugin";
  hostId?: string;
  machine?: {
    hostId: string;
    type: "existing";
  } | {
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
    machineProviderId: string;
    type: "new";
  };
  name?: string;
  pluginId: string;
  projectId: string;
  provider?: {
    id: string;
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  };
  wait?: boolean;
} | {
  hold: "thread";
  hostId?: string;
  machine?: {
    hostId: string;
    type: "existing";
  } | {
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
    machineProviderId: string;
    type: "new";
  };
  name?: string;
  projectId: string;
  provider?: {
    id: string;
    inputs?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  };
  threadId: string;
  wait?: boolean;
}
```

Returns: `{ id: string; name: string | null; projectId: string; hostId: string; path: string | null; additionalPaths: { path: string; replaces: string | null; }[]; isGitRepo: boolean; isWorktree: boolean; branchName: string | null; baseBranch: string | null; defaultBranch: string | null; mergeBaseBranch: str…`

## environments.experimental_repos

Git repositories of a ready environment: its main folder, extra folders, and repos found inside them. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  environmentId: string;
}
```

Returns: `{ repos: { rootPath: string; path: string; label: string; source: "main" | "folder" | "discovered"; }[]; truncated: boolean; }`

## environments.get

`args`:

```ts
{
  environmentId: string;
}
```

Returns: `{ id: string; name: string | null; projectId: string; hostId: string; path: string | null; additionalPaths: { path: string; replaces: string | null; }[]; isGitRepo: boolean; isWorktree: boolean; branchName: string | null; baseBranch: string | null; defaultBranch: string | null; mergeBaseBranch: str…`

## environments.list

A page of the environments that match every filter given; `limit`, the page size, is required. `heldBy` is `"user"`, `"plugin:<pluginId>"` or `"thread:<threadId>"`. Destroyed environments are listed only with `status: "destroyed"`.

`args`:

```ts
{
  environmentProviderId?: string;
  heldBy?: string | "user";
  hostId?: string;
  instanceKey?: string;
  limit: number;
  offset?: number;
  path?: string;
  projectId?: string;
  status?: "creating" | "destroyed" | "error" | "provisioning" | "ready";
}
```

Returns: `{ id: string; name: string | null; projectId: string; hostId: string; path: string | null; additionalPaths: { path: string; replaces: string | null; }[]; isGitRepo: boolean; isWorktree: boolean; branchName: string | null; baseBranch: string | null; defaultBranch: string | null; mergeBaseBranch: str…`

## environments.listProviders

`args` (optional):

```ts
{
  hostId?: string;
  projectId?: string;
}
```

Returns: `{ machineProviderId: string | null; id: string; displayName: string; description: string | null; icon: string | null; logoUrl: string | null; pluginId: string; requires: { projectCheckout: boolean; gitCheckout: boolean; gitRemote: boolean; projectless: boolean; }; inputs: JsonValue; acceptsEmptyInp…`

## environments.paths

`args`:

```ts
{
  environmentId: string;
  folders?: "extra" | "main";
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  query?: string;
}
```

Returns: `{ paths: { kind: "file" | "directory"; path: string; name: string; score: number; positions: number[]; folderPath: string | null; }[]; truncated: boolean; }`

## environments.update

`args`:

```ts
{
  environmentId: string;
  mergeBaseBranch: string | null;
  name?: string | null;
} | {
  environmentId: string;
  mergeBaseBranch?: string | null;
  name: string | null;
}
```

Returns: `{ id: string; name: string | null; projectId: string; hostId: string; path: string | null; additionalPaths: { path: string; replaces: string | null; }[]; isGitRepo: boolean; isWorktree: boolean; branchName: string | null; baseBranch: string | null; defaultBranch: string | null; mergeBaseBranch: str…`

## Types named above

### EnvironmentActionArgs

```ts
{
  environmentId: string;
}
```

### EnvironmentCommitArgs

```ts
{
  environmentId: string;
}
```

### EnvironmentDeleteArgs

```ts
{
  environmentId: string;
}
```

### EnvironmentGetArgs

```ts
{
  environmentId: string;
}
```

### EnvironmentListArgs

```ts
{
  environmentProviderId?: string;
  heldBy?: string | "user";
  hostId?: string;
  instanceKey?: string;
  limit: number;
  offset?: number;
  path?: string;
  projectId?: string;
  status?: "creating" | "destroyed" | "error" | "provisioning" | "ready";
}
```

### EnvironmentListProvidersArgs

```ts
{
  hostId?: string;
  projectId?: string;
}
```

### EnvironmentPathsArgs

```ts
{
  environmentId: string;
  folders?: "extra" | "main";
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  query?: string;
}
```

### EnvironmentReposArgs

```ts
{
  environmentId: string;
}
```
