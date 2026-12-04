# bb SDK: files

8 methods of `files`: files attached to threads and projects.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## files.createPreview

`args`:

```ts
{
  hostId?: string;
  rootPath: string;
  ttlMs?: number;
}
```

Returns: `CreateFilePreviewResponse`

## files.list

`args`:

```ts
{
  excludeNames?: string[];
  hostId?: string;
  includeHidden?: boolean;
  limit?: number;
  path: string;
  query?: string;
}
```

Returns: `{ files: { path: string; name: string; }[]; truncated: boolean; }`

## files.listPaths

`args`:

```ts
{
  excludeNames?: string[];
  hostId?: string;
  includeDirectories: boolean;
  includeFiles: boolean;
  includeHidden?: boolean;
  limit?: number;
  path: string;
  query?: string;
}
```

Returns: `{ paths: { kind: "file" | "directory"; path: string; name: string; score: number; positions: number[]; rootPath: string; }[]; truncated: boolean; }`

## files.mkdir

`args`:

```ts
{
  hostId?: string;
  path: string;
  recursive?: boolean;
  rootPath?: string;
}
```

Returns: `{ ok: true; }`

## files.move

`args`:

```ts
{
  destinationPath: string;
  hostId?: string;
  rootPath?: string;
  sourcePath: string;
}
```

Returns: `{ ok: true; }`

## files.read

`args`:

```ts
{
  hostId?: string;
  path: string;
  ref?: string;
  rootPath?: string;
}
```

Returns: `{ path: string; content: string; contentEncoding: "base64" | "utf8"; sizeBytes: number; sha256: string; mimeType?: string | undefined; modifiedAtMs?: number | undefined; }`

## files.remove

`args`:

```ts
{
  hostId?: string;
  path: string;
  recursive?: boolean;
  rootPath?: string;
}
```

Returns: `{ ok: true; }`

## files.write

`args`:

```ts
{
  content: string;
  contentEncoding?: "base64" | "utf8";
  createParents?: boolean;
  expectedSha256?: string | null;
  hostId?: string;
  mode?: number;
  path: string;
  rootPath?: string;
}
```

Returns: `{ outcome: "written"; sha256: string; sizeBytes: number; } | { outcome: "conflict"; currentSha256: string | null; }`

## Types named above

### FileListArgs

```ts
{
  excludeNames?: string[];
  hostId?: string;
  includeHidden?: boolean;
  limit?: number;
  path: string;
  query?: string;
}
```

### FileMkdirArgs

```ts
{
  hostId?: string;
  path: string;
  recursive?: boolean;
  rootPath?: string;
}
```

### FileMoveArgs

```ts
{
  destinationPath: string;
  hostId?: string;
  rootPath?: string;
  sourcePath: string;
}
```

### FilePreviewArgs

```ts
{
  hostId?: string;
  rootPath: string;
  ttlMs?: number;
}
```

### FileReadArgs

```ts
{
  hostId?: string;
  path: string;
  ref?: string;
  rootPath?: string;
}
```

### FileRemoveArgs

```ts
{
  hostId?: string;
  path: string;
  recursive?: boolean;
  rootPath?: string;
}
```

### FileWriteArgs

```ts
{
  content: string;
  contentEncoding?: "base64" | "utf8";
  createParents?: boolean;
  expectedSha256?: string | null;
  hostId?: string;
  mode?: number;
  path: string;
  rootPath?: string;
}
```

### PathListArgs

```ts
{
  excludeNames?: string[];
  hostId?: string;
  includeDirectories: boolean;
  includeFiles: boolean;
  includeHidden?: boolean;
  limit?: number;
  path: string;
  query?: string;
}
```
