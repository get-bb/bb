# bb SDK: experimental_desktopBrowsers

12 methods of `experimental_desktopBrowsers`: the browser panes of the desktop app.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_desktopBrowsers.acquireControl

`input`:

```ts
{
  controllerLabel: string;
  generation: string;
  hostId: string;
  instanceId: string;
  tabIds: string[];
  threadId: string;
  ttlMs?: number;
}
```

Returns: `{ hostId: string; instanceId: string; generation: string; threadId: string; } & { leaseId: string; tabIds: string[]; controllerLabel: string; expiresAt: number; }`

## experimental_desktopBrowsers.captureTab

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  tabId: string;
  threadId: string;
}
```

Returns: `{ mimeType: "image/jpeg"; width: number; height: number; base64: string; }`

## experimental_desktopBrowsers.closeTab

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  tabId: string;
  threadId: string;
}
```

Returns: `{ ok: true; }`

## experimental_desktopBrowsers.createTab

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  presentation?: "hidden" | "reveal";
  threadId: string;
  url?: string;
}
```

Returns: `{ tab: { tabId: string; threadId: string; url: string; title: string; control: { leaseId: string; controllerLabel: string; expiresAt: number; } | null; presentation: "hidden" | "reveal"; }; }`

## experimental_desktopBrowsers.importCookies

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  sourceId: string;
  sourceProfileDirectory: string;
}
```

Returns: `{ imported: number; skipped: number; skippedDomains: string[]; ok: true; } | { ok: false; reason: "notInstalled" | "needsKeychainApproval" | "keychainItemMissing" | "needsFullDiskAccess" | "browserRunning" | "unsupportedPlatform" | "keychainUnavailable" | "unknownSource" | "unknownSourceProfile" | …`

## experimental_desktopBrowsers.listImportSources

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
}
```

Returns: `{ sources: { id: string; name: string; profiles: { directory: string; name: string; cookieCount?: number | undefined; }[]; unavailable?: "notInstalled" | "needsKeychainApproval" | "keychainItemMissing" | "needsFullDiskAccess" | "browserRunning" | "unsupportedPlatform" | undefined; icon?: string | u…`

## experimental_desktopBrowsers.listInstances

`input`:

```ts
{
  hostId: string;
}
```

Returns: `{ instances: ({ instanceId: string; generation: string; label: string; } & { hostId: string; })[]; }`

## experimental_desktopBrowsers.listTabs

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  threadId: string;
}
```

Returns: `{ tabs: { tabId: string; threadId: string; url: string; title: string; control: { leaseId: string; controllerLabel: string; expiresAt: number; } | null; presentation: "hidden" | "reveal"; }[]; }`

## experimental_desktopBrowsers.openConnection

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  leaseId: string;
  threadId: string;
}
```

Returns: `{ hostId: string; wsEndpoint: string; expiresAt: number; }`

## experimental_desktopBrowsers.releaseControl

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  leaseId: string;
  threadId: string;
}
```

Returns: `{ ok: true; }`

## experimental_desktopBrowsers.revealTab

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  tabId: string;
  threadId: string;
}
```

Returns: `{ ok: true; }`

## experimental_desktopBrowsers.subscribe

**Cannot be called from a script (subscribe).** It subscribes a callback to live events over a websocket, and a script cannot pass a function. Read the current state with a get or list method, and call again later.

`input`:

```ts
{
  generation: string;
  hostId: string;
  instanceId: string;
  onChange: unknown;
  onError: unknown;
  threadId: string;
}
```

Returns: `{ dispose(): void; }`
