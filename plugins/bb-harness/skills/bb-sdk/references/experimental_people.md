# bb SDK: experimental_people

21 methods of `experimental_people`: experimental_people.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_people.access

Who can reach a thread, a project or, with neither, the whole bb.

`args` (optional):

```ts
{
  projectId?: string;
  threadId?: string;
}
```

Returns: `{ place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; private: boolean; mayBePrivate: boolean; people: { personId: string; role: "viewer" | "editor" | "admin"; from: "project" | "here" | "owner" | "maker" | "parent" | "bb"; }[]; invite…`

## experimental_people.createInvite

`args`:

```ts
{
  days?: number;
  maxUses?: number;
  note?: string;
  projectId?: string;
  role: "admin" | "editor" | "viewer";
  threadId?: string;
}
```

Returns: `{ invite: { id: string; place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; note: string; maxUses: number; uses: number; createdBy: string; createdAt: number; expiresAt: number; }; token: string; path: string; }`

## experimental_people.join

In a browser. The name is for someone who isn't signed in yet.

`args`:

```ts
{
  name?: string;
  token: string;
}
```

Returns: `{ person: { id: string; name: string; isOwner: boolean; removedAt: number | null; }; place: { level: "server" | "project" | "thread"; id: string; title: string; }; signIn: { kind: "browser"; credential: { id: string; kind: "browser" | "device" | "local-browser" | "device-browser"; label: string; or…`

## experimental_people.joinDevice

**Cannot be called from a script (callback).** It needs a function (signer) as an argument, and a script can only pass JSON.

For an app that keeps its own key, such as the CLI.

`args`:

```ts
{
  label: string;
  name: string;
  signer: DpopSigner;
  token: string;
}
```

Returns: `{ person: { id: string; name: string; isOwner: boolean; removedAt: number | null; }; place: { level: "server" | "project" | "thread"; id: string; title: string; }; signIn: { kind: "browser"; credential: { id: string; kind: "browser" | "device" | "local-browser" | "device-browser"; label: string; or…`

## experimental_people.list

Everyone who uses this bb, and those who left.

`args` (optional):

```ts
{
}
```

Returns: `{ people: { id: string; name: string; isOwner: boolean; removedAt: number | null; }[]; }`

## experimental_people.listInvites

`args` (optional):

```ts
{
}
```

Returns: `{ invites: { id: string; place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; note: string; maxUses: number; uses: number; createdBy: string; createdAt: number; expiresAt: number; }[]; }`

## experimental_people.log

`args` (optional):

```ts
{
  before?: number;
  limit?: number;
}
```

Returns: `{ entries: { id: number; at: number; action: "person-joined" | "person-removed" | "invite-created" | "invite-revoked" | "role-given" | "role-removed" | "thread-machines" | "made-private" | "made-shared" | "machine-shared" | "machine-unshared" | "plugin-audience"; actor: { id: string; name: string; …`

## experimental_people.me

`args` (optional):

```ts
{
}
```

Returns: `{ person: { id: string; name: string; isOwner: boolean; removedAt: number | null; } | null; role: "viewer" | "editor" | "admin" | null; several: boolean; sharing: "on" | "off" | "needs-sign-in"; mayInvite: boolean; }`

## experimental_people.presence

Who has bb open now, and which threads.

`args` (optional):

```ts
{
}
```

Returns: `{ people: { personId: string; threadIds: string[]; }[]; }`

## experimental_people.previewInvite

`args`:

```ts
{
  token: string;
}
```

Returns: `{ place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; invitedBy: string; expiresAt: number; signedInAs: { id: string; name: string; isOwner: boolean; removedAt: number | null; } | null; accountName: string | null; }`

## experimental_people.questions

Questions and approvals that agents wait for, the oldest first.

`args` (optional):

```ts
{
}
```

Returns: `{ questions: { id: string; threadId: string; threadTitle: string; projectId: string; askedAt: number; personId: string; }[]; }`

## experimental_people.remove

`args`:

```ts
{
  personId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## experimental_people.rename

`args`:

```ts
{
  name: string;
  personId: string;
}
```

Returns: `{ id: string; name: string; isOwner: boolean; removedAt: number | null; }`

## experimental_people.revokeInvite

`args`:

```ts
{
  inviteId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## experimental_people.setMachines

Chooses the shared machines of a thread. Everyone who can write to it can run commands on them, through its agents. Empty takes them all away.

`args`:

```ts
{
  hostIds: string[];
  threadId: string;
}
```

Returns: `{ place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; private: boolean; mayBePrivate: boolean; people: { personId: string; role: "viewer" | "editor" | "admin"; from: "project" | "here" | "owner" | "maker" | "parent" | "bb"; }[]; invite…`

## experimental_people.setPluginAudience

`args`:

```ts
{
  audience: "everyone" | "owner";
  pluginId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## experimental_people.setPrivate

`args`:

```ts
{
  private: boolean;
  projectId?: string;
  threadId?: string;
}
```

Returns: `{ place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; private: boolean; mayBePrivate: boolean; people: { personId: string; role: "viewer" | "editor" | "admin"; from: "project" | "here" | "owner" | "maker" | "parent" | "bb"; }[]; invite…`

## experimental_people.setRole

`args`:

```ts
{
  personId: string;
  projectId?: string;
  role: "admin" | "editor" | null | "viewer";
  threadId?: string;
}
```

Returns: `{ place: { level: "server" | "project" | "thread"; id: string; title: string; }; role: "viewer" | "editor" | "admin"; private: boolean; mayBePrivate: boolean; people: { personId: string; role: "viewer" | "editor" | "admin"; from: "project" | "here" | "owner" | "maker" | "parent" | "bb"; }[]; invite…`

## experimental_people.shared

The machines and plugins that other people may use.

`args` (optional):

```ts
{
}
```

Returns: `{ machines: { id: string; name: string; ownerId: string | null; shared: boolean; maxPermissionMode: "accept-edits" | "auto" | "full" | null; mayChange: boolean; }[]; plugins: { id: string; name: string; audience: "owner" | "everyone"; }[]; }`

## experimental_people.shareMachine

`maxPermissionMode` limits agents that work for others too. Null takes it away.

`args`:

```ts
{
  hostId: string;
  maxPermissionMode?: "accept-edits" | "auto" | "full" | null;
  shared?: boolean;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## experimental_people.writeNote

Writes to the people in a thread. The agent gets it with the next message to it.

`args`:

```ts
{
  text: string;
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## Types named above

### DpopPublicJwk

```ts
{
  crv: "P-256";
  kty: "EC";
  x: string;
  y: string;
}
```

### DpopSigner

```ts
{
  publicJwk: DpopPublicJwk;
  randomId: unknown;
  sha256: unknown;
  sign: unknown;
}
```

### JoinDeviceArgs

```ts
{
  label: string;
  name: string;
  signer: DpopSigner;
  token: string;
}
```

### PeopleReadArgs

```ts
{
}
```
