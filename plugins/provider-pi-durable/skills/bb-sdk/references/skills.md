# bb SDK: skills

11 methods of `skills`: skills: list, read, install and change them.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## skills.getContent

`args`:

```ts
{
  environmentId: string | null;
  path: string;
  projectId: string;
  skillId: string;
}
```

Returns: `{ content: string; revision: string; }`

## skills.list

`args`:

```ts
{
  environmentId: string | null;
  projectId: string;
}
```

Returns: `{ skills: { id: string; name: string; description: string | null; providers: string[]; scope: "plugin" | "shared-user" | "shared-project" | "bb-project" | "bb-builtin" | "provider-project" | "provider-user" | "bb-user"; pluginId: string | null; filePath: string; manageable: boolean; registrySkillId…`

## skills.listFiles

`args`:

```ts
{
  environmentId: string | null;
  projectId: string;
  skillId: string;
}
```

Returns: `{ files: string[]; truncated: boolean; }`

## skills.registry.detail

`args`:

```ts
{
  skillId: string;
  source: string;
}
```

Returns: `{ id: string; source: string; skillId: string; hash: string | null; files: { path: string; contents: string; }[] | null; }`

## skills.registry.entries

`args`:

```ts
{
  registrySkillIds: string[];
}
```

Returns: `{ entries: { id: string; source: string; skillId: string; name: string; installs: number; stars: number | null; installUrl: string | null; url: string; topic: string | null; summary: string | null; }[]; }`

## skills.registry.get

`args`:

```ts
{
  registrySkillId: string;
}
```

Returns: `{ id: string; source: string; skillId: string; name: string; installs: number; stars: number | null; installUrl: string | null; url: string; topic: string | null; summary: string | null; }`

## skills.registry.install

`args`:

```ts
{
  registrySkillId: string;
}
```

Returns: `{ ok: true; filePath: string; }`

## skills.registry.repositoryStars

`args`:

```ts
{
  source: string;
}
```

Returns: `{ stars: number; }`

## skills.registry.search

`args` (optional):

```ts
{
  page?: number;
  perPage?: number;
  query?: string;
}
```

Returns: `{ skills: { id: string; source: string; skillId: string; name: string; installs: number; stars: number | null; installUrl: string | null; url: string; topic: string | null; summary: string | null; }[]; pagination: { page: number; perPage: number; total: number; hasMore: boolean; }; ranking: "trendi…`

## skills.remove

`args`:

```ts
{
  environmentId: string | null;
  projectId: string;
  skillId: string;
}
```

Returns: `{ deletedPath: string; }`

## skills.update

`args`:

```ts
{
  content: string;
  environmentId: string | null;
  projectId: string;
  revision: string;
  skillId: string;
}
```

Returns: `{ filePath: string; revision: string; }`

## Types named above

### RegistryRepositoryArgs

```ts
{
  source: string;
}
```

### RegistrySkillEntriesArgs

```ts
{
  registrySkillIds: string[];
}
```

### RegistrySkillIdArgs

```ts
{
  registrySkillId: string;
}
```

### RegistrySkillInstallArgs

```ts
{
  registrySkillId: string;
}
```

### RegistrySkillSourceArgs

```ts
{
  skillId: string;
  source: string;
}
```

### RegistrySkillsSearchArgs

```ts
{
  page?: number;
  perPage?: number;
  query?: string;
}
```

### SkillContentArgs

```ts
{
  environmentId: string | null;
  path: string;
  projectId: string;
  skillId: string;
}
```

### SkillDeleteArgs

```ts
{
  environmentId: string | null;
  projectId: string;
  skillId: string;
}
```

### SkillIdentityArgs

```ts
{
  environmentId: string | null;
  projectId: string;
  skillId: string;
}
```

### SkillListArgs

```ts
{
  environmentId: string | null;
  projectId: string;
}
```

### SkillUpdateArgs

```ts
{
  content: string;
  environmentId: string | null;
  projectId: string;
  revision: string;
  skillId: string;
}
```
