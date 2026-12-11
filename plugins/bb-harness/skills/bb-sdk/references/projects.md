# bb SDK: projects

29 methods of `projects`: projects, their sources, settings and automations.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## projects.attachments.copy

`args`:

```ts
{
  paths: string[];
  projectId: string;
  sourceProjectId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## projects.attachments.read

**Cannot be called from a script (binary).** It returns raw bytes (Uint8Array), which cannot cross into a script as JSON. Read the file on a machine with the read tool instead.

`args`:

```ts
{
  path: string;
  projectId: string;
}
```

Returns: `ProjectAttachmentReadResult`

## projects.attachments.upload

**Cannot be called from a script (binary).** It takes file bytes (ArrayBuffer), and a script can only pass JSON. Write the file on a machine with the write tool, or run a command there.

`args`:

```ts
{
  clientFile: ProjectAttachmentFileLike;
  filename?: string;
  mimeType?: string;
  projectId: string;
} | {
  clientFile: unknown;
  filename: string;
  mimeType?: string;
  projectId: string;
}
```

Returns: `{ type: "localImage" | "localFile"; path: string; name: string; sizeBytes: number; sourceProjectId?: string | undefined; mimeType?: string | undefined; }`

## projects.branches

`args`:

```ts
{
  hostId: string;
  limit?: string | number;
  projectId: string;
  query?: string;
  selectedBranch?: string;
}
```

Returns: `{ checkout: { kind: "branch"; branchName: string; headSha: string | null; } | { kind: "detached"; headSha: string | null; } | { kind: "unborn"; branchName: string | null; } | { kind: "unknown"; reason: string; }; defaultBranch: string | null; isWorktree: boolean; defaultBranchRelation: "unknown" | …`

## projects.commands

`args`:

```ts
{
  environmentId: string;
  projectId: string;
  provider: string;
} | {
  hostId: string;
  projectId: string;
  provider: string;
} | {
  projectId: string;
  provider: string;
}
```

Returns: `{ commands: { name: string; source: "command" | "skill"; origin: "project" | "builtin" | "user"; description: string | null; argumentHint: string | null; submitOnSelect: boolean; pluginId?: string | undefined; }[]; }`

## projects.create

`args`:

```ts
{
  name: string;
  source: {
    hostId: string;
    path: string;
    type: "local_path";
  }
}
```

Returns: `{ id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-edits" | "auto" | "full" | null; defaultEnvironment: { environmentProviderId: string; inputs: J…`

## projects.defaultExecutionOptions

`args`:

```ts
{
  projectId: string;
}
```

Returns: `{ providerId: string; model: string; serviceTier: string; reasoningLevel: string; permissionMode: "accept-edits" | "auto" | "full"; } | null`

## projects.delete

`args`:

```ts
{
  projectId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## projects.deleteMachineEnvironmentVariable

`args`:

```ts
{
  name: string;
  projectId: string;
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; inheritedVariables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## projects.fileContent

`args`:

```ts
{
  environmentId: string;
  path: string;
  projectId: string;
} | {
  hostId: string;
  path: string;
  projectId: string;
} | {
  path: string;
  projectId: string;
}
```

Returns: `ProjectFileContentResult`

## projects.files

`args`:

```ts
{
  environmentId: string;
  limit?: string | number;
  projectId: string;
  query?: string;
} | {
  hostId: string;
  limit?: string | number;
  projectId: string;
  query?: string;
} | {
  limit?: string | number;
  projectId: string;
  query?: string;
}
```

Returns: `{ files: { path: string; name: string; }[]; truncated: boolean; }`

## projects.get

`args`:

```ts
{
  projectId: string;
}
```

Returns: `{ id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-edits" | "auto" | "full" | null; defaultEnvironment: { environmentProviderId: string; inputs: J…`

## projects.list

`args` (optional):

```ts
{
  include?: string;
  includePersonal?: boolean;
}
```

Returns: `{ id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-edits" | "auto" | "full" | null; defaultEnvironment: { environmentProviderId: string; inputs: J…`

## projects.machineEnvironment

`args`:

```ts
{
  projectId: string;
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; inheritedVariables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## projects.newThreadExecution

The provider and model a new thread in the project would start with. Omitted `providerId` and `model` resolve the way thread creation does: the parent thread's, then the project's remembered defaults, then the user's default provider and its catalog default model on the host the thread would run on (`environmentId`, `hostId`, or the project's default).

`args`:

```ts
{
  environmentId: string;
  model?: string;
  parentThreadId?: string;
  projectId: string;
  providerId?: string;
} | {
  hostId: string;
  model?: string;
  parentThreadId?: string;
  projectId: string;
  providerId?: string;
} | {
  model?: string;
  parentThreadId?: string;
  projectId: string;
  providerId?: string;
}
```

Returns: `{ providerId: string; model: string; }`

## projects.paths

`args`:

```ts
{
  environmentId: string;
  folders?: "extra" | "main";
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  projectId: string;
  query?: string;
} | {
  folders?: "extra" | "main";
  hostId: string;
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  projectId: string;
  query?: string;
} | {
  folders?: "extra" | "main";
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  projectId: string;
  query?: string;
}
```

Returns: `{ paths: { kind: "file" | "directory"; path: string; name: string; score: number; positions: number[]; folderPath: string | null; }[]; truncated: boolean; }`

## projects.promptHistory

`args`:

```ts
{
  limit?: string | number;
  projectId: string;
}
```

Returns: `{ id: string; createdAt: number; input: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId: string; label: string; projectId?: string | undefined; } | { kind: "project"; projectId: string; label: string; } | { kind: "section"; sectionId: stri…`

## projects.reorder

`args`:

```ts
{
  nextProjectId: string | null;
  previousProjectId: string | null;
  projectId: string;
}
```

Returns: `{ id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-edits" | "auto" | "full" | null; defaultEnvironment: { environmentProviderId: string; inputs: J…`

## projects.replaceMachineEnvironment

`args`:

```ts
{
  projectId: string;
  variables: {
    name: string;
    note: string | null;
    value: string | null;
  }
  [];
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; inheritedVariables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## projects.setMachineEnvironmentVariable

`args`:

```ts
{
  name: string;
  note: string | null;
  projectId: string;
  value: string;
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; inheritedVariables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## projects.sidebarBootstrap

`args` (optional):

```ts
{
  attention?: "ids";
  limit?: number;
  view?: "compact";
}
```

Returns: `{ sections: { id: string; name: string; createdAt: number; updatedAt: number; }[]; projects: { id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-ed…`

## projects.sources.add

`args`:

```ts
{
  hostId: string;
  path: string;
  projectId: string;
  type: "local_path";
} | {
  hostId: string;
  projectId: string;
  remoteUrl?: string;
  targetPath?: string;
  type: "clone";
}
```

Returns: `{ id: string; projectId: string; isDefault: boolean; createdAt: number; updatedAt: number; type: "local_path"; hostId: string; path: string; }`

## projects.sources.delete

`args`:

```ts
{
  projectId: string;
  sourceId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## projects.sources.experimental_folders.add

`args`:

```ts
{
  path: string;
  projectId: string;
  sourceId: string;
}
```

Returns: `{ id: string; projectSourceId: string; path: string; createdAt: number; }`

## projects.sources.experimental_folders.list

`args`:

```ts
{
  projectId: string;
  sourceId: string;
}
```

Returns: `{ id: string; projectSourceId: string; path: string; createdAt: number; }[]`

## projects.sources.experimental_folders.remove

`args`:

```ts
{
  folderId: string;
  projectId: string;
  sourceId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## projects.sources.experimental_folders.update

`args`:

```ts
{
  folderId: string;
  path: string;
  projectId: string;
  sourceId: string;
}
```

Returns: `{ id: string; projectSourceId: string; path: string; createdAt: number; }`

## projects.sources.update

`args`:

```ts
{
  isDefault?: true;
  path?: string;
  projectId: string;
  sourceId: string;
  type: "local_path";
}
```

Returns: `{ id: string; projectId: string; isDefault: boolean; createdAt: number; updatedAt: number; type: "local_path"; hostId: string; path: string; }`

## projects.update

`args`:

```ts
{
  defaultEnvironment?: {
    environmentProviderId: string;
    inputs: unknown;
  } | null;
  defaultModel?: {
    model: string;
    providerId: string;
    reasoningLevel: string;
  } | null;
  defaultPermissionMode?: "accept-edits" | "auto" | "full" | null;
  name?: string;
  projectId: string;
}
```

Returns: `{ id: string; kind: "personal" | "standard"; name: string; gitRemoteUrl: string | null; defaultModel: { providerId: string; model: string; reasoningLevel: string; } | null; defaultPermissionMode: "accept-edits" | "auto" | "full" | null; defaultEnvironment: { environmentProviderId: string; inputs: J…`

## Types named above

### ProjectAttachmentCopyArgs

```ts
{
  paths: string[];
  projectId: string;
  sourceProjectId: string;
}
```

### ProjectAttachmentFileLike

```ts
{
  arrayBuffer: unknown;
  name: string;
  type?: string;
}
```

### ProjectAttachmentReadArgs

```ts
{
  path: string;
  projectId: string;
}
```

### ProjectBranchesArgs

```ts
{
  hostId: string;
  limit?: string | number;
  projectId: string;
  query?: string;
  selectedBranch?: string;
}
```

### ProjectCreateArgs

```ts
{
  name: string;
  source: {
    hostId: string;
    path: string;
    type: "local_path";
  }
}
```

### ProjectDefaultExecutionOptionsArgs

```ts
{
  projectId: string;
}
```

### ProjectDeleteArgs

```ts
{
  projectId: string;
}
```

### ProjectGetArgs

```ts
{
  projectId: string;
}
```

### ProjectListArgs

```ts
{
  include?: string;
  includePersonal?: boolean;
}
```

### ProjectPromptHistoryArgs

```ts
{
  limit?: string | number;
  projectId: string;
}
```

### ProjectReorderArgs

```ts
{
  nextProjectId: string | null;
  previousProjectId: string | null;
  projectId: string;
}
```

### ProjectSidebarBootstrapArgs

```ts
{
  attention?: "ids";
  limit?: number;
  view?: "compact";
}
```

### ProjectSourceDeleteArgs

```ts
{
  projectId: string;
  sourceId: string;
}
```

### ProjectSourceFolderAddArgs

```ts
{
  path: string;
  projectId: string;
  sourceId: string;
}
```

### ProjectSourceFolderListArgs

```ts
{
  projectId: string;
  sourceId: string;
}
```

### ProjectSourceFolderRemoveArgs

```ts
{
  folderId: string;
  projectId: string;
  sourceId: string;
}
```

### ProjectSourceFolderUpdateArgs

```ts
{
  folderId: string;
  path: string;
  projectId: string;
  sourceId: string;
}
```

### ProjectSourceUpdateArgs

```ts
{
  isDefault?: true;
  path?: string;
  projectId: string;
  sourceId: string;
  type: "local_path";
}
```

### ProjectUpdateArgs

```ts
{
  defaultEnvironment?: {
    environmentProviderId: string;
    inputs: unknown;
  } | null;
  defaultModel?: {
    model: string;
    providerId: string;
    reasoningLevel: string;
  } | null;
  defaultPermissionMode?: "accept-edits" | "auto" | "full" | null;
  name?: string;
  projectId: string;
}
```
