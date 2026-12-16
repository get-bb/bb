# bb SDK: plugins

38 methods of `plugins`: installed plugins, their settings and commands.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## plugins.applyUpdate

`args`:

```ts
{
  expectedVersion?: string;
  pluginId: string;
  range?: string;
}
```

Returns: `{ applied: boolean; from: { version: string; label: string; display: string; }; outcome: "current" | "updated" | "rolled-back"; to?: { version: string; label: string; display: string; } | undefined; detail?: string | undefined; }`

## plugins.callRpc

`args`:

```ts
{
  input?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  method: string;
  pluginId: string;
}
```

Returns: `TOutput extends null | undefined ? TOutput : TOutput extends object & { then(onfulfilled: infer F, ...args: infer _): any; } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : TOutput`

## plugins.callService

**Cannot be called from a script (callback).** It needs a function (outputSchema) as an argument, and a script can only pass JSON.

`args`:

```ts
{
  hostId?: string;
  id?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  input?: string | number | unknown[] | { [key: string]: unknown } | boolean | null;
  member: string;
  outputSchema: {
    _def: $ZodTypeDef;
    _input: unknown;
    _output: unknown;
    _zod: { bag, constr, def, deferred, input, isst, optin?, optout?, output, parent?, parse, pattern, propValues?, run, traits, values?, version };
    and: unknown;
    apply: unknown;
    array: unknown;
    brand: unknown;
    catch: unknown;
    check: unknown;
    clone: unknown;
    decode: unknown;
    decodeAsync: unknown;
    def: $ZodTypeDef;
    default: unknown;
    describe: unknown;
    description?: string;
    encode: unknown;
    encodeAsync: unknown;
    exactOptional: unknown;
    isNullable: unknown;
    isOptional: unknown;
    meta: unknown;
    nonoptional: unknown;
    nullable: unknown;
    nullish: unknown;
    optional: unknown;
    or: unknown;
    overwrite: unknown;
    parse: unknown;
    parseAsync: unknown;
    pipe: unknown;
    prefault: unknown;
    readonly: unknown;
    refine: unknown;
    register: unknown;
    safeDecode: unknown;
    safeDecodeAsync: unknown;
    safeEncode: unknown;
    safeEncodeAsync: unknown;
    safeParse: unknown;
    safeParseAsync: unknown;
    spa: unknown;
    superRefine: unknown;
    toJSONSchema: unknown;
    transform: unknown;
    type: "any" | "array" | "bigint" | "boolean" | "catch" | "custom" | "date" | "default" | "enum" | "file" | "function" | "int" | "intersection" | "lazy" | "literal" | "map" | "nan" | "never" | "nonoptional" | "null" | "nullable" | "number" | "object" | "optional" | "pipe" | "prefault" | "promise" | "readonly" | "record" | "set" | "string" | "success" | "symbol" | "template_literal" | "transform" | "tuple" | "undefined" | "union" | "unknown" | "void";
    validate: unknown;
    validateAsync: unknown;
    with: unknown;
    ~standard: { jsonSchema, types?, validate, vendor, version };
  };
  service: string;
}
```

Returns: `TOutput extends null | undefined ? TOutput : TOutput extends object & { then(onfulfilled: infer F, ...args: infer _): any; } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : TOutput`

## plugins.catalog.install

`args`:

```ts
{
  confirmedSource?: {
    kind: "npm";
    package: string;
    range?: string;
    registry?: string;
    resolvedIntegrity?: string;
    resolvedVersion?: string;
    tag?: string;
    unresolvedReason?: string;
  } | {
    kind: "git";
    range?: string;
    ref?: string;
    resolvedCommit?: string;
    resolvedTag?: string;
    subdir?: string;
    tagPrefix?: string;
    unresolvedReason?: string;
    url: string;
  };
  entryId: string;
  marketplace?: string;
}
```

Returns: `{ id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: string; sourceNotice: …`

## plugins.catalog.installPlan

`args`:

```ts
{
  entryId: string;
  marketplace?: string;
}
```

Returns: `{ kind: "bundled"; entryId: string; pluginId: string; displayName: string; source: string; compatible: boolean; incompatibleReason: string | null; } | { kind: "marketplace"; entryId: string; pluginId: string; displayName: string; marketplace: string; marketplaceDisplayName: string; official: boolea…`

## plugins.catalog.search

`args`:

```ts
{
  query: string;
}
```

Returns: `{ results: { entryId: string; pluginId: string; displayName: string; description: string; icon: string | null; iconUrl: string | null; iconTinted: boolean; screenshots: string[]; collections: { id: string; rank: number; }[]; source: string; repositoryUrl: string | null; marketplace: string; marketp…`

## plugins.catalog.startInstall

`args`:

```ts
{
  confirmedSource?: {
    kind: "npm";
    package: string;
    range?: string;
    registry?: string;
    resolvedIntegrity?: string;
    resolvedVersion?: string;
    tag?: string;
    unresolvedReason?: string;
  } | {
    kind: "git";
    range?: string;
    ref?: string;
    resolvedCommit?: string;
    resolvedTag?: string;
    subdir?: string;
    tagPrefix?: string;
    unresolvedReason?: string;
    url: string;
  };
  entryId: string;
  marketplace?: string;
}
```

Returns: `{ state: "queued"; id: string; target: { kind: "catalog"; entryId: string; marketplace: string; } | { kind: "source"; source: string; selection: { kind: "root"; } | { kind: "subdirectory"; path: string; } | { kind: "entry"; name: string; }; }; displayName: string; } | { state: "running"; id: string…`

## plugins.catalog.status

`args` (optional):

```ts
{
}
```

Returns: `{ pluginCount: number; includedPluginCount: number; optionalPluginCount: number; }`

## plugins.checkUpdates

`args` (optional):

```ts
{
  pluginId?: string;
}
```

Returns: `{ id: string; outcome: "current" | "unavailable" | "update-available" | "pinned" | "incompatible"; installed: { version: string; label: string; display: string; }; devMode?: true | undefined; candidate?: { version: string; label: string; display: string; } | undefined; blocked?: { version: string; …`

## plugins.chooseService

`args`:

```ts
{
  pluginId: string | null;
  service: string;
}
```

Returns: `{ id: string; on: "server" | "host"; description: string | null; plugins: string[]; core: boolean; active: string | null; selected: string | null; members: { name: string; kind: "local" | "state" | "method" | "event" | "hook" | "slot"; description: string | null; id: boolean; inputSchema: Record<st…`

## plugins.disable

`args`:

```ts
{
  pluginId: string;
}
```

Returns: `{ id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: string; sourceNotice: …`

## plugins.enable

`args`:

```ts
{
  pluginId: string;
}
```

Returns: `{ id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: string; sourceNotice: …`

## plugins.experimental_discoverRpc

`args` (optional):

```ts
{
  method?: string;
  pluginId?: string;
}
```

Returns: `{ pluginId: string; displayName: string; method: string; registrationDescription: string | null; methodDescription: string | null; inputSchema: Record<string, JsonValue>; outputSchema: Record<string, JsonValue>; }[]`

## plugins.experimental_getSafeMode

`args` (optional):

```ts
{
}
```

Returns: `{ enabled: boolean; }`

## plugins.experimental_pruneCache

`args` (optional):

```ts
{
  dryRun?: boolean;
}
```

Returns: `{ dryRun: boolean; removed: { pluginId: string | null; version: string; path: string; bytes: number; }[]; bytes: number; }`

## plugins.experimental_setSafeMode

`args`:

```ts
{
  enabled: boolean;
}
```

Returns: `{ enabled: boolean; problems: string[]; }`

## plugins.experimental_startUpdate

`args`:

```ts
{
  expectedVersion?: string;
  pluginId: string;
  range?: string;
}
```

Returns: `{ state: "queued"; id: string; pluginId: string; displayName: string; } | { state: "running"; phase: "preparing" | "activating" | "checking" | "rolling-back"; id: string; pluginId: string; displayName: string; } | { state: "completed"; result: { applied: boolean; from: { version: string; label: str…`

## plugins.experimental_updateJobs.get

`args`:

```ts
{
  jobId: string;
}
```

Returns: `{ state: "queued"; id: string; pluginId: string; displayName: string; } | { state: "running"; phase: "preparing" | "activating" | "checking" | "rolling-back"; id: string; pluginId: string; displayName: string; } | { state: "completed"; result: { applied: boolean; from: { version: string; label: str…`

## plugins.experimental_updateJobs.list

`args` (optional):

```ts
{
}
```

Returns: `({ state: "queued"; id: string; pluginId: string; displayName: string; } | { state: "running"; phase: "preparing" | "activating" | "checking" | "rolling-back"; id: string; pluginId: string; displayName: string; } | { state: "completed"; result: { applied: boolean; from: { version: string; label: st…`

## plugins.getSettings

`args`:

```ts
{
  pluginId: string;
}
```

Returns: `{ ok: true; schema: Record<string, { type: "string"; label: string; secret?: true | undefined; experimental_multiline?: boolean | undefined; default?: string | undefined; description?: string | undefined; } | { type: "boolean"; label: string; default?: boolean | undefined; description?: string | un…`

## plugins.getSource

`args`:

```ts
{
  pluginId: string;
}
```

Returns: `{ requested: string; resolved: string; engines: { bb?: string | undefined; bbPluginSdk?: string | undefined; }; history: { version: string; activatedAt: number; }[]; subdirectory?: string | undefined; range?: string | undefined; tagPrefix?: string | undefined; resolvedTag?: string | undefined; inte…`

## plugins.install

`args`:

```ts
{
  plugin?: string;
  source: string;
  subdirectory?: string;
}
```

Returns: `{ id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: string; sourceNotice: …`

## plugins.installJobs.cancel

`args`:

```ts
{
  jobId: string;
}
```

Returns: `{ state: "queued"; id: string; target: { kind: "catalog"; entryId: string; marketplace: string; } | { kind: "source"; source: string; selection: { kind: "root"; } | { kind: "subdirectory"; path: string; } | { kind: "entry"; name: string; }; }; displayName: string; } | { state: "running"; id: string…`

## plugins.installJobs.get

`args`:

```ts
{
  jobId: string;
}
```

Returns: `{ state: "queued"; id: string; target: { kind: "catalog"; entryId: string; marketplace: string; } | { kind: "source"; source: string; selection: { kind: "root"; } | { kind: "subdirectory"; path: string; } | { kind: "entry"; name: string; }; }; displayName: string; } | { state: "running"; id: string…`

## plugins.installJobs.list

`args` (optional):

```ts
{
}
```

Returns: `({ state: "queued"; id: string; target: { kind: "catalog"; entryId: string; marketplace: string; } | { kind: "source"; source: string; selection: { kind: "root"; } | { kind: "subdirectory"; path: string; } | { kind: "entry"; name: string; }; }; displayName: string; } | { state: "running"; id: strin…`

## plugins.list

`args` (optional):

```ts
{
}
```

Returns: `{ plugins: { id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: string; sou…`

## plugins.listServices

`args` (optional):

```ts
{
}
```

Returns: `{ id: string; on: "server" | "host"; description: string | null; plugins: string[]; core: boolean; active: string | null; selected: string | null; members: { name: string; kind: "local" | "state" | "method" | "event" | "hook" | "slot"; description: string | null; id: boolean; inputSchema: Record<st…`

## plugins.listUpdateResults

`args` (optional):

```ts
{
}
```

Returns: `{ id: string; outcome: "current" | "unavailable" | "update-available" | "pinned" | "incompatible"; installed: { version: string; label: string; display: string; }; devMode?: true | undefined; candidate?: { version: string; label: string; display: string; } | undefined; blocked?: { version: string; …`

## plugins.marketplaces.add

`args`:

```ts
{
  source: string;
  subdirectory?: string;
}
```

Returns: `{ name: string; displayName: string; description: string | null; official: boolean; enabled: boolean; canDisable: boolean; sourceKind: "path" | "git" | "https"; source: string; subdirectory: string | null; resolvedCommit: string | null; entryCount: number; lastRefreshAt: number | null; lastAttemptA…`

## plugins.marketplaces.list

`args` (optional):

```ts
{
}
```

Returns: `{ name: string; displayName: string; description: string | null; official: boolean; enabled: boolean; canDisable: boolean; sourceKind: "path" | "git" | "https"; source: string; subdirectory: string | null; resolvedCommit: string | null; entryCount: number; lastRefreshAt: number | null; lastAttemptA…`

## plugins.marketplaces.refresh

`args` (optional):

```ts
{
  name?: string;
}
```

Returns: `{ name: string; ok: boolean; error: string | null; marketplace: { name: string; displayName: string; description: string | null; official: boolean; enabled: boolean; canDisable: boolean; sourceKind: "path" | "git" | "https"; source: string; subdirectory: string | null; resolvedCommit: string | null…`

## plugins.marketplaces.remove

`args`:

```ts
{
  name: string;
}
```

Returns: `PluginMarketplaceRemoveResult`

## plugins.marketplaces.setEnabled

`args`:

```ts
{
  enabled: boolean;
  name: string;
}
```

Returns: `{ name: string; displayName: string; description: string | null; official: boolean; enabled: boolean; canDisable: boolean; sourceKind: "path" | "git" | "https"; source: string; subdirectory: string | null; resolvedCommit: string | null; entryCount: number; lastRefreshAt: number | null; lastAttemptA…`

## plugins.reload

`args` (optional):

```ts
{
  pluginId?: string;
}
```

Returns: `{ ok: true; plugins: { id: string; source: string; rootDir: string; version: string; provenance: "builtin" | "direct" | "catalog"; isOrphanedBuiltin: boolean; offeredBy: { sourceId: string; sourceName: string; installedBy: "source" | "user"; } | null; publisherLabel: string | null; sourceDisplay: s…`

## plugins.remove

`args`:

```ts
{
  pluginId: string;
}
```

Returns: `{ ok: true; }`

## plugins.startInstall

`args`:

```ts
{
  plugin?: string;
  source: string;
  subdirectory?: string;
}
```

Returns: `{ state: "queued"; id: string; target: { kind: "catalog"; entryId: string; marketplace: string; } | { kind: "source"; source: string; selection: { kind: "root"; } | { kind: "subdirectory"; path: string; } | { kind: "entry"; name: string; }; }; displayName: string; } | { state: "running"; id: string…`

## plugins.token

`args`:

```ts
{
  pluginId: string;
  rotate?: boolean;
}
```

Returns: `{ ok: true; token: string; }`

## plugins.updateSettings

`args`:

```ts
{
  pluginId: string;
  values: { [key: string]: unknown };
}
```

Returns: `{ ok: true; schema: Record<string, { type: "string"; label: string; secret?: true | undefined; experimental_multiline?: boolean | undefined; default?: string | undefined; description?: string | undefined; } | { type: "boolean"; label: string; default?: boolean | undefined; description?: string | un…`

## Types named above

### $ZodCheckDef

```ts
{
  abort?: boolean;
  check: string;
}
```

### $ZodIssueBase

```ts
{
  code?: string;
  input?: unknown;
  message: string;
  path: unknown[];
}
```

### $ZodTypeDef

```ts
{
  checks?: {
    _zod: { check, def, issc?, onattach };
  }[];
  type: "any" | "array" | "bigint" | "boolean" | "catch" | "custom" | "date" | "default" | "enum" | "file" | "function" | "int" | "intersection" | "lazy" | "literal" | "map" | "nan" | "never" | "nonoptional" | "null" | "nullable" | "number" | "object" | "optional" | "pipe" | "prefault" | "promise" | "readonly" | "record" | "set" | "string" | "success" | "symbol" | "template_literal" | "transform" | "tuple" | "undefined" | "union" | "unknown" | "void";
}
```

### Converter

```ts
{
  input: unknown;
  output: unknown;
}
```

### PluginApplyUpdateArgs

```ts
{
  expectedVersion?: string;
  pluginId: string;
  range?: string;
}
```

### PluginCatalogInstallArgs

```ts
{
  confirmedSource?: {
    kind: "npm";
    package: string;
    range?: string;
    registry?: string;
    resolvedIntegrity?: string;
    resolvedVersion?: string;
    tag?: string;
    unresolvedReason?: string;
  } | {
    kind: "git";
    range?: string;
    ref?: string;
    resolvedCommit?: string;
    resolvedTag?: string;
    subdir?: string;
    tagPrefix?: string;
    unresolvedReason?: string;
    url: string;
  };
  entryId: string;
  marketplace?: string;
}
```

### PluginCatalogInstallPlanArgs

```ts
{
  entryId: string;
  marketplace?: string;
}
```

### PluginCatalogSearchArgs

```ts
{
  query: string;
}
```

### PluginCatalogStatusArgs

```ts
{
}
```

### PluginCheckUpdatesArgs

```ts
{
  pluginId?: string;
}
```

### PluginChooseServiceArgs

```ts
{
  pluginId: string | null;
  service: string;
}
```

### PluginGetSafeModeArgs

```ts
{
}
```

### PluginGetSettingsArgs

```ts
{
  pluginId: string;
}
```

### PluginGetSourceArgs

```ts
{
  pluginId: string;
}
```

### PluginIdArgs

```ts
{
  pluginId: string;
}
```

### PluginInstallArgs

```ts
{
  plugin?: string;
  source: string;
  subdirectory?: string;
}
```

### PluginInstallJobArgs

```ts
{
  jobId: string;
}
```

### PluginInstallJobListArgs

```ts
{
}
```

### PluginListArgs

```ts
{
}
```

### PluginListServicesArgs

```ts
{
}
```

### PluginListUpdateResultsArgs

```ts
{
}
```

### PluginMarketplaceAddArgs

```ts
{
  source: string;
  subdirectory?: string;
}
```

### PluginMarketplaceListArgs

```ts
{
}
```

### PluginMarketplaceRefreshArgs

```ts
{
  name?: string;
}
```

### PluginMarketplaceRemoveArgs

```ts
{
  name: string;
}
```

### PluginMarketplaceSetEnabledArgs

```ts
{
  enabled: boolean;
  name: string;
}
```

### PluginPruneCacheArgs

```ts
{
  dryRun?: boolean;
}
```

### PluginReloadArgs

```ts
{
  pluginId?: string;
}
```

### PluginRpcDiscoveryArgs

```ts
{
  method?: string;
  pluginId?: string;
}
```

### PluginSetSafeModeArgs

```ts
{
  enabled: boolean;
}
```

### PluginSettingsUpdateArgs

```ts
{
  pluginId: string;
  values: { [key: string]: unknown };
}
```

### PluginTokenArgs

```ts
{
  pluginId: string;
  rotate?: boolean;
}
```

### PrimitiveSet

```ts
{
  add: unknown;
  clear: unknown;
  delete: unknown;
  entries: unknown;
  forEach: unknown;
  has: unknown;
  keys: unknown;
  size: number;
  values: unknown;
}
```
