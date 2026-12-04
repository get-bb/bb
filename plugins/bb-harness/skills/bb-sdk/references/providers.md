# bb SDK: providers

4 methods of `providers`: agent providers, their models and sign-in.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## providers.catalog

Takes no arguments.

Returns: `{ id: string; displayName: string; pluginId: string; pluginName: string; pluginEnabled: boolean; enabled: boolean; available: boolean; logoUrl: string | null; info: { id: string; pluginId: string; displayName: string; logoUrl: string | null; maintenance: { health: boolean; usage: boolean; installat…`

## providers.list

`args` (optional):

```ts
{
  capability?: "usage";
  environmentId: string;
} | {
  capability?: "usage";
  hostId: string;
} | {
  capability?: "usage";
}
```

Returns: `{ id: string; pluginId: string; displayName: string; logoUrl: string | null; maintenance: { health: boolean; usage: boolean; installation: boolean; }; capabilities: { supportsThreadArchive: boolean; supportsThreadRename: boolean; supportsServiceTier: boolean; supportsNativeUserQuestion: boolean; su…`

## providers.models

`args` (optional):

```ts
{
  environmentId: string;
  preferCached?: boolean;
  providerId?: string;
  selectedModel?: string;
} | {
  hostId: string;
  preferCached?: boolean;
  projectId?: string;
  providerId?: string;
  selectedModel?: string;
} | {
  preferCached?: boolean;
  projectId?: string;
  providerId?: string;
  selectedModel?: string;
}
```

Returns: `{ providers: { id: string; pluginId: string; displayName: string; logoUrl: string | null; maintenance: { health: boolean; usage: boolean; installation: boolean; }; capabilities: { supportsThreadArchive: boolean; supportsThreadRename: boolean; supportsServiceTier: boolean; supportsNativeUserQuestion…`

## providers.setEnabled

`args`:

```ts
{
  enabled: boolean;
  providerId: string;
}
```

Returns: `{ id: string; displayName: string; pluginId: string; pluginName: string; pluginEnabled: boolean; enabled: boolean; available: boolean; logoUrl: string | null; info: { id: string; pluginId: string; displayName: string; logoUrl: string | null; maintenance: { health: boolean; usage: boolean; installat…`
