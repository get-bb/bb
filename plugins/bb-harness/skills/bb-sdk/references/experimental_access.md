# bb SDK: experimental_access

8 methods of `experimental_access`: who and what may sign in to this bb.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## experimental_access.createPairing

Takes no arguments.

Returns: `{ code: string; expiresAt: number; }`

## experimental_access.listCredentials

`args` (optional):

```ts
{
}
```

Returns: `{ credentials: { id: string; kind: "browser" | "device" | "local-browser" | "device-browser"; label: string; origin: string; secureOnly: boolean; createdAt: number; lastUsedAt: number; expiresAt: number; deviceBound: boolean; current: boolean; }[]; }`

## experimental_access.pairDevice

**Cannot be called from a script (callback).** It needs a function (signer) as an argument, and a script can only pass JSON.

`args`:

```ts
{
  code: string;
  label: string;
  signer: DpopSigner;
}
```

Returns: `{ kind: "device"; credential: { id: string; kind: "browser" | "device" | "local-browser" | "device-browser"; label: string; origin: string; secureOnly: boolean; createdAt: number; lastUsedAt: number; expiresAt: number; deviceBound: boolean; current: boolean; }; accessToken: string; accessTokenExpir…`

## experimental_access.redeemPairing

`args`:

```ts
{
  code: string;
  kind: "browser";
} | {
  code: string;
  kind: "device";
  label: string;
}
```

Returns: `{ kind: "browser"; credential: { id: string; kind: "browser" | "device" | "local-browser" | "device-browser"; label: string; origin: string; secureOnly: boolean; createdAt: number; lastUsedAt: number; expiresAt: number; deviceBound: boolean; current: boolean; }; } | { kind: "device"; credential: { …`

## experimental_access.revokeCredential

`args`:

```ts
{
  id: string;
}
```

Returns: `{ revoked: true; }`

## experimental_access.session

`args` (optional):

```ts
{
}
```

Returns: `{ authenticated: boolean; via: "local" | "plugin" | "connect" | "credential" | "machine" | "open" | null; credentialId: string | null; problem: "person_removed" | "credential_requires_https" | "access_token_expired" | "invalid_dpop_proof" | null; requireSignIn: boolean; }`

## experimental_access.setRequireSignIn

`args`:

```ts
{
  enabled: boolean;
}
```

Returns: `{ requireSignIn: boolean; }`

## experimental_access.signOut

Takes no arguments.

Returns: `{ signedOut: boolean; }`

## Types named above

### AccessReadArgs

```ts
{
}
```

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

### PairDeviceArgs

```ts
{
  code: string;
  label: string;
  signer: DpopSigner;
}
```
