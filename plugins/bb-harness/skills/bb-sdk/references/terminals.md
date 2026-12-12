# bb SDK: terminals

9 methods of `terminals`: terminal sessions, driven by create, input (base64) and output; for one command the bash tool is simpler.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## terminals.close

`args`:

```ts
{
  mode: "force" | "if-clean";
  terminalId: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.create

`args`:

```ts
{
  cols: number;
  id?: string;
  rows: number;
  scope: TerminalThreadCreateScope | TerminalEnvironmentScope | TerminalHostPathCreateScope;
  start?: {
    mode: "shell";
  } | {
    command: string;
    mode: "command";
  } | {
    argv: string[];
    mode: "argv";
  };
  title?: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.get

`args`:

```ts
{
  terminalId: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.input

`args`:

```ts
{
  dataBase64: string;
  terminalId: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.list

`args`:

```ts
{
  scope: TerminalEnvironmentScope |
    TerminalThreadScope |
    TerminalHostPathListScope;
}
```

Returns: `{ sessions: { id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconn…`

## terminals.output

`args`:

```ts
{
  limitChunks?: number;
  sinceSeq?: number;
  tailBytes?: number;
  terminalId: string;
}
```

Returns: `{ chunks: { seq: number; dataBase64: string; }[]; nextSeq: number; truncated: boolean; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "environment-destroyed" | "thread-archived" | "thread-deleted" | "…`

## terminals.rename

`args`:

```ts
{
  terminalId: string;
  title: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.resize

`args`:

```ts
{
  cols: number;
  rows: number;
  terminalId: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## terminals.restart

`args`:

```ts
{
  terminalId: string;
}
```

Returns: `{ id: string; threadId: string | null; environmentId: string | null; hostId: string; title: string; initialCwd: string; cols: number; rows: number; status: "running" | "disconnected" | "starting" | "exited"; exitCode: number | null; closeReason: "user" | "process-exit" | "daemon-disconnect" | "envi…`

## Types named above

### TerminalCloseArgs

```ts
{
  mode: "force" | "if-clean";
  terminalId: string;
}
```

### TerminalCreateArgs

```ts
{
  cols: number;
  id?: string;
  rows: number;
  scope: TerminalThreadCreateScope | TerminalEnvironmentScope | TerminalHostPathCreateScope;
  start?: {
    mode: "shell";
  } | {
    command: string;
    mode: "command";
  } | {
    argv: string[];
    mode: "argv";
  };
  title?: string;
}
```

### TerminalEnvironmentScope

```ts
{
  environmentId: string;
  kind: "environment";
}
```

### TerminalGetArgs

```ts
{
  terminalId: string;
}
```

### TerminalHostPathCreateScope

```ts
{
  cwd: string | null;
  hostId: string;
  kind: "host_path";
}
```

### TerminalHostPathListScope

```ts
{
  cwd?: string;
  hostId: string;
  kind: "host_path";
}
```

### TerminalInputArgs

```ts
{
  dataBase64: string;
  terminalId: string;
}
```

### TerminalListArgs

```ts
{
  scope: TerminalEnvironmentScope |
    TerminalThreadScope |
    TerminalHostPathListScope;
}
```

### TerminalOutputArgs

```ts
{
  limitChunks?: number;
  sinceSeq?: number;
  tailBytes?: number;
  terminalId: string;
}
```

### TerminalRenameArgs

```ts
{
  terminalId: string;
  title: string;
}
```

### TerminalResizeArgs

```ts
{
  cols: number;
  rows: number;
  terminalId: string;
}
```

### TerminalTargetArgs

```ts
{
  terminalId: string;
}
```

### TerminalThreadCreateScope

```ts
{
  environmentId?: string;
  hostId?: string;
  kind: "thread";
  threadId: string;
}
```

### TerminalThreadScope

```ts
{
  kind: "thread";
  threadId: string;
}
```
